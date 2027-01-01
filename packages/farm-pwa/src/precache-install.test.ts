import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { generateServiceWorker } from "./build";

const HASHED = "/farm-client-h1a2b3c4d.js";
const PAGE = "/pricing/index.html";

/** Installs the worker, and returns what it cached and how it asked for each file. */
async function install(answer: (url: string) => Response) {
  const worker = generateServiceWorker({
    basePath: "/",
    cacheId: "test",
    precacheUrls: [HASHED, "/theme.css", PAGE],
    staticRoutes: { "/pricing": "pricing/index.html" },
    offlineRoute: false,
    update: "prompt",
    images: false,
  });
  const listeners = new Map<string, (event: any) => void>();
  const stored = new Map<string, Response>();
  const requested: Record<string, string | undefined> = {};
  const cache = { put: async (url: string, response: Response) => void stored.set(url, response) };
  runInNewContext(worker, {
    caches: { open: async () => cache, match: async (url: string) => stored.get(url) },
    fetch: async (url: string, init?: RequestInit) => {
      requested[url] = init?.cache;
      return answer(url);
    },
    Error,
    Response,
    URL,
    self: {
      addEventListener: (type: string, listener: (event: any) => void) =>
        listeners.set(type, listener),
      location: { origin: "https://example.test" },
    },
  });
  let installed!: Promise<unknown>;
  listeners.get("install")!({ waitUntil: (value: Promise<unknown>) => (installed = value) });
  await installed;
  return { stored, requested, listeners };
}

describe("the files that the worker precaches", () => {
  it("come from this deployment, not from the browser's HTTP cache", async () => {
    const { requested } = await install(() => new Response("file"));
    expect(requested).toEqual({
      [HASHED]: undefined,
      "/theme.css": "no-cache",
      [PAGE]: "no-cache",
    });
  });

  // Cloudflare answers /pricing/index.html with a redirect to /pricing.
  it("answer a navigation when the host redirected to the page", async () => {
    const { listeners, stored } = await install((url) =>
      Object.defineProperty(
        new Response(url, { headers: { "content-type": "text/html" } }),
        "redirected",
        { value: true },
      ),
    );
    // A script keeps its final URL, which its relative imports resolve against.
    expect(stored.get(HASHED)?.redirected).toBe(true);
    let answer!: Promise<Response>;
    listeners.get("fetch")!({
      request: { method: "GET", mode: "navigate", url: "https://example.test/pricing" },
      respondWith: (value: Promise<Response>) => (answer = value),
    });
    const response = await answer;
    expect(response.redirected).toBe(false);
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(await response.text()).toBe(PAGE);
  });

  it("fail the installation when one is missing", async () => {
    await expect(
      install((url) => new Response("", { status: url === PAGE ? 404 : 200 })),
    ).rejects.toThrow(`Could not precache ${PAGE}: 404`);
  });
});
