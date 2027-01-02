import {
  SyncModelStore,
  type SyncModelDescriptor,
  type SyncRow,
  type SyncRuntimeConfig,
} from "./store.js";

export type SyncMutationState = "pending" | "paused" | "completed" | "failed";

/**
 * The result of a mutation, usable three ways:
 *
 * ```ts
 * tasks.update({ id, status: "done" });          // fire and forget
 * await tasks.update({ id, status: "done" });    // awaited directly
 * await tasks.update({ id, status: "done" }).persisted;  // explicit
 * ```
 *
 * It is a thenable rather than a promise so that ignoring it is safe: the
 * rejection is only materialized when a caller actually asks for it, and a
 * write the UI already rolled back does not surface as an unhandled rejection.
 */
export type SyncMutationHandle<TRow = SyncRow> = PromiseLike<TRow> & {
  readonly key: unknown;
  readonly state: SyncMutationState;
  /** Resolves once the server has stored the write; rejects if it never lands. */
  readonly persisted: Promise<TRow>;
  catch<TResult = never>(
    onRejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<TRow | TResult>;
  finally(onFinally?: (() => void) | null): Promise<TRow>;
};

export type SyncClientOptions = {
  /** Pause writes while offline and resume them on reconnect. Default true. */
  networkMode?: "always" | "online";
  /** Retry transient failures. Default 2 retries with linear backoff. */
  retry?: { count?: number; delay?: number | ((attempt: number) => number) };
};

type SyncRuntimeState = {
  config: SyncRuntimeConfig;
  stores: Map<string, SyncModelStore>;
  options: SyncClientOptions;
};

let runtime: SyncRuntimeState | undefined;

/** @internal Called by the plugin's client hook once the descriptor is available. */
export function startSyncRuntime(config: SyncRuntimeConfig, options: SyncClientOptions = {}): void {
  if (runtime) return;
  runtime = { config, stores: new Map(), options };
}

const isBrowser = () => typeof window !== "undefined";

/** Placeholder used while server rendering, before the browser runtime starts. */
const SSR_DESCRIPTOR: SyncModelDescriptor = {
  key: "id",
  access: "read",
  persist: false,
  cursor: null,
};

function requireRuntime(): SyncRuntimeState {
  if (runtime) return runtime;

  const pending = (globalThis as { __FARM_SYNC_CONFIG__?: SyncRuntimeConfig }).__FARM_SYNC_CONFIG__;
  if (pending) {
    startSyncRuntime(pending);
    return runtime!;
  }

  // Server rendering runs before the plugin's client hook, and the rows live in
  // the browser anyway. Render an empty store rather than failing the request;
  // hydration starts the real runtime and fills it in.
  if (!isBrowser()) {
    return { config: { path: "", models: {} }, stores: new Map(), options: {} };
  }

  throw new Error(
    "The sync runtime is not started. Add `sync({ ... })` to the plugins in farm.config.ts.",
  );
}

const scheduledReloads = new Set<string>();

/**
 * A store cleared by clearSyncedRows() reloads on its next use, under whichever
 * session is current by then. Deferred so the reload's status change never
 * fires while a component is rendering, and so loadModel's own lookup of the
 * store does not schedule it again.
 */
function scheduleReload(model: string, store: SyncModelStore): void {
  if (scheduledReloads.has(model)) return;
  scheduledReloads.add(model);
  queueMicrotask(() => {
    if (store.status === "idle") void loadModel(model);
    scheduledReloads.delete(model);
  });
}

export function getSyncStore(model: string): SyncModelStore {
  const state = requireRuntime();
  let store = state.stores.get(model);
  if (store) {
    if (store.status === "idle" && isBrowser()) scheduleReload(model, store);
    return store;
  }

  const descriptor = state.config.models[model];
  if (!descriptor) {
    if (!isBrowser()) return new SyncModelStore(model, SSR_DESCRIPTOR);
    throw new Error(
      `Model "${model}" is not exposed to the browser. Add it to \`models\` in sync().`,
    );
  }

  store = new SyncModelStore(model, descriptor);
  state.stores.set(model, store);
  if (isBrowser()) void loadModel(model);
  return store;
}

async function request(body: unknown): Promise<any> {
  const state = requireRuntime();
  const response = await fetch(state.config.path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });

  const payload = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message = payload?.error?.message ?? `Sync request failed with ${response.status}`;
    const error = new Error(message) as Error & { code?: string; status?: number };
    error.code = payload?.error?.code;
    error.status = response.status;
    throw error;
  }
  return payload;
}

