// @vitest-environment node
import { spawn } from "node:child_process";
import nativeFs, { writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, onTestFailed, vi } from "vitest";
import { startDevServer } from "../server/create-server";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {});
});

// Counts how often the config module is evaluated, per project. A test can have the next
// evaluation save another version of the file: an edit made while a restart loads the config.
const config = (theme: string) => `import fs from "node:fs";
const loads = Symbol.for("farm-config-loads:" + process.cwd());
globalThis[loads] = (globalThis[loads] ?? 0) + 1;
const rewrite = Symbol.for("farm-config-rewrite");
if (globalThis[rewrite]) {
  const { file, text } = globalThis[rewrite];
  globalThis[rewrite] = undefined;
  fs.writeFileSync(file, text);
}
export default {
  images: { provider: "none" },
  theme: { default: ${JSON.stringify(theme)} },
};
`;

async function createProject() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-restart-")));
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  );
  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  for (const name of ["react", "react-dom"]) {
    await fs.symlink(
      await fs.realpath(path.join(packageRoot, "node_modules", name)),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  await fs.writeFile(path.join(root, "package.json"), '{"private":true,"type":"module"}');
  await fs.writeFile(path.join(root, "farm.config.ts"), config("dark"));
  await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
  await fs.writeFile(
    path.join(root, "src", "app", "layout.tsx"),
    "export default function Layout({ children }) { return <>{children}</>; }",
  );
  await fs.writeFile(
    path.join(root, "src", "app", "page.tsx"),
    "export default function Page() { return <main>config restart</main>; }",
  );
  return root;
}

type DevServer = Awaited<ReturnType<typeof startDevServer>>;

async function start(root: string) {
  const port = await getAvailablePort();
  const restarts: DevServer[] = [];
  const server = await startDevServer({ root }, port, {
    restartOnConfigChange: true,
    onRestart: (next) => restarts.push(next),
  });
  cleanups.push(() => (restarts.at(-1) ?? server).close());
  const theme = async () => {
    const html = await (await fetch(`http://localhost:${port}/`)).text();
    return /data-theme="([^"]+)"/.exec(html)?.[1];
  };
  // Chokidar drops a second write to one file within its throttle on some platforms, so the
  // tests report each edit to the watcher themselves, as chokidar would.
  const editConfig = async (source: string) => {
    const file = path.join(root, "farm.config.ts");
    await fs.writeFile(file, source);
    (restarts.at(-1) ?? server).watcher.emit("change", file);
  };
  return { server, port, restarts, theme, editConfig };
}

/**
 * Runs `startDevServer` with restarts in a process of its own, holding the server it returned:
 * a server started after a close keeps that process running. The process emits an edit to the
 * config on "edited", closes its server on "close", and requests `/api/slow` on "request".
 */
