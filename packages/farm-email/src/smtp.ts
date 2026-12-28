import { createTransport } from "nodemailer";
import addressparser from "nodemailer/lib/addressparser";
import { defineIntegration, integrationRoute, type FarmIntegrationLogger } from "@farm.js/core";
import { integrationConfig } from "@farm.js/integration-utils";
import {
  createSmtpClientApi,
  type EmailTemplates,
  type SmtpEmailAttachment,
  type SmtpEmailSendInput,
  type SmtpEmailSendResult,
} from "./client.js";
import {
  createEmailPreviewRoute,
  createEmailTemplatesRoute,
  createTemplateResolver,
  emptySubjectResponse,
  guardEmailRoute,
  normalizeBasePath,
  normalizeToArray,
  readEmailRouteJson,
  rejectCallerHeaders,
  renderEmailTemplate,
  resolveReplyToValue,
  resolveTemplateString,
  unknownTemplateResponse,
} from "./shared.js";
import type { SmtpService } from "./smtp-services.js";
import { resolveSmtpTransportOptions, type SmtpAuth } from "./smtp-transport.js";

export type {
  EmailPreviewInput,
  EmailPreviewResult,
  EmailTemplate,
  EmailTemplateInfo,
  EmailTemplates,
  SmtpClientAPI,
  SmtpClientPathOptions,
  SmtpDefaultClientAPI,
  SmtpEmailAttachment,
  SmtpEmailSendBaseInput,
  SmtpEmailSendInput,
  SmtpEmailSendResult,
} from "./client.js";
export { createSmtpClientApi, template } from "./client.js";
export { SMTP_SERVICES, type SmtpService } from "./smtp-services.js";
export type { SmtpAuth } from "./smtp-transport.js";

/** The message the SMTP integration hands to its transport. */
export interface SmtpMessage {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string[];
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{
    filename: string;
    content: string;
    encoding: "base64";
    contentType?: string;
  }>;
  /** Always set: a message never reads a file from the server's disk. */
  disableFileAccess: true;
  /** Always set: a message never fetches a URL. */
  disableUrlAccess: true;
}

/** What a transport reports after accepting a message. */
export interface SmtpSentMessage {
  messageId: string;
  accepted?: string[];
  rejected?: string[];
}

/**
 * The layer that delivers a rendered message. A nodemailer transporter
 * (`createTransport(...)`) fits as is; so does any object with this `sendMail`,
 * for example one that calls a provider's HTTP API.
 */
export interface SmtpIntegrationInstance {
  sendMail(message: SmtpMessage): Promise<SmtpSentMessage>;
}

export interface SmtpIntegrationDefaults {
  from?: string;
  replyTo?: string | string[];
}

/** Which mounted route an authorization decision is being made for. */
export interface SmtpEmailAuthorizeContext {
  route: "send" | "preview";
}

/**
 * Decide whether a caller may use the mounted email routes. Return `true` to
 * allow, `false` for a generic 401, or a `Response` to answer the caller
 * directly. The request is a copy, so its body can be read.
 */
export type SmtpEmailAuthorize = (
  request: Request,
  context: SmtpEmailAuthorizeContext,
) => boolean | Response | Promise<boolean | Response>;

/** Connect to a service nodemailer knows by name. */
export interface SmtpServiceConnection {
  service: SmtpService;
  /** Defaults to `SMTP_USER` and `SMTP_PASS`. */
  auth?: SmtpAuth;
  host?: never;
  port?: never;
  secure?: never;
  instance?: never;
}

/** Connect to any SMTP server. */
export interface SmtpHostConnection {
  host: string;
  /** Defaults to 465 when `secure` is true, otherwise 587. */
  port?: number;
  /** Implicit TLS. Defaults to `true` on port 465; other ports must upgrade with STARTTLS. */
  secure?: boolean;
  /** Defaults to `SMTP_USER` and `SMTP_PASS`. */
  auth?: SmtpAuth;
  service?: never;
  instance?: never;
}

/** Bring your own delivery layer; Farm never closes it. */
export interface SmtpInstanceConnection {
  instance: SmtpIntegrationInstance;
  service?: never;
  host?: never;
  port?: never;
  secure?: never;
  auth?: never;
}

/** Read `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS` from the environment. */
export interface SmtpEnvConnection {
  service?: never;
  host?: never;
  port?: never;
  secure?: never;
  auth?: never;
  instance?: never;
}

