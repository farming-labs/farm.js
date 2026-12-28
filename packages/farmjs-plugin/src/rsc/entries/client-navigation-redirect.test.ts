import { expect, it, vi } from "vitest";
import { generateClientEntry } from "./client.js";
import type { EntryContext } from "../types.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  routesDir: "app",
  globalCssPath: undefined,
  actionsEnabled: false,
  serverActions: { allowedOrigins: [], bodySizeLimit: 500_000 },
  deploymentId: "redirect-test",
  debug: false,
};

/** Fetches `href`'s payload with the generated entry's code, which the server answers from `url`. */
async function open(href: string, url: string) {
  const entry = generateClientEntry(context);
  const start = entry.indexOf("  let pending;\n");
  const end = entry.indexOf("  // A root layout that renders <html> owns the document", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const location = new URL(href, "https://app.test");
  const setPayload = vi.fn();
  const response = Object.assign(new Response("payload"), {});
  Object.defineProperties(response, { url: { value: url }, redirected: { value: true } });
  const deps: Record<string, unknown> = {
    location,
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, target: string) => {
        location.href = new URL(target, location.href).href;
      },
    },
    lastHistoryHref: undefined,
    fetch: vi.fn(async () => response),
    debug() {},
    createFarmDeploymentRequestHeaders: () => ({}),
    farmDeploymentId: "redirect-test",
    isFarmDeploymentMismatchResponse: () => false,
    notifyRouterHistoryChange: vi.fn(),
    createFromReadableStream: async () => "payload",
    payloadScroll: new WeakMap(),
    setPayloadRef: { current: setPayload },
  };
  const refetch = new Function(...Object.keys(deps), `${entry.slice(start, end)}\nreturn refetch;`)(
    ...Object.values(deps),
  ) as (url: string) => Promise<void>;
  await refetch(location.href);
  expect(setPayload).toHaveBeenCalledWith("payload");
  return location.pathname + location.search + location.hash;
}

// fetch follows a redirect and leaves the fragment out of response.url, whatever was requested.
it.each([
  ["/old#team", "https://app.test/about.rsc", "/about#team"],
  ["/about#team", "https://app.test/about/index.rsc", "/about/#team"],
  ["/old?tab=1#team", "https://app.test/about?tab=1", "/about?tab=1#team"],
  ["/old", "https://app.test/about.rsc", "/about"],
])("shows %s, redirected to %s, at %s", async (href, url, shown) => {
  expect(await open(href, url)).toBe(shown);
});