async function startDevProcess(root: string) {
  const file = path.join(root, "farm.config.ts");
  const startFile = path.join(root, "start.mjs");
  await fs.writeFile(
    startFile,
    `import { startDevServer } from ${JSON.stringify(
      pathToFileURL(path.join(packageRoot, "dist", "server.mjs")).href,
    )};
const server = await startDevServer({ root: process.cwd() }, 0, {
  restartOnConfigChange: true,
  onRestart: () => console.log("farm:test:restarted"),
});
const { port } = server.httpServer.address();
process.on("message", async (message) => {
  if (message === "edited") server.watcher.emit("change", ${JSON.stringify(file)});
  if (message === "request") void fetch(\`http://localhost:\${port}/api/slow\`).catch(() => {});
  if (message === "close") {
    await server.close();
    process.send("farm:test:closed");
    // Messages sent after the close still arrive, as a load or a request may wait for one, but
    // the channel no longer holds the process.
    process.channel.unref();
    // Names what still holds the process if it outlives the close.
    setTimeout(() => console.log("farm:test:alive", process.getActiveResourcesInfo()), 5_000).unref();
  }
});
process.send("farm:test:ready");
`,
  );
  const child = spawn(process.execPath, [startFile], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  cleanups.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGKILL");
    await exited;
  });
  let output = "";
  let step = "start";
  child.on("message", (message) => (step = String(message)));
  onTestFailed(() => console.log(`The dev server process, last at "${step}":\n${output}`));
  const read = (chunk: Buffer) => (output += String(chunk));
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  /** Resolves once the process prints `text`; fails if it exits first. */
  const printed = (text: string) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        if (!output.includes(text)) return;
        child.stdout.off("data", check);
        child.stderr.off("data", check);
        resolve();
      };
      child.stdout.on("data", check);
      child.stderr.on("data", check);
      check();
      void exited.then((code) =>
        reject(new Error(`The dev server process exited with ${code} before printing "${text}"`)),
      );
    });
  /** Waits for a message from the process, which must be sent after this is called. */
  const received = (expected: string) => {
    const message = new Promise<void>((resolve) =>
      child.on("message", (message) => message === expected && resolve()),
    );
    return () =>
      Promise.race([
        message,
        exited.then((code) => {
          throw new Error(`The dev server process exited with ${code} before "${expected}"`);
        }),
      ]);
  };
  const ready = received("farm:test:ready");
  await ready();
  return {
    send: (message: string) => child.send(message),
    received,
    printed,
    exited,
    output: () => output,
  };
}

/** Has the next config evaluation save `text` as the config: an edit made during a load. */
const rewriteConfigDuringLoad = (root: string, text: string) => {
  (globalThis as Record<symbol, unknown>)[Symbol.for("farm-config-rewrite")] = {
    file: path.join(root, "farm.config.ts"),
    text,
  };
};

const configLoads = () =>
  (globalThis as Record<symbol, number | undefined>)[
    Symbol.for(`farm-config-loads:${process.cwd()}`)
  ] ?? 0;

