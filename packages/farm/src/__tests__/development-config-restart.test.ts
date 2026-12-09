// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startDevServer } from "../server/create-server";
import { logger } from "../utils";
import { getAvailablePort } from "./dev-server-port";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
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
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("light");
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
    await vi.waitFor(() => expect(restarts).toHaveLength(1), { timeout: 30_000 });
    expect(await theme()).toBe("dark");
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
    await vi.waitFor(() => expect(restarts).toHaveLength(3), { timeout: 30_000 });
    expect(await docsTitle()).toBe("Docs four");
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
});
