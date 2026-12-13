// @vitest-environment node

import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clerk } from "../../../farm-clerk/src/index";
import { dispatchIntegrationRequest } from "../integrations";

const FRONTEND_API = "clerk.example.com";
const PUBLISHABLE_KEY = `pk_live_${Buffer.from(`${FRONTEND_API}$`).toString("base64")}`;
// The Clerk SDK caches JWKS per secret key across clients; keep this one unique to the file.
const SECRET_KEY = "sk_live_session_refresh_cookies";
const KID = "ins_session_refresh";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

function runtime() {
  const integration = clerk({
    publishableKey: PUBLISHABLE_KEY,
    secretKey: SECRET_KEY,
    protectedRoutes: ["/dashboard(.*)"],
  });
  return { integration, config: {}, isDev: false, isProd: true };
}

function sessionToken(iat: number, exp: number) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "RS256", kid: KID, typ: "JWT" })}.${encode({
    sub: "user_1",
    sid: "sess_1",
    iss: `https://${FRONTEND_API}`,
    azp: "https://app.example.com",
    iat,
    nbf: iat,
    exp,
  })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey, "base64url")}`;
}

/** Clerk suffixes the refresh cookie with a hash of the publishable key. */
function refreshCookieName() {
  const suffix = createHash("sha1")
    .update(PUBLISHABLE_KEY)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .slice(0, 8);
  return `__refresh_${suffix}`;
}

/** Stub Clerk's Backend API: JWKS plus the session refresh endpoint. */
function stubBackendApi(refreshedCookies: string[]) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(new URL(url).pathname);
      if (url.endsWith("/v1/jwks")) {
        const jwk = publicKey.export({ format: "jwk" });
        return Response.json({ keys: [{ ...jwk, kid: KID, alg: "RS256", use: "sig" }] });
      }
      if (url.endsWith("/v1/sessions/sess_1/refresh")) {
        return Response.json({ object: "cookies", cookies: refreshedCookies });
      }
      return new Response(`unexpected ${url}`, { status: 500 });
    }),
  );
  return calls;
}

async function visitDashboard(cookie: string) {
  const forwarded: string[] = [];
  const response = await dispatchIntegrationRequest(
    runtime(),
    new Request("https://app.example.com/dashboard", {
      headers: { cookie, "sec-fetch-dest": "document" },
    }),
    { onForwardedCookies: (cookies) => forwarded.push(...cookies) },
  );
  return { response, forwarded };
}

afterEach(() => vi.unstubAllGlobals());

describe("clerk session refresh cookies", () => {
  it("forwards the cookies Clerk returns when it refreshes an expired session", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fresh = sessionToken(now, now + 60);
    const refreshed = [
      `__session=${fresh}; Path=/; SameSite=Lax; Secure`,
      `__client_uat=${now}; Path=/; SameSite=Lax; Secure`,
    ];
    const calls = stubBackendApi(refreshed);

    const { response, forwarded } = await visitDashboard(
      [
        `__session=${sessionToken(now - 120, now - 60)}`,
        `__client_uat=${now - 120}`,
        `${refreshCookieName()}=refresh_token_value`,
      ].join("; "),
    );

    expect(calls).toContain("/v1/sessions/sess_1/refresh");
    // Signed in: the request continues to the page, carrying the refreshed cookies.
    expect(response).toBeNull();
    expect(forwarded).toEqual(refreshed);
  });

  it("forwards nothing for a session that is still valid", async () => {
    const now = Math.floor(Date.now() / 1000);
    const calls = stubBackendApi([]);

    const { response, forwarded } = await visitDashboard(
      [`__session=${sessionToken(now - 10, now + 60)}`, `__client_uat=${now - 10}`].join("; "),
    );

    expect(calls).not.toContain("/v1/sessions/sess_1/refresh");
    expect(response).toBeNull();
    expect(forwarded).toEqual([]);
  });
});
