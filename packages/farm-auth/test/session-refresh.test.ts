import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { resolveFarmAuthConfig } from "../src/config.js";
import { createFarmAuthIntegration, disposeFarmAuth } from "../src/internal.js";
import { auth } from "../src/server.js";

const ORIGIN = "http://localhost:3000";
const DAY = 24 * 60 * 60 * 1000;
const root = await mkdtemp(path.join(os.tmpdir(), "farm-auth-refresh-"));

afterAll(async () => {
  await disposeFarmAuth();
  await rm(root, { recursive: true, force: true });
});

describe("Farm Auth server helpers", () => {
  it("leave the session refresh, and its cookie, to the auth route", async () => {
    const integration = createFarmAuthIntegration(resolveFarmAuthConfig(true), {
      root,
      mode: "development",
    });
    const handler = integration.routes[0]!.handler;
    const signUp = await handler(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ name: "Ada", email: "ada@farm.test", password: "correct horse" }),
      }),
    );
    expect(signUp.status).toBe(200);
    const cookie = signUp.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");

    // Signed in a day and a minute ago: past the default one-day updateAge, so the next session
    // read that is allowed to refresh extends the session and sends a fresh 7-day cookie.
    const database = new DatabaseSync(path.join(root, ".farm", "auth.sqlite"));
    const expiresAt = () => {
      const row = database.prepare("select expiresAt from session").get() as {
        expiresAt: string | number;
      };
      return new Date(row.expiresAt).getTime();
    };
    const aged = new Date(Date.now() + 6 * DAY - 60_000);
    const stored = (
      database.prepare("select expiresAt from session").get() as { expiresAt: unknown }
    ).expiresAt;
    database
      .prepare("update session set expiresAt = ?")
      .run(typeof stored === "number" ? aged.getTime() : aged.toISOString());

    try {
      // A Server Component, API route, or server function reading the session.
      const request = new Request(`${ORIGIN}/dashboard`, { headers: { cookie } });
      const session = await auth.session({ request, required: true });
      expect(session.user.email).toBe("ada@farm.test");
      await expect(auth.user({ request })).resolves.toMatchObject({ email: "ada@farm.test" });
      // The helpers have no response for a new cookie, so they leave the session as it was.
      expect(expiresAt()).toBe(aged.getTime());

      // The browser's next get-session (useAuth, getSession) still refreshes both together.
      const refreshed = await handler(
        new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie, origin: ORIGIN } }),
      );
      expect(refreshed.status).toBe(200);
      const sessionCookie = refreshed.headers
        .getSetCookie()
        .find((line) => line.startsWith("better-auth.session_token="));
      expect(sessionCookie).toMatch(/Max-Age=604800/);
      expect(expiresAt()).toBeGreaterThan(Date.now() + 7 * DAY - 60_000);
    } finally {
      database.close();
    }
  });
});
