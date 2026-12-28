import { defineIntegration, integrationRoute, type FarmIntegrationLogger } from "@farm.js/core";
import { integrationConfig, normalizeWebhookConfig } from "@farm.js/integration-utils";
import type { FarmWebhookConfig, FarmWebhookEvent } from "@farm.js/integration-utils/webhooks";
import {
  createResendClientApi,
  type EmailTemplates,
  type ResendClientAPI,
  type ResendClientPathOptions,
  type ResendDefaultClientAPI,
  type ResendEmailScheduleInput,
  type ResendEmailScheduleResult,
  type ResendEmailSendInput,
  type ResendEmailSendResult,
  type ResendWebhookResult,
  template,
} from "./client.js";
import { createElement } from "react";
import { emailSchedule, resolveEmailScheduleWhen } from "./schedule.js";
import {
  createEmailPreviewRoute,
  createEmailTemplatesRoute,
  createTemplateResolver,
  guardEmailRoute as guardRoute,
  normalizeBasePath,
  normalizeToArray,
  readEmailRouteJson,
  rejectCallerHeaders as rejectFields,
  resolveReplyToValue,
  resolveTemplateString,
} from "./shared.js";
import { Resend as ResendSdk, type WebhookEventPayload } from "resend";

export type {
  EmailScheduleDelay,
  EmailScheduleWhen,
  EmailTemplate,
  EmailTemplates,
  ResendClientAPI,
  ResendClientPathOptions,
  ResendDefaultClientAPI,
  ResendEmailScheduleInput,
  ResendEmailScheduleResult,
  ResendEmailPreviewInput,
  ResendEmailPreviewResult,
  ResendEmailSendInput,
  ResendEmailSendResult,
  ResendEmailTemplateInfo,
  ResendWebhookResult,
} from "./client.js";
export type { WebhookEventPayload } from "resend";
export { createResendClientApi, resendClient, template } from "./client.js";
export { emailSchedule } from "./schedule.js";

export interface ResendWebhookEvent extends FarmWebhookEvent<
  "resend",
  WebhookEventPayload["type"],
  WebhookEventPayload["data"],
  WebhookEventPayload
> {}

export type ResendWebhookConfig = FarmWebhookConfig<ResendWebhookEvent>;
export type ResendIntegrationInstance = ResendSdk;

export interface ResendIntegrationDefaults {
  from?: string;
  replyTo?: string | string[];
}

/** Which mounted route an authorization decision is being made for. */
export interface ResendEmailAuthorizeContext {
  route: "send" | "schedule" | "preview";
}

/**
 * Decide whether a caller may use the mounted email routes. Return `true` to
 * allow, `false` for a generic 401, or a `Response` to answer the caller
 * directly (for example a redirect or a domain-specific error body). The
 * request is a copy, so its body can be read.
 */
export type ResendEmailAuthorize = (
  request: Request,
  context: ResendEmailAuthorizeContext,
) => boolean | Response | Promise<boolean | Response>;

export interface ResendIntegrationInput<TTemplates extends EmailTemplates = EmailTemplates> {
  apiKey?: string;
  instance?: ResendIntegrationInstance;
  basePath?: string;
  defaults?: ResendIntegrationDefaults;
  templates: TTemplates;
  webhooks?: ResendWebhookConfig;
  log?: FarmIntegrationLogger;
  /**
   * Required to expose the send, schedule, and preview routes. These routes
   * spend the application's own Resend credits and send from its verified
   * domain, so they are never anonymously callable by default.
   */
  authorize?: ResendEmailAuthorize;
  /**
   * Serve the routes with no authorization at all. Only for an application
   * that already gates the base path in middleware or at the edge.
   */
  allowUnauthenticated?: boolean;
  /** Extra trusted origins, using the `serverActions.allowedOrigins` syntax. */
  allowedOrigins?: readonly string[];
  /**
   * Let callers set `from`, `replyTo`, `cc`, `bcc`, `attachments`, `tags`, and
   * `topicId` in the request body. Off by default: those come from the template
   * and `defaults`, and a request that sets them is rejected, so a caller
   * allowed to send one template cannot send it as someone else, copy it to
   * extra recipients, or attach files (Resend fetches an attachment `path` URL).
   * `to` is always the caller's, including an array of recipients: check it in
   * `authorize`.
   */
  allowCallerHeaders?: boolean;
}

