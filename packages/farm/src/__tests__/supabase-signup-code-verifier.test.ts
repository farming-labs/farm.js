// @vitest-environment node

import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { supabase } from "../../../farm-supabase/src/index";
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

function session(refreshToken: string, expiresAt = 4_102_444_800) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return {
    access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp: expiresAt })}.c2ln`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    refresh_token: refreshToken,
    user,
  };
}

// A stand-in for Supabase Auth. Sign-up requires email confirmation, and the
// confirmation code only exchanges with the verifier whose S256 challenge was
// sent at sign-up, as Supabase Auth checks it.
let server: Server;
let supabaseUrl: string;
let codeChallenge: string | undefined;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url ?? "/", "http://auth");
    const reply = (status: number, json: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    };

    if (url.pathname === "/auth/v1/signup") {
      if (body.password === "short") {
        return reply(422, { code: 422, error_code: "weak_password", msg: "Password is too short" });
      }
      codeChallenge = body.code_challenge;
      return reply(200, { ...user, confirmation_sent_at: "2026-01-01T00:00:00.000Z" });
    }
    if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "pkce") {
      const verified =
        body.auth_code === "confirm-code" &&
        typeof body.code_verifier === "string" &&
        createHash("sha256").update(body.code_verifier).digest("base64url") === codeChallenge;
      return verified
        ? reply(200, session("refresh-confirmed"))
        : reply(400, { code: 400, error_code: "bad_code_verifier", msg: "code verifier mismatch" });
    }
    if (url.pathname === "/auth/v1/token") {
      return reply(200, session("refresh-rotated"));
    }
    reply(404, { msg: `unexpected ${req.method} ${url.pathname}` });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  supabaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function runtime(pages?: { signIn?: string }) {
  const integration = supabase({ url: supabaseUrl, anonKey: "anon", pages });
  return { integration, config: {}, isDev: false, isProd: true };
}

type AppRuntime = ReturnType<typeof runtime>;

function signUpWithForm(app: AppRuntime, password: string, cookie = "") {
  return dispatchIntegrationRequest(
    app,
    new Request("http://localhost:3000/auth/signup", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/x-www-form-urlencoded",
        cookie,
      },
      body: new URLSearchParams({ email: user.email, password, returnTo: "/dashboard" }),
    }),
  );
}

/** The cookies a browser would send back after these Set-Cookie headers. */
function cookieJar(response: Response | null) {
  return (response?.headers.getSetCookie() ?? [])
    .filter((cookie) => !/;\s*Max-Age=0(;|$)/i.test(cookie))
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

function confirmEmail(app: AppRuntime, cookie: string) {
  return dispatchIntegrationRequest(
    app,
    new Request("http://localhost:3000/auth/callback?code=confirm-code&returnTo=%2Fdashboard", {
      headers: { cookie },
    }),
  );
}

describe("supabase HTML form sign-up with email confirmation", () => {
  it("sends the code verifier with the built-in check-email page", async () => {
    const app = runtime();
    const signUp = await signUpWithForm(app, "a-long-password");

    expect(signUp?.status).toBe(200);
    expect(await signUp?.text()).toContain("Check your email");

    const callback = await confirmEmail(app, cookieJar(signUp));
    expect(callback?.status).toBe(302);
    expect(callback?.headers.get("location")).toBe("http://localhost:3000/dashboard");
  });

  it("sends the code verifier with the redirect to pages.signIn", async () => {
    const app = runtime({ signIn: "/sign-in" });
    const signUp = await signUpWithForm(app, "a-long-password");

    expect(signUp?.status).toBe(302);
    expect(signUp?.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?returnTo=%2Fdashboard&message=check-email&email=ada%40example.com",
    );

    const callback = await confirmEmail(app, cookieJar(signUp));
    expect(callback?.status).toBe(302);
    expect(callback?.headers.get("location")).toBe("http://localhost:3000/dashboard");
  });

  it("keeps a session refreshed before a failed sign-up", async () => {
    const expired = session("refresh-expired", 1_000_000_000);
    const signUp = await signUpWithForm(
      runtime(),
      "short",
      `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(expired)).toString("base64url")}`,
    );

    expect(signUp?.status).toBe(200);
    expect(await signUp?.text()).toContain("Password is too short");
    const stored = /(?:^|; )sb-127-auth-token=base64-([^;]+)/.exec(cookieJar(signUp))?.[1];
    expect(stored && JSON.parse(Buffer.from(stored, "base64url").toString())).toMatchObject({
      refresh_token: "refresh-rotated",
    });
  });
});
