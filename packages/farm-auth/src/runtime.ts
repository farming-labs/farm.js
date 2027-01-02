import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import path from "node:path";
import type { ResolvedFarmAuthConfig } from "./types.js";

const FARM_AUTH_STATE_KEY = Symbol.for("@farm.js/auth/runtime");
const CURRENT_REQUEST_RESOLVER_KEY = Symbol.for("farm.currentRequestResolver");
const loadNodeModule = createRequire(import.meta.url);

/**
 * Where Better Auth reads the caller's address from. Farm Auth sets it from the
 * address Farm resolved for the request (the server's peer address, or the
 * forwarded one under `server.trustProxy`) and drops any copy the client sent.
 */
const CLIENT_ADDRESS_HEADER = "x-farm-auth-client-address";

interface FarmAuthRuntimeOptions {
  root: string;
  mode: "development" | "production";
}

interface BetterAuthRuntime {
  handler(request: Request): Promise<Response>;
  api: {
    getSession(input: {
      headers: Headers;
      query?: { disableCookieCache?: boolean; disableRefresh?: boolean };
    }): Promise<unknown>;
  };
}

interface RuntimeState {
  config?: ResolvedFarmAuthConfig;
  options?: FarmAuthRuntimeOptions;
  runtime?: Promise<BetterAuthRuntime>;
  /** Kept so the connection opened for the runtime can be closed again. */
  database?: unknown;
}

type GlobalAuthState = typeof globalThis & {
  [FARM_AUTH_STATE_KEY]?: RuntimeState;
  [CURRENT_REQUEST_RESOLVER_KEY]?: () => Request | undefined;
};

function getState(): RuntimeState {
  const runtime = globalThis as GlobalAuthState;
  runtime[FARM_AUTH_STATE_KEY] ||= {};
  return runtime[FARM_AUTH_STATE_KEY];
}

export function configureFarmAuth(
  config: ResolvedFarmAuthConfig,
  options: FarmAuthRuntimeOptions,
): void {
  const state = getState();
  const changed =
    JSON.stringify(state.config) !== JSON.stringify(config) ||
    state.options?.root !== options.root ||
    state.options?.mode !== options.mode;

  state.config = config;
  state.options = options;
  if (changed) {
    const previous = state.database;
    state.runtime = undefined;
    state.database = undefined;
    if (previous) void closeDatabase(previous).catch(() => {});
  }
}

export async function getFarmAuthRuntime(): Promise<BetterAuthRuntime> {
  const state = getState();
  if (!state.config?.enabled || !state.options) {
    throw new Error(
      "Farm Auth is not enabled. Add `auth: true` to farm.config.ts before using @farm.js/auth.",
    );
  }

  if (!state.runtime) {
    const runtime = createRuntime(state.config, state.options, (database) => {
      // A dispose or reconfigure that raced this creation already closed what it
      // knew about, so an orphaned connection closes itself instead of leaking.
      if (state.runtime === runtime) {
        state.database = database;
      } else {
        void closeDatabase(database).catch(() => {});
      }
    });
    state.runtime = runtime;
    void runtime.catch(() => {
      if (state.runtime === runtime) {
        state.runtime = undefined;
        const database = state.database;
        state.database = undefined;
        if (database) void closeDatabase(database).catch(() => {});
      }
    });
  }
  return state.runtime;
}

/**
 * The request Better Auth's handler sees, carrying the client address Farm
 * resolved. Better Auth keys its sign-in rate limit on that address; left to
 * its default it reads a client-supplied single-value x-forwarded-for, so a
 * rotating header bypassed the limit and requests without one shared a bucket.
 */
export function withFarmAuthClientAddress(request: Request): Request {
  const address = (request as Request & { socket?: { remoteAddress?: string } }).socket
    ?.remoteAddress;
  if (!address && !request.headers.has(CLIENT_ADDRESS_HEADER)) return request;

  const headers = new Headers(request.headers);
  headers.delete(CLIENT_ADDRESS_HEADER);
  if (address) headers.set(CLIENT_ADDRESS_HEADER, address);
  return new Request(request, { headers });
}