/** Fetch rows for a model, incrementally when the schema supports a cursor. */
export async function loadModel(model: string): Promise<void> {
  const store = getSyncStore(model);
  const generation = store.generation;
  const revision = store.revision;
  const list = store.startList();
  if (store.status === "idle") store.setStatus("loading");

  // Rows saved by an earlier visit are not shown until the server confirms
  // they belong to the current session's scope; until then they only offer a
  // cursor, which the server ignores when the scope differs.
  const saved = store.scope === null ? readPersisted(store) : null;
  const since = saved ? saved.cursor : store.cursor;
  const scope = saved ? saved.scope : store.scope;

  try {
    const result = await request({ model, operation: "list", since, scope });
    if (store.generation !== generation || store.isOutdated(list)) return;
    const full = result.full !== false;
    const resultScope = typeof result.scope === "string" ? result.scope : null;
    if (saved && !full && resultScope === saved.scope) store.seed(saved.rows);
    store.applyServerRows(result.rows ?? [], {
      full,
      cursor: result.cursor ?? null,
      // Servers before `keys` existed send none, and deltas then only add.
      keys: Array.isArray(result.keys) ? result.keys : undefined,
      list,
      revision,
      scope: resultScope,
    });
    // Keep the warm-start copy current even when the session performs no writes.
    persistModel(model);
  } catch (cause) {
    if (store.generation !== generation || store.isOutdated(list)) return;
    store.setStatus("error", cause instanceof Error ? cause : new Error(String(cause)));
  }
}

function isOnline(): boolean {
  return typeof navigator === "undefined" || typeof navigator.onLine !== "boolean"
    ? true
    : navigator.onLine;
}

function waitForOnline(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  return new Promise((resolve) => {
    const onOnline = () => {
      window.removeEventListener("online", onOnline);
      resolve();
    };
    window.addEventListener("online", onOnline);
  });
}

/**
 * Send a write, pausing while offline and retrying transient failures. The
 * caller has already applied an optimistic layer, so the row stays on screen
 * for the whole wait.
 */
