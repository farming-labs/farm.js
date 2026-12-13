// @vitest-environment node

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { supabase, type SupabaseIntegrationInput } from "../../../farm-supabase/src/index";
import { dispatchIntegrationRequest } from "../integrations";

const user = {
  id: "11111111-1111-1111-1111-111111111111",
  aud: "authenticated",
  role: "authenticated",
  email: "ada@example.com",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-01-01T00:00:00.000Z",
};

function encodedSession(refreshToken: string, expiresAt: number) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `base64-${encode({
    access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp: expiresAt })}.c2ln`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    refresh_token: refreshToken,
    user,
  })}`;
}

// A stand-in for Supabase Auth: the authorization code has expired, and a
// refresh token is rotated as usual.
let server: Server;
let supabaseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://auth");
    res.writeHead(url.searchParams.get("grant_type") === "pkce" ? 400 : 200, {
      "content-type": "application/json",
    });
    res.end(
      url.searchParams.get("grant_type") === "pkce"
        ? JSON.stringify({
            code: 400,
            error_code: "flow_state_expired",
            msg: "invalid flow state, flow state has expired",
          })
        : JSON.stringify({
            access_token: "rotated-access",
            token_type: "bearer",
            expires_in: 3600,
            expires_at: 4_102_444_800,
            refresh_token: "refresh-rotated",
            user,
          }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  supabaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const verifierCookie = `sb-127-auth-token-code-verifier=base64-${Buffer.from(
  JSON.stringify("v".repeat(56)),
).toString("base64url")}`;

function runtime(options: Partial<SupabaseIntegrationInput> = {}) {
  const integration = supabase({ url: supabaseUrl, anonKey: "anon", ...options });
  return { integration, config: {}, isDev: false, isProd: true };
}

function callback(app: ReturnType<typeof runtime>, query: string, cookie = verifierCookie) {
  return dispatchIntegrationRequest(
    app,
    new Request(`http://localhost:3000/auth/callback?${query}&returnTo=%2Fsettings`, {
      headers: { cookie },
    }),
  );
}

const CANCELLED = "error=access_denied&error_code=provider_denied&error_description=User+cancelled";

describe("supabase OAuth callback errors", () => {
  it("sends a cancelled consent back to pages.signIn with the reason", async () => {
    const response = await callback(runtime({ pages: { signIn: "/sign-in" } }), CANCELLED);

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?returnTo=%2Fsettings&error=User+cancelled",
    );
  });

  it("shows a cancelled consent on the built-in sign-in page", async () => {
    const app = runtime();
    const response = await callback(app, CANCELLED);

    expect(response?.status).toBe(302);
    const location = response?.headers.get("location") ?? "";
    expect(location).toBe(
      "http://localhost:3000/auth/login?returnTo=%2Fsettings&error=User+cancelled",
    );

    const page = await dispatchIntegrationRequest(app, new Request(location));
    expect(page?.status).toBe(200);
    expect(await page?.text()).toContain("User cancelled");
  });

  it("uses the error code when the provider sends no description", async () => {
    const response = await callback(
      runtime({ pages: { signIn: "/sign-in" } }),
      "error=access_denied",
    );

    expect(response?.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?returnTo=%2Fsettings&error=access_denied",
    );
  });

  it("sends an expired code back to sign-in and keeps a refreshed session", async () => {
    const cookie = `${verifierCookie}; sb-127-auth-token=${encodedSession("refresh-1", 1_000_000_000)}`;
    const response = await callback(
      runtime({ pages: { signIn: "/sign-in" } }),
      "code=expired-code",
      cookie,
    );

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?returnTo=%2Fsettings&error=invalid+flow+state%2C+flow+state+has+expired",
    );
    const session = response?.headers
      .getSetCookie()
      .find((header) => header.startsWith("sb-127-auth-token=base64-"));
    const stored = session?.slice("sb-127-auth-token=base64-".length).split(";")[0] ?? "";
    expect(JSON.parse(Buffer.from(stored, "base64url").toString() || "{}")).toMatchObject({
      refresh_token: "refresh-rotated",
    });
  });

  it("answers the error itself when the built-in sign-in would restart defaultProvider", async () => {
    const response = await callback(runtime({ defaultProvider: "github" }), CANCELLED);

    expect(response?.status).toBe(400);
    expect(await response?.text()).toBe("User cancelled");
  });

  it("still rejects a callback with neither a code nor an error", async () => {
    const response = await callback(runtime(), "state=x");

    expect(response?.status).toBe(400);
    expect(await response?.text()).toBe("Missing Supabase authorization code.");
  });
});
