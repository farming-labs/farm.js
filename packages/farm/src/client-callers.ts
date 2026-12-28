/**
 * The typed API and integration callers of `@farm.js/core/client`, and `createStore`, without its
 * React client. Server code gets React client references from that entry, which it cannot call, so
 * the RSC pipeline imports these from here for it.
 */
import type { Store, StoreState } from "./store";
import { createStoreInstance } from "./store-core";

export * from "./api-client";
export {
  createIntegrationApi,
  createIntegrationClient,
  createIntegrationClients,
  createIntegrations,
  createIntegrationServerClient,
  getIntegrationAPIManifest,
  IntegrationClientError,
  integrationClients,
  integrationsClient,
  integrationsServer,
} from "./integration-client";

/**
 * `createStore()` for a module the server shares with the browser. Server components have no
 * hooks, so `use()` and the field accessors say where to call them.
 */
export function createStore<T extends StoreState, TMethods extends Record<string, any> = {}>(
  initialState: T,
  extend?: (store: Store<T>) => TMethods,
): Store<T, TMethods> {
  return createStoreInstance(initialState, extend, () => () => {
    throw new Error(
      "[Farm.js] A store's use() is a React hook, which server components cannot call. " +
        "Call it in a client component, or read the value with get().",
    );
  }) as unknown as Store<T, TMethods>;
}
