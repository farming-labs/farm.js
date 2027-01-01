/**
 * Convert URLSearchParams into the object handed to routes as `search` /
 * `searchParams`: single keys stay strings and repeated keys collect into
 * arrays, in order. The dev renderer, the production SSR entry, the SPA
 * page-data endpoint, and the generated client hydration runtime all share
 * this helper so every environment agrees on one representation.
 */
export function searchParamsToObject(
  searchParams: URLSearchParams,
): Record<string, string | string[] | undefined> {
  const output: Record<string, string | string[] | undefined> = {};

  searchParams.forEach((value, key) => {
    // Keys come from the request URL. Writing "__proto__" onto a plain object
    // replaces its prototype instead of adding an entry, so a crafted query
    // string could reshape the object handed to pages and workflow handlers.
    // The API route helper (entriesToObject in api/runtime.ts) already skips
    // these names; keep both representations consistent.
    if (key === "__proto__" || key === "constructor" || key === "prototype") return;
    const existing = Object.prototype.hasOwnProperty.call(output, key) ? output[key] : undefined;
    if (existing !== undefined) {
      if (Array.isArray(existing)) {
        existing.push(value);
      } else {
        output[key] = [existing, value];
      }
    } else {
      output[key] = value;
    }
  });

  return output;
}

/** Page and layout `searchParams`: a promise (Farm's contract) whose query keys also read directly. */
export type FarmSearchParams<TSearch = Record<string, string | string[] | undefined>> =
  // `any` stays `any`: an untyped context (`ProgrammaticRouteDataCacheContext<any, …>`) must still
  // fit a typed one, as a plain `Promise<any>` did.
  0 extends 1 & TSearch ? any : Promise<TSearch> & Readonly<TSearch>;

// Promise members, and names an object must never own as data.
const RESERVED_SEARCH_KEYS = new Set([
  "then",
  "catch",
  "finally",
  "__proto__",
  "constructor",
  "prototype",
]);

/** Where React notes what it knows of a promise that `use()` reads. */
const REACT_PROMISE_KEYS = ["status", "value", "reason"];

/**
 * Lets `use(searchParams)` read a query with keys of those names. React took `?status=open` for its
 * own note and waited for the promise again and again, without end. It gets its answer here, at
 * reads that only `use()` makes (React 19.0 to 19.3), and `searchParams.status` stays what the
 * query says.
 */
function answerReact(promise: object, search: Record<string, unknown>): void {
  // `use()` looks for `then`, reads `status`, and follows the promise, all in one go. Then it reads
  // `status` again, and `value`.
  let state: "then" | "status" | "answer" | undefined;
  const during = (next: typeof state) => {
    if (!state) queueMicrotask(() => (state = undefined));
    state = next;
  };
  function then(this: Promise<unknown>, onFulfilled?: () => void, onRejected?: () => void) {
    // How React follows a promise whose status is text, which it takes for its own.
    if (state === "status" && onFulfilled === onRejected) state = "answer";
    else if (state === "then") state = undefined;
    return Promise.prototype.then.call(this, onFulfilled, onRejected);
  }
  // oxlint-disable-next-line unicorn/no-thenable -- it is a promise.
  Object.defineProperty(promise, "then", {
    get() {
      if (!state) during("then");
      return then;
    },
  });
  // Both stay enumerable where the query has them.
  Object.defineProperty(promise, "status", {
    configurable: false,
    get() {
      const { status } = search;
      if (state === "then") {
        state = status === "fulfilled" || status === "rejected" ? "answer" : "status";
      }
      return state === "answer" ? "fulfilled" : status;
    },
    set() {
      // React starts to follow a promise whose status is no text.
      if (state !== "status") throw new TypeError("searchParams is read-only");
      state = "answer";
    },
  });
  Object.defineProperty(promise, "value", {
    configurable: false,
    get() {
      const isAnswer = state === "answer";
      state = undefined;
      return isAnswer ? search : search.value;
    },
  });
}

/**
 * The `searchParams` a page receives: `await searchParams` (Farm's typed contract) and
 * `searchParams.key` (as the RSC engine passes it, a plain object) both read the query, so a
 * page works on either engine. `then`, `catch` and `finally` are read only with `await`.
 */
export function createFarmSearchParams<TSearch extends object>(
  search: TSearch,
): FarmSearchParams<TSearch> {
  const query = search as Record<string, unknown>;
  const promise = Promise.resolve(search) as unknown as FarmSearchParams<TSearch>;
  for (const key of Object.keys(search)) {
    if (RESERVED_SEARCH_KEYS.has(key)) continue;
    Object.defineProperty(promise, key, {
      value: query[key],
      enumerable: true,
      // `answerReact` defines these again.
      configurable: key === "status" || key === "value",
    });
  }
  if (REACT_PROMISE_KEYS.some((key) => key in query)) answerReact(promise, query);
  return promise;
}
