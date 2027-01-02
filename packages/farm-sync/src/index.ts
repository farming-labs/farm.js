// Subpath entries only: the package root also loads Farm's React client, which a backend-only
// app (`renderer: false`) does not install.
import {
  describeIntegrationOriginRejection,
  resolveIntegrationAllowedOrigins,
  validateIntegrationRequestOrigin,
} from "@farm.js/core/integrations";
import { definePlugin } from "@farm.js/core/plugin";
// Types only, so the root entry is never loaded at runtime.
import type { FarmSchema, FarmSqlDialect } from "@farm.js/core";
import {
  executeSyncOperation,
  PUBLIC_SYNC_SCOPE,
  SyncOperationError,
  type SyncOrmClient,
} from "./server.js";
import {
  resolveSyncModels,
  type InferSyncContext,
  type ResolvedSyncModel,
  type SyncMiddleware,
  type SyncModelSetting,
  type SyncRequestBody,
  type SyncWhere,
} from "./types.js";

export type SyncPluginOptions<
  TMiddleware extends readonly SyncMiddleware[] = readonly SyncMiddleware[],
> = {
  /** Declarative data schema; see `defineSchema` from `@farm.js/core`. */
  schema: FarmSchema;
  /**
   * Name of a mount from `storage.mounts` in `farm.config.ts`. Models are read
   * and written through it, so an app with storage configured needs no
   * separate data-layer module.
   */
  storage?: string;
  /**
   * Your database, instead of `storage`. Pass a raw connection — a `pg` Pool, a
   * Drizzle or Prisma client, a D1 binding, a Mongo client, an unstorage
   * instance — and the orm runtime detects the driver and builds the model
   * client from the schema. An already-built orm client is used as-is.
   */
  client?: unknown | (() => unknown | Promise<unknown>);
  /** Row filter applied to every read and write, server side. */
  where?: SyncWhere<InferSyncContext<TMiddleware>> | false;
  /** Which models the browser may read or write. Unlisted models are not exposed. */
  models: Record<string, SyncModelSetting<InferSyncContext<TMiddleware>>>;
  /** Request middleware producing the context passed to `where`. */
  middleware?: TMiddleware;
  /** Endpoint the browser calls. */
  path?: string;
  /** Persist rows through the configured client cache adapter. */
  persist?: boolean;
  /**
   * Sql dialect for `farm sync migrate`. Only needed when the client's dialect
   * cannot be detected from its shape.
   */
  dialect?: FarmSqlDialect;
  /**
   * Extra origins allowed to call the sync endpoint, using the
   * `serverActions.allowedOrigins` pattern syntax. Sync writes ride the
   * caller's cookies, so cross-site requests are rejected unless the origin is
   * listed here.
   */
  allowedOrigins?: readonly string[];
};

export type { SyncOrmClient } from "./server.js";
export type {
  InferSyncContext,
  SyncAccess,
  SyncMiddleware,
  SyncMiddlewareContext,
  SyncModelConfig,
  SyncModelSetting,
  SyncOperation,
  SyncWhere,
  SyncWhereContext,
} from "./types.js";

const DEFAULT_PATH = "/_farm/sync";

