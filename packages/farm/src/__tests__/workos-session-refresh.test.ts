// @vitest-environment node

import { createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workos } from "../../../farm-workos/src/index";
import { dispatchIntegrationRequest } from "../integrations";

const CLIENT_ID = "client_test";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };

function base64url(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** An access token with AuthKit's default 5-minute lifetime. */
function createAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url({ alg: "RS256", kid: "k1", typ: "JWT" });
  const payload = base64url({ sub: "user_1", sid: "session_1", iat: now, exp: now + 300 });
  const signature = createSign("RSA-SHA256")
    .update(`${header}.${payload}`)
    .sign(privateKey, "base64url");
  return `${header}.${payload}.${signature}`;
}

const user = {
  object: "user",
  id: "user_1",
  email: "ada@example.com",
  email_verified: true,
  first_name: "Ada",
  last_name: "Lovelace",
  profile_picture_url: null,
  last_sign_in_at: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  external_id: null,
  metadata: {},
};

const grants: string[] = [];
let refreshGrant: "valid" | "revoked" = "valid";

function stubWorkOSApi() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith(`/sso/jwks/${CLIENT_ID}`)) return Response.json({ keys: [jwk] });
      if (url.endsWith("/user_management/authenticate")) {
        const { grant_type: grant } = JSON.parse(String(init?.body ?? "{}"));
        grants.push(grant);
        if (grant === "refresh_token" && refreshGrant === "revoked") {
          return Response.json(
            { error: "invalid_grant", error_description: "Session has already ended." },
            { status: 400 },
          );
        }
        return Response.json({
          user,
          access_token: createAccessToken(),
          refresh_token: `refresh_${grants.length}`,
          authentication_method: "Password",
        });
      }
      return new Response(`Unexpected request to ${url}`, { status: 500 });
    }),
  );
}

function createRuntime() {
  const integration = workos({
    clientId: CLIENT_ID,
    apiKey: "sk_test_123",
    cookiePassword: "c".repeat(32),
    protectedRoutes: ["/dashboard(.*)"],
  });
  return { integration, config: {}, isDev: false, isProd: true };
}

function readSessionCookie(response: Response) {
  return response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("wos-session="))
    ?.split(";")[0];
}

async function signIn(runtime: ReturnType<typeof createRuntime>) {
  const login = await dispatchIntegrationRequest(
    runtime,
    new Request("https://app.example.com/login"),
  );
  const state = new URL(login!.headers.get("location")!).searchParams.get("state")!;
  const callback = await dispatchIntegrationRequest(
    runtime,
    new Request(`https://app.example.com/callback?code=abc&state=${state}`, {
      headers: { cookie: login!.headers.getSetCookie()[0]!.split(";")[0]! },
    }),
  );
  return readSessionCookie(callback!)!;
}

beforeEach(() => {
  grants.length = 0;
  refreshGrant = "valid";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-12T10:00:00Z"));
  stubWorkOSApi();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("WorkOS sessions after the access token expires", () => {
  it("refreshes the access token and sends the new session cookie", async () => {
    const runtime = createRuntime();
    const cookie = await signIn(runtime);
    vi.setSystemTime(new Date("2026-12-12T10:06:00Z"));

    const session = await dispatchIntegrationRequest(
      runtime,
      new Request("https://app.example.com/auth/session", { headers: { cookie } }),
    );
    expect(session!.status).toBe(200);
    expect(await session!.json()).toMatchObject({ authenticated: true, sessionId: "session_1" });
    const refreshed = readSessionCookie(session!);
    expect(refreshed).toBeDefined();
    expect(refreshed).not.toBe(cookie);
    expect(grants).toEqual(["authorization_code", "refresh_token"]);

    // The refreshed cookie authenticates without another refresh.
    const again = await dispatchIntegrationRequest(
      runtime,
      new Request("https://app.example.com/auth/session", { headers: { cookie: refreshed! } }),
    );
    expect(again!.status).toBe(200);
    expect(readSessionCookie(again!)).toBeUndefined();
    expect(grants).toHaveLength(2);
  });

  it("lets a protected page render and hands the new cookie to the response", async () => {
    const runtime = createRuntime();
    const cookie = await signIn(runtime);
    vi.setSystemTime(new Date("2026-12-12T10:06:00Z"));

    const forwarded: string[] = [];
    const page = await dispatchIntegrationRequest(
      runtime,
      new Request("https://app.example.com/dashboard", { headers: { cookie } }),
      { onForwardedCookies: (cookies) => forwarded.push(...cookies) },
    );
    expect(page).toBeNull();
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatch(/^wos-session=[^;]+;.*HttpOnly/);
  });

  it("signs out of WorkOS too", async () => {
    const runtime = createRuntime();
    const cookie = await signIn(runtime);
    vi.setSystemTime(new Date("2026-12-12T10:06:00Z"));

    const logout = await dispatchIntegrationRequest(
      runtime,
      new Request("https://app.example.com/logout", {
        method: "POST",
        headers: { cookie, origin: "https://app.example.com", "sec-fetch-site": "same-origin" },
      }),
    );
    expect(logout!.status).toBe(303);
    expect(logout!.headers.get("location")).toContain(
      "/user_management/sessions/logout?session_id=session_1",
    );
  });

  it("treats a session WorkOS has ended as signed out", async () => {
    const runtime = createRuntime();
    const cookie = await signIn(runtime);
    vi.setSystemTime(new Date("2026-12-12T10:06:00Z"));
    refreshGrant = "revoked";

    const session = await dispatchIntegrationRequest(
      runtime,
      new Request("https://app.example.com/auth/session", { headers: { cookie } }),
    );
    expect(session!.status).toBe(401);

    const page = await dispatchIntegrationRequest(
      runtime,
      new Request("https://app.example.com/dashboard", { headers: { cookie } }),
    );
    expect(page!.status).toBe(303);
    expect(page!.headers.get("location")).toBe(
      "https://app.example.com/login?returnTo=%2Fdashboard",
    );
  });
});
