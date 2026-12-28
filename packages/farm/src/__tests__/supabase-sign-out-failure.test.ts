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

function encodedSession(expiresAt: number) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `base64-${encode({
    access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp: expiresAt })}.c2ln`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    refresh_token: "refresh-1",
    user,
  })}`;
}

const VALID = encodedSession(4_102_444_800);
const EXPIRED = encodedSession(1_000_000_000);

/**
 * A stand-in for Supabase Auth: /token rejects the refresh token, as it does
 * once the token is revoked, and /logout answers with `logoutStatus`.
 */
async function startAuth(logoutStatus: number) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://auth");
    if (url.pathname === "/auth/v1/logout") {
      res.writeHead(logoutStatus, { "content-type": "application/json" });
      res.end(logoutStatus === 204 ? undefined : JSON.stringify({ msg: "Auth is down" }));
      return;
    }
    res.writeHead(400, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        code: 400,
        error_code: "refresh_token_not_found",
        msg: "Invalid Refresh Token: Refresh Token Not Found",
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

let healthy: Server;
let failing: Server;
let unreachableUrl: string;
const urlOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

beforeAll(async () => {
  healthy = await startAuth(204);
  failing = await startAuth(503);
  const closed = await startAuth(204);
  unreachableUrl = urlOf(closed);
  await new Promise((resolve) => closed.close(resolve));
});

afterAll(async () => {
  await Promise.all([healthy, failing].map((s) => new Promise((resolve) => s.close(resolve))));
});

function signOut(
  options: SupabaseIntegrationInput,
  cookie: string,
  { client = false, appUrl = "http://localhost:3000" } = {},
) {
  const integration = supabase({ anonKey: "anon", ...options });
  return dispatchIntegrationRequest(
    { integration, config: {}, isDev: false, isProd: true },
    new Request(`${appUrl}/auth/logout`, {
      method: "POST",
      headers: {
        cookie,
        origin: appUrl,
        ...(client ? { "x-farm-integration-client": "1" } : {}),
      },
    }),
  );
}

/** The cookies a browser keeps after applying the response's Set-Cookie headers in order. */
function cookiesAfter(cookie: string, response: Response | null) {
  const jar = new Map(
    cookie.split("; ").map((pair) => [pair.slice(0, pair.indexOf("=")), pair] as const),
  );
  for (const header of response?.headers.getSetCookie() ?? []) {
    const name = header.slice(0, header.indexOf("="));
    if (/;\s*Max-Age=0(;|$)/i.test(header)) jar.delete(name);
    else jar.set(name, header.split(";")[0]);
  }
  return [...jar.keys()];
}

describe("supabase sign-out when Supabase cannot end the session", () => {
  const failures = {
    "the session expired and its refresh token was revoked": () => ({
      url: urlOf(healthy),
      cookie: `sb-127-auth-token=${EXPIRED}; theme=dark`,
    }),
    "Supabase Auth fails": () => ({
      url: urlOf(failing),
      cookie: `sb-127-auth-token=${VALID}; theme=dark`,
    }),
    "Supabase Auth is unreachable": () => ({
      url: unreachableUrl,
      cookie: `sb-127-auth-token=${VALID}; theme=dark`,
    }),
    "a chunked session meets a failing Supabase Auth": () => ({
      url: urlOf(failing),
      cookie: `sb-127-auth-token.0=${VALID.slice(0, 200)}; sb-127-auth-token.1=${VALID.slice(200)}; theme=dark`,
    }),
  };

  for (const [label, scenario] of Object.entries(failures)) {
    it(`redirects and clears the session when ${label}`, async () => {
      const { url, cookie } = scenario();
      const response = await signOut({ url }, cookie);

      expect(response?.status).toBe(302);
      expect(response?.headers.get("location")).toBe("http://localhost:3000/");
      expect(cookiesAfter(cookie, response)).toEqual(["theme"]);
    });
  }

  it("answers a JSON client with the redirect and clears the session", async () => {
    const cookie = `sb-127-auth-token=${VALID}`;
    const response = await signOut({ url: urlOf(failing) }, cookie, { client: true });

    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ redirectTo: "http://localhost:3000/" });
    expect(cookiesAfter(cookie, response)).toEqual([]);
  });

  it("clears a session stored under a custom cookie name", async () => {
    const url = urlOf(failing);
    const cookie = `__Host-sb-auth=${VALID}`;
    const response = await signOut(
      {
        instance: ({ createClient, options }) =>
          createClient(url, "anon", { ...options, cookieOptions: { name: "__Host-sb-auth" } }),
      },
      cookie,
      { appUrl: "https://app.example.com" },
    );

    expect(response?.status).toBe(302);
    expect(cookiesAfter(cookie, response)).toEqual([]);
  });

  it("still signs out normally when Supabase ends the session", async () => {
    const cookie = `sb-127-auth-token=${VALID}; theme=dark`;
    const response = await signOut({ url: urlOf(healthy) }, cookie);

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe("http://localhost:3000/");
    expect(cookiesAfter(cookie, response)).toEqual(["theme"]);
  });
});