async function dispatchWrite(
  store: SyncModelStore,
  body: unknown,
  options: SyncClientOptions,
): Promise<any> {
  const mode = options.networkMode ?? "online";
  const maxRetries = options.retry?.count ?? 2;
  let attempt = 0;

  while (true) {
    if (mode === "online" && !isOnline()) {
      store.trackPaused(1);
      try {
        await waitForOnline();
      } finally {
        store.trackPaused(-1);
      }
    }

    try {
      return await request(body);
    } catch (error) {
      const status = (error as { status?: number }).status ?? 0;
      // A rejection the server reasoned about is final; only transport and
      // server faults are worth retrying.
      const retriable = status === 0 || status >= 500;
      if (mode === "online" && !isOnline()) continue;
      if (!retriable || attempt >= maxRetries) throw error;

      attempt += 1;
      const delay =
        typeof options.retry?.delay === "function"
          ? options.retry.delay(attempt)
          : (options.retry?.delay ?? attempt * 300);
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

function runMutation(
  model: string,
  operation: "insert" | "update" | "delete",
  input: SyncRow,
  optimistic: { key: unknown; row: SyncRow | null },
): SyncMutationHandle {
  const state = requireRuntime();
  const store = getSyncStore(model);
  const layer =
    optimistic.row === null
      ? ({ type: "delete", key: optimistic.key } as const)
      : ({ type: "upsert", key: optimistic.key, row: optimistic.row } as const);

  store.addLayer(layer);
  store.trackPending(1);
  const generation = store.generation;

  let handleState: SyncMutationState = "pending";
  const isPersisted = (async () => {
    try {
      const result = await dispatchWrite(store, { model, operation, input }, state.options).catch(
        (error) => {
          // The row is already gone: another client deleted it, or this is a
          // retry whose first attempt landed but never answered. Either way
          // the delete's end state holds, so it is not a failure to roll back.
          if (operation === "delete" && (error as { code?: string }).code === "not_found") {
            return { deleted: 0 };
          }
          throw error;
        },
      );
      handleState = "completed";
      // The store was cleared for a new session while this was in flight.
      if (store.generation !== generation) return result as SyncRow;
      store.commitLayer(layer, operation === "delete" ? null : (result as SyncRow));
      persistModel(model);
      return result as SyncRow;
    } catch (error) {
      handleState = "failed";
      if (store.generation !== generation) throw error;
      store.removeLayer(layer);
      store.recordFailure({
        operation,
        input,
        error: error instanceof Error ? error : new Error(String(error)),
        retry: () => runMutation(model, operation, input, optimistic),
      });
      throw error;
    } finally {
      store.trackPending(-1);
    }
  })();

  // Keep the promise owned so a fire-and-forget failure never becomes an
  // unhandled rejection. Callers that await get a fresh chain below.
  void isPersisted.catch(() => undefined);

  return {
    key: optimistic.key,
    get state() {
      return handleState;
    },
    get persisted() {
      return isPersisted;
    },
    then: (onFulfilled, onRejected) => isPersisted.then(onFulfilled, onRejected),
    catch: (onRejected) => isPersisted.catch(onRejected),
    finally: (onFinally) => isPersisted.finally(onFinally),
  } as SyncMutationHandle;
}

/**
 * Run a server-defined action with the mutation lifecycle: an optimistic
 * layer when the effect is predictable, the same offline pause, commit of
 * whatever rows the server returns, rollback plus a failures entry on
 * refusal.
 *
 * The optimistic patch resolves in tiers: an explicit patch wins; otherwise
 * input fields that are schema columns form one (when the input carries the
 * model's key); otherwise the action runs with no preview and the screen
 * updates when the server's rows land.
 */
export function runSyncAction(
  model: string,
  action: string,
  invoke: (input: unknown) => Promise<unknown>,
  input: unknown,
  explicitPatch?: SyncRow,
): SyncMutationHandle {
  const state = requireRuntime();
  const store = getSyncStore(model);
  const keyField = store.descriptor.key;
  const record =
    input && typeof input === "object" ? (input as Record<string, unknown>) : undefined;
  const key = record?.[keyField];

  let patch = explicitPatch;
  if (!patch && record && key !== undefined) {
    const columns = new Set(store.descriptor.fields ?? []);
    const derived = Object.fromEntries(
      Object.entries(record).filter(([field]) => field !== keyField && columns.has(field)),
    );
    if (Object.keys(derived).length > 0) patch = derived;
  }

  const layer =
    patch && key !== undefined
      ? ({ type: "upsert", key, row: store.mergeRow(key, patch) } as const)
      : null;
  if (layer) store.addLayer(layer);
  store.trackPending(1);
  const generation = store.generation;

  let handleState: SyncMutationState = "pending";
  const isPersisted = (async () => {
    try {
      if ((state.options.networkMode ?? "online") === "online" && !isOnline()) {
        store.trackPaused(1);
        try {
          await waitForOnline();
        } finally {
          store.trackPaused(-1);
        }
      }

      const result = await invoke(input);
      const rows = Array.isArray(result) ? result : [result];
      if (store.generation !== generation) {
        handleState = "completed";
        return (rows[0] ?? null) as SyncRow;
      }
      let committed = false;
      for (const row of rows) {
        if (row && typeof row === "object" && (row as SyncRow)[keyField] !== undefined) {
          // Commit through the layer once so the prediction is replaced, then
          // fold any further returned rows straight into the confirmed set.
          store.commitLayer(
            !committed && layer
              ? layer
              : { type: "upsert", key: (row as SyncRow)[keyField], row: row as SyncRow },
            row as SyncRow,
          );
          committed = true;
        }
      }
      if (!committed) {
        // The action changed something this client cannot address by key;
        // drop the prediction and converge on the server's truth instead.
        if (layer) store.removeLayer(layer);
        void loadModel(model);
      }
      handleState = "completed";
      persistModel(model);
      return (rows[0] ?? null) as SyncRow;
    } catch (error) {
      handleState = "failed";
      if (store.generation !== generation) throw error;
      if (layer) store.removeLayer(layer);
      store.recordFailure({
        operation: action,
        input,
        error: error instanceof Error ? error : new Error(String(error)),
        retry: () => runSyncAction(model, action, invoke, input, explicitPatch),
      });
      throw error;
    } finally {
      store.trackPending(-1);
    }
  })();

  void isPersisted.catch(() => undefined);

  return {
    key,
    get state() {
      return handleState;
    },
    get persisted() {
      return isPersisted;
    },
    then: (onFulfilled, onRejected) => isPersisted.then(onFulfilled, onRejected),
    catch: (onRejected) => isPersisted.catch(onRejected),
    finally: (onFinally) => isPersisted.finally(onFinally),
  } as SyncMutationHandle;
}

export type SyncModelClient = {
  insert(input: SyncRow): SyncMutationHandle;
  update(input: SyncRow): SyncMutationHandle;
  delete(input: SyncRow): SyncMutationHandle;
  get(key: unknown): SyncRow | undefined;
  refresh(): Promise<void>;
  readonly rows: SyncRow[];
  readonly status: string;
  readonly pending: number;
  readonly paused: number;
  /** @internal */
  readonly __farmSyncModel: string;
};

/**
 * Model row types, filled in by the generated `farm.d.ts` through declaration
 * merging. Empty here so an app without generated types still compiles with
 * plain `SyncRow` rows and any model name.
 */
export interface SyncModels {}

/** Insert shapes per model: key, defaulted, and nullable columns optional. */
export interface SyncModelInputs {}

export type SyncModelName = [keyof SyncModels] extends [never] ? string : keyof SyncModels & string;

export type SyncRowOf<K> = K extends keyof SyncModels ? SyncModels[K] : SyncRow;

export type SyncInsertOf<K> = K extends keyof SyncModelInputs ? SyncModelInputs[K] : SyncRow;

const clientCache = new Map<string, SyncModelClient>();

/** The per-model client, created lazily. The `db` proxy delegates here. */
export function getSyncModelClient(model: string): SyncModelClient {
  let client = clientCache.get(model);
  if (!client) {
    client = createModelClient(model);
    clientCache.set(model, client);
  }
  return client;
}

function createModelClient(model: string): SyncModelClient {
  const client: SyncModelClient = {
    insert(input) {
      const store = getSyncStore(model);
      const key = input[store.descriptor.key] ?? generateKey();
      const row = { ...input, [store.descriptor.key]: key };
      return runMutation(model, "insert", row, { key, row });
    },
    update(input) {
      const store = getSyncStore(model);
      const key = input[store.descriptor.key];
      if (key === undefined) {
        throw new Error(`${model}.update() requires "${store.descriptor.key}" in its input.`);
      }
      return runMutation(model, "update", input, { key, row: store.mergeRow(key, input) });
    },
    delete(input) {
      const store = getSyncStore(model);
      const key = input[store.descriptor.key];
      if (key === undefined) {
        throw new Error(`${model}.delete() requires "${store.descriptor.key}" in its input.`);
      }
      return runMutation(model, "delete", { [store.descriptor.key]: key }, { key, row: null });
    },
    get(key) {
      return getSyncStore(model).get(key);
    },
    refresh() {
      return loadModel(model);
    },
    get rows() {
      return getSyncStore(model).getRows();
    },
    get status() {
      return getSyncStore(model).status;
    },
    get pending() {
      return getSyncStore(model).pending;
    },
    get paused() {
      return getSyncStore(model).paused;
    },
    __farmSyncModel: model,
  };

  // Bind so `useMutation(db.tasks.update)` keeps working when detached.
  client.insert = client.insert.bind(client);
  client.update = client.update.bind(client);
  client.delete = client.delete.bind(client);
  return client;
}

function generateKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Typed per-model client accessor, resolved lazily so imports stay cheap. */
export const db: Record<string, SyncModelClient> = new Proxy(
  {},
  {
    get(_target, property: string) {
      if (typeof property !== "string") return undefined;
      return getSyncModelClient(property);
    },
  },
) as Record<string, SyncModelClient>;

// ── persistence ────────────────────────────────────────────────────────────
// Rows ride the client cache adapter configured through cache.client.adapter,
// so warm starts render from disk before the first network round trip.

const PERSIST_PREFIX = "farm-sync:";
const PERSIST_VERSION = "1";

/**
 * Rows are written to the browser directly rather than through the shared
 * query cache: they are feature-owned data with their own lifetime, and this
 * keeps the plugin working whether or not the app configures
 * `cache.client.adapter`.
 *
 * `localStorage` is the default because it is synchronous on read, which is
 * what makes a warm start paint before the first network round trip. Apps that
 * outgrow it can pass their own store.
 */
type SyncPersistedRows = {
  rows: SyncRow[];
  cursor: string | null;
  /**
   * Scope fingerprint the rows were synced under. Rows without one, or with
   * one the server no longer reports, are never shown.
   */
  scope?: string | null;
};

type SyncPersistence = {
  read(model: string): SyncPersistedRows | null;
  write(model: string, value: SyncPersistedRows): void;
  clear(): void;
};

function createLocalStoragePersistence(): SyncPersistence | null {
  if (typeof localStorage === "undefined") return null;

  const keyFor = (model: string) => `${PERSIST_PREFIX}${PERSIST_VERSION}:${model}`;
  return {
    read(model) {
      try {
        const raw = localStorage.getItem(keyFor(model));
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    write(model, value) {
      try {
        localStorage.setItem(keyFor(model), JSON.stringify(value));
      } catch {
        // Quota or private browsing: rows stay in memory for this session.
      }
    },
    clear() {
      try {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith(PERSIST_PREFIX)) localStorage.removeItem(key);
        }
      } catch {
        // Nothing to clean up if storage is unavailable.
      }
    },
  };
}

let persistence: SyncPersistence | null | undefined;
function getPersistence(): SyncPersistence | null {
  persistence ??= createLocalStoragePersistence();
  return persistence;
}

/** Replace the default browser store, for example with an IndexedDB one. */
export function setSyncPersistence(store: SyncPersistence | null): void {
  persistence = store;
}

/**
 * Forget every synced row, on disk and in memory. Call it when the session
 * changes without a page reload (sign out, sign in as someone else, switch
 * organization) so the next account never sees the previous one's rows. Each
 * model reloads in full on its next use, scoped to the session current at that
 * point. After a reload, persisted rows are only shown once the server reports
 * the scope they were saved under.
 */
export function clearSyncedRows(): void {
  getPersistence()?.clear();
  for (const store of runtime?.stores.values() ?? []) store.reset();
}

function persistModel(model: string): void {
  const store = runtime?.stores.get(model);
  if (!store?.descriptor.persist) return;
  // Rows whose scope the server never confirmed could not be shown again.
  if (store.scope === null) return;

  getPersistence()?.write(model, {
    rows: store.confirmedRows(),
    cursor: store.cursor,
    scope: store.scope,
  });
}

/** The saved rows of a model, when they carry a scope fingerprint. */
function readPersisted(
  store: SyncModelStore,
): { rows: SyncRow[]; cursor: string | null; scope: string } | null {
  if (!store.descriptor.persist) return null;
  const saved = getPersistence()?.read(store.name);
  if (!saved || typeof saved.scope !== "string" || !Array.isArray(saved.rows)) return null;
  return { rows: saved.rows, cursor: saved.cursor ?? null, scope: saved.scope };
}

/**
 * Paint persisted rows before the network answers, when that is safe: only a
 * public (`where: false`) model knows its scope before the server reports it.
 * A scoped model's saved rows wait for the first list, which reuses them only
 * when the server confirms the same scope, so a reload after a sign-out never
 * shows the previous account's rows, online or offline.
 */
export function hydrateModel(model: string): void {
  const store = getSyncStore(model);
  const saved = readPersisted(store);
  if (!saved?.rows.length) return;
  const current = store.scope ?? store.descriptor.scope ?? null;
  if (current !== null && saved.scope === current) {
    store.hydrate(saved.rows, saved.cursor, saved.scope);
  }
}

// Register for the plugin handshake: the client hook may run before or after
// this module is evaluated, so both directions are covered.
const scope = globalThis as {
  __FARM_SYNC__?: unknown;
  __FARM_SYNC_CONFIG__?: SyncRuntimeConfig;
};
scope.__FARM_SYNC__ = { start: (config: SyncRuntimeConfig) => startSyncRuntime(config) };
if (scope.__FARM_SYNC_CONFIG__) startSyncRuntime(scope.__FARM_SYNC_CONFIG__);
