// @vitest-environment node

import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, type TestContext } from "vitest";
import { betterAuth } from "../../../farm-integrations/src/better-auth";
import { createFarmMobileSessionPlugin, type FarmMobileSessionStore } from "../mobile/session";
import { PluginManager } from "../plugin";

/**
 * Mobile session tokens read who is signed in through the auth integration's `session(request)`,
 * here the real @farm.js/better-auth and @farm.js/auth readers over the real Better Auth. Each
 * refresh must check that the session behind the device still exists, and a check must not use
 * up the session refresh the auth route makes (its cookie would be dropped).
 */

const ORIGIN = "http://localhost:3000";
const APP = "com.example.notes";
const DAY = 24 * 60 * 60 * 1000;
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const authPackage = path.resolve(packageRoot, "..", "farm-auth");
// Better Auth as @farm.js/auth installs it.
const fromAuthPackage = createRequire(path.join(authPackage, "package.json"));

const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * Better Auth's node:sqlite dialect calls StatementSync#columns(), which Node added in 22.16.0
 * and 23.11.0, so neither Better Auth nor `auth: true` can sign up on Node 22.13 to 22.15.
 */
function requireSqliteColumns(ctx: TestContext): void {
  if (typeof sqlite.StatementSync.prototype.columns !== "function") ctx.skip();
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10 }));
  return dir;
}

interface AuthIntegration {
  routes: Array<{ handler(request: Request, ...rest: never[]): Promise<Response> | Response }>;
  session(request: Request): Promise<unknown>;
}

async function createBetterAuthApp(session: Record<string, unknown> = {}) {
  const dir = await tempDir("farm-mobile-better-auth-");
  const database = new sqlite.DatabaseSync(path.join(dir, "auth.sqlite"));
  cleanups.push(() => database.close());
  const options = {
    database,
    secret: randomBytes(32).toString("hex"),
    baseURL: ORIGIN,
    emailAndPassword: { enabled: true },
    session,
  };
  const { getMigrations } = await import(
    pathToFileURL(fromAuthPackage.resolve("better-auth/db/migration")).href
  );
  await (await getMigrations(options)).runMigrations();
  const { betterAuth: createBetterAuth } = await import(
    pathToFileURL(fromAuthPackage.resolve("better-auth")).href
  );
  const instance = createBetterAuth(options);
  return { integration: betterAuth({ instance }) as AuthIntegration, database, instance };
}

async function createFarmAuthApp() {
  const root = await tempDir("farm-mobile-farm-auth-");
  const internal = (await import(
    pathToFileURL(path.join(authPackage, "dist", "internal.js")).href
  )) as {
    createFarmAuthIntegration(config: unknown, options: unknown): AuthIntegration;
    disposeFarmAuth(): Promise<void>;
  };
  const { resolveFarmAuthConfig } = (await import(
    pathToFileURL(path.join(authPackage, "dist", "config.js")).href
  )) as { resolveFarmAuthConfig(input: unknown): unknown };
  const integration = internal.createFarmAuthIntegration(resolveFarmAuthConfig(true), {
    root,
    mode: "development",
  });
  cleanups.push(() => internal.disposeFarmAuth());
  // The runtime creates its SQLite file on first use.
  const signUp = await signUpAda(integration);
  const database = new sqlite.DatabaseSync(path.join(root, ".farm", "auth.sqlite"));
  cleanups.push(() => database.close());
  return { integration, database, cookie: signUp };
}

