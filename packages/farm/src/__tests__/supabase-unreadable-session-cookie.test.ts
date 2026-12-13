// @vitest-environment node

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { supabase } from "../../../farm-supabase/src/index";
import { dispatchIntegrationRequest } from "../integrations";

const user = {
  id: "11111111-1111-1111-1111-111111111111",
  aud: "authenticated",
  role: "authenticated",
  email: "user@example.com",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-01-01T00:00:00.000Z",
};

// A stand-in for Supabase Auth: it answers /user for the valid session below.
let server: Server;
let supabaseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const authorized = req.headers.authorization === `Bearer ${accessToken()}`;
    if (req.url === "/auth/v1/user" && authorized) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(user));
      return;
    }
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: 401, error_code: "bad_jwt", msg: "invalid JWT" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  supabaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const unhandled: unknown[] = [];
const recordUnhandled = (reason: unknown) => unhandled.push(reason);

beforeAll(() => {
  process.on("unhandledRejection", recordUnhandled);
});

afterAll(() => {
  process.off("unhandledRejection", recordUnhandled);
});

afterEach(async () => {
  // supabase-js starts session recovery on its own; a decode failure there
  // surfaces only as an unhandled rejection once the current turn settles.
  await new Promise((resolve) => setImmediate(resolve));
  expect(unhandled.splice(0)).toEqual([]);
});

function accessToken() {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const exp = 4_102_444_800; // 2100-01-01
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp, role: "authenticated" })}.c2ln`;
}

function sessionCookie() {
  const session = {
    access_token: accessToken(),
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 4_102_444_800,
    refresh_token: "refresh-1",
    user,
  };
  return `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

function runtime() {
  const integration = supabase({
    url: supabaseUrl,
    anonKey: "anon",
    protectedRoutes: ["/dashboard(.*)"],
  });
  return { integration, config: {}, isDev: false, isProd: true };
}

// Session cookies the strict `@supabase/ssr` base64url decoder rejects.
const UNREADABLE_COOKIES = {
  "a percent-encoded byte": {
    cookie: "sb-127-auth-token=base64-%FF%FF",
    cleared: ["sb-127-auth-token"],
  },
  "bytes that are not UTF-8": {
    cookie: "sb-127-auth-token=base64-not*valid*base64",
    cleared: ["sb-127-auth-token"],
  },
  "a chunked session with a damaged chunk": {
    cookie: "sb-127-auth-token.0=base64-eyJhY2Nlc3N; sb-127-auth-token.1=*",
    cleared: ["sb-127-auth-token.0", "sb-127-auth-token.1"],
  },
};

function clearedCookieNames(response: Response | null) {
  return (response?.headers.getSetCookie() ?? [])
    .filter((cookie) => /;\s*Max-Age=0(;|$)/i.test(cookie))
    .map((cookie) => cookie.slice(0, cookie.indexOf("=")));
}

describe("supabase unreadable session cookie", () => {
  for (const [label, { cookie, cleared }] of Object.entries(UNREADABLE_COOKIES)) {
    describe(label, () => {
      it("reports the session as signed out and expires the cookie", async () => {
        const response = await dispatchIntegrationRequest(
          runtime(),
          new Request("http://localhost:3000/auth/session", { headers: { cookie } }),
        );

        expect(response?.status).toBe(401);
        expect(await response?.json()).toEqual({ authenticated: false });
        expect(clearedCookieNames(response)).toEqual(cleared);
      });

      it("redirects a protected route to sign-in", async () => {
        const response = await dispatchIntegrationRequest(
          runtime(),
          new Request("http://localhost:3000/dashboard?tab=1", { headers: { cookie } }),
        );

        expect(response?.status).toBe(302);
        expect(response?.headers.get("location")).toBe(
          "http://localhost:3000/auth/login?returnTo=%2Fdashboard%3Ftab%3D1",
        );
        expect(clearedCookieNames(response)).toEqual(cleared);
      });

      it("signs out and clears the cookie", async () => {
        const response = await dispatchIntegrationRequest(
          runtime(),
          new Request("http://localhost:3000/auth/logout", {
            method: "POST",
            headers: { cookie, origin: "http://localhost:3000" },
          }),
        );

        expect(response?.status).toBe(302);
        expect(response?.headers.get("location")).toBe("http://localhost:3000/");
        expect(clearedCookieNames(response)).toEqual(cleared);
      });
    });
  }

  it("reads a custom-named unreadable session cookie as signed out", async () => {
    const integration = supabase({
      instance: ({ createClient, options }) =>
        createClient(supabaseUrl, "anon", {
          ...options,
          cookieOptions: { name: "__Host-sb-auth" },
        }),
    });
    const response = await dispatchIntegrationRequest(
      { integration, config: {}, isDev: false, isProd: true },
      new Request("https://app.example.com/auth/session", {
        headers: { cookie: "__Host-sb-auth=base64-%FF" },
      }),
    );

    expect(response?.status).toBe(401);
    expect(await response?.json()).toEqual({ authenticated: false });
  });

  it("still reads a valid session next to an unrelated malformed cookie", async () => {
    const response = await dispatchIntegrationRequest(
      runtime(),
      new Request("http://localhost:3000/auth/session", {
        headers: { cookie: `${sessionCookie()}; other=base64-%FF` },
      }),
    );

    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ authenticated: true, user });
    expect(response?.headers.getSetCookie()).toEqual([]);
  });
});