interface ResolvedResendConfig {
  apiKey?: string;
  from?: string;
  replyTo?: string | string[];
  webhookSecret?: string;
}

function createResendApi<
  TTemplates extends EmailTemplates,
  const TInput extends ResendClientPathOptions = {},
>(input: TInput = {} as TInput): ResendClientAPI<TTemplates, TInput> {
  return createResendClientApi<TTemplates, TInput>(input);
}

const MISSING_EMAIL_AUTHORIZE_ERROR =
  "The email routes are not authorized. These routes spend your Resend credits and send " +
  "from your verified domain, so they refuse anonymous callers. Pass `authorize` to the " +
  "email integration, or set `allowUnauthenticated: true` if the base path is already " +
  "gated by your own middleware.";

/** Gate a mounted email route; see `guardEmailRoute` in `./shared.ts`. */
function guardEmailRoute(
  request: Request,
  route: "send" | "schedule" | "preview",
  input: {
    authorize?: ResendEmailAuthorize;
    allowUnauthenticated?: boolean;
    allowedOrigins?: readonly string[];
  },
): Promise<Response | null> {
  return guardRoute(request, route, input, MISSING_EMAIL_AUTHORIZE_ERROR);
}

const CALLER_HEADER_FIELDS = [
  "from",
  "replyTo",
  "cc",
  "bcc",
  "attachments",
  "tags",
  "topicId",
] as const;

function rejectCallerHeaders(
  body: Record<string, unknown>,
  input: { allowCallerHeaders?: boolean },
): Response | null {
  return rejectFields(body, input, CALLER_HEADER_FIELDS);
}

function getWebhookHeader(headers: Headers, name: string) {
  const value = headers.get(name);
  if (!value) {
    throw new Error(`Missing Resend webhook header: ${name}`);
  }

  return value;
}

function isResendSdk(value: unknown): value is ResendSdk {
  return !!value && typeof value === "object" && "emails" in value && "webhooks" in value;
}

