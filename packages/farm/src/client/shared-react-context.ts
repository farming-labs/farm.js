import type React from "react";

/**
 * A context named `name` that every copy of this module shares, one per React copy on the page: an
 * island's root and the hooks in the app's code can come from different bundles.
 */
export function getSharedReactContext<T>(
  ReactRuntime: typeof React,
  name: string,
  defaultValue: T,
): React.Context<T> {
  const key = Symbol.for(name);
  const shared = globalThis as typeof globalThis &
    Record<symbol, WeakMap<object, React.Context<T>> | undefined>;
  const contexts = (shared[key] ??= new WeakMap());
  const existing = contexts.get(ReactRuntime.createElement);
  if (existing) return existing;

  const context = ReactRuntime.createContext(defaultValue);
  contexts.set(ReactRuntime.createElement, context);
  return context;
}