describe("development server on a Farm config edit", () => {
  it("ignores a save that leaves the config unchanged, from the first one on", async () => {
    const root = await createProject();
    const infos: string[] = [];
    vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => {
      infos.push(args.map(String).join(" "));
    });
    const { restarts, theme, editConfig } = await start(root);

    await editConfig(config("dark"));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(restarts).toHaveLength(0);
    expect(infos.join("\n")).not.toContain("Restarting the dev server");
    expect(await theme()).toBe("dark");
  }, 90_000);

  it("evaluates the edited config once per restart", async () => {
    const root = await createProject();
    const { restarts, editConfig } = await start(root);
    const before = configLoads();

    await editConfig(config("light"));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(configLoads() - before).toBe(1);
  }, 90_000);

  it("restarts on the same port and serves the edited config (#3324)", async () => {
    const root = await createProject();
    const { server, port, restarts, theme, editConfig } = await start(root);
    expect(await theme()).toBe("dark");

    await editConfig(config("light"));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });

    const address = restarts[0]!.httpServer?.address();
    expect(typeof address === "object" && address?.port).toBe(port);
    expect(restarts[0]).not.toBe(server);
    expect(await theme()).toBe("light");
  }, 90_000);

  it("keeps the running server for a config that fails to load, then applies the fix", async () => {
    const root = await createProject();
    const errors: string[] = [];
    vi.spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const { restarts, theme, editConfig } = await start(root);

    await editConfig("export default {\n  theme: { default: 'light' \n");
    await vi.waitFor(() => expect(errors.join("\n")).toContain("keeps the previous config"), {
      timeout: 30_000,
    });
    expect(restarts).toHaveLength(0);
    expect(await theme()).toBe("dark");

    await editConfig(config("light"));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
  }, 90_000);
  it("applies an edit saved while a restart loads the config", async () => {
    const root = await createProject();
    const { restarts, theme, editConfig } = await start(root);
    // The restart reads "light", and the file becomes "dark" again before the new server's
    // watcher is ready, so no watcher reports that save.
    rewriteConfigDuringLoad(root, `${config("dark")}// saved during the load\n`);

    await editConfig(config("light"));
    await vi.waitFor(() => expect(restarts).toHaveLength(2), { timeout: 30_000 });
    expect(await theme()).toBe("dark");
  }, 90_000);

  it("applies an edit saved while the first server loads the config", async () => {
    const root = await createProject();
    rewriteConfigDuringLoad(root, `${config("light")}// saved during the first load\n`);
    const { restarts, theme } = await start(root);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
  }, 90_000);

  it("waits for a save in place to write the file before it restarts", async () => {
    const root = await createProject();
    const { restarts, theme, editConfig } = await start(root);

    // An editor that saves in place empties the file, then writes it. The watcher can report the
    // emptied file and drop the write as a second change within its throttle.
    await editConfig("");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(restarts).toHaveLength(0);
    expect(await theme()).toBe("dark");

    await fs.writeFile(path.join(root, "farm.config.ts"), config("light"));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
  }, 90_000);

  it("reports a rejected config again after the file went back to the loaded one", async () => {
    const root = await createProject();
    const errors: string[] = [];
    vi.spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const { restarts, editConfig } = await start(root);
    const rejections = () => errors.filter((error) => error.includes("failed to load")).length;

    await editConfig("export default {\n");
    await vi.waitFor(() => expect(rejections()).toBe(1), { timeout: 30_000 });
    await editConfig(config("dark"));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await editConfig("export default {\n");
    await vi.waitFor(() => expect(rejections()).toBe(2), { timeout: 30_000 });
    expect(restarts).toHaveLength(0);
  }, 90_000);

  it("comes back after a failed start, a broken save and a fix", async () => {
    const root = await createProject();
    const errors: string[] = [];
    vi.spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const { restarts, theme, editConfig } = await start(root);
    const app = path.join(root, "src", "app");
    const saved = path.join(root, "app-saved");

    // The edited config loads, but the new server cannot start without an app directory.
    await fs.rename(app, saved);
    await editConfig(config("light"));
    await vi.waitFor(() => expect(errors.join("\n")).toContain("did not restart"), {
      timeout: 30_000,
    });

    // No server watches the config now. A save that does not load must keep the wait going.
    await fs.writeFile(path.join(root, "farm.config.ts"), "export default {\n");
    await vi.waitFor(() => expect(errors.join("\n")).toContain("failed to load"), {
      timeout: 30_000,
    });

    await fs.rename(saved, app);
    await fs.writeFile(path.join(root, "farm.config.ts"), config("light"));
    // A watcher can report the broken save twice. If the fix is saved while that report's config
    // loads, the server starts with it and restarts once more: wait for what it serves in the end.
    await vi.waitFor(() => expect(restarts).not.toHaveLength(0), { timeout: 30_000 });
    await vi.waitFor(async () => expect(await theme()).toBe("light"), { timeout: 30_000 });
  }, 90_000);

  it("keeps polling for a fix when native watches fail during a restart", async () => {
    const root = await createProject();
    vi.stubEnv("CHOKIDAR_USEPOLLING", "1");
    const { restarts, theme, editConfig } = await start(root);
    const app = path.join(root, "src", "app");
    const saved = path.join(root, "app-saved");
    const errors = vi.spyOn(logger, "error").mockImplementation(() => {});
    const watch = vi.spyOn(nativeFs, "watch").mockImplementation(() => {
      throw new Error("Native notifications unavailable");
    });

    await fs.rename(app, saved);
    await editConfig(config("light"));
    await vi.waitFor(
      () => expect(errors).toHaveBeenCalledWith(expect.stringContaining("did not restart")),
      { timeout: 30_000 },
    );
    const reads = vi.spyOn(fs, "readFile");
    const file = path.join(root, "farm.config.ts");
    // Save after the initial check for changes made while the new server was starting.
    await vi.waitFor(
      () => expect(reads.mock.calls.filter(([name]) => name === file).length).toBeGreaterThan(1),
      { timeout: 5_000 },
    );
    watch.mockRestore();
    reads.mockRestore();
    await fs.rename(saved, app);
    await fs.writeFile(file, config("dark"));
    await vi.waitFor(() => expect(restarts).not.toHaveLength(0), { timeout: 30_000 });
    await vi.waitFor(async () => expect(await theme()).toBe("dark"), { timeout: 30_000 });
  }, 90_000);

  it("retries after a failed start for an edit saved before the retry watched", async () => {
    const root = await createProject();
    const errors: string[] = [];
    vi.spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const { restarts, theme, editConfig } = await start(root);
    const app = path.join(root, "src", "app");
    const saved = path.join(root, "app-saved");
    const failures = () => errors.filter((error) => error.includes("did not restart")).length;

    await fs.rename(app, saved);
    // Saved while the restart that is about to fail loads the config, before anything watches.
    rewriteConfigDuringLoad(root, `${config("light")}// saved before the retry watched\n`);
    await editConfig(config("light"));
    await vi.waitFor(() => expect(failures()).toBe(2), { timeout: 30_000 });

    await fs.rename(saved, app);
    await fs.writeFile(path.join(root, "farm.config.ts"), config("dark"));
    // As above, the fix can start the server and restart it once more.
    await vi.waitFor(() => expect(restarts).not.toHaveLength(0), { timeout: 30_000 });
    await vi.waitFor(async () => expect(await theme()).toBe("dark"), { timeout: 30_000 });
  }, 90_000);
  it("applies a .env edit to the config and server code", async () => {
    const root = await createProject();
    await fs.writeFile(path.join(root, ".env"), "FARM_RESTART_THEME=dark\n");
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      config("dark").replace('"dark"', "process.env.FARM_RESTART_THEME"),
    );
    cleanups.push(async () => delete process.env.FARM_RESTART_THEME);
    const { server, restarts, theme } = await start(root);
    expect(await theme()).toBe("dark");

    const file = path.join(root, ".env");
    await fs.writeFile(file, "FARM_RESTART_THEME=light\n");
    server.watcher.emit("change", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
    expect(process.env.FARM_RESTART_THEME).toBe("light");
  }, 90_000);
  it("waits for a save in place to write a .env file the config needs", async () => {
    const root = await createProject();
    const file = path.join(root, ".env");
    await fs.writeFile(file, "FARM_RESTART_THEME=dark\n");
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      `if (!process.env.FARM_RESTART_THEME) throw new Error("FARM_RESTART_THEME is required");\n${config(
        "dark",
      ).replace('"dark"', "process.env.FARM_RESTART_THEME")}`,
    );
    cleanups.push(async () => delete process.env.FARM_RESTART_THEME);
    const errors: string[] = [];
    vi.spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const { server, restarts, theme } = await start(root);

    // As an editor saves: it empties the file, then writes it. The write is not reported here, as
    // the watcher drops a second change within its throttle.
    await fs.writeFile(file, "");
    server.watcher.emit("change", file);
    await new Promise((resolve) => setTimeout(resolve, 100));
    writeFileSync(file, "FARM_RESTART_THEME=light\n");

    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
    expect(errors).toEqual([]);
  }, 90_000);
  it("applies a .env file that was saved empty", async () => {
    const root = await createProject();
    const file = path.join(root, ".env");
    await fs.writeFile(file, "FARM_RESTART_THEME=dark\n");
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      config("dark").replace('"dark"', 'process.env.FARM_RESTART_THEME ?? "light"'),
    );
    cleanups.push(async () => delete process.env.FARM_RESTART_THEME);
    const { server, restarts, theme } = await start(root);
    expect(await theme()).toBe("dark");

    await fs.writeFile(file, "");
    server.watcher.emit("change", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
  }, 90_000);
  it("skips Vite's restart for every event a .env edit reports, before or after the server closes", async () => {
    const root = await createProject();
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      // Counts the restarts that reach Vite, and holds Vite's watcher handler, which calls the
      // restart once its plugins' watchChange hooks settle, until the test releases it.
      `const restarts = Symbol.for("farm-test-vite-restarts");
const hold = Symbol.for("farm-test-watch-hold");
export default {
  images: { provider: "none" },
  theme: { default: process.env.FARM_RESTART_THEME ?? "dark" },
  vite: {
    plugins: [{
      name: "test:vite-restarts",
      configureServer: {
        order: "pre",
        handler(server) {
          server.restart = async () => {
            globalThis[restarts] = (globalThis[restarts] ?? 0) + 1;
          };
        },
      },
      watchChange: () => globalThis[hold],
    }],
  },
};
`,
    );
    const viteRestarts = () =>
      (globalThis as Record<symbol, number | undefined>)[Symbol.for("farm-test-vite-restarts")] ??
      0;
    const holdWatchChange = () => {
      let release!: () => void;
      (globalThis as Record<symbol, unknown>)[Symbol.for("farm-test-watch-hold")] =
        new Promise<void>((resolve) => (release = resolve));
      return () => {
        (globalThis as Record<symbol, unknown>)[Symbol.for("farm-test-watch-hold")] = undefined;
        release();
      };
    };
    cleanups.push(async () => {
      delete process.env.FARM_RESTART_THEME;
      delete (globalThis as Record<symbol, unknown>)[Symbol.for("farm-test-vite-restarts")];
      delete (globalThis as Record<symbol, unknown>)[Symbol.for("farm-test-watch-hold")];
    });
    const errors: string[] = [];
    vi.spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const { server, restarts, theme } = await start(root);
    const file = path.join(root, ".env");

    // Creating a file reports two events, so Vite calls the restart twice.
    let release = holdWatchChange();
    await fs.writeFile(file, "FARM_RESTART_THEME=light\n");
    server.watcher.emit("add", file);
    server.watcher.emit("change", file);
    release();
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
    expect(viteRestarts()).toBe(0);

    // Vite calls the restart after Farm.js closed the server for the edit.
    release = holdWatchChange();
    await fs.writeFile(file, "FARM_RESTART_THEME=dark\n");
    restarts[0]!.watcher.emit("change", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(2), { timeout: 30_000 });
    release();
    expect(await theme()).toBe("dark");
    expect(viteRestarts()).toBe(0);
    expect(errors.filter((error) => error.includes("Cannot restart"))).toEqual([]);
  }, 90_000);
  it("applies an edit to a module the config imports", async () => {
    const root = await createProject();
    const themeFile = path.join(root, "theme.ts");
    await fs.writeFile(themeFile, 'export const theme = "dark";\n');
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      'import { theme } from "./theme";\nexport default { images: { provider: "none" }, theme: { default: theme } };\n',
    );
    const { server, restarts, theme } = await start(root);
    expect(await theme()).toBe("dark");

    await fs.writeFile(themeFile, 'export const theme = "light";\n');
    server.watcher.emit("change", themeFile);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
  }, 90_000);
  it("applies an edit to the docs config or a module it imports", async () => {
    const root = await createProject();
    await fs.mkdir(path.join(root, "docs"));
    await fs.writeFile(path.join(root, "docs", "page.md"), "# Docs home\n");
    const titleFile = path.join(root, "docs-title.ts");
    await fs.writeFile(titleFile, 'export const title = "Docs one";\n');
    const docsConfigFile = path.join(root, "docs.config.ts");
    const docsConfig = (title: string) =>
      `export default { entry: "docs", contentDir: "docs", nav: { title: ${title} } };\n`;
    await fs.writeFile(
      docsConfigFile,
      `import { title } from "./docs-title";\n${docsConfig("title")}`,
    );
    const { server, port, restarts } = await start(root);
    const docsTitle = async () => {
      const response = await fetch(`http://localhost:${port}/api/docs?format=config`);
      return ((await response.json()) as { config?: { nav?: { title?: string } } }).config?.nav
        ?.title;
    };
    expect(await docsTitle()).toBe("Docs one");

    await fs.writeFile(titleFile, 'export const title = "Docs two";\n');
    server.watcher.emit("change", titleFile);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await docsTitle()).toBe("Docs two");

    await fs.writeFile(docsConfigFile, docsConfig('"Docs three"'));
    restarts[0]!.watcher.emit("change", docsConfigFile);
    await vi.waitFor(() => expect(restarts).toHaveLength(2), { timeout: 30_000 });
    expect(await docsTitle()).toBe("Docs three");

    // Moving the docs config to docs.json, a name the config load also looks for.
    const docsJsonFile = path.join(root, "docs.json");
    await fs.rm(docsConfigFile);
    await fs.writeFile(
      docsJsonFile,
      JSON.stringify({ entry: "docs", contentDir: "docs", nav: { title: "Docs four" } }),
    );
    restarts[1]!.watcher.emit("unlink", docsConfigFile);
    restarts[1]!.watcher.emit("add", docsJsonFile);
    // The move is two edits, and the server can restart for each: wait for what it serves in the end.
    await vi.waitFor(async () => expect(await docsTitle()).toBe("Docs four"), { timeout: 30_000 });
  }, 120_000);
  it("tells a server it closes for a restart which config the next server runs", async () => {
    const root = await createProject();
    const key = Symbol.for(`farm-restart-next-config:${root}`);
    type RecordedServer = {
      __farmRestarting?: boolean;
      __farmNextConfig?: { plugins: Array<{ name: string }> };
    };
    const servers = () => ((globalThis as Record<symbol, unknown>)[key] ?? []) as RecordedServer[];
    cleanups.push(async () => delete (globalThis as Record<symbol, unknown>)[key]);
    // A plugin that records each dev server it runs in, as `convex()` keeps the one it got.
    const recorderConfig = (withRecorder: boolean, theme: string) => `export default {
  images: { provider: "none" },
  theme: { default: ${JSON.stringify(theme)} },
  plugins: ${withRecorder ? `[{ name: "test:recorder", dev: { server(server) { (globalThis[Symbol.for(${JSON.stringify(`farm-restart-next-config:${root}`)})] ??= []).push(server); } } }]` : "[]"},
};
`;
    const pluginNames = (server: RecordedServer | undefined) =>
      server?.__farmNextConfig?.plugins.map((plugin) => plugin.name);
    await fs.writeFile(path.join(root, "farm.config.ts"), recorderConfig(true, "dark"));
    const { restarts, editConfig } = await start(root);
    expect(servers()).toHaveLength(1);

    await editConfig(recorderConfig(true, "light"));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(servers()[0]?.__farmRestarting).toBe(true);
    expect(pluginNames(servers()[0])).toContain("test:recorder");

    await editConfig(recorderConfig(false, "light"));
    await vi.waitFor(() => expect(restarts).toHaveLength(2), { timeout: 30_000 });
    expect(servers()).toHaveLength(2);
    expect(servers()[1]?.__farmRestarting).toBe(true);
    expect(pluginNames(servers()[1])).not.toContain("test:recorder");
  }, 90_000);
  it("names the file whose edit it applies when the last report names another", async () => {
    const root = await createProject();
    const infos: string[] = [];
    vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => {
      infos.push(args.map(String).join(" "));
    });
    const themeFile = path.join(root, "theme.ts");
    await fs.writeFile(themeFile, 'export const theme = "dark";\n');
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      'import { theme } from "./theme";\nexport default { images: { provider: "none" }, theme: { default: theme } };\n',
    );
    const { server, restarts } = await start(root);

    // A late report of a config save the server already loaded, with the module saved since.
    await fs.writeFile(themeFile, 'export const theme = "light";\n');
    server.watcher.emit("change", path.join(root, "farm.config.ts"));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(infos).toContain("theme.ts changed. Restarting the dev server...");
    expect(infos.join("\n")).not.toContain("farm.config.ts changed");
  }, 90_000);
  it("runs an instrumentation file again when it or a module it imports changes", async () => {
    const root = await createProject();
    const infos: string[] = [];
    vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => {
      infos.push(args.map(String).join(" "));
    });
    const key = Symbol.for(`farm-restart-instrumentation:${root}`);
    const registered = () => (globalThis as Record<symbol, unknown[] | undefined>)[key] ?? [];
    cleanups.push(async () => delete (globalThis as Record<symbol, unknown>)[key]);
    const labelFile = path.join(root, "src", "label.ts");
    const instrumentationFile = path.join(root, "src", "instrumentation.ts");
    const { server, restarts } = await start(root);
    expect(registered()).toEqual([]);

    // Created while the server runs.
    await fs.writeFile(labelFile, 'export const label = "one";\n');
    await fs.writeFile(
      instrumentationFile,
      `import { label } from "./label";\nconst key = Symbol.for(${JSON.stringify(`farm-restart-instrumentation:${root}`)});\nexport function register() { (globalThis[key] ??= []).push(label); }\n`,
    );
    server.watcher.emit("add", instrumentationFile);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(registered()).toEqual(["one"]);

    // A module only the instrumentation file imports. Vitest's module runner drops the `?t=`
    // query the loader adds and serves the first bundle again, so this checks that the server
    // restarted for the edit and registered again; Node imports the new bundle.
    await fs.writeFile(labelFile, 'export const label = "two";\n');
    restarts[0]!.watcher.emit("change", labelFile);
    await vi.waitFor(() => expect(restarts).toHaveLength(2), { timeout: 30_000 });
    expect(infos).toContain("src/label.ts changed. Restarting the dev server...");
    expect(registered()).toHaveLength(2);
  }, 90_000);

  it("keeps the running server for an instrumentation file that fails to load, then applies the fix", async () => {
    const root = await createProject();
    const errors: string[] = [];
    vi.spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const instrumentationFile = path.join(root, "src", "instrumentation.ts");
    await fs.writeFile(instrumentationFile, "export function register() {}\n");
    const { server, restarts, theme } = await start(root);

    await fs.writeFile(instrumentationFile, "export function register( {\n");
    server.watcher.emit("change", instrumentationFile);
    await vi.waitFor(
      () =>
        expect(errors.join("\n")).toContain(
          "src/instrumentation.ts changed, but the instrumentation file failed to load, so the dev server keeps running the previous one",
        ),
      { timeout: 30_000 },
    );
    expect(await theme()).toBe("dark");
    expect(restarts).toHaveLength(0);

    await fs.writeFile(instrumentationFile, "export async function register() {}\n");
    server.watcher.emit("change", instrumentationFile);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("dark");
  }, 90_000);

  it("watches a module the instrumentation file imports from outside the app root, from the first server on", async () => {
    const root = await createProject();
    const shared = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "farm-config-restart-shared-")),
    );
    cleanups.push(() =>
      fs.rm(shared, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    const labelFile = path.join(shared, "label.ts");
    await fs.writeFile(labelFile, 'export const label = "one";\n');
    const specifier = path
      .relative(path.join(root, "src"), labelFile)
      .replace(/\.ts$/, "")
      .split(path.sep)
      .join("/");
    await fs.writeFile(
      path.join(root, "src", "instrumentation.ts"),
      `import { label } from ${JSON.stringify(specifier)};\nexport function register() { void label; }\n`,
    );
    const { server, restarts } = await start(root);

    await vi.waitFor(() => expect(Object.keys(server.watcher.getWatched())).toContain(shared), {
      timeout: 10_000,
    });
    await fs.writeFile(labelFile, 'export const label = "two";\n');
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
  }, 90_000);
  it("moves to the port an edited config names when no port was passed", async () => {
    const root = await createProject();
    const [first, second] = [await getAvailablePort(), await getAvailablePort()];
    const withPort = (port: number) =>
      config("dark").replace(
        "export default {",
        `export default {\n  vite: { server: { port: ${port} } },`,
      );
    const file = path.join(root, "farm.config.ts");
    await fs.writeFile(file, withPort(first));
    const restarts: DevServer[] = [];
    const server = await startDevServer({ root }, undefined, {
      restartOnConfigChange: true,
      onRestart: (next) => restarts.push(next),
    });
    cleanups.push(() => (restarts.at(-1) ?? server).close());
    const portOf = (next: DevServer) => {
      const address = next.httpServer?.address();
      return typeof address === "object" && address ? address.port : undefined;
    };
    expect(portOf(server)).toBe(first);

    await fs.writeFile(file, withPort(second));
    server.watcher.emit("change", file);
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(portOf(restarts[0]!)).toBe(second);
    expect((await fetch(`http://localhost:${second}/`)).status).toBe(200);
  }, 90_000);
  it("starts no server after the caller closes the running one while an edit loads", async () => {
    const root = await createProject();
    const dev = await startDevProcess(root);
    const loading = dev.received("farm:test:loading");

    // The edited config waits, mid-load, until the server is being closed.
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      `process.send("farm:test:loading");
await new Promise((resolve) => process.on("message", (message) => message === "release" && resolve()));
export default { images: { provider: "none" }, theme: { default: "light" } };
`,
    );
    dev.send("edited");
    await loading();
    const closed = dev.received("farm:test:closed");
    dev.send("close");
    // The load finishes after the close has.
    await closed();
    dev.send("release");

    await Promise.race([dev.exited, dev.printed("Restarting the dev server")]);
    expect(dev.output()).not.toContain("Restarting the dev server");
    expect(dev.output()).not.toContain("farm:test:restarted");
    expect(await dev.exited).toBe(0);
  }, 90_000);

  it("starts no server after the caller closes the one a restart is replacing", async () => {
    const root = await createProject();
    await fs.mkdir(path.join(root, "src", "app", "api", "slow"), { recursive: true });
    await fs.writeFile(
      path.join(root, "src", "app", "api", "slow", "route.ts"),
      `export async function GET() {
  await new Promise((resolve) => process.on("message", (message) => message === "respond" && resolve()));
  return new Response("slow");
}
`,
    );
    const dev = await startDevProcess(root);
    dev.send("request");
    // The restart waits for that request before it closes the server the process holds.
    await fs.writeFile(path.join(root, "farm.config.ts"), config("light"));
    dev.send("edited");
    await dev.printed("Waiting for 1 request to finish before the dev server restarts");
    dev.send("close");
    dev.send("respond");

    await Promise.race([dev.exited, dev.printed("farm:test:restarted")]);
    expect(dev.output()).not.toContain("farm:test:restarted");
    expect(await dev.exited).toBe(0);
  }, 90_000);

  it("ends the wait after a failed restart when the caller closes its server", async () => {
    const root = await createProject();
    const dev = await startDevProcess(root);
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      config("light").replace(
        "export default {",
        `export default {
  vite: { plugins: [{ name: "fails", configureServer() { throw new Error("no server"); } }] },`,
      ),
    );
    dev.send("edited");
    await dev.printed("The dev server did not restart after farm.config.ts changed");
    dev.send("close");

    // Without a server, the restarts wait for the next edit; the close ends that wait.
    expect(await dev.exited).toBe(0);
    expect(dev.output()).not.toContain("farm:test:restarted");
  }, 90_000);

  it("closes the running server when the caller closes the one it first received", async () => {
    const root = await createProject();
    const { server, port, restarts, editConfig } = await start(root);

    await editConfig(config("light"));
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    await server.close();

    await expect(fetch(`http://localhost:${port}/`)).rejects.toThrow();
  }, 90_000);
});
