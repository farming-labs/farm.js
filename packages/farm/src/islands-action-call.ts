/**
 * Islands mode's interceptor for server action calls, without the code that handles their results
 * (RFC 0013). A page of islands that calls nothing never runs the action client, the server query
 * runtime or the query cache, so they load when the page can call: on a first call, when a client
 * module creates a reference, or with the page when its markup holds one (the server lists them
 * with its other modulepreloads).
 */
import {
  setActionInterceptor,
  setActionNavigator,
  type ActionInterceptor,
} from "@farm.js/islx/client";
import { getFarmIslandsActionRequest } from "./islands-action-request";
import { beginFarmServerQueryAction } from "./server-query-call";

type FarmIslandsActionClient = typeof import("./islands-action-client");

let actionClient: Promise<FarmIslandsActionClient> | undefined;

/** The action client, imported once. After a failed import, the next call imports it again. */
export function loadFarmIslandsActionClient(): Promise<FarmIslandsActionClient> {
  return (actionClient ??= import("./islands-action-client").catch((error: unknown) => {
    actionClient = undefined;
    throw error;
  }));
}

/** Starts importing the action client for a reference the page holds, ahead of its first call. */
export function preloadFarmIslandsActionClient(): void {
  loadFarmIslandsActionClient().catch(() => {
    // The first call imports it again and rejects with the error.
  });
}

/**
 * Whether a server query made the call, for each call that has not settled. islx runs them one at a
 * time and in order, and refreshes the page before a call settles, so the first is the call it
 * refreshes for.
 */
const madeByQuery: boolean[] = [];

export const farmIslandsLazyActionInterceptor: ActionInterceptor = (call, next) => {
  // Taken when the call is made: a server query reads the call it is making at that moment.
  const invocation = beginFarmServerQueryAction(call.id, call.args);
  madeByQuery.push(invocation.owner !== undefined);
  // Sent now, in islx's order; only its result waits for the action client.
  const response = next(getFarmIslandsActionRequest());
  const answered = () => void madeByQuery.shift();
  // Its failure is handled once the action client has loaded, not reported as unhandled before.
  response.then(answered, answered);
  return loadFarmIslandsActionClient().then((client) =>
    client.completeFarmIslandsAction(invocation, response),
  );
};

type Router = {
  refresh?(options?: { scroll?: boolean }): Promise<void>;
  navigate?(href: string): Promise<void>;
};

/**
 * Whether the document is an error or not-found page. A refresh would load it again as a document,
 * and the components that made the call would lose its result.
 */
function showsStatusPage(): boolean {
  const { __FARM_PROPS__: props } = window as Window & {
    __FARM_PROPS__?: { __farmStatus?: unknown };
  };
  if (!props?.__farmStatus) return false;
  // The props stay when a client navigation goes on to an app page.
  const loaded = performance.getEntriesByType("navigation")[0]?.name;
  return loaded?.split("#")[0] === location.href.split("#")[0];
}

/**
 * Handles every action call as Farm does: server queries fill the cache, an invalidation drops what
 * it names, and the page refreshes or follows a redirect through Farm's router. Runs with the
 * islands' runtime and with a client module's first reference, since an app whose client components
 * are all pages has no islands. Safe to call more than once.
 */
export function installFarmIslandsActions(): void {
  const router = () => (window as Window & { __FARM_SPA_ROUTER__?: Router }).__FARM_SPA_ROUTER__;
  setActionInterceptor(farmIslandsLazyActionInterceptor);
  setActionNavigator({
    // A server query only reads, so it gives the page nothing new to show.
    refresh: () =>
      madeByQuery[0] || showsStatusPage() ? undefined : router()?.refresh?.({ scroll: false }),
    navigate: (href) => {
      const current = router();
      return current?.navigate ? current.navigate(href) : location.assign(href);
    },
  });
}
