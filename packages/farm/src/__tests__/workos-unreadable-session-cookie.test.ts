// @vitest-environment node

import { describe, expect, it } from "vitest";
import { workos } from "../../../farm-workos/src/index";
import { dispatchIntegrationRequest } from "../integrations";

// Session cookies the real @workos-inc/node SDK cannot unseal. It maps some
// unseal failures to "not authenticated" ("garbage") and rethrows others.
const UNREADABLE_COOKIES = {
  "a seal without enough components": "garbage",
  "a seal with an invalid expiration": "Fe26.2*1*a*b*c*xyz*d*e",
  "a versioned seal that is not base64url": "Fe26.2*1*a*b*c**d*e~2",
};

function runtime() {
  // The SDK is created by the integration; nothing here reaches the network.
  const integration = workos({
    clientId: "client_test",
    apiKey: "sk_test_unreadable_session",
    cookiePassword: "c".repeat(32),
    protectedRoutes: ["/dashboard(.*)"],
  });
  return { integration, config: {}, isDev: false, isProd: true };
}

describe("workos unreadable session cookie", () => {
  for (const [label, value] of Object.entries(UNREADABLE_COOKIES)) {
    describe(label, () => {
      const cookie = `wos-session=${value}`;

      it("redirects a protected route to login", async () => {
        const response = await dispatchIntegrationRequest(
          runtime(),
          new Request("https://app.example.com/dashboard?tab=1", { headers: { cookie } }),
        );

        expect(response?.status).toBe(303);
        expect(response?.headers.get("location")).toBe(
          "https://app.example.com/login?returnTo=%2Fdashboard%3Ftab%3D1",
        );
      });

      it("reports the session as signed out", async () => {
        const response = await dispatchIntegrationRequest(
          runtime(),
          new Request("https://app.example.com/auth/session", { headers: { cookie } }),
        );

        expect(response?.status).toBe(401);
        expect(await response?.json()).toEqual({ authenticated: false });
      });

      it("clears the cookie on sign-out", async () => {
        const response = await dispatchIntegrationRequest(
          runtime(),
          new Request("https://app.example.com/logout", {
            method: "POST",
            headers: {
              cookie,
              origin: "https://app.example.com",
              "sec-fetch-site": "same-origin",
            },
          }),
        );

        expect(response?.status).toBe(303);
        expect(response?.headers.get("location")).toBe("https://app.example.com/");
        const cleared = response?.headers.getSetCookie().find((c) => c.startsWith("wos-session="));
        expect(cleared).toMatch(/^wos-session=;/);
        expect(cleared).toContain("Max-Age=0");
      });
    });
  }
});
