import {
  combineChunks,
  createServerClient,
  DEFAULT_COOKIE_OPTIONS,
  isChunkLike,
  stringFromBase64URL,
  type CookieOptions,
} from "@supabase/ssr";
import type { FarmIntegrationHandlerContext, FarmIntegrationLogger } from "@farm.js/core";
import {
  api as clientApi,
  defineIntegration,
  describeIntegrationOriginRejection,
  forwardIntegrationSetCookies,
  resolveIntegrationAllowedOrigins,
  validateIntegrationRequestOrigin,
} from "@farm.js/core/integrations";
import {
  createPathInferredClientApi,
  createDocumentNavigationMatchers,
  escapeHtml,
  getOrigin,
  createRequestCookie,
  getReturnTo,
  integrationConfig,
  normalizeMatchers,
  parseCookieHeaderList,
  resolveAppPath,
  resolveCallbackSettings,
  toAbsoluteUrl,
  withSearchParams,
} from "@farm.js/integration-utils";
import {
  supabaseAuthFormFields,
  type SupabaseCredentials,
  type SupabaseLogoutInput,
  type SupabaseOAuthInput,
  type SupabaseRedirectResult,
  type SupabaseSessionResult,
  type SupabaseSignUpResult,
} from "./client.js";

type SupabasePageMode = "sign-in" | "sign-up";

interface SupabasePageFeedback {
  tone: "error" | "success";
  message: string;
}

export interface SupabaseIntegrationPages {
  signIn?: string;
  signUp?: string;
}

export type SupabaseIntegrationClient = ReturnType<typeof createServerClient>;
export type SupabaseIntegrationClientOptions = Parameters<typeof createServerClient>[2];

export interface SupabaseIntegrationInstanceContext {
  request: Request;
  url?: string;
  anonKey?: string;
  createClient: typeof createServerClient;
  options: SupabaseIntegrationClientOptions;
}

/**
 * Creates a request-scoped Supabase client using Farm's cookie adapter.
 *
 * A factory is used instead of a shared client because Supabase SSR clients
 * are bound to the cookies of the current request.
 */
export type SupabaseIntegrationInstance = (
  context: SupabaseIntegrationInstanceContext,
) => SupabaseIntegrationClient;

export interface SupabaseIntegrationInput {
  instance?: SupabaseIntegrationInstance;
  url?: string;
  anonKey?: string;
  appBaseUrl?: string;
  callbackUrl?: string;
  loginPath?: string;
  signupPath?: string;
  callbackPath?: string;
  logoutPath?: string;
  sessionPath?: string;
  protectedRoutes?: string | string[];
  providers?: string[];
  defaultProvider?: string;
  pages?: SupabaseIntegrationPages;
  /**
   * Additional origins allowed to submit the sign-in, sign-up, and sign-out
   * routes, using the same pattern syntax as `serverActions.allowedOrigins`
   * (`https://app.example.com`, `example.com`, `*.example.com`). The app's own
   * origin is always trusted; set this only when a different trusted origin
   * posts these forms.
   */
  allowedOrigins?: string[];
  log?: FarmIntegrationLogger;
}

interface ResolvedSupabaseEnv {
  url?: string;
  anonKey?: string;
  appBaseUrl?: string;
}

interface ResolvedSupabasePages {
  signIn?: string;
  signUp?: string;
}

interface SupabaseAPIInput {
  loginPath?: string;
  signupPath?: string;
  logoutPath?: string;
  sessionPath?: string;
}

interface RenderAuthPageInput {
  mode: SupabasePageMode;
  context: FarmIntegrationHandlerContext;
  loginPath: string;
  signupPath: string;
  signInViewPath: string;
  signUpViewPath: string;
  providers: string[];
  defaultProvider?: string;
  feedback?: SupabasePageFeedback;
  /** Cookies the Supabase client wrote while handling this request. */
  setCookies?: string[];
}

function createSupabaseApi(input: SupabaseAPIInput = {}) {
  const loginPath = input.loginPath ?? "/auth/login";
  const signupPath = input.signupPath ?? "/auth/signup";
  const logoutPath = input.logoutPath ?? "/auth/logout";
  const sessionPath = input.sessionPath ?? "/auth/session";

  return createPathInferredClientApi(
    {
      path: loginPath,
      operation: clientApi.post<SupabaseCredentials, SupabaseRedirectResult>(loginPath),
    },
    {
      path: signupPath,
      operation: clientApi.post<SupabaseCredentials, SupabaseSignUpResult>(signupPath),
    },
    {
      path: loginPath,
      leafName: "oauth",
      operation: clientApi.get<SupabaseOAuthInput, SupabaseRedirectResult>(loginPath, {
        responseFormat: "json",
      }),
    },
    {
      path: logoutPath,
      operation: clientApi.post<SupabaseLogoutInput, SupabaseRedirectResult>(logoutPath),
    },
    {
      path: sessionPath,
      operation: clientApi.get<SupabaseSessionResult>(sessionPath, {
        responseFormat: "json",
      }),
    },
  );
}

function resolveEnv(input: SupabaseIntegrationInput): ResolvedSupabaseEnv {
  const url = input.url ?? process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const anonKey =
    input.anonKey ??
    process.env.SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY ??
    "";
  const appBaseUrl = input.appBaseUrl ?? process.env.APP_BASE_URL ?? undefined;

  if (!input.instance && (!url || !anonKey)) {
    throw new Error(
      "Supabase integration requires an instance factory or SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_ANON_KEY (or a Supabase publishable key env).",
    );
  }

  return {
    url,
    anonKey,
    appBaseUrl,
  };
}

