import { access, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveFarmAuthConfig } from "../src/config.js";
import { createFarmAuthIntegration, disposeFarmAuth } from "../src/internal.js";

const ORIGIN = "http://localhost:3000";
const ENV = ["DATABASE_URL", "FARM_AUTH_SECRET", "PGHOST", "PGPORT"] as const;
let saved: Record<string, string | undefined>;
let root: string;

beforeEach(async () => {
  saved = Object.fromEntries(ENV.map((key) => [key, process.env[key]]));
  // Whatever reaches `pg` here connects to a port nothing listens on, never a real database.
  process.env.PGHOST = "127.0.0.1";
  process.env.PGPORT = "1";
  root = await mkdtemp(path.join(os.tmpdir(), "farm-auth-database-url-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeFarmAuth();
  for (const key of ENV) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(root, { recursive: true, force: true });
});

function authRoute(mode: "development" | "production") {
  const integration = createFarmAuthIntegration(resolveFarmAuthConfig(true), { root, mode });
  return (pathname: string, init: RequestInit = {}) =>
    integration.routes[0]!.handler(
      new Request(`${ORIGIN}${pathname}`, {
        ...init,
        headers: { origin: ORIGIN, ...init.headers },
      }),
    );
}

const signUp = {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Ada", email: "ada@farm.test", password: "correct horse" }),
};

describe("Farm Auth and DATABASE_URL", () => {
  // Prisma's SQLite default, and another server database.
  for (const url of ["file:./dev.db", "mysql://app:hunter2@127.0.0.1:1/app"]) {
    it(`keeps the local SQLite database in development when DATABASE_URL is ${url.split(":")[0]}:`, async () => {
      process.env.DATABASE_URL = url;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const call = authRoute("development");

      const response = await call("/api/auth/sign-up/email", signUp);
      expect(response.status).toBe(200);
      await expect(access(path.join(root, ".farm", "auth.sqlite"))).resolves.toBeUndefined();
      const scheme = url.split(":")[0];
      expect(warn).toHaveBeenCalledWith(
        `[Farm.js Auth] DATABASE_URL has a ${scheme}: URL, not Postgres, so auth uses the local SQLite database at .farm/auth.sqlite.`,
      );
      expect(String(warn.mock.calls)).not.toContain("hunter2");
    });
  }

  it("names the unsupported scheme, and not the URL, in production", async () => {
    process.env.DATABASE_URL = "mysql://app:hunter2@127.0.0.1:1/app";
    process.env.FARM_AUTH_SECRET = "a".repeat(64);
    const call = authRoute("production");

    const error = await call("/api/auth/get-session").then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      "Farm.js Auth needs a Postgres DATABASE_URL (postgres:// or postgresql://), but DATABASE_URL has a mysql: URL.",
    );
    expect((error as Error).message).not.toContain("hunter2");
  });

  it("still connects to a postgres:// DATABASE_URL", async () => {
    process.env.DATABASE_URL = "postgres://app:hunter2@127.0.0.1:1/app";
    const call = authRoute("development");

    // The connection is refused, which shows the URL went to Postgres, not to SQLite.
    await expect(call("/api/auth/get-session")).rejects.toMatchObject({ code: "ECONNREFUSED" });
    await expect(access(path.join(root, ".farm", "auth.sqlite"))).rejects.toThrow();
  });

  it("survives a Postgres server that closes an idle connection", async () => {
    process.env.DATABASE_URL = "postgres://app:hunter2@127.0.0.1:1/app";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pools: pg.Pool[] = [];
    const query = pg.Pool.prototype.connect;
    vi.spyOn(pg.Pool.prototype, "connect").mockImplementation(function (
      this: pg.Pool,
      ...args: any[]
    ) {
      pools.push(this);
      return Reflect.apply(query, this, args);
    });
    const call = authRoute("development");
    await expect(call("/api/auth/get-session")).rejects.toMatchObject({ code: "ECONNREFUSED" });

    // The pool reports it in this event, which throws when nothing listens to it.
    pools[0]!.emit(
      "error",
      new Error("terminating connection due to administrator command"),
      null as never,
    );
    expect(warn).toHaveBeenCalledWith(
      "[Farm.js Auth] An idle database connection closed: terminating connection due to administrator command",
    );
  });
});
