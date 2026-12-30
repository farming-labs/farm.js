import { afterEach, describe, expect, it, vi } from "vitest";
import { generateRscEntry } from "./rsc.js";
import { generateSsrEntry } from "./ssr.js";
import type { EntryContext } from "../types.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  routesDir: "app",
  globalCssPath: undefined,
  actionsEnabled: false,
  serverActions: { allowedOrigins: [], bodySizeLimit: 500_000 },
  deploymentId: "test",
  debug: false,
};

type ClientModule = Promise<unknown> & { status?: string; value?: unknown };

/** The emitted withClientModules(), which reads modules with `load`. */
function loadWithClientModules(load: (id: string) => ClientModule) {
  vi.stubGlobal("__vite_rsc_client_require__", load);
  const entry = generateSsrEntry(context);
  const start = entry.indexOf("const readyClientModules = new Set();");
  const end = entry.indexOf("/** Collect Node stream", start);
  expect(start).toBeGreaterThan(-1);
  return new Function(`${entry.slice(start, end)}; return withClientModules;`)() as (
    stream: ReadableStream<string>,
    clientModules: string[],
  ) => ReadableStream<string>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the client modules of an RSC render", () => {
  it("are loaded before the row that uses them, which React then reads as it renders", async () => {
    const finish = new Map<string, () => void>();
    const modules = new Map<string, ClientModule>();
    const load = vi.fn((id: string) => {
      const module = modules.get(id) ?? new Promise((resolve) => finish.set(id, () => resolve(id)));
      modules.set(id, module);
      return module;
    });
    const withClientModules = loadWithClientModules(load);

    // The render names a module, then sends its row.
    const clientModules: string[] = [];
    let send!: ReadableStreamDefaultController<string>;
    const reader = withClientModules(
      new ReadableStream<string>({ start: (controller) => void (send = controller) }),
      clientModules,
    ).getReader();
    send.enqueue("root");
    expect(await reader.read()).toEqual({ done: false, value: "root" });

    clientModules.push("/note.tsx", "/note.tsx");
    send.enqueue("note");
    let row: unknown;
    const read = reader.read().then((result) => (row = result.value));
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith("/note.tsx"));
    expect(row).toBeUndefined();
    finish.get("/note.tsx")!();
    await read;
    expect(row).toBe("note");
    // React reads a module so marked without waiting for it.
    expect(modules.get("/note.tsx")).toMatchObject({ status: "fulfilled", value: "/note.tsx" });

    load.mockClear();
    clientModules.push("/note.tsx");
    send.enqueue("again");
    send.close();
    expect(await reader.read()).toEqual({ done: false, value: "again" });
    expect((await reader.read()).done).toBe(true);
    expect(load).not.toHaveBeenCalled();
  });

  it("leave a module that fails to load for React to report", async () => {
    const withClientModules = loadWithClientModules(() => Promise.reject(new Error("missing")));
    const stream = new ReadableStream<string>({
      start(controller) {
        controller.enqueue("row");
        controller.close();
      },
    });
    const reader = withClientModules(stream, ["/missing.tsx"]).getReader();
    expect(await reader.read()).toEqual({ done: false, value: "row" });
  });

  it("are named by every render that becomes HTML, in production", () => {
    const entry = generateRscEntry(context);
    const renders = entry.match(/const rscStream = renderToReadableStream\(/g)!;
    expect(renders).toHaveLength(3);
    expect(
      entry.match(/onClientReference: \(\{ id \}\) => clientModules\.push\(id\)/g),
    ).toHaveLength(3);
    expect(entry.match(/ssr\.renderHTML\(\{ payload, rscStream, clientModules \}/g)).toHaveLength(
      3,
    );

    const development = { ...context, development: true };
    expect(generateRscEntry(development)).not.toContain("clientModules");
    expect(generateSsrEntry(development)).not.toContain("lientModules");
  });
});