export function sync<const TMiddleware extends readonly SyncMiddleware[]>(
  typedOptions: SyncPluginOptions<TMiddleware>,
) {
  // The type of `where` depends on the middleware only for the caller. The code below runs any list.
  const options = typedOptions as unknown as SyncPluginOptions;
  if (!options?.schema?.models) {
    throw new TypeError("sync() requires a `schema` created with defineSchema().");
  }

  const path = options.path ?? DEFAULT_PATH;
  const models = resolveSyncModels(
    options.schema,
    options.models,
    options.where,
    options.persist ?? true,
  );

  if (models.size === 0) {
    throw new Error("sync(): no models are exposed. Add at least one entry to `models`.");
  }

  for (const [index, entry] of (options.middleware ?? []).entries()) {
    if (typeof entry !== "function") {
      throw new TypeError(
        `sync(): middleware[${index}] must be a function ({ request, context }) => context. ` +
          "Objects from createServerMiddleware() belong to server functions.",
      );
    }
  }

  // Resolved once so an invalid pattern fails at startup, not per request.
  const allowedOrigins = resolveIntegrationAllowedOrigins(
    options.allowedOrigins,
    "sync().allowedOrigins",
  );

  let ormPromise: Promise<SyncOrmClient> | undefined;
  const resolveOrm = (): Promise<SyncOrmClient> => {
    ormPromise ??= resolveSyncClient(options, models).catch((error: unknown) => {
      // The database may only be starting. The next request connects again.
      ormPromise = undefined;
      throw error;
    });
    return ormPromise;
  };

  return definePlugin({
    name: "farm:sync",
    // `farm sync migrate` creates the tables of the models the app exposed.
    // The rest of the app's schema is described, not created: those tables
    // are the app's.
    schema: syncOwnedSchema(options.schema, models),
    // The database the app gave sync, not storage.client.
    database: {
      client: () => resolveSyncConnection(options),
      dialect: options.dialect,
    },

    client: {
      // Serializable descriptor the browser runtime reads at startup.
      public: {
        path,
        models: Object.fromEntries(
          Array.from(models.values(), (model) => [
            model.name,
            {
              key: model.key,
              access: model.access,
              persist: model.persist,
              cursor: model.cursorField ?? null,
              fields: Object.keys(model.fields),
              // Every caller sees the same rows, so persisted ones can paint
              // before the server answers. Scoped models wait for it.
              ...(model.where === false ? { scope: PUBLIC_SYNC_SCOPE } : {}),
            },
          ]),
        ),
      },

      setup({ public: config }) {
        // Hand the descriptor to the runtime, which the app bundle imports.
        const scope = globalThis as { __FARM_SYNC_CONFIG__?: unknown; __FARM_SYNC__?: any };
        scope.__FARM_SYNC_CONFIG__ = config;
        scope.__FARM_SYNC__?.start?.(config);
      },
    },

    // The production runtime only has a Web Request/Response boundary. Keep
    // the endpoint on the runtime hook so it is handled by both Nitro and the
    // development server instead of relying solely on the legacy Node hook.
    runtime: {
      // before only answers the sync endpoint; other responses pass through untouched.
      cache: "public",
      async before({ request }) {
        return handleSyncRequest(request, undefined, {
          path,
          models,
          middleware: options.middleware,
          resolveOrm,
          allowedOrigins,
        });
      },
    },

    async beforeRequest(req, res) {
      const pathname = (req.url ?? "").split("?")[0];
      if (pathname !== path) return;

      if (req.method !== "POST") {
        await sendNodeResponse(
          res,
          jsonResponse(405, { error: { code: "invalid_input", message: "Sync uses POST." } }),
        );
        return;
      }

      let body: SyncRequestBody;
      try {
        body = await readJsonBody(req);
      } catch {
        await sendNodeResponse(
          res,
          jsonResponse(400, {
            error: { code: "invalid_input", message: "Request body must be JSON." },
          }),
        );
        return;
      }
      if (!body || typeof body.model !== "string" || typeof body.operation !== "string") {
        await sendNodeResponse(
          res,
          jsonResponse(400, {
            error: {
              code: "invalid_input",
              message: "Request body needs `model` and `operation`.",
            },
          }),
        );
        return;
      }

      // The operation layer works in web-standard terms, so adapt once here.
      const request = toWebRequest(req, path);
      const response = await handleSyncRequest(request, body, {
        path,
        models,
        middleware: options.middleware,
        resolveOrm,
        allowedOrigins,
      });
      if (response) await sendNodeResponse(res, response);
    },
  });
}

type SyncRequestHandlerOptions = {
  path: string;
  models: Map<string, ResolvedSyncModel>;
  middleware: readonly SyncMiddleware[] | undefined;
  resolveOrm: () => Promise<SyncOrmClient>;
  allowedOrigins: readonly string[];
};