export function resend<const TTemplates extends EmailTemplates>(
  input: ResendIntegrationInput<TTemplates>,
) {
  const apiKey = input.apiKey ?? process.env.RESEND_API_KEY ?? undefined;
  const basePath = normalizeBasePath(input.basePath);
  const defaults = {
    from: input.defaults?.from ?? process.env.RESEND_FROM_EMAIL ?? undefined,
    replyTo: input.defaults?.replyTo ?? process.env.RESEND_REPLY_TO_EMAIL ?? undefined,
  };
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET ?? undefined;

  if (!input.instance && !apiKey) {
    throw new Error("Resend integration requires RESEND_API_KEY or an explicit instance.");
  }

  const sendPath = `${basePath}/send` as const;
  const schedulePath = `${basePath}/schedule` as const;
  const previewPath = `${basePath}/preview` as const;
  const templatesPath = `${basePath}/templates` as const;
  const webhookDefinitions = normalizeWebhookConfig<ResendWebhookEvent>({
    webhooks: input.webhooks,
    defaultName: "default",
    defaultPath: `${basePath}/webhook`,
    defaultSecret: webhookSecret,
  });

  const sdk = input.instance ?? new ResendSdk(apiKey);

  if (!isResendSdk(sdk)) {
    throw new Error("Resend integration instance is invalid.");
  }

  const templates = createTemplateResolver(input.templates);
  const templateEntries = templates.entries;

  async function resolveTemplate(templateId: string) {
    return templates.resolve(templateId);
  }

  const webhookRoutes = webhookDefinitions.map((definition) =>
    integrationRoute.post<typeof definition.path, never, ResendWebhookResult>(definition.path, {
      rawBody: true,
      responseFormat: "json",
      async handler(request, context) {
        const rawBody = await request.text();
        const webhookContext = {
          request,
          route: context,
          rawBody,
          headers: request.headers,
          webhook: {
            name: definition.name,
            path: definition.path,
          },
        };

        try {
          if (!definition.secret) {
            throw new Error("Resend webhook secret is required to verify webhook events.");
          }

          const payload = sdk.webhooks.verify({
            payload: rawBody,
            webhookSecret: definition.secret,
            headers: {
              id: getWebhookHeader(request.headers, "svix-id"),
              timestamp: getWebhookHeader(request.headers, "svix-timestamp"),
              signature: getWebhookHeader(request.headers, "svix-signature"),
            },
          });
          const eventId = request.headers.get("svix-id") ?? `${payload.type}:${Date.now()}`;
          const event: ResendWebhookEvent = {
            provider: "resend",
            id: eventId,
            type: payload.type,
            data: payload.data,
            raw: payload,
          };

          await definition.onEvent?.(event, webhookContext);

          return Response.json({
            received: true,
            provider: "resend",
            webhook: definition.name,
            eventId: event.id,
            type: event.type,
          } satisfies ResendWebhookResult);
        } catch (error) {
          const override = await definition.onError?.(error, webhookContext);
          if (override) {
            return override;
          }

          return Response.json(
            {
              error: error instanceof Error ? error.message : "Resend webhook verification failed.",
            },
            {
              status: 400,
            },
          );
        }
      },
    }),
  );

  return defineIntegration({
    category: "email",
    type: "resend",
    instance: {
      basePath,
      defaults: {
        from: defaults.from ?? null,
        replyTo: normalizeToArray(defaults.replyTo),
      },
      templateIds: templateEntries.map(([id]) => id),
      liveMode: !!apiKey,
    },
    config: integrationConfig<ResolvedResendConfig>({
      label: "Resend integration",
      env: {
        apiKey: "RESEND_API_KEY",
        from: "RESEND_FROM_EMAIL",
        replyTo: "RESEND_REPLY_TO_EMAIL",
        webhookSecret: "RESEND_WEBHOOK_SECRET",
      },
      input: {
        apiKey,
        from: defaults.from,
        replyTo: defaults.replyTo,
        webhookSecret,
      },
      required: input.instance ? [] : ["apiKey"],
    }),
    api: createResendApi<TTemplates>({
      sendPath,
      schedulePath,
      previewPath,
      templatesPath,
    }),
    log: input.log,
    routes: [
      integrationRoute.post<
        typeof sendPath,
        ResendEmailSendInput<TTemplates>,
        ResendEmailSendResult<TTemplates>
      >(sendPath, {
        responseFormat: "json",
        async handler(request, context) {
          const denied = await guardEmailRoute(request, "send", input);
          if (denied) return denied;

          const parsedBody = await readEmailRouteJson(request);
          if (parsedBody instanceof Response) return parsedBody;
          // Scheduling has its own route so `authorize` can gate it by `route`;
          // a scheduled send here would get around that check.
          if (parsedBody.scheduledAt != null) {
            return Response.json(
              {
                error:
                  `${sendPath} sends now and does not take scheduledAt. ` +
                  `Schedule mail through ${schedulePath} with \`when\`.`,
              },
              { status: 400 },
            );
          }
          const rejected = rejectCallerHeaders(parsedBody, input);
          if (rejected) return rejected;
          const body = parsedBody as unknown as ResendEmailSendInput<TTemplates>;
          const resolved = await resolveTemplate(body.templateId);

          if (!resolved) {
            return Response.json(
              {
                error: `Unknown email template "${body.templateId}".`,
              },
              {
                status: 400,
              },
            );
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
            return Response.json(
              {
                error: `Email template "${templateId}" produced an empty subject.`,
              },
              {
                status: 400,
              },
            );
          }

          if (!from) {
            return Response.json(
              {
                error:
                  "Resend email sending requires a from address. Configure defaults.from, RESEND_FROM_EMAIL, or the template's from.",
              },
              {
                status: 400,
              },
            );
          }

          const replyTo =
            body.replyTo ??
            (await resolveReplyToValue(configuredTemplate.replyTo, body.data)) ??
            defaults.replyTo;
          const reactNode = createElement(
            configuredTemplate.component,
            body.data,
          ) as unknown as NonNullable<Parameters<typeof sdk.emails.send>[0]["react"]>;
          const result = await sdk.emails.send(
            {
              from,
              to: body.to,
              cc: body.cc,
              bcc: body.bcc,
              replyTo: replyTo ?? undefined,
              subject,
              react: reactNode,
              tags: body.tags,
              attachments: body.attachments,
              topicId: body.topicId,
            },
            body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : undefined,
          );

          // Resend's own errors keep their status. With none, Resend was not reached
          // or sent no id: a gateway failure the caller can retry, not a bad request.
          if (result.error || !result.data?.id) {
            return Response.json(
              {
                error: result.error?.message ?? "Resend email send failed.",
              },
              {
                status: result.error?.statusCode ?? 502,
              },
            );
          }

          return Response.json({
            id: result.data.id,
            provider: "resend",
            templateId,
            from,
            to: normalizeToArray(body.to),
            subject,
            previewText,
          } satisfies ResendEmailSendResult<TTemplates>);
        },
      }),
      integrationRoute.post<
        typeof schedulePath,
        ResendEmailScheduleInput<TTemplates>,
        ResendEmailScheduleResult<TTemplates>
      >(schedulePath, {
        responseFormat: "json",
        async handler(request, context) {
          const denied = await guardEmailRoute(request, "schedule", input);
          if (denied) return denied;

          const parsedBody = await readEmailRouteJson(request);
          if (parsedBody instanceof Response) return parsedBody;
          const rejected = rejectCallerHeaders(parsedBody, input);
          if (rejected) return rejected;
          const body = parsedBody as unknown as ResendEmailScheduleInput<TTemplates>;
          let when: string;

          try {
            when = resolveEmailScheduleWhen(body.when);
          } catch (error) {
            return Response.json(
              {
                error: error instanceof Error ? error.message : "Invalid email scheduling input.",
              },
              {
                status: 400,
              },
            );
          }

          const resolved = await resolveTemplate(body.templateId);

          if (!resolved) {
            return Response.json(
              {
                error: `Unknown email template "${body.templateId}".`,
              },
              {
                status: 400,
              },
            );
          }

          const [templateId, configuredTemplate] = resolved;
          context.req.set("email.templateId", templateId);
          context.req.set("email.data", body.data);
          context.req.set("email.when", when);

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
            return Response.json(
              {
                error: `Email template "${templateId}" produced an empty subject.`,
              },
              {
                status: 400,
              },
            );
          }

          if (!from) {
            return Response.json(
              {
                error:
                  "Resend email scheduling requires a from address. Configure defaults.from, RESEND_FROM_EMAIL, or the template's from.",
              },
              {
                status: 400,
              },
            );
          }

          const replyTo =
            body.replyTo ??
            (await resolveReplyToValue(configuredTemplate.replyTo, body.data)) ??
            defaults.replyTo;
          const reactNode = createElement(
            configuredTemplate.component,
            body.data,
          ) as unknown as NonNullable<Parameters<typeof sdk.emails.send>[0]["react"]>;
          const result = await sdk.emails.send(
            {
              from,
              to: body.to,
              cc: body.cc,
              bcc: body.bcc,
              replyTo: replyTo ?? undefined,
              subject,
              react: reactNode,
              tags: body.tags,
              attachments: body.attachments,
              topicId: body.topicId,
              scheduledAt: when,
            },
            body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : undefined,
          );

          // Resend's own errors keep their status. With none, Resend was not reached
          // or sent no id: a gateway failure the caller can retry, not a bad request.
          if (result.error || !result.data?.id) {
            return Response.json(
              {
                error: result.error?.message ?? "Resend email scheduling failed.",
              },
              {
                status: result.error?.statusCode ?? 502,
              },
            );
          }

          return Response.json({
            id: result.data.id,
            provider: "resend",
            templateId,
            from,
            to: normalizeToArray(body.to),
            subject,
            previewText,
            when,
          } satisfies ResendEmailScheduleResult<TTemplates>);
        },
      }),
      createEmailPreviewRoute<TTemplates, typeof previewPath>(previewPath, templates, (request) =>
        guardEmailRoute(request, "preview", input),
      ),
      createEmailTemplatesRoute<TTemplates, typeof templatesPath>(templatesPath, templates),
      ...webhookRoutes,
    ],
  });
}
