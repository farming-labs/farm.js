export type FarmCacheInvalidationSource = "local" | "broadcast" | "live";
export type FarmCacheInvalidationListener = (
  key: string,
  source: FarmCacheInvalidationSource,
  /** The cache that applied the invalidation already, if one did. */
  appliedBy?: object,
) => void;
export type FarmCacheTaskListener = (task: Promise<void>) => void;

export const FARM_CACHE_INVALIDATION_HEADER = "x-farm-cache-invalidations";

type FarmCacheInvalidationState = {
  listeners: Set<FarmCacheInvalidationListener>;
  taskListeners: Set<FarmCacheTaskListener>;
};

const FARM_CACHE_INVALIDATION_STATE = Symbol.for("farm.cacheInvalidationState");
const globalState = globalThis as typeof globalThis & {
  [FARM_CACHE_INVALIDATION_STATE]?: FarmCacheInvalidationState;
};

function getFarmCacheInvalidationState(): FarmCacheInvalidationState {
  return (globalState[FARM_CACHE_INVALIDATION_STATE] ??= {
    listeners: new Set(),
    taskListeners: new Set(),
  });
}

function warnFarmCacheListenerError(scope: string, error: unknown): void {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.warn(`[farm:cache] ${scope} listener failed: ${detail}`);
}

export function notifyFarmCacheInvalidation(
  key: string,
  source: FarmCacheInvalidationSource = "local",
  appliedBy?: object,
): void {
  if (typeof key !== "string" || key.length === 0) return;

  for (const listener of getFarmCacheInvalidationState().listeners) {
    // Isolate listeners: one throwing observer must not abort the remaining
    // listeners (or the rest of a multi-key batch in applyFarmCacheInvalidations)
    // and must not surface as a 500 when invalidation runs inside a request.
    try {
      listener(key, source, appliedBy);
    } catch (error) {
      warnFarmCacheListenerError("invalidation", error);
    }
  }
}

export function notifyFarmCacheTask(task: Promise<void>): void {
  for (const listener of getFarmCacheInvalidationState().taskListeners) {
    try {
      listener(task);
    } catch (error) {
      warnFarmCacheListenerError("task", error);
    }
  }
}

export function applyFarmCacheInvalidations(
  keys: unknown,
  source: FarmCacheInvalidationSource = "local",
): void {
  if (!Array.isArray(keys)) return;

  for (const key of keys) {
    if (typeof key === "string") {
      notifyFarmCacheInvalidation(key, source);
    }
  }
}

export function encodeFarmCacheInvalidations(keys: readonly string[]): string | null {
  const normalized = Array.from(
    new Set(keys.filter((key) => typeof key === "string" && key.length > 0)),
  );
  if (normalized.length === 0) return null;
  return encodeURIComponent(JSON.stringify(normalized));
}

export function decodeFarmCacheInvalidations(value: string | null | undefined): readonly string[] {
  if (!value) return [];

  try {
    const parsed = JSON.parse(decodeURIComponent(value));
    return Array.isArray(parsed)
      ? Array.from(
          new Set(parsed.filter((key): key is string => typeof key === "string" && key.length > 0)),
        )
      : [];
  } catch {
    return [];
  }
}

export function subscribeFarmCacheInvalidation(
  listener: FarmCacheInvalidationListener,
): () => void {
  const state = getFarmCacheInvalidationState();
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

export function subscribeFarmCacheTask(listener: FarmCacheTaskListener): () => void {
  const state = getFarmCacheInvalidationState();
  state.taskListeners.add(listener);
  return () => state.taskListeners.delete(listener);
}
