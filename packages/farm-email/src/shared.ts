import { render, toPlainText } from "@react-email/render";
import {
  describeIntegrationOriginRejection,
  integrationRoute,
  validateIntegrationRequestOrigin,
} from "@farm.js/core";
import { createElement } from "react";
import type {
  EmailTemplate,
  EmailTemplates,
  ResendEmailPreviewInput,
  ResendEmailPreviewResult,
  ResendEmailTemplateInfo,
} from "./client.js";

/**
 * Route guard shared by every email integration.
 *
 * Two layers, because either alone is insufficient. The origin check stops a
 * cross-site page from spending the application's sending quota through a
 * visitor's session, but it cannot stop a visitor on the application's own
 * origin from calling the route directly. `authorize` is therefore the real
 * gate, and the route fails closed without it. Origin metadata is not
 * required, so a server-to-server caller that authenticates through
 * `authorize` still works.
 */
export interface EmailRouteGuardInput<TRoute extends string> {
  authorize?: (
    request: Request,
    context: { route: TRoute },
  ) => boolean | Response | Promise<boolean | Response>;
  allowUnauthenticated?: boolean;
  allowedOrigins?: readonly string[];
}

export async function guardEmailRoute<TRoute extends string>(
  request: Request,
  route: TRoute,
  input: EmailRouteGuardInput<TRoute>,
  missingAuthorizeMessage: string,
): Promise<Response | null> {
  const origin = validateIntegrationRequestOrigin(request, {
    allowedOrigins: input.allowedOrigins,
    requireOriginMetadata: false,
  });
  if (!origin.ok) {
    return Response.json(
      { error: describeIntegrationOriginRejection(origin.reason) },
      { status: 403 },
    );
  }

  if (input.authorize) {
    // A copy, so `authorize` can read the body (to check `to`, say) and the
    // route still has its own to send from.
    const decision = await input.authorize(request.clone(), { route });
    if (decision instanceof Response) return decision;
    if (decision !== true) {
      return Response.json({ error: "Unauthorized email request." }, { status: 401 });
    }
    return null;
  }

  if (input.allowUnauthenticated === true) return null;

  return Response.json({ error: missingAuthorizeMessage }, { status: 401 });
}

/** Refuse caller-supplied sender, copy, attachment, and tracking fields unless the app opted in. */
export function rejectCallerHeaders(
  body: Record<string, unknown>,
  input: { allowCallerHeaders?: boolean },
  fieldNames: readonly string[],
): Response | null {
  if (input.allowCallerHeaders === true) return null;
  const fields = fieldNames.filter((field) => body[field] != null);
  if (fields.length === 0) return null;
  return Response.json(
    {
      error:
        `Email request sets ${fields.join(", ")}, which come from the template and defaults. ` +
        "Set `allowCallerHeaders: true` on the email integration to accept them from callers.",
    },
    { status: 400 },
  );
}

export async function readEmailRouteJson(
  request: Request,
): Promise<Record<string, unknown> | Response> {
  try {
    const body = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // Report malformed input below without leaking the parser error.
  }

  return Response.json(
    { error: "Email request body must be a valid JSON object." },
    { status: 400 },
  );
}

export function normalizeBasePath(path: string | undefined) {
  if (!path) {
    return "/api/email";
  }

  return path.endsWith("/") ? path.slice(0, -1) : path;
}

export async function resolveTemplateString<TData>(
  value: string | ((data: TData) => string | Promise<string>) | undefined,
  data: TData,
) {
  if (typeof value === "function") {
    return await value(data);
  }

  return value ?? null;
}

export async function resolveReplyToValue<TData>(
  value:
    | string
    | string[]
    | ((data: TData) => string | string[] | Promise<string | string[]>)
    | undefined,
  data: TData,
) {
  if (typeof value === "function") {
    return await value(data);
  }

  return value ?? null;
}

export function normalizeToArray(value: string | string[] | null | undefined) {
  if (!value) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
}

export function createTemplateResolver(templates: EmailTemplates) {
  const entries = Object.entries(templates);

  return {
    entries,
    resolve(templateId: string) {
      const match = entries.find(([candidate]) => candidate === templateId);
      return match as [string, EmailTemplate<any>] | undefined;
    },
  };
}

export function unknownTemplateResponse(templateId: unknown) {
  return Response.json(
    {
      error: `Unknown email template "${String(templateId)}".`,
    },
    {
      status: 400,
    },
  );
}

export function emptySubjectResponse(templateId: string) {
  return Response.json(
    {
      error: `Email template "${templateId}" produced an empty subject.`,
    },
    {
      status: 400,
    },
  );
}

/** Render a template the same way for previews and for providers that take finished HTML. */
export async function renderEmailTemplate<TData>(
  component: EmailTemplate<TData>["component"],
  data: TData,
) {
  const html = await render(createElement(component as never, data as never));
  return { html, text: toPlainText(html) };
}

export function createEmailPreviewRoute<
  TTemplates extends EmailTemplates,
  const TPath extends string,
>(
  previewPath: TPath,
  templates: ReturnType<typeof createTemplateResolver>,
  guard: (request: Request) => Promise<Response | null>,
) {
  return integrationRoute.post<
    TPath,
    ResendEmailPreviewInput<TTemplates>,
    ResendEmailPreviewResult<TTemplates>
  >(previewPath, {
    responseFormat: "json",
    async handler(request, context) {
      const denied = await guard(request);
      if (denied) return denied;

      const parsedBody = await readEmailRouteJson(request);
      if (parsedBody instanceof Response) return parsedBody;
      const body = parsedBody as unknown as ResendEmailPreviewInput<TTemplates>;
      const resolved = templates.resolve(body.templateId);

      if (!resolved) {
        return unknownTemplateResponse(body.templateId);
      }

      const [templateId, configuredTemplate] = resolved;
      context.req.set("email.templateId", templateId);
      context.req.set("email.data", body.data);

      const subject = await resolveTemplateString(configuredTemplate.subject, body.data);
      const previewText = await resolveTemplateString(configuredTemplate.previewText, body.data);

      if (!subject) {
        return emptySubjectResponse(templateId);
      }

      const { html, text } = await renderEmailTemplate(configuredTemplate.component, body.data);

      return Response.json({
        templateId,
        subject,
        previewText,
        html,
        text,
      } satisfies ResendEmailPreviewResult<TTemplates>);
    },
  });
}

function getTemplatePreviewProps<TData>(component: { PreviewProps?: TData }) {
  return component.PreviewProps ?? null;
}

export function createEmailTemplatesRoute<
  TTemplates extends EmailTemplates,
  const TPath extends string,
>(templatesPath: TPath, templates: ReturnType<typeof createTemplateResolver>) {
  return integrationRoute.get<TPath, Array<ResendEmailTemplateInfo<TTemplates>>>(templatesPath, {
    responseFormat: "json",
    async handler() {
      return Response.json(
        templates.entries.map(([id, configuredTemplate]) => ({
          id,
          hasPreviewText: Boolean(configuredTemplate.previewText),
          hasCustomFrom: Boolean(configuredTemplate.from),
          hasCustomReplyTo: Boolean(configuredTemplate.replyTo),
          previewProps: getTemplatePreviewProps(configuredTemplate.component),
        })),
      );
    },
  });
}