async function signUpAda(integration: AuthIntegration): Promise<string> {
  const response = await integration.routes[0]!.handler(
    new Request(`${ORIGIN}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ name: "Ada", email: "ada@example.com", password: "correct horse" }),
    }),
  );
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
}

/** The mobile session endpoints in front of `integration`; every other request goes to its route. */
function mobileSessions(integration: AuthIntegration) {
  const items = new Map<string, string>();
  const storage: FarmMobileSessionStore = {
    async getItem(key) {
      const value = items.get(key);
      return value === undefined ? null : JSON.parse(value);
    },
    async setItem(key, value) {
      items.set(key, JSON.stringify(value));
    },
    async removeItem(key) {
      items.delete(key);
    },
  };
  const manager = new PluginManager({ config: {}, isDev: false, isProd: true });
  manager.addPlugin(
    createFarmMobileSessionPlugin({
      integrations: () => ({ auth: integration }),
      storage: () => storage,
    }),
  );
  // As the shell's native code sends them: POST, the app id, no Origin or Sec-Fetch-*.
  const call = (pathname: string, headers: Record<string, string>) =>
    manager.runRuntimeRequest(
      new Request(`${ORIGIN}${pathname}`, {
        method: "POST",
        headers: { "x-farm-mobile": APP, ...headers },
      }),
      async (request) => integration.routes[0]!.handler(request),
    );

  return {
    async issue(cookie: string): Promise<string> {
      const challenge = await call("/__farm/mobile/session/challenge", { cookie });
      expect(challenge.status).toBe(200);
      const { nonce } = (await challenge.json()) as { nonce: string };
      const issued = await call("/__farm/mobile/session", {
        cookie,
        "x-farm-mobile-nonce": nonce,
      });
      expect(issued.status).toBe(200);
      return ((await issued.json()) as { refreshToken: string }).refreshToken;
    },
    refresh(refreshToken: string) {
      return call("/__farm/mobile/session/refresh", { authorization: `Bearer ${refreshToken}` });
    },
  };
}

function sessionExpiresAt(database: DatabaseSync): number {
  const row = database.prepare("select expiresAt from session").get() as {
    expiresAt: string | number;
  };
  return new Date(row.expiresAt).getTime();
}

/** As if signed in a day and a minute ago: past the default updateAge, so due for a refresh. */
function ageSession(database: DatabaseSync): number {
  const row = database.prepare("select expiresAt from session").get() as { expiresAt: unknown };
  const aged = new Date(Date.now() + 6 * DAY - 60_000);
  database
    .prepare("update session set expiresAt = ?")
    .run(typeof row.expiresAt === "number" ? aged.getTime() : aged.toISOString());
  return aged.getTime();
}

async function expectRouteRefreshes(
  integration: AuthIntegration,
  database: DatabaseSync,
  cookie: string,
): Promise<void> {
  const response = await integration.routes[0]!.handler(
    new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie, origin: ORIGIN } }),
  );
  expect(response.status).toBe(200);
  expect(
    response.headers.getSetCookie().find((line) => line.startsWith("better-auth.session_token=")),
  ).toMatch(/Max-Age=604800/);
  expect(sessionExpiresAt(database)).toBeGreaterThan(Date.now() + 7 * DAY - 60_000);
}

describe("mobile session tokens over Better Auth", () => {
  it("end when the session is revoked, though Better Auth's cookie cache still holds it", async (ctx) => {
    requireSqliteColumns(ctx);
    const { integration, instance } = await createBetterAuthApp({
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    });
    const cookie = await signUpAda(integration);
    expect(cookie).toContain("better-auth.session_data=");
    const mobile = mobileSessions(integration);
    const refreshToken = await mobile.issue(cookie);

    // Signed out everywhere, as a password change or an admin would do it.
    await instance.api.revokeSessions({ headers: new Headers({ cookie }) });

    const refreshed = await mobile.refresh(refreshToken);
    expect(refreshed.status).toBe(401);
    expect(await refreshed.json()).toMatchObject({ error: "signed_out" });
  });

  it("leave the session refresh, and its cookie, to the auth route", async (ctx) => {
    requireSqliteColumns(ctx);
    const { integration, database } = await createBetterAuthApp();
    const cookie = await signUpAda(integration);
    const mobile = mobileSessions(integration);
    const refreshToken = await mobile.issue(cookie);
    const aged = ageSession(database);

    const refreshed = await mobile.refresh(refreshToken);
    expect(refreshed.status).toBe(200);
    expect(sessionExpiresAt(database)).toBe(aged);
    await expectRouteRefreshes(integration, database, cookie);
  });
});

describe("mobile session tokens over @farm.js/auth", () => {
  it("leave the session refresh, and its cookie, to the auth route", async (ctx) => {
    requireSqliteColumns(ctx);
    const { integration, database, cookie } = await createFarmAuthApp();
    const mobile = mobileSessions(integration);
    const refreshToken = await mobile.issue(cookie);
    const aged = ageSession(database);

    const refreshed = await mobile.refresh(refreshToken);
    expect(refreshed.status).toBe(200);
    expect(sessionExpiresAt(database)).toBe(aged);
    await expectRouteRefreshes(integration, database, cookie);
  });
});
