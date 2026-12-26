/**
 * Whether Svelte is taking over the server's HTML. Svelte has no public way to ask, and its
 * `hydrate()` is synchronous, so the client entry sets this around the call. The bindings are
 * another bundle, so the flag is on `globalThis`.
 */
const HYDRATING = Symbol.for("farm.js.svelte.hydrating");

type HydrationGlobal = typeof globalThis & { [HYDRATING]?: boolean };

export function isFarmSvelteHydrating(): boolean {
  return (globalThis as HydrationGlobal)[HYDRATING] === true;
}

export function whileFarmSvelteHydrates<T>(hydrate: () => T): T {
  (globalThis as HydrationGlobal)[HYDRATING] = true;
  try {
    return hydrate();
  } finally {
    (globalThis as HydrationGlobal)[HYDRATING] = false;
  }
}
