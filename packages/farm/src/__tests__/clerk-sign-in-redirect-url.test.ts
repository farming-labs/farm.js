// @vitest-environment node

import { createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clerk } from "../../../farm-clerk/src/index";
import { dispatchIntegrationRequest } from "../integrations";

const FRONTEND_API = "clerk.example.com";
const PUBLISHABLE_KEY = `pk_live_${Buffer.from(`${FRONTEND_API}$`).toString("base64")}`;
// The Clerk SDK caches JWKS per secret key across clients; keep this one unique to the file.
const SECRET_KEY = "sk_live_sign_in_redirect_url";
const KID = "ins_redirect_url";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

function runtime() {
  const integration = clerk({
    publishableKey: PUBLISHABLE_KEY,
    secretKey: SECRET_KEY,
    protectedRoutes: ["/dashboard(.*)"],
  });
  return { integration, config: {}, isDev: false, isProd: true };
}

function signedJwt(payload: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "RS256", kid: KID, typ: "JWT" })}.${encode(payload)}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey, "base64url")}`;
}

function redirectUrl(response: Response | null) {
  expect(response?.status).toBe(307);
  const location = new URL(response!.headers.get("location")!);
  expect(`${location.origin}${location.pathname}`).toBe("https://app.example.com/sign-in");
  return location.searchParams.get("redirect_url");
}

afterEach(() => vi.unstubAllGlobals());

describe("clerk sign-in redirect_url", () => {
  it("keeps the query string of a signed-out request", async () => {
    const response = await dispatchIntegrationRequest(
      runtime(),
      new Request("https://app.example.com/dashboard/reports?id=42&tab=billing", {
        headers: { "sec-fetch-dest": "document" },
      }),
    );

    expect(redirectUrl(response)).toBe("/dashboard/reports?id=42&tab=billing");
  });

  it("drops Clerk's handshake parameters when a handshake resolves signed out", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith("/v1/jwks")) {
          const jwk = publicKey.export({ format: "jwk" });
          return Response.json({ keys: [{ ...jwk, kid: KID, alg: "RS256", use: "sig" }] });
        }
        return new Response(`unexpected ${url}`, { status: 500 });
      }),
    );
    const handshake = signedJwt({
      handshake: ["__session=; Path=/; Max-Age=0", "__client_uat=0; Path=/; Max-Age=31536000"],
    });

    const response = await dispatchIntegrationRequest(
      runtime(),
      new Request(
        `https://app.example.com/dashboard/reports?id=42&__clerk_handshake=${handshake}&__clerk_help=1`,
        { headers: { "sec-fetch-dest": "document" } },
      ),
    );

    expect(redirectUrl(response)).toBe("/dashboard/reports?id=42");
    // The handshake's cookies still reach the browser with the redirect.
    expect(response!.headers.getSetCookie()).toContain("__client_uat=0; Path=/; Max-Age=31536000");
  });
});