function resolvePages(input: SupabaseIntegrationInput): ResolvedSupabasePages {
  return {
    signIn: resolveAppPath(input.pages?.signIn, "Supabase integration pages.signIn"),
    signUp: resolveAppPath(input.pages?.signUp, "Supabase integration pages.signUp"),
  };
}

/**
 * `@supabase/ssr` sets no `Secure` by default, so its session cookies would go
 * out without it on https. `createRequestCookie` derives it from the request
 * and applies the attributes browsers require for SameSite=None and the
 * `__Host-` / `__Secure-` names. Supabase's own defaults still decide HttpOnly
 * (off, so the browser client can read the session) and SameSite.
 */
function serializeCookie(
  name: string,
  value: string,
  request: Request,
  options: CookieOptions = {},
): string {
  return createRequestCookie(name, value, request, {
    maxAge: options.maxAge,
    expires: options.expires,
    domain: options.domain,
    path: options.path,
    secure: options.secure,
    httpOnly: options.httpOnly === true,
    sameSite: resolveSameSite(options.sameSite),
  });
}

function resolveSameSite(sameSite: CookieOptions["sameSite"]): "Lax" | "Strict" | "None" {
  if (sameSite === true) return "Strict";
  switch (typeof sameSite === "string" ? sameSite.toLowerCase() : undefined) {
    case "strict":
      return "Strict";
    case "none":
      return "None";
    default:
      return "Lax";
  }
}

function appendSetCookies(headers: Headers, cookies: string[]) {
  for (const cookie of cookies) {
    headers.append("set-cookie", cookie);
  }
}