export type SmtpConnection =
  | SmtpServiceConnection
  | SmtpHostConnection
  | SmtpInstanceConnection
  | SmtpEnvConnection;

export type SmtpIntegrationInput<TTemplates extends EmailTemplates = EmailTemplates> =
  SmtpConnection & {
    basePath?: string;
    defaults?: SmtpIntegrationDefaults;
    templates: TTemplates;
    log?: FarmIntegrationLogger;
    /**
     * Required to expose the send and preview routes. They send from the
     * application's own mail server, so they are never anonymously callable by default.
     */
    authorize?: SmtpEmailAuthorize;
    /**
     * Serve the routes with no authorization at all. Only for an application
     * that already gates the base path in middleware or at the edge.
     */
    allowUnauthenticated?: boolean;
    /** Extra trusted origins, using the `serverActions.allowedOrigins` syntax. */
    allowedOrigins?: readonly string[];
    /**
     * Let callers set `from`, `replyTo`, `cc`, `bcc`, and `attachments` in the
     * request body. Off by default: a request that sets them is rejected. `to`
     * is always the caller's: check it in `authorize`.
     */
    allowCallerHeaders?: boolean;
  };

interface ResolvedSmtpConfig {
  host?: string;
  port?: string;
  user?: string;
  pass?: string;
  from?: string;
  replyTo?: string | string[];
}

const MISSING_SMTP_AUTHORIZE_ERROR =
  "The email routes are not authorized. These routes send from your mail server and domain, " +
  "so they refuse anonymous callers. Pass `authorize` to the email integration, or set " +
  "`allowUnauthenticated: true` if the base path is already gated by your own middleware.";

const CALLER_HEADER_FIELDS = ["from", "replyTo", "cc", "bcc", "attachments"] as const;

/** Resend options an SMTP server has no way to honor; refused rather than dropped. */
const UNSUPPORTED_FIELDS = ["idempotencyKey", "scheduledAt", "tags", "topicId"] as const;

const ATTACHMENT_FIELDS = new Set(["filename", "content", "contentType"]);
const BASE64 = /^[A-Za-z0-9+/\r\n]*={0,2}[\r\n]*$/;

/**
 * Whether an entry names exactly one recipient, written so the string a caller
 * (and `authorize`) reads is where the mail goes: `ada@example.com` or
 * `Ada <ada@example.com>`. nodemailer would otherwise send one string that holds
 * a comma list or an RFC 5322 group to every address in it, and it reads
 * `victim@evil.test ok@app.test` as a mailbox for the first address.
 */
function isOneMailbox(entry: string) {
  if (/[\r\n]/.test(entry)) return false;
  const value = entry.trim();
  const parsed = addressparser(value);
  if (parsed.length !== 1) return false;
  const [mailbox] = parsed;
  if (mailbox.group || !mailbox.address) return false;
  return (
    value === mailbox.address ||
    (value.endsWith(`<${mailbox.address}>`) && !mailbox.name.includes("@"))
  );
}

function readAddressList(value: unknown): string[] | null | undefined {
  if (value === undefined || value === null) return undefined;
  const entries = typeof value === "string" ? [value] : value;
  if (
    Array.isArray(entries) &&
    entries.length > 0 &&
    entries.every((entry) => typeof entry === "string" && isOneMailbox(entry))
  ) {
    return entries as string[];
  }
  return null;
}

function readAttachments(value: unknown): SmtpMessage["attachments"] | Response {
  const refuse = () =>
    Response.json(
      {
        error:
          "Each attachment needs a `filename` and base64 `content`, with an optional `contentType`. " +
          "The SMTP integration never reads a file path or fetches a URL.",
      },
      { status: 400 },
    );
  if (!Array.isArray(value)) return refuse();

  const attachments: NonNullable<SmtpMessage["attachments"]> = [];
  for (const entry of value as unknown[]) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return refuse();
    const attachment = entry as Record<string, unknown>;
    if (Object.keys(attachment).some((key) => !ATTACHMENT_FIELDS.has(key))) return refuse();
    const { filename, content, contentType } = attachment as Partial<SmtpEmailAttachment>;
    if (typeof filename !== "string" || !filename || typeof content !== "string") return refuse();
    if (!BASE64.test(content)) return refuse();
    if (contentType !== undefined && typeof contentType !== "string") return refuse();
    attachments.push({
      filename,
      content,
      encoding: "base64",
      ...(contentType ? { contentType } : {}),
    });
  }
  return attachments;
}