export function getFarmAuthRequest(request?: Request): Request {
  if (request) return request;

  const current = (globalThis as GlobalAuthState)[CURRENT_REQUEST_RESOLVER_KEY]?.();
  if (!current) {
    throw new Error(
      "No current request is available. Farm Auth server helpers can only be used during a request, or with an explicit `request` option.",
    );
  }
  return current;
}

/**
 * Close the connection opened for the runtime and drop the cached instance.
 *
 * The runtime is cached on globalThis and its connection stays open for the life
 * of the process, which leaves a file lock behind on SQLite and a pool open on
 * every other driver. Call this from a teardown hook.
 */
export async function disposeFarmAuth(): Promise<void> {
  const state = getState();
  // Let an in-flight creation finish so its connection is registered and closed
  // here, instead of resolving before the handle even exists.
  if (state.runtime) await state.runtime.catch(() => {});
  const database = state.database;
  state.runtime = undefined;
  state.database = undefined;
  await closeDatabase(database);
}

export async function migrateFarmAuth(): Promise<void> {
  await withAuthMigrations(async (migrations) => {
    await migrations.runMigrations();
  });
}

/**
 * The statements `migrateFarmAuth` would run, for review before applying them.
 * Better Auth owns the schema, so the sql comes from its migrator rather than
 * from Farm's own table declarations.
 */
export async function compileFarmAuthMigration(): Promise<string> {
  return withAuthMigrations((migrations) => migrations.compileMigrations());
}

async function withAuthMigrations<T>(
  use: (migrations: {
    runMigrations: () => Promise<void>;
    compileMigrations: () => Promise<string>;
  }) => Promise<T>,
): Promise<T> {
  const state = getState();
  if (!state.config?.enabled || !state.options) {
    throw new Error("Farm Auth is not enabled in farm.config.ts.");
  }

  const options = await createBetterAuthOptions(state.config, state.options, {
    migration: true,
  });
  const { getMigrations } = await import("better-auth/db/migration");
  try {
    return await use(await getMigrations(options));
  } finally {
    await closeDatabase(options.database);
  }
}

async function createRuntime(
  config: ResolvedFarmAuthConfig,
  options: FarmAuthRuntimeOptions,
  onDatabase: (database: unknown) => void,
): Promise<BetterAuthRuntime> {
  const authOptions = await createBetterAuthOptions(config, options);
  onDatabase(authOptions.database);

  if (options.mode === "development" && config.database.migrateInDevelopment) {
    const { getMigrations } = await import("better-auth/db/migration");
    const migrations = await getMigrations(authOptions);
    await migrations.runMigrations();
  }

  const { betterAuth } = await import("better-auth");
  return betterAuth(authOptions) as BetterAuthRuntime;
}

