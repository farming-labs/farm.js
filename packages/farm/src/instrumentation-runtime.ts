export type FarmInstrumentationRuntime = "nodejs" | "edge" | "bun";
export type FarmInstrumentationMode = "development" | "production" | "test";

export interface FarmInstrumentationContext {
  root: string;
  mode: FarmInstrumentationMode;
  runtime: FarmInstrumentationRuntime;
}

export type FarmInstrumentationCleanup =
  | void
  | (() => void | Promise<void>)
  | { shutdown: () => void | Promise<void> };

export interface FarmInstrumentationModule {
  register?: (
    context: FarmInstrumentationContext,
  ) => FarmInstrumentationCleanup | Promise<FarmInstrumentationCleanup>;
  shutdown?: () => void | Promise<void>;
}

export interface FarmInstrumentationLifecycle {
  start(): Promise<void>;
  shutdown(): Promise<void>;
}

// Where @opentelemetry/api 1.x keeps its global providers. A Symbol.for key, so every copy of the
// API shares it.
const OTEL_GLOBAL_API = Symbol.for("opentelemetry.js.api.1");
const OTEL_GLOBAL_APIS = ["trace", "context", "propagation", "metrics"] as const;
type OtelGlobalApi = (typeof OTEL_GLOBAL_APIS)[number];

function readOtelGlobals(): Partial<Record<OtelGlobalApi, unknown>> {
  return (
    (globalThis as Record<symbol, Partial<Record<OtelGlobalApi, unknown>>>)[OTEL_GLOBAL_API] ?? {}
  );
}

/**
 * Unregisters the OpenTelemetry globals `register()` set, if they are still the ones it set. A
 * provider's `shutdown()` leaves them registered, and the API refuses a second registration, so a
 * `register()` that runs again in this process (a `farm dev` restart) would start an SDK that
 * records nothing.
 */
async function releaseOtelGlobals(set: ReadonlyMap<OtelGlobalApi, unknown>): Promise<void> {
  const current = readOtelGlobals();
  const owned = [...set].filter(([name, value]) => current[name] === value);
  if (owned.length === 0) return;
  const api = await import("@opentelemetry/api");
  for (const [name] of owned) api[name].disable();
}

export function createFarmInstrumentationLifecycle(
  module: FarmInstrumentationModule | null | undefined,
  context: FarmInstrumentationContext,
): FarmInstrumentationLifecycle {
  let startPromise: Promise<void> | undefined;
  let shutdownPromise: Promise<void> | undefined;
  let cleanup: Exclude<FarmInstrumentationCleanup, void> | undefined;
  const otelSet = new Map<OtelGlobalApi, unknown>();

  return {
    start() {
      if (!startPromise) {
        const before = { ...readOtelGlobals() };
        const noteOtelGlobals = () => {
          const after = readOtelGlobals();
          for (const name of OTEL_GLOBAL_APIS) {
            if (after[name] !== undefined && after[name] !== before[name]) {
              otelSet.set(name, after[name]);
            }
          }
        };
        startPromise = Promise.resolve(module?.register?.(context)).then(
          (result) => {
            noteOtelGlobals();
            cleanup = result || undefined;
          },
          (error: unknown) => {
            noteOtelGlobals();
            throw error;
          },
        );
      }
      return startPromise;
    },
    shutdown() {
      if (!shutdownPromise) {
        shutdownPromise = (async () => {
          try {
            await startPromise;
          } catch {
            // A partially initialized module may still need its exported cleanup.
          }
          try {
            if (typeof cleanup === "function") {
              await cleanup();
            } else if (cleanup?.shutdown) {
              await cleanup.shutdown();
            }
          } finally {
            try {
              if (module?.shutdown) {
                await module.shutdown();
              }
            } finally {
              await releaseOtelGlobals(otelSet);
            }
          }
        })();
      }
      return shutdownPromise;
    },
  };
}

export function resolveFarmInstrumentationRuntime(preset?: string): FarmInstrumentationRuntime {
  const normalized = preset?.toLowerCase() ?? "";
  if (
    normalized.includes("cloudflare") ||
    normalized.includes("worker") ||
    normalized.includes("edge")
  ) {
    return "edge";
  }
  if (normalized.includes("bun")) return "bun";
  return "nodejs";
}