function readSendError(error: unknown) {
  const fields = (error && typeof error === "object" ? error : {}) as Record<string, unknown>;
  return {
    code: typeof fields.code === "string" ? fields.code : "ESEND",
    responseCode: typeof fields.responseCode === "number" ? fields.responseCode : undefined,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Send templated email through any SMTP server: Postmark, Resend, SES,
 * SendGrid, Mailgun, a company relay, or a local test inbox.
 *
 * ```ts
 * smtp({ service: "postmark", auth: { user, pass }, templates, authorize });
 * smtp({ host: "smtp.example.com", port: 587, auth: { user, pass }, templates, authorize });
 * smtp({ instance: myTransport, templates, authorize });
 * ```
 */
export function smtp<const TTemplates extends EmailTemplates>(
  input: SmtpIntegrationInput<TTemplates>,
) {
  const env = process.env;
  const basePath = normalizeBasePath(input.basePath);
  const defaults = {
    from: input.defaults?.from ?? env.SMTP_FROM_EMAIL ?? undefined,
    replyTo: input.defaults?.replyTo ?? env.SMTP_REPLY_TO_EMAIL ?? undefined,
  };

  let transport: SmtpIntegrationInstance & { close?(): void };
  let ownsTransport = false;
  let host: string | null = null;

  if (input.instance !== undefined) {
    const conflicting = (["service", "host", "port", "secure", "auth"] as const).filter(
      (key) => (input as unknown as Record<string, unknown>)[key] !== undefined,
    );
    const issues: string[] = [];
    if (conflicting.length > 0) {
      issues.push(
        `\`instance\` replaces the SMTP connection; remove ${conflicting
          .map((key) => `\`${key}\``)
          .join(", ")} from smtp().`,
      );
    }
    if (!input.instance || typeof input.instance.sendMail !== "function") {
      issues.push("The SMTP integration `instance` must have a `sendMail(message)` method.");
    }
    if (issues.length > 0) {
      throw new Error(issues.join("\n"));
    }
    transport = input.instance;
  } else {
    const resolved = resolveSmtpTransportOptions(
      {
        service: input.service,
        host: input.host,
        port: input.port,
        secure: input.secure,
        auth: input.auth,
      },
      env,
    );
    if (!resolved.options) {
      throw new Error(resolved.issues.join("\n"));
    }
    host = resolved.options.host;
    transport = createTransport(resolved.options);
    ownsTransport = true;
  }

  const sendPath = `${basePath}/send` as const;
  const previewPath = `${basePath}/preview` as const;
  const templatesPath = `${basePath}/templates` as const;
  const templates = createTemplateResolver(input.templates);
  const guard = (request: Request, route: SmtpEmailAuthorizeContext["route"]) =>
    guardEmailRoute(request, route, input, MISSING_SMTP_AUTHORIZE_ERROR);

  return defineIntegration({
    category: "email",
    type: "smtp",
    instance: {
      basePath,
      host,
      defaults: {
        from: defaults.from ?? null,
        replyTo: normalizeToArray(defaults.replyTo),
      },
      templateIds: templates.entries.map(([id]) => id),
    },
    config: integrationConfig<ResolvedSmtpConfig>({
      label: "SMTP integration",
      env: {
        host: "SMTP_HOST",
        port: "SMTP_PORT",
        user: "SMTP_USER",
        pass: "SMTP_PASS",
        from: "SMTP_FROM_EMAIL",
        replyTo: "SMTP_REPLY_TO_EMAIL",
      },
      input: {
        host: host ?? undefined,
        from: defaults.from,
        replyTo: defaults.replyTo,
      },
    }),
    // Typed with the default paths, like resend(): a template-literal path such as
    // `${string}/send` would defeat the caller's path inference.
    api: createSmtpClientApi<TTemplates, {}>({ sendPath, previewPath, templatesPath }),
    log: input.log,
    ...(ownsTransport ? { dispose: () => transport.close?.() } : {}),
    routes: [
      integrationRoute.post<
        typeof sendPath,
        SmtpEmailSendInput<TTemplates>,
        SmtpEmailSendResult<TTemplates>
      >(sendPath, {
        responseFormat: "json",
        async handler(request, context) {
          const denied = await guard(request, "send");
          if (denied) return denied;

          const parsedBody = await readEmailRouteJson(request);
          if (parsedBody instanceof Response) return parsedBody;

          const unsupported = UNSUPPORTED_FIELDS.filter((field) => parsedBody[field] != null);
          if (unsupported.length > 0) {
            return Response.json(
              {
                error:
                  `The SMTP integration cannot honor ${unsupported.join(", ")}. ` +
                  "Remove them from the request, or send through resend() for idempotency keys, scheduling, and tags.",
              },
              { status: 400 },
            );
          }

          const rejected = rejectCallerHeaders(parsedBody, input, CALLER_HEADER_FIELDS);
          if (rejected) return rejected;
          const body = parsedBody as unknown as SmtpEmailSendInput<TTemplates>;

          const to = readAddressList(body.to);
          const cc = readAddressList(body.cc);
          const bcc = readAddressList(body.bcc);
          const callerReplyTo = readAddressList(body.replyTo);
          const invalid = [
            !to ? "to" : null,
            cc === null ? "cc" : null,
            bcc === null ? "bcc" : null,
            callerReplyTo === null ? "replyTo" : null,
            body.from !== undefined && (typeof body.from !== "string" || !body.from.trim())
              ? "from"
              : null,
          ].filter((field) => field !== null);
          if (invalid.length > 0 || !to) {
            return Response.json(
              {
                error:
                  `Email request needs ${invalid.join(", ")} as an email address or a non-empty list of addresses. ` +
                  'Each entry names one recipient, such as "ada@example.com" or "Ada <ada@example.com>": ' +
                  "pass several recipients as an array, not as one comma-separated string or group.",
              },
              { status: 400 },
            );
          }

          let attachments: SmtpMessage["attachments"];
          if (body.attachments !== undefined) {
            const parsed = readAttachments(body.attachments);
            if (parsed instanceof Response) return parsed;
            attachments = parsed;
          }

          const resolved = templates.resolve(body.templateId);
          if (!resolved) {
            return unknownTemplateResponse(body.templateId);
          }

          const [templateId, configuredTemplate] = resolved;
          context.req.set("email.templateId", templateId);
          context.req.set("email.data", body.data);

          const subject = await resolveTemplateString(configuredTemplate.subject, body.data);
          const previewText = await resolveTemplateString(
            configuredTemplate.previewText,
            body.data,
          );
          const from =
            body.from ??
            (await resolveTemplateString(configuredTemplate.from, body.data)) ??
            defaults.from;

          if (!subject) {
            return emptySubjectResponse(templateId);
          }

          if (!from) {
            return Response.json(
              {
                error:
                  "SMTP email sending requires a from address. Configure defaults.from, SMTP_FROM_EMAIL, or the template's from.",
              },
              { status: 400 },
            );
          }

          const replyTo =
            callerReplyTo ??
            normalizeToArray(
              (await resolveReplyToValue(configuredTemplate.replyTo, body.data)) ??
                defaults.replyTo,
            );
          const { html, text } = await renderEmailTemplate(configuredTemplate.component, body.data);

          const message: SmtpMessage = {
            from,
            to,
            ...(cc ? { cc } : {}),
            ...(bcc ? { bcc } : {}),
            ...(replyTo.length > 0 ? { replyTo } : {}),
            subject,
            html,
            text,
            ...(attachments ? { attachments } : {}),
            disableFileAccess: true,
            disableUrlAccess: true,
          };

          let sent: SmtpSentMessage;
          try {
            sent = await transport.sendMail(message);
          } catch (error) {
            const { code, responseCode, message: reason } = readSendError(error);
            // Log the server's reason for operators; the caller only gets the code.
            console.error(`[farm.js/email] SMTP send failed (${code}): ${reason}`, {
              responseCode,
            });
            return Response.json(
              { error: `The mail server did not accept the message (${code}).`, code },
              { status: 502 },
            );
          }

          return Response.json({
            id: sent.messageId,
            provider: "smtp",
            templateId,
            from,
            to,
            subject,
            previewText,
            accepted: sent.accepted ?? [],
            rejected: sent.rejected ?? [],
          } satisfies SmtpEmailSendResult<TTemplates>);
        },
      }),
      createEmailPreviewRoute<TTemplates, typeof previewPath>(previewPath, templates, (request) =>
        guard(request, "preview"),
      ),
      createEmailTemplatesRoute<TTemplates, typeof templatesPath>(templatesPath, templates),
    ],
  });
}