function formatProviderLabel(provider: string): string {
  return provider
    .split(/[-_ ]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function redirectToPage(
  pagePath: string,
  context: FarmIntegrationHandlerContext,
  configuredBaseUrl: string | undefined,
  params: Record<string, string | null | undefined>,
  setCookies: string[] = [],
) {
  const targetUrl = withSearchParams(
    toAbsoluteUrl(pagePath, context.request, configuredBaseUrl),
    params,
  );
  const headers = new Headers({ location: targetUrl.toString() });
  appendSetCookies(headers, setCookies);

  return new Response(null, { status: 302, headers });
}

function readPageFeedback(
  context: FarmIntegrationHandlerContext,
): SupabasePageFeedback | undefined {
  const error = context.url.searchParams.get("error");
  if (error) {
    return {
      tone: "error",
      message: normalizeSupabaseMessage(error),
    };
  }

  const message = context.url.searchParams.get("message");
  if (!message) {
    return undefined;
  }

  if (message === "check-email") {
    const email = context.url.searchParams.get("email");
    return {
      tone: "success",
      message: email
        ? `Check ${email} to confirm your account, then sign in.`
        : "Check your email to confirm your account, then sign in.",
    };
  }

  return {
    tone: "success",
    message,
  };
}

function normalizeSupabaseMessage(message: string): string {
  if (/email rate limit exceeded/i.test(message)) {
    return "Email sending is rate-limited for this Supabase project right now. Wait a bit, use an existing account, or disable email confirmation for local development.";
  }

  if (/unsupported provider/i.test(message)) {
    return "This Supabase provider is not enabled on the current project.";
  }

  return message;
}

function isIntegrationClientRequest(request: Request): boolean {
  return request.headers.get("x-farm-integration-client") === "1";
}

function jsonSuccess<TData>(data: TData, headers?: HeadersInit): Response {
  return Response.json(data, {
    status: 200,
    headers,
  });
}

function jsonError(message: string, status = 400, headers?: HeadersInit): Response {
  return Response.json(
    {
      error: normalizeSupabaseMessage(message),
    },
    {
      status,
      headers,
    },
  );
}

function renderAuthPage(input: RenderAuthPageInput): Response {
  const requestUrl = input.context.url;
  const returnTo = getReturnTo(requestUrl.searchParams.get("returnTo"), "/dashboard");
  const title = input.mode === "sign-in" ? "Sign in" : "Sign up";

  if (input.mode === "sign-in" && input.defaultProvider) {
    const redirectUrl = new URL(input.loginPath, requestUrl.origin);
    redirectUrl.searchParams.set("provider", input.defaultProvider);
    redirectUrl.searchParams.set("returnTo", returnTo);
    return Response.redirect(redirectUrl, 302);
  }

  const providerButtons = input.providers
    .map((provider) => {
      const href = new URL(input.loginPath, requestUrl.origin);
      href.searchParams.set("provider", provider);
      href.searchParams.set("returnTo", returnTo);

      return `<a class="provider-link" href="${escapeHtml(href.toString())}">
        <span class="provider-mark">${escapeHtml(provider.charAt(0).toUpperCase())}</span>
        <span>Continue with ${escapeHtml(formatProviderLabel(provider))}</span>
      </a>`;
    })
    .join("");
  const feedbackBlock = input.feedback
    ? `<div class="notice notice-${input.feedback.tone}">${escapeHtml(input.feedback.message)}</div>`
    : "";
  const providerSection =
    providerButtons.length > 0
      ? `<div class="providers">
          <div class="section-divider"><span>Or continue with</span></div>
          <div class="provider-stack">${providerButtons}</div>
        </div>`
      : "";
  const signInUrl = new URL(input.signInViewPath, requestUrl.origin);
  signInUrl.searchParams.set("returnTo", returnTo);
  const signUpUrl = new URL(input.signUpViewPath, requestUrl.origin);
  signUpUrl.searchParams.set("returnTo", returnTo);
  const submitLabel = input.mode === "sign-in" ? "Sign in" : "Create account";
  const returnLabel =
    returnTo === "/dashboard" ? "Continue to /dashboard" : `Continue to ${returnTo}`;

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Supabase ${input.mode === "sign-in" ? "Sign In" : "Sign Up"}</title>
    <style>
      :root {
        color-scheme: light;
        --bg: #f8fafc;
        --ink: #0f172a;
        --muted: #475569;
        --line: #dbe3ef;
        --card: #ffffff;
        --panel: #09111f;
        --panel-ink: #dce8f7;
        --accent: #3ecf8e;
        --accent-deep: #1a8f5b;
        --error-bg: #fef2f2;
        --error-ink: #991b1b;
        --success-bg: #ecfdf5;
        --success-ink: #166534;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background:
          radial-gradient(circle at top left, rgba(62, 207, 142, 0.22), transparent 26%),
          linear-gradient(180deg, #050a14 0%, #09111f 42%, #f8fafc 42%, #f8fafc 100%);
        color: var(--ink);
      }
      main {
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 32px;
      }
      .shell {
        width: min(1080px, 100%);
        display: grid;
        grid-template-columns: minmax(0, 1.15fr) minmax(340px, 430px);
        gap: 28px;
        align-items: stretch;
      }
      .hero {
        min-height: 580px;
        padding: 40px;
        border-radius: 32px;
        background:
          radial-gradient(circle at top right, rgba(62, 207, 142, 0.2), transparent 28%),
          linear-gradient(155deg, #0c1728 0%, #050a14 100%);
        color: var(--panel-ink);
        box-shadow: 0 28px 70px rgba(2, 6, 23, 0.32);
        display: flex;
        flex-direction: column;
        justify-content: flex-end;
      }
      .badge {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        border-radius: 999px;
        background: rgba(148, 163, 184, 0.12);
        color: #dff7ea;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .badge-mark {
        width: 12px;
        height: 12px;
        border-radius: 4px;
        background: linear-gradient(135deg, #3ecf8e 0%, #1a8f5b 100%);
        transform: skew(-12deg);
      }
      .hero h1 {
        margin: 0 0 18px;
        font-size: clamp(44px, 7vw, 72px);
        line-height: 0.98;
        letter-spacing: -0.05em;
        color: #f8fafc;
      }
      .hero p {
        margin: 0;
        max-width: 420px;
        color: rgba(220, 232, 247, 0.82);
        font-size: 15px;
      }
      .card {
        background: var(--card);
        border-radius: 32px;
        padding: 28px;
        box-shadow: 0 26px 60px rgba(15, 23, 42, 0.12);
        display: flex;
        flex-direction: column;
        min-height: 580px;
      }
      .tabs {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
        padding: 6px;
        border-radius: 999px;
        background: #eef4fb;
        margin-bottom: 24px;
      }
      .tab {
        padding: 11px 14px;
        border-radius: 999px;
        text-align: center;
        color: #526072;
        text-decoration: none;
        font-weight: 700;
      }
      .tab-active {
        background: #ffffff;
        color: #0f172a;
        box-shadow: 0 10px 24px rgba(15, 23, 42, 0.08);
      }
      .eyebrow {
        margin: 0 0 8px;
        color: var(--accent-deep);
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.12em;
        text-transform: uppercase;
      }
      .card h2 {
        margin: 0 0 18px;
        font-size: 30px;
        line-height: 1.05;
        letter-spacing: -0.04em;
      }
      .notice {
        margin: 0 0 18px;
        padding: 14px 16px;
        border-radius: 18px;
        font-weight: 600;
        line-height: 1.55;
      }
      .notice-error {
        background: var(--error-bg);
        color: var(--error-ink);
      }
      .notice-success {
        background: var(--success-bg);
        color: var(--success-ink);
      }
      form {
        display: grid;
        gap: 14px;
      }
      label {
        display: grid;
        gap: 7px;
        font-weight: 700;
        color: #0f172a;
      }
      input {
        width: 100%;
        border: 1px solid var(--line);
        border-radius: 16px;
        padding: 14px 16px;
        font: inherit;
        color: #0f172a;
        background: #fbfdff;
        outline: none;
      }
      input:focus {
        border-color: #73e1b0;
        box-shadow: 0 0 0 4px rgba(62, 207, 142, 0.12);
      }
      .submit {
        margin-top: 6px;
        border: 0;
        border-radius: 16px;
        padding: 15px 18px;
        background: linear-gradient(135deg, #3ecf8e 0%, #2ba26e 100%);
        color: #03110a;
        font-weight: 800;
        font-size: 15px;
        cursor: pointer;
      }
      .submit:hover {
        filter: brightness(1.02);
      }
      .section-divider {
        display: grid;
        grid-template-columns: 1fr auto 1fr;
        align-items: center;
        gap: 14px;
        margin: 18px 0 16px;
        color: #94a3b8;
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .section-divider::before,
      .section-divider::after {
        content: "";
        height: 1px;
        background: var(--line);
      }
      .provider-stack {
        display: grid;
        gap: 10px;
      }
      .provider-link {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 14px 16px;
        border-radius: 16px;
        border: 1px solid var(--line);
        color: var(--ink);
        text-decoration: none;
        font-weight: 700;
        background: #ffffff;
      }
      .provider-link:hover {
        background: #f8fafc;
      }
      .provider-mark {
        width: 34px;
        height: 34px;
        border-radius: 12px;
        display: grid;
        place-items: center;
        background: #eef4fb;
        color: #0f172a;
        font-size: 15px;
        font-weight: 800;
      }
      code {
        background: #eff6ff;
        color: #0f172a;
        border-radius: 10px;
        padding: 2px 8px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
      }
      @media (max-width: 920px) {
        main {
          padding: 20px;
        }
        .shell {
          grid-template-columns: 1fr;
        }
        .hero,
        .card {
          min-height: unset;
        }
      }
    </style>
  </head>
  <body>
    <main>
      <section class="shell">
        <section class="hero">
          <div>
            <span class="badge"><span class="badge-mark"></span> Supabase Auth</span>
            <h1>Secure access, server-first.</h1>
            <p>${escapeHtml(returnLabel)}</p>
          </div>
        </section>

        <section class="card">
          <nav class="tabs" aria-label="Auth mode">
            <a class="tab ${input.mode === "sign-in" ? "tab-active" : ""}" href="${escapeHtml(signInUrl.toString())}">Sign in</a>
            <a class="tab ${input.mode === "sign-up" ? "tab-active" : ""}" href="${escapeHtml(signUpUrl.toString())}">Sign up</a>
          </nav>

          <p class="eyebrow">Supabase x Farm</p>
          <h2>${escapeHtml(title)}</h2>
          ${feedbackBlock}

          <form method="post" action="${escapeHtml(
            input.mode === "sign-in" ? input.loginPath : input.signupPath,
          )}">
            <input type="hidden" name="${supabaseAuthFormFields.returnTo}" value="${escapeHtml(returnTo)}" />
            <label>
              <span>Email</span>
              <input name="${supabaseAuthFormFields.email}" type="email" required autocomplete="email" />
            </label>
            <label>
              <span>Password</span>
              <input name="${supabaseAuthFormFields.password}" type="password" required autocomplete="${input.mode === "sign-in" ? "current-password" : "new-password"}" />
            </label>
            <button class="submit" type="submit">${escapeHtml(submitLabel)}</button>
          </form>

          ${providerSection}
        </section>
      </section>
    </main>
  </body>
</html>`;

  return htmlResponse(html, input.setCookies);
}

function renderCheckEmailPage(
  context: FarmIntegrationHandlerContext,
  signInViewPath: string,
  email: string,
  returnTo: string,
  setCookies: string[],
): Response {
  const requestUrl = context.url;
  const signInUrl = new URL(signInViewPath, requestUrl.origin);
  signInUrl.searchParams.set("returnTo", returnTo);

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Check your email</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        background:
          radial-gradient(circle at top left, rgba(62, 207, 142, 0.18), transparent 25%),
          linear-gradient(180deg, #07111d 0%, #0f172a 38%, #f8fafc 38%, #f8fafc 100%);
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        color: #0f172a;
      }
      section {
        width: min(520px, 100%);
        border-radius: 30px;
        background: #ffffff;
        padding: 30px;
        box-shadow: 0 26px 60px rgba(15, 23, 42, 0.16);
      }
      p:first-child {
        margin: 0 0 10px;
        color: #15803d;
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.12em;
        text-transform: uppercase;
      }
      h1 {
        margin: 0 0 12px;
        font-size: 34px;
        line-height: 1.05;
        letter-spacing: -0.04em;
      }
      p {
        margin: 0 0 16px;
        color: #475569;
        line-height: 1.7;
      }
      a {
        color: #0f172a;
        font-weight: 800;
        text-decoration: none;
      }
      code {
        background: #eff6ff;
        color: #0f172a;
        border-radius: 10px;
        padding: 2px 8px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
      }
    </style>
  </head>
  <body>
    <section>
      <p>Supabase Auth</p>
      <h1>Check your email</h1>
      <p>Supabase created the account for <strong>${escapeHtml(email)}</strong>.</p>
      <p>Complete the email confirmation flow for this project, then sign in again to create a server session and reach <code>${escapeHtml(
        returnTo,
      )}</code>.</p>
      <a href="${escapeHtml(signInUrl.toString())}">Back to sign in</a>
    </section>
  </body>
</html>`;

  return htmlResponse(html, setCookies);
}

function htmlResponse(html: string, setCookies: string[] = []): Response {
  const headers = new Headers({ "content-type": "text/html; charset=utf-8" });
  appendSetCookies(headers, setCookies);
  return new Response(html, { status: 200, headers });
}

const SUPABASE_BASE64_PREFIX = "base64-";
const SUPABASE_AUTH_COOKIE = /^sb-.+-auth-token/;

/**
 * Read the request cookies for `@supabase/ssr`, leaving out any cookie group it
 * could not decode.
 *
 * `@supabase/ssr` stores a session as `base64-<base64url>`, split into `.0`,
 * `.1`, ... chunks when large, and decodes it with a strict decoder that throws
 * on an invalid character or UTF-8 sequence. supabase-js rethrows that from
 * getUser() and signOut(), and from the session recovery it starts on its own
 * where nothing awaits it. One tampered or truncated cookie would then fail
 * every auth route, including sign-out, and crash a dev server through an
 * unhandled rejection. Without the group the request reads as signed out.
 *
 * Supabase reads only its own keys from this list, so hiding any undecodable
 * group is safe whatever storage key the client uses. Expiring one changes the
 * browser's cookies, so only Supabase's `sb-<ref>-auth-token` names are expired.
 */
async function readSupabaseRequestCookies(request: Request, setCookies: string[]) {
  const cookies = parseCookieHeaderList(request.headers.get("cookie"));
  const checked = new Set<string>();
  const unreadable: string[] = [];

  for (const { name } of cookies) {
    const key = name.replace(/\.\d+$/, "");
    if (checked.has(key)) continue;
    checked.add(key);

    // Combine the chunks exactly as `@supabase/ssr` does before it decodes them.
    const value = await combineChunks(
      key,
      (chunkName) => cookies.find((cookie) => cookie.name === chunkName)?.value,
    );
    if (!value?.startsWith(SUPABASE_BASE64_PREFIX)) continue;
    try {
      stringFromBase64URL(value.slice(SUPABASE_BASE64_PREFIX.length));
    } catch {
      unreadable.push(key);
    }
  }

  if (unreadable.length === 0) {
    return cookies;
  }

  const dropped = new Set(
    cookies
      .filter((cookie) => unreadable.some((key) => isChunkLike(cookie.name, key)))
      .map((cookie) => cookie.name),
  );
  for (const name of dropped) {
    if (SUPABASE_AUTH_COOKIE.test(name)) {
      setCookies.push(serializeCookie(name, "", request, { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 }));
    }
  }
  return cookies.filter((cookie) => !dropped.has(cookie.name));
}

function createSupabaseHandler(
  context: Pick<FarmIntegrationHandlerContext, "request" | "req">,
  env: ResolvedSupabaseEnv,
  instance?: SupabaseIntegrationInstance,
) {
  const setCookies: string[] = [];
  let requestCookies: ReturnType<typeof readSupabaseRequestCookies> | undefined;

  const options: SupabaseIntegrationClientOptions = {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: false,
    },
    cookies: {
      getAll() {
        // Read once per client so an unreadable cookie is expired only once.
        requestCookies ??= readSupabaseRequestCookies(context.request, setCookies);
        return requestCookies;
      },
      setAll(cookiesToSet) {
        for (const cookie of cookiesToSet) {
          setCookies.push(
            serializeCookie(cookie.name, cookie.value, context.request, cookie.options),
          );
        }
      },
    },
  };

  const supabase = instance
    ? instance({
        request: context.request,
        url: env.url,
        anonKey: env.anonKey,
        createClient: createServerClient,
        options,
      })
    : createServerClient(env.url!, env.anonKey!, options);

  return {
    supabase,
    setCookies,
  };
}

/**
 * Expire this browser's Supabase session after a sign-out Supabase could not
 * complete.
 *
 * signOut() keeps the session when it cannot revoke it: Supabase Auth is
 * unreachable or fails, or the session could not be refreshed first. The
 * visitor still asked to sign out here, so every cookie of the client's
 * session, whether the browser sent it or Supabase just rewrote it, is expired
 * after Supabase's own cookie writes.
 */
function expireSupabaseSession(
  client: SupabaseIntegrationClient,
  request: Request,
  setCookies: string[],
) {
  // supabase-js keeps the key on the auth client: `sb-<ref>-auth-token`, or
  // the `cookieOptions.name` an app-owned factory passed.
  const storageKey = (client.auth as unknown as { storageKey?: unknown }).storageKey;
  if (typeof storageKey !== "string") return;

  const keys = [storageKey, `${storageKey}-code-verifier`, `${storageKey}-user`];
  const names = new Set([
    ...parseCookieHeaderList(request.headers.get("cookie")).map((cookie) => cookie.name),
    ...setCookies.map((cookie) => decodeURIComponent(cookie.slice(0, cookie.indexOf("=")))),
  ]);
  for (const name of names) {
    if (keys.some((key) => isChunkLike(name, key))) {
      setCookies.push(serializeCookie(name, "", request, { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 }));
    }
  }
}

async function readSupabaseJsonObject(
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
    { error: "Supabase auth request body must be a valid JSON object." },
    { status: 400 },
  );
}

async function parseEmailPasswordRequest(request: Request) {
  const contentType = request.headers.get("content-type") || "";
  let payload: Record<string, unknown> = {};

  if (contentType.includes("application/json")) {
    const parsedBody = await readSupabaseJsonObject(request);
    if (parsedBody instanceof Response) return parsedBody;
    payload = parsedBody;
  } else {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return Response.json(
        { error: "Supabase auth request body must be form data or a JSON object." },
        { status: 400 },
      );
    }
    formData.forEach((value, key) => {
      payload[key] = value;
    });
  }

  const email = String(payload[supabaseAuthFormFields.email] || "").trim();
  const password = String(payload[supabaseAuthFormFields.password] || "");
  const returnTo = getReturnTo(
    String(payload[supabaseAuthFormFields.returnTo] || ""),
    "/dashboard",
  );

  if (!email || !password) {
    return {
      ok: false as const,
      message: "Email and password are required.",
      returnTo,
      email,
    };
  }

  return {
    ok: true as const,
    email,
    password,
    returnTo,
  };
}

export function supabase(input: SupabaseIntegrationInput = {}) {
  const env = resolveEnv(input);
  const pages = resolvePages(input);
  const providers = input.providers || [];
  const protectedMatchers = normalizeMatchers(input.protectedRoutes);
  const loginPath = input.loginPath ?? "/auth/login";
  const signupPath = input.signupPath ?? "/auth/signup";
  const logoutPath = input.logoutPath ?? "/auth/logout";
  const sessionPath = input.sessionPath ?? "/auth/session";
  const signInViewPath = pages.signIn ?? loginPath;
  const signUpViewPath = pages.signUp ?? signupPath;
  const callbackSettings = resolveCallbackSettings(
    {
      callbackUrl: input.callbackUrl,
      callbackPath: input.callbackPath,
      defaultPath: "/auth/callback",
      label: "Supabase integration",
    },
    env.appBaseUrl,
  );
  const callbackPath = callbackSettings.callbackPath;
  const allowedOrigins = resolveIntegrationAllowedOrigins(
    input.allowedOrigins,
    "supabase.allowedOrigins",
  );
  const api = createSupabaseApi({
    loginPath,
    signupPath,
    logoutPath,
    sessionPath,
  });

  /**
   * Reject a credential or sign-out request that did not come from this app.
   * Returns the response to send, or null when the request may proceed.
   */
  function rejectForeignOrigin(
    request: Request,
    clientRequest: boolean,
    { requireOriginMetadata }: { requireOriginMetadata: boolean },
  ): Response | null {
    const result = validateIntegrationRequestOrigin(request, {
      allowedOrigins,
      requireOriginMetadata,
    });

    if (result.ok) {
      return null;
    }

    const message = describeIntegrationOriginRejection(result.reason);

    return clientRequest
      ? jsonError(message, 403)
      : new Response(message, {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
  }

  return defineIntegration({
    category: "auth",
    type: "supabase",
    instance: {
      url: env.url,
      protectedRoutes: protectedMatchers,
      providers,
      pages,
    },
    config: integrationConfig<ResolvedSupabaseEnv>({
      label: "Supabase integration",
      env: {
        url: ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"],
        anonKey: [
          "SUPABASE_ANON_KEY",
          "NEXT_PUBLIC_SUPABASE_ANON_KEY",
          "SUPABASE_PUBLISHABLE_KEY",
          "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
          "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY",
        ],
        appBaseUrl: "APP_BASE_URL",
      },
      input: env,
      required: input.instance ? [] : ["url", "anonKey"],
    }),
    api,
    log: input.log,
    documentNavigations: [
      {
        matcher: createDocumentNavigationMatchers(
          loginPath,
          signupPath,
          callbackPath,
          logoutPath,
          pages.signIn,
          pages.signUp,
        ),
      },
    ],
    routes: [
      {
        path: loginPath,
        methods: ["GET", "POST"],
        async handler(_request: Request, context: FarmIntegrationHandlerContext) {
          const request = context.request;
          const requestUrl = context.url;
          const clientRequest = isIntegrationClientRequest(request);
          const provider = requestUrl.searchParams.get("provider") || input.defaultProvider;
          const returnTo = getReturnTo(requestUrl.searchParams.get("returnTo"), "/dashboard");

          if (request.method === "POST") {
            const rejected = rejectForeignOrigin(request, clientRequest, {
              requireOriginMetadata: true,
            });
            if (rejected) {
              return rejected;
            }

            const parsedRequest = await parseEmailPasswordRequest(request);
            if (parsedRequest instanceof Response) return parsedRequest;
            if (!parsedRequest.ok) {
              if (clientRequest) {
                return jsonError(parsedRequest.message, 400);
              }

              if (pages.signIn && pages.signIn !== loginPath) {
                return redirectToPage(pages.signIn, context, env.appBaseUrl, {
                  returnTo: parsedRequest.returnTo,
                  error: parsedRequest.message,
                });
              }

              return renderAuthPage({
                mode: "sign-in",
                context,
                loginPath,
                signupPath,
                signInViewPath,
                signUpViewPath,
                providers,
                defaultProvider: input.defaultProvider,
                feedback: {
                  tone: "error",
                  message: parsedRequest.message,
                },
              });
            }

            const { supabase, setCookies } = createSupabaseHandler(context, env, input.instance);
            const { error } = await supabase.auth.signInWithPassword({
              email: parsedRequest.email,
              password: parsedRequest.password,
            });

            if (error) {
              const message = normalizeSupabaseMessage(error.message);
              if (clientRequest) {
                return jsonError(message, 400);
              }

              if (pages.signIn && pages.signIn !== loginPath) {
                return redirectToPage(pages.signIn, context, env.appBaseUrl, {
                  returnTo: parsedRequest.returnTo,
                  error: message,
                });
              }

              return renderAuthPage({
                mode: "sign-in",
                context,
                loginPath,
                signupPath,
                signInViewPath,
                signUpViewPath,
                providers,
                defaultProvider: input.defaultProvider,
                feedback: {
                  tone: "error",
                  message,
                },
              });
            }

            const headers = new Headers();
            appendSetCookies(headers, setCookies);
            const redirectTo = new URL(
              parsedRequest.returnTo,
              getOrigin(context.request, env.appBaseUrl),
            ).toString();

            if (clientRequest) {
              return jsonSuccess<SupabaseRedirectResult>(
                {
                  redirectTo,
                },
                headers,
              );
            }

            headers.set("location", redirectTo);

            return new Response(null, {
              status: 302,
              headers,
            });
          }

          if (!provider && pages.signIn && pages.signIn !== loginPath) {
            return redirectToPage(pages.signIn, context, env.appBaseUrl, {
              returnTo,
              error: requestUrl.searchParams.get("error"),
              message: requestUrl.searchParams.get("message"),
              email: requestUrl.searchParams.get("email"),
            });
          }

          if (!provider) {
            return renderAuthPage({
              mode: "sign-in",
              context,
              loginPath,
              signupPath,
              signInViewPath,
              signUpViewPath,
              providers,
              defaultProvider: input.defaultProvider,
              feedback: readPageFeedback(context),
            });
          }

          const { supabase, setCookies } = createSupabaseHandler(context, env, input.instance);
          const { data, error } = await supabase.auth.signInWithOAuth({
            provider: provider as any,
            options: {
              redirectTo: callbackSettings.getCallbackUrl(context.request, { returnTo }),
            },
          });

          if (error || !data.url) {
            const message = error?.message || "Failed to start Supabase OAuth sign-in.";
            if (clientRequest) {
              return jsonError(message, 500);
            }

            return new Response(message, {
              status: 500,
            });
          }

          const headers = new Headers();
          appendSetCookies(headers, setCookies);

          if (clientRequest) {
            return jsonSuccess<SupabaseRedirectResult>(
              {
                redirectTo: data.url,
              },
              headers,
            );
          }

          headers.set("location", data.url);

          return new Response(null, {
            status: 302,
            headers,
          });
        },
      },
      {
        path: signupPath,
        methods: ["GET", "POST"],
        async handler(_request: Request, context: FarmIntegrationHandlerContext) {
          const request = context.request;
          const requestUrl = context.url;
          const clientRequest = isIntegrationClientRequest(request);
          const returnTo = getReturnTo(requestUrl.searchParams.get("returnTo"), "/dashboard");

          if (request.method === "GET") {
            if (pages.signUp && pages.signUp !== signupPath) {
              return redirectToPage(pages.signUp, context, env.appBaseUrl, {
                returnTo,
                error: requestUrl.searchParams.get("error"),
                message: requestUrl.searchParams.get("message"),
                email: requestUrl.searchParams.get("email"),
              });
            }

            return renderAuthPage({
              mode: "sign-up",
              context,
              loginPath,
              signupPath,
              signInViewPath,
              signUpViewPath,
              providers,
              feedback: readPageFeedback(context),
            });
          }

          const rejected = rejectForeignOrigin(request, clientRequest, {
            requireOriginMetadata: true,
          });
          if (rejected) {
            return rejected;
          }

          const parsedRequest = await parseEmailPasswordRequest(context.request);
          if (parsedRequest instanceof Response) return parsedRequest;
          if (!parsedRequest.ok) {
            if (clientRequest) {
              return jsonError(parsedRequest.message, 400);
            }

            if (pages.signUp && pages.signUp !== signupPath) {
              return redirectToPage(pages.signUp, context, env.appBaseUrl, {
                returnTo: parsedRequest.returnTo,
                error: parsedRequest.message,
              });
            }

            return renderAuthPage({
              mode: "sign-up",
              context,
              loginPath,
              signupPath,
              signInViewPath,
              signUpViewPath,
              providers,
              feedback: {
                tone: "error",
                message: parsedRequest.message,
              },
            });
          }

          const { supabase, setCookies } = createSupabaseHandler(context, env, input.instance);
          const { data, error } = await supabase.auth.signUp({
            email: parsedRequest.email,
            password: parsedRequest.password,
            options: {
              emailRedirectTo: callbackSettings.getCallbackUrl(context.request, {
                returnTo: parsedRequest.returnTo,
              }),
            },
          });

          // signUp() stores the PKCE code verifier the confirmation link needs,
          // and can refresh an existing session first, so every response from
          // here on carries the cookies the client wrote.
          const headers = new Headers();
          appendSetCookies(headers, setCookies);

          if (error) {
            const message = normalizeSupabaseMessage(error.message);
            if (clientRequest) {
              return jsonError(message, 400, headers);
            }

            if (pages.signUp && pages.signUp !== signupPath) {
              return redirectToPage(
                pages.signUp,
                context,
                env.appBaseUrl,
                {
                  returnTo: parsedRequest.returnTo,
                  error: message,
                },
                setCookies,
              );
            }

            return renderAuthPage({
              mode: "sign-up",
              context,
              loginPath,
              signupPath,
              signInViewPath,
              signUpViewPath,
              providers,
              feedback: {
                tone: "error",
                message,
              },
              setCookies,
            });
          }

          if (data.session) {
            const redirectTo = new URL(
              parsedRequest.returnTo,
              getOrigin(context.request, env.appBaseUrl),
            ).toString();

            if (clientRequest) {
              return jsonSuccess<SupabaseSignUpResult>(
                {
                  redirectTo,
                },
                headers,
              );
            }

            headers.set("location", redirectTo);

            return new Response(null, {
              status: 302,
              headers,
            });
          }

          const signInRedirectTo = toAbsoluteUrl(signInViewPath, context.request, env.appBaseUrl);
          signInRedirectTo.searchParams.set("returnTo", parsedRequest.returnTo);
          signInRedirectTo.searchParams.set("message", "check-email");
          signInRedirectTo.searchParams.set("email", parsedRequest.email);

          if (clientRequest) {
            return jsonSuccess<SupabaseSignUpResult>(
              {
                redirectTo: signInRedirectTo.toString(),
                emailConfirmationRequired: true,
                email: parsedRequest.email,
                message: `Check ${parsedRequest.email} to confirm your account, then sign in.`,
              },
              headers,
            );
          }

          if (pages.signIn && pages.signIn !== loginPath) {
            return redirectToPage(
              pages.signIn,
              context,
              env.appBaseUrl,
              {
                returnTo: parsedRequest.returnTo,
                message: "check-email",
                email: parsedRequest.email,
              },
              setCookies,
            );
          }

          return renderCheckEmailPage(
            context,
            signInViewPath,
            parsedRequest.email,
            parsedRequest.returnTo,
            setCookies,
          );
        },
      },
      {
        path: callbackPath,
        methods: ["GET"],
        async handler(_request: Request, context: FarmIntegrationHandlerContext) {
          const requestUrl = context.url;
          const code = requestUrl.searchParams.get("code");
          const returnTo = getReturnTo(requestUrl.searchParams.get("returnTo"), "/dashboard");

          /**
           * Send a failed sign-in back to the sign-in page with the reason, as
           * the email and password routes do. The built-in route starts
           * `defaultProvider` on every visit, so it could not show the error and
           * a provider that fails at once would loop; answer it here instead.
           */
          function rejectSignIn(message: string, setCookies: string[] = []) {
            const error = normalizeSupabaseMessage(message);
            if (signInViewPath === loginPath && input.defaultProvider) {
              const headers = new Headers({ "content-type": "text/plain; charset=utf-8" });
              appendSetCookies(headers, setCookies);
              return new Response(error, { status: 400, headers });
            }

            return redirectToPage(
              signInViewPath,
              context,
              env.appBaseUrl,
              { returnTo, error },
              setCookies,
            );
          }

          // The provider or Supabase Auth reports a cancelled consent or an
          // expired email link as `?error=` with no code.
          const providerError =
            requestUrl.searchParams.get("error_description") ||
            requestUrl.searchParams.get("error");
          if (providerError) {
            return rejectSignIn(providerError);
          }

          if (!code) {
            return new Response("Missing Supabase authorization code.", { status: 400 });
          }

          const { supabase, setCookies } = createSupabaseHandler(context, env, input.instance);
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) {
            // The exchange can refresh an expired session first; keep those cookies.
            return rejectSignIn(error.message, setCookies);
          }

          const headers = new Headers();
          appendSetCookies(headers, setCookies);
          headers.set(
            "location",
            new URL(returnTo, getOrigin(context.request, env.appBaseUrl)).toString(),
          );

          return new Response(null, {
            status: 302,
            headers,
          });
        },
      },
      {
        path: logoutPath,
        methods: ["GET", "POST"],
        async handler(_request: Request, context: FarmIntegrationHandlerContext) {
          const request = context.request;
          const requestUrl = context.url;
          let returnTo = getReturnTo(requestUrl.searchParams.get("returnTo"), "/");
          const clientRequest = isIntegrationClientRequest(request);

          // A POST carries an Origin in every supported browser, so it is held
          // to the strict check. A GET sign-out is also reachable as a plain
          // link or bookmark, where no origin metadata exists at all; those
          // stay allowed and only an explicitly cross-site GET is rejected.
          const rejected = rejectForeignOrigin(request, clientRequest, {
            requireOriginMetadata: request.method === "POST",
          });
          if (rejected) {
            return rejected;
          }

          if (request.method === "POST") {
            const contentType = context.request.headers.get("content-type") || "";
            if (contentType.includes("application/json")) {
              const parsedBody = await readSupabaseJsonObject(context.request);
              if (parsedBody instanceof Response) return parsedBody;
              const payload = parsedBody as SupabaseLogoutInput;
              returnTo = getReturnTo(payload.returnTo, returnTo);
            }
          }

          const { supabase, setCookies } = createSupabaseHandler(context, env, input.instance);
          const { error } = await supabase.auth.signOut();
          if (error) {
            expireSupabaseSession(supabase, context.request, setCookies);
          }

          const headers = new Headers();
          appendSetCookies(headers, setCookies);
          const redirectTo = new URL(
            returnTo,
            getOrigin(context.request, env.appBaseUrl),
          ).toString();

          if (clientRequest) {
            return jsonSuccess<SupabaseRedirectResult>(
              {
                redirectTo,
              },
              headers,
            );
          }

          headers.set("location", redirectTo);

          return new Response(null, {
            status: 302,
            headers,
          });
        },
      },
      {
        path: sessionPath,
        methods: ["GET"],
        async handler(_request: Request, context: FarmIntegrationHandlerContext) {
          const { supabase, setCookies } = createSupabaseHandler(context, env, input.instance);
          const { data, error } = await supabase.auth.getUser();

          const headers = new Headers({
            "content-type": "application/json",
          });
          appendSetCookies(headers, setCookies);

          if (error || !data.user) {
            return new Response(JSON.stringify({ authenticated: false }), {
              status: 401,
              headers,
            });
          }

          return new Response(
            JSON.stringify({
              authenticated: true,
              user: data.user,
            }),
            {
              status: 200,
              headers,
            },
          );
        },
      },
    ],
    middleware:
      protectedMatchers.length > 0
        ? [
            {
              matcher: protectedMatchers,
              async handler(_request: Request, context: FarmIntegrationHandlerContext) {
                const { supabase, setCookies } = createSupabaseHandler(
                  context,
                  env,
                  input.instance,
                );
                // getSession() reads the cookie without verifying the token,
                // so a forged cookie would pass this gate. getUser() checks
                // the token against Supabase Auth before the route is served.
                const { data, error } = await supabase.auth.getUser();

                if (!error && data?.user) {
                  // getUser() verifies the token with Supabase Auth, and while
                  // doing so can rotate the session server-side (e.g. when the
                  // access token is near expiry), capturing the refreshed
                  // Set-Cookie in setCookies. This branch returns void so the
                  // protected route still renders, which means those cookies
                  // cannot ride on this branch's response — hand them to the
                  // runtime via forwardIntegrationSetCookies so it forwards
                  // them on the downstream response, mirroring the failure
                  // branch's appendSetCookies on its redirect. Without this the
                  // rotated cookie is dropped, the browser keeps the stale
                  // refresh token, and the next protected request logs the user
                  // out via refresh-token reuse detection.
                  if (setCookies.length > 0) {
                    forwardIntegrationSetCookies(context, setCookies);
                  }
                  return;
                }

                const redirect = redirectToPage(signInViewPath, context, env.appBaseUrl, {
                  returnTo: `${context.url.pathname}${context.url.search}`,
                });
                if (setCookies.length === 0) {
                  return redirect;
                }

                // A failed validation can clear or rotate auth cookies; keep
                // those directives on the redirect so the browser drops the
                // stale session instead of replaying it on the next request.
                const headers = new Headers(redirect.headers);
                appendSetCookies(headers, setCookies);
                return new Response(null, { status: redirect.status, headers });
              },
            },
          ]
        : [],
  });
}