async function createBetterAuthOptions(
  config: ResolvedFarmAuthConfig,
  options: FarmAuthRuntimeOptions,
  runtimeOptions: { migration?: boolean } = {},
): Promise<Record<string, unknown>> {
  const secret =
    process.env.FARM_AUTH_SECRET || process.env.AUTH_SECRET || process.env.BETTER_AUTH_SECRET;

  if (options.mode === "production" && !secret && !runtimeOptions.migration) {
    throw new Error(
      "Farm Auth requires FARM_AUTH_SECRET (or AUTH_SECRET) in production. Generate a random 32-byte secret and add it to your deployment environment.",
    );
  }

  return {
    appName: config.appName || "Farm app",
    baseURL: resolveFarmAuthBaseURL(options.mode),
    trustedOrigins: resolveFarmAuthTrustedOrigins(options.mode),
    basePath: config.basePath,
    secret: secret || (await resolveFallbackSecret(options)),
    database: await createDatabase(config, options),
    emailAndPassword: {
      enabled: config.emailAndPassword.enabled,
      requireEmailVerification: config.emailAndPassword.requireEmailVerification,
      minPasswordLength: config.emailAndPassword.minPasswordLength,
      maxPasswordLength: config.emailAndPassword.maxPasswordLength,
    },
    session: {
      expiresIn: config.session.expiresIn,
      updateAge: config.session.updateAge,
    },
    advanced: {
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
  };
}

/** Random secrets used when a project directory cannot hold one, kept for the process. */
const ephemeralSecrets = new Map<string, string>();

/**
 * The secret used when no secret env is set: development or a migration, which never signs.
 *
 * A fixed fallback would let anyone who reaches a dev server (a `farm preview` URL, `--host`) forge
 * Better Auth's signed tokens, such as email verification links. Development instead generates a
 * random secret once per project in `.farm/auth-secret`, next to the local database, so sessions
 * survive restarts. A production migration gets a throwaway one and writes nothing.
 */
async function resolveFallbackSecret(options: FarmAuthRuntimeOptions): Promise<string> {
  const file = path.resolve(options.root, ".farm", "auth-secret");
  if (options.mode !== "development") return getEphemeralSecret(file);

  const existing = await readSecretFile(file);
  if (existing) return existing;

  const generated = randomBytes(32).toString("hex");
  try {
    await mkdir(path.dirname(file), { recursive: true });
    // `wx` keeps a secret another process wrote first; that one is read back below.
    await writeFile(file, `${generated}\n`, { flag: "wx", mode: 0o600 });
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return getEphemeralSecret(file);
  }

  // Another process won the race, or the file holds no usable secret.
  const raced = await readSecretFile(file);
  if (raced) return raced;
  return writeFile(file, `${generated}\n`, { mode: 0o600 }).then(
    () => generated,
    () => getEphemeralSecret(file),
  );
}

async function readSecretFile(file: string): Promise<string | undefined> {
  try {
    const value = (await readFile(file, "utf8")).trim();
    return value.length >= 32 ? value : undefined;
  } catch {
    return undefined;
  }
}

function getEphemeralSecret(key: string): string {
  let secret = ephemeralSecrets.get(key);
  if (!secret) {
    secret = randomBytes(32).toString("hex");
    ephemeralSecrets.set(key, secret);
  }
  return secret;
}

/**
 * The origin Better Auth signs cookies and validates requests against.
 *
 * Better Auth trusts the baseURL's own origin and rejects everything else
 * with INVALID_ORIGIN, so this has to resolve to the host users actually
 * visit. Vercel exposes two: `VERCEL_URL` is unique per deployment
 * (`my-app-a1b2c3.vercel.app`) while `VERCEL_PROJECT_PRODUCTION_URL` is the
 * project's canonical domain. Pinning a production deployment to its
 * per-deployment hostname rejects every request arriving on the real domain,
 * so production prefers the canonical one and previews keep their own URL.
 */
export function resolveFarmAuthBaseURL(
  mode: "development" | "production",
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const configured = resolveConfiguredBaseURL(env);
  if (configured) return configured;
  return mode === "development" ? "http://localhost:3000" : undefined;
}

function resolveConfiguredBaseURL(env: NodeJS.ProcessEnv): string | undefined {
  const configured = env.FARM_AUTH_URL || env.BETTER_AUTH_URL;
  if (configured) return configured;

  const vercelHost =
    env.VERCEL_ENV === "production"
      ? env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL
      : env.VERCEL_URL;
  return vercelHost ? toAbsoluteOrigin(vercelHost) : undefined;
}

/**
 * Hosts that stay valid alongside the base URL.
 *
 * A production deployment is still reachable at its own deployment hostname,
 * and previews get a fresh one per build, so both are trusted explicitly
 * rather than leaving direct deployment-URL access broken.
 *
 * `farm dev` without a configured URL also trusts the origin the dev server is
 * serving the request on, so another port, an emulator's `10.0.2.2`, or a LAN
 * address under `--host` can sign in. See `resolveDevServerOrigin`.
 */
export function resolveFarmAuthTrustedOrigins(
  mode: "development" | "production",
  env: NodeJS.ProcessEnv = process.env,
): string[] | ((request?: Request) => string[]) {
  const origins = new Set<string>();
  for (const host of [env.VERCEL_URL, env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_BRANCH_URL]) {
    if (host) origins.add(toAbsoluteOrigin(host));
  }
  const trusted = [...origins];
  // A configured URL stays authoritative, in development too.
  if (mode !== "development" || resolveConfiguredBaseURL(env)) return trusted;

  return (request) => {
    const own = request ? resolveDevServerOrigin(request) : undefined;
    return own ? [...trusted, own] : trusted;
  };
}

/**
 * The dev server's own origin for this request, when it is safe to trust.
 *
 * In development the request URL comes from the Host the dev server accepted,
 * so a page served by the dev server sends that same origin. Only hosts that
 * cannot be DNS-rebound are trusted: `localhost`, `*.localhost`, and IP
 * literals, the hosts Vite allows without `server.allowedHosts`. A rebinding
 * page on `evil.example` that resolves to the dev server sends its own Host and
 * Origin, which match each other but are not trusted here. A cross-site page
 * sends an Origin that is not this request's origin, so it stays rejected.
 */
function resolveDevServerOrigin(request: Request): string | undefined {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;

  const hostname = url.hostname.toLowerCase();
  const trusted =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    isIP(hostname.replace(/^\[|\]$/g, "")) !== 0;
  return trusted ? url.origin : undefined;
}

function toAbsoluteOrigin(host: string): string {
  return host.startsWith("http://") || host.startsWith("https://") ? host : `https://${host}`;
}

async function closeDatabase(database: unknown): Promise<void> {
  if (!database || typeof database !== "object") return;

  const connection = database as {
    close?: () => unknown;
    end?: () => unknown;
  };
  if (typeof connection.end === "function") {
    await connection.end();
    return;
  }
  if (typeof connection.close === "function") {
    await connection.close();
  }
}

async function createDatabase(
  config: ResolvedFarmAuthConfig,
  options: FarmAuthRuntimeOptions,
): Promise<unknown> {
  const databaseUrl = config.database.url || readPostgresDatabaseUrl(config, options);
  if (databaseUrl) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: databaseUrl });
    // The server may close a connection that is idle, in a restart for example. The pool opens a
    // new one for the next query, but an `error` event that nothing listens to ends the process.
    pool.on("error", (error: Error) => {
      console.warn(`[Farm.js Auth] An idle database connection closed: ${error.message}`);
    });
    return pool;
  }

  if (options.mode === "production") {
    throw new Error(
      "Farm Auth requires DATABASE_URL in production. Config loading and `farm build` do not connect to the database; the connection is opened only by auth requests or `farm auth migrate`.",
    );
  }

  const databasePath = path.resolve(options.root, config.database.path);
  await mkdir(path.dirname(databasePath), { recursive: true });

  try {
    const { DatabaseSync } = loadNodeModule("node:sqlite") as typeof import("node:sqlite");
    return new DatabaseSync(databasePath);
  } catch {
    // node:sqlite is available on Node 22+. Keep the native package fallback
    // for supported older Node releases.
  }

  try {
    const imported = await import("better-sqlite3");
    const Database = imported.default;
    return new Database(databasePath);
  } catch (error) {
    throw new Error(
      `Farm Auth could not open its local SQLite database. Install better-sqlite3 or set DATABASE_URL. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * `DATABASE_URL` when it names Postgres, the one server database Farm.js Auth connects to.
 *
 * Other tools share the variable: Prisma's SQLite default is `file:./dev.db`, and MySQL or libSQL
 * apps set their own scheme. Handed to `pg`, those failed every auth request with a driver error,
 * and `file:` even reached a local Postgres server. Development keeps its local SQLite database
 * instead, and production refuses with the scheme named, never the rest of the URL.
 */
function readPostgresDatabaseUrl(
  config: ResolvedFarmAuthConfig,
  options: FarmAuthRuntimeOptions,
): string | undefined {
  const url = process.env.DATABASE_URL;
  if (!url) return undefined;
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  if (scheme === "postgres" || scheme === "postgresql") return url;

  const uses = scheme ? `a ${scheme}: URL` : "no URL scheme";
  if (options.mode === "production") {
    throw new Error(
      `Farm.js Auth needs a Postgres DATABASE_URL (postgres:// or postgresql://), but DATABASE_URL has ${uses}. Give auth its own Postgres connection string with auth.database.url in farm.config.ts, or point DATABASE_URL at Postgres.`,
    );
  }
  console.warn(
    `[Farm.js Auth] DATABASE_URL has ${uses}, not Postgres, so auth uses the local SQLite database at ${config.database.path}.`,
  );
  return undefined;
}
