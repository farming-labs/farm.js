import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collection, content, files, remote } from "./index.js";

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-content-plugin-"));
  roots.push(root);
  await mkdir(path.join(root, "content"), { recursive: true });
  await writeFile(path.join(root, "content", "hello.md"), "---\ntitle: Hello\n---\nHello\n");
  return root;
}

function createPlugin() {
  return content({
    collections: {
      posts: collection({
        source: files("content/*.md"),
        schema: { parse: (value: unknown) => value as { title: string } },
      }),
    },
  });
}

describe("content plugin", () => {
  it("generates a physical server module and injects its Vite resolver first", async () => {
    const root = await createFixture();
    const plugin = createPlugin();
    const configured = await plugin.configure?.(
      {
        root,
        plugins: [plugin],
        vite: {
          optimizeDeps: { exclude: ["existing-package", "@farm.js/content/server"] },
          plugins: [{ name: "existing" }],
        },
      },
      { config: {} as never, isDev: true, isProd: false } as never,
    );
    const vitePlugin = (configured as any).vite.plugins[0];

    expect(vitePlugin.name).toBe("farm:content-runtime");
    expect((configured as any).vite.optimizeDeps.exclude).toEqual([
      "@farm.js/content/server",
      "existing-package",
    ]);
    expect(
      vitePlugin.resolveId.call(
        { environment: { name: "ssr" } },
        "@farm.js/content/server",
        "/app/src/page.tsx",
        { ssr: true },
      ),
    ).toBe(path.join(root, ".farm", "content", "server.mjs"));
    expect(() =>
      vitePlugin.resolveId.call(
        { environment: { name: "client" } },
        "@farm.js/content/server",
        "/app/src/client.tsx",
        { ssr: false },
      ),
    ).toThrow("server-only");
  });

  it("rebuilds and reloads when a content file changes", async () => {
    const root = await createFixture();
    const plugin = createPlugin();
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const vitePlugin = (configured as any).vite.plugins[0];
    let listener: ((event: string, file: string) => void) | undefined;
    const invalidateModule = vi.fn();
    const send = vi.fn();
    vitePlugin.configureServer({
      watcher: {
        on: (_event: string, callback: typeof listener) => {
          listener = callback;
        },
      },
      // Like Vite's module graph, keyed by forward-slash paths (Windows paths are not).
      moduleGraph: {
        getModulesByFile: (file: string) =>
          file === path.join(root, ".farm", "content", "server.mjs").replace(/\\/g, "/")
            ? new Set([{}])
            : undefined,
        invalidateModule,
      },
      ws: { send },
      httpServer: null,
    });

    await writeFile(path.join(root, "content", "hello.md"), "---\ntitle: Updated\n---\nUpdated\n");
    listener?.("change", path.join(root, "content", "hello.md"));
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload" }));
    expect(invalidateModule).toHaveBeenCalledOnce();

    send.mockClear();
    invalidateModule.mockClear();
    await writeFile(path.join(root, "unrelated.md"), "# Not in a collection\n");
    listener?.("add", path.join(root, "unrelated.md"));
    await writeFile(path.join(root, "content", "second.md"), "---\ntitle: Second\n---\nSecond\n");
    listener?.("add", path.join(root, "content", "second.md"));

    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload" }));
    expect(send).toHaveBeenCalledOnce();
    expect(invalidateModule).toHaveBeenCalledOnce();
  });

  it("takes the error off the screen when a remote source answers again", async () => {
    const root = await createFixture();
    let down = false;
    const fetchPosts = vi.fn(async () => {
      if (down) throw new Error("The CMS is down");
      return [{ id: "first", data: { title: "First" } }];
    });
    const plugin = content({
      collections: {
        posts: collection({
          source: remote({ name: "cms", fetch: fetchPosts, refreshInterval: 100 }),
          schema: { parse: (value: unknown) => value as { title: string } },
        }),
      },
    });
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const sent: string[] = [];
    const closers: Array<() => void> = [];
    (configured as any).vite.plugins[0].configureServer({
      watcher: { on: () => {} },
      moduleGraph: { getModulesByFile: () => undefined, invalidateModule: () => {} },
      ws: { send: (payload: { type: string }) => void sent.push(payload.type) },
      httpServer: { once: (_event: string, listener: () => void) => void closers.push(listener) },
    });
    const soon = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });
    const polls = async (count: number) => {
      const until = fetchPosts.mock.calls.length + count;
      await soon(() => expect(fetchPosts.mock.calls.length).toBeGreaterThanOrEqual(until));
    };

    try {
      await polls(2);
      expect(sent).toEqual([]);

      for (const outage of [1, 2]) {
        down = true;
        await soon(() => expect(sent).toHaveLength(outage * 2 - 1));
        await polls(2);
        down = false;
        await soon(() => expect(sent).toHaveLength(outage * 2));
        await polls(2);
      }
      expect(sent).toEqual(["error", "full-reload", "error", "full-reload"]);
    } finally {
      for (const close of closers) close();
    }
  });

  it("takes in many changed files with one rebuild", async () => {
    const root = await createFixture();
    const plugin = createPlugin();
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const vitePlugin = (configured as any).vite.plugins[0];
    let listener: ((event: string, file: string) => void) | undefined;
    const send = vi.fn();
    vitePlugin.configureServer({
      watcher: {
        on: (_event: string, callback: typeof listener) => {
          listener = callback;
        },
      },
      moduleGraph: { getModulesByFile: () => new Set(), invalidateModule: vi.fn() },
      ws: { send },
      httpServer: null,
    });
    const post = (name: string) => path.join(root, "content", `${name}.md`);

    // Like a branch switch: a file the app does not use, then posts that are new to it.
    const names = Array.from({ length: 20 }, (_, index) => `post-${index}`);
    await Promise.all(names.map((name) => writeFile(post(name), `---\ntitle: ${name}\n---\n`)));
    listener?.("add", path.join(root, "README.md"));
    for (const name of names) listener?.("add", post(name));
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload" }));

    // A later change still gets a rebuild of its own.
    await writeFile(post("post-0"), "---\ntitle: Edited\n---\n");
    listener?.("change", post("post-0"));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    const generated = await readFile(path.join(root, ".farm", "content", "server.mjs"), "utf8");
    expect(generated).toContain('"Edited"');
    expect(generated).toContain('"post-19"');
    expect(send.mock.calls).toEqual([[{ type: "full-reload" }], [{ type: "full-reload" }]]);
  });

  it("rebuilds and reloads when a referenced asset changes", async () => {
    const root = await createFixture();
    await writeFile(path.join(root, "content", "guide.pdf"), "%PDF first\n");
    await writeFile(
      path.join(root, "content", "hello.md"),
      "---\ntitle: Hello\n---\n[Guide](./guide.pdf)\n",
    );
    const plugin = content({
      collections: {
        posts: collection({
          source: files("content/*.md"),
          schema: { parse: (value: unknown) => value as { title: string } },
          assets: true,
        }),
      },
    });
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const vitePlugin = (configured as any).vite.plugins[0];
    let listener: ((event: string, file: string) => void) | undefined;
    const send = vi.fn();
    vitePlugin.configureServer({
      watcher: {
        on: (_event: string, callback: typeof listener) => {
          listener = callback;
        },
      },
      moduleGraph: {
        getModulesByFile: () => new Set(),
        invalidateModule: vi.fn(),
      },
      ws: { send },
      httpServer: null,
    });

    await writeFile(path.join(root, "content", "guide.pdf"), "%PDF changed\n");
    listener?.("change", path.join(root, "content", "guide.pdf"));

    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload" }));
  });

  it("recovers after a newly added content file is fixed", async () => {
    const root = await createFixture();
    const plugin = content({
      collections: {
        posts: collection({
          source: files("content/*.{json,md}"),
          schema: { parse: (value: unknown) => value as { title: string } },
        }),
      },
    });
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const vitePlugin = (configured as any).vite.plugins[0];
    let listener: ((event: string, file: string) => void) | undefined;
    const send = vi.fn();
    const logError = vi.fn();
    vitePlugin.configureServer({
      config: { logger: { error: logError } },
      watcher: {
        on: (_event: string, callback: typeof listener) => {
          listener = callback;
        },
      },
      moduleGraph: {
        getModulesByFile: () => new Set(),
        invalidateModule: vi.fn(),
      },
      ws: { send },
      httpServer: null,
    });

    const addedFile = path.join(root, "content", "new.json");
    await writeFile(addedFile, "{");
    listener?.("add", addedFile);
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "error" })),
    );
    // Also in the terminal: a backend-only app (renderer: false) has no browser overlay.
    expect(logError).toHaveBeenCalledWith(
      expect.stringMatching(/^\[farm:content\] /),
      expect.anything(),
    );

    send.mockClear();
    await writeFile(addedFile, JSON.stringify({ title: "Recovered" }));
    listener?.("change", addedFile);

    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload" }));
  });

  it("recovers when a missing referenced asset is created", async () => {
    const root = await createFixture();
    const plugin = content({
      collections: {
        posts: collection({
          source: files("content/*.md"),
          schema: { parse: (value: unknown) => value as { title: string } },
          assets: true,
        }),
      },
    });
    const configured = await plugin.configure?.({ root, plugins: [plugin] }, {
      config: {} as never,
      isDev: true,
      isProd: false,
    } as never);
    const vitePlugin = (configured as any).vite.plugins[0];
    let listener: ((event: string, file: string) => void) | undefined;
    const send = vi.fn();
    vitePlugin.configureServer({
      watcher: {
        on: (_event: string, callback: typeof listener) => {
          listener = callback;
        },
      },
      moduleGraph: {
        getModulesByFile: () => new Set(),
        invalidateModule: vi.fn(),
      },
      ws: { send },
      httpServer: null,
    });

    const contentFile = path.join(root, "content", "hello.md");
    const missingAsset = path.join(root, "content", "guide.pdf");
    await writeFile(contentFile, "---\ntitle: Hello\n---\n[Guide](./guide.pdf)\n");
    listener?.("change", contentFile);
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "error" })),
    );

    send.mockClear();
    await writeFile(missingAsset, "%PDF recovered\n");
    listener?.("add", missingAsset);

    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "full-reload" }));
  });

  it("rejects duplicate plugin instances", async () => {
    const root = await createFixture();
    const plugin = createPlugin();
    const other = createPlugin();
    await expect(
      plugin.configure?.({ root, plugins: [plugin, other] }, {
        config: {} as never,
        isDev: true,
        isProd: false,
      } as never),
    ).rejects.toThrow("one content() plugin instance");
  });
});