async function handleSyncRequest(
  request: Request,
  bodyOverride: SyncRequestBody | undefined,
  options: SyncRequestHandlerOptions,
): Promise<Response | undefined> {
  const pathname = new URL(request.url).pathname;
  if (pathname !== options.path) return undefined;

  if (request.method !== "POST") {
    return jsonResponse(405, { error: { code: "invalid_input", message: "Sync uses POST." } });
  }

  // The development server invokes runtime hooks with a Request that carries
  // headers but no body stream, and an upstream consumer can leave the body
  // unreadable. Neither is a client error: fall through so the Node adapter,
  // which can read the underlying stream, serves the request instead of this
  // hook answering 400 for a perfectly valid POST. The Node adapter re-enters
  // this handler with bodyOverride, so the origin check below still guards
  // every served request exactly once.
  if (bodyOverride === undefined && request.body === null) return undefined;

  // Sync operations ride the caller's cookies, and a cross-site page can send
  // this POST as a simple request with no preflight. Reject foreign origins
  // before touching the body, mirroring the server-action origin contract.
  const origin = validateIntegrationRequestOrigin(request, {
    allowedOrigins: options.allowedOrigins,
    requireOriginMetadata: true,
  });
  if (!origin.ok) {
    return jsonResponse(403, {
      error: { code: "unauthorized", message: describeIntegrationOriginRejection(origin.reason) },
    });
  }

  let body: SyncRequestBody;
  try {
    body = bodyOverride ?? ((await request.clone().json()) as SyncRequestBody);
  } catch (error) {
    if (bodyOverride === undefined && (error as Error)?.name !== "SyntaxError") {
      // clone() throws when the body was already consumed elsewhere; that is
      // the runtime's shape, not the client's JSON.
      return undefined;
    }
    return jsonResponse(400, {
      error: { code: "invalid_input", message: "Request body must be JSON." },
    });
  }
  if (!body || typeof body.model !== "string" || typeof body.operation !== "string") {
    return jsonResponse(400, {
      error: { code: "invalid_input", message: "Request body needs `model` and `operation`." },
    });
  }

  try {
    const context = await runMiddleware(options.middleware, request);
    const orm = await options.resolveOrm();
    const result = await executeSyncOperation({
      body,
      models: options.models,
      orm,
      request,
      context,
    });
    return jsonResponse(200, result);
  } catch (error) {
    if (error instanceof SyncOperationError) {
      return jsonResponse(error.status, {
        error: { code: error.code, message: error.message },
      });
    }
    // Never leak an internal message to the browser.
    console.error("[farm:sync] operation failed", error);
    return jsonResponse(500, {
      error: { code: "server_error", message: "The sync operation failed." },
    });
  }
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function sendNodeResponse(res: any, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader?.(name, value));
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function runMiddleware(
  middleware: readonly SyncMiddleware[] | undefined,
  request: Request,
): Promise<Record<string, unknown>> {
  let context: Record<string, unknown> = {};
  for (const entry of middleware ?? []) {
    const produced = await entry({ request, context });
    if (produced) context = { ...context, ...produced };
  }
  return context;
}

/**
 * The app's schema as sync owns it: exposed models are sync's tables, the rest
 * are described but never created. `extend` is folded into the models first,
 * so the app composing its own schema is never read as sync asking to add
 * columns to the app's tables.
 */
function syncOwnedSchema(schema: FarmSchema, exposed: ReadonlyMap<string, unknown>): FarmSchema {
  const models: FarmSchema["models"] = { ...schema.models };
  for (const [key, extension] of Object.entries(schema.extend ?? {})) {
    const existing = models[key];
    models[key] = {
      ...(existing ?? { fields: {} }),
      ...(extension.name ? { name: extension.name } : {}),
      ...(extension.description ? { description: extension.description } : {}),
      fields: { ...existing?.fields, ...extension.fields },
      constraints: [...(existing?.constraints ?? []), ...(extension.constraints ?? [])],
      meta: { ...existing?.meta, ...extension.meta },
    };
  }
  return {
    ...schema,
    extend: undefined,
    models: Object.fromEntries(
      Object.entries(models).map(([key, model]) => [
        key,
        { ...model, external: !exposed.has(key) },
      ]),
    ),
  };
}

/** The connection or storage mount the app gave sync. */
async function resolveSyncConnection(options: SyncPluginOptions): Promise<unknown> {
  if (options.client) {
    return typeof options.client === "function"
      ? await (options.client as () => unknown | Promise<unknown>)()
      : options.client;
  }

  if (options.storage) {
    // Imported lazily so the storage runtime never reaches a browser bundle.
    const { getStorage } = await import("@farm.js/core/storage");
    // A mount is an unstorage instance, which the orm runtime drives like any
    // other backend — so this is the same code path as a real database.
    return getStorage(options.storage);
  }

  throw new Error(
    "sync(): no data source is configured. Set `storage` to a mount name from " +
      "storage.mounts in farm.config.ts, or pass `client` with your database connection.",
  );
}

async function resolveSyncClient(
  options: SyncPluginOptions,
  models: Map<string, ResolvedSyncModel>,
): Promise<SyncOrmClient> {
  const provided = await resolveSyncConnection(options);
  // Already model-shaped: an @farming-labs/orm client, or anything exposing
  // the same four methods. Use it directly.
  if (options.client && isModelClient(provided, models)) return provided;
  return buildOrm(options.schema, provided);
}

/** Let the orm runtime detect the driver and build the model client. */
async function buildOrm(schema: FarmSchema, client: unknown): Promise<SyncOrmClient> {
  const { createIntegrationOrm } = await import("@farm.js/core/integrations/orm");
  return (await createIntegrationOrm({ schema, client })) as unknown as SyncOrmClient;
}

/** True when every exposed model is already reachable with the methods sync calls. */
function isModelClient(
  value: unknown,
  models: Map<string, ResolvedSyncModel>,
): value is SyncOrmClient {
  if (!value || typeof value !== "object") return false;

  for (const name of models.keys()) {
    const model = (value as Record<string, unknown>)[name] as Record<string, unknown> | undefined;
    if (!model || typeof model !== "object") return false;
    if (typeof model.findMany !== "function" || typeof model.create !== "function") return false;
  }
  return true;
}

/** Read and parse a JSON body, tolerating a body already parsed upstream. */
async function readJsonBody(req: {
  body?: unknown;
  [Symbol.asyncIterator]?: () => AsyncIterator<Buffer | string>;
}): Promise<SyncRequestBody> {
  if (req.body && typeof req.body === "object") return req.body as SyncRequestBody;
  if (typeof req.body === "string") return JSON.parse(req.body);

  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer | string>) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) throw new SyntaxError("Empty body");
  return JSON.parse(raw);
}

/** Minimal web Request view over the Node request, for middleware and filters. */
function toWebRequest(
  req: { url?: string; method?: string; headers: Record<string, unknown> },
  path: string,
): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers ?? {})) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  const host = headers.get("host") ?? "localhost";
  const url = new URL(req.url ?? path, `http://${host}`);
  return new Request(url, { method: req.method ?? "POST", headers });
}

/** @internal Exposed for tests. */
export { resolveSyncModels, executeSyncOperation, SyncOperationError };
export type { ResolvedSyncModel };
