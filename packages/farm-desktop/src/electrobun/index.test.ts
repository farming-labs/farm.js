import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { FARM_DESKTOP_PERMISSIONS, type DesktopShellContext } from "@farm.js/core/desktop";
import shell, { DEFAULT_ICON, resolveElectrobunCli } from "./index";
import { ENTITLEMENTS } from "./templates";
// Core resolves desktop.permissions before an adapter runs; the test does the same.
import { resolveFarmDesktopConfig } from "../../../farm/src/desktop/config";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function context(root: string, overrides: Partial<DesktopShellContext> = {}): DesktopShellContext {
  return {
    root,
    basePath: "",
    shellDir: path.join(root, ".farm", "output", "desktop", "shell"),
    serverDir: path.join(root, ".farm", "output", "desktop", "server"),
    desktop: {
      name: "Farm Notes",
      id: "dev.farmjs.examples.notes",
      version: "1.2.3",
      window: { width: 900, height: 700, title: "Notes", hideOnClose: false },
      shell: "electrobun",
      shellPackage: "@farm.js/desktop/electrobun",
    },
    ...overrides,
  };
}

async function generated(ctx: DesktopShellContext): Promise<Record<string, string>> {
  return Object.fromEntries(
    (await shell.generateMain(ctx)).flatMap((file) =>
      typeof file.contents === "string" ? [[file.path, file.contents]] : [],
    ),
  );
}

async function generatedIcon(ctx: DesktopShellContext): Promise<Uint8Array | string | undefined> {
  return (await shell.generateMain(ctx)).find((file) => file.path.endsWith(".png"))?.contents;
}

describe("@farm.js/desktop/electrobun", () => {
  it("is a Bun shell", () => {
    expect(shell.name).toBe("electrobun");
    expect(shell.runtime).toBe("bun");
  });

  it("generates the Electrobun config from the desktop config", async () => {
    const files = await generated(context("/app"));
    const source = files["electrobun.config.ts"];
    const config = JSON.parse(source.slice(source.indexOf("{"), source.lastIndexOf("}") + 1));
    expect(config).toEqual({
      app: { name: "Farm Notes", identifier: "dev.farmjs.examples.notes", version: "1.2.3" },
      build: {
        bun: { entrypoint: "main.ts" },
        copy: { "../server": "farm" },
        mac: { bundleCEF: false, createDmg: false, icons: "icon.iconset" },
        linux: { bundleCEF: false },
        win: { bundleCEF: false },
      },
      runtime: { exitOnLastWindowClosed: true },
    });
  });

  it("declares desktop.permissions as the macOS entitlements Electrobun maps to usage strings", async () => {
    const base = context("/app");
    const configOf = async (desktop: DesktopShellContext["desktop"]) => {
      const source = (await generated({ ...base, desktop }))["electrobun.config.ts"];
      return JSON.parse(source.slice(source.indexOf("{"), source.lastIndexOf("}") + 1));
    };

    const both = await configOf({
      ...base.desktop,
      permissions: { microphone: "Notes records voice memos.", camera: 'Scans "receipts".' },
    });
    expect(both.build.mac).toEqual({
      bundleCEF: false,
      createDmg: false,
      icons: "icon.iconset",
      entitlements: {
        "com.apple.security.device.audio-input": "Notes records voice memos.",
        "com.apple.security.device.camera": 'Scans "receipts".',
      },
    });

    const microphone = await configOf({
      ...base.desktop,
      permissions: { microphone: "Notes records voice memos." },
    });
    expect(microphone.build.mac.entitlements).toEqual({
      "com.apple.security.device.audio-input": "Notes records voice memos.",
    });

    // Location is two Info.plist keys: one for each entitlement Electrobun maps.
    const location = await configOf({
      ...base.desktop,
      permissions: { location: "Shows nearby stores.", speechRecognition: "Takes dictation." },
    });
    expect(location.build.mac.entitlements).toEqual({
      "com.apple.security.personal-information.location": "Shows nearby stores.",
      "com.apple.security.personal-information.location-when-in-use": "Shows nearby stores.",
      "com.apple.security.personal-information.speech-recognition": "Takes dictation.",
    });

    // The adapter covers exactly the permissions core accepts, in core's order, and every
    // declared sentence lands on that permission's entitlements and no other's.
    expect(Object.keys(ENTITLEMENTS)).toEqual([...FARM_DESKTOP_PERMISSIONS]);
    const every = await configOf({
      ...base.desktop,
      permissions: Object.fromEntries(
        FARM_DESKTOP_PERMISSIONS.map((key) => [key, `Needs ${key}.`]),
      ),
    });
    expect(every.build.mac.entitlements).toEqual(
      Object.fromEntries(
        FARM_DESKTOP_PERMISSIONS.flatMap((key) =>
          (ENTITLEMENTS[key] ?? []).map((name) => [name, `Needs ${key}.`]),
        ),
      ),
    );
    const names = Object.values(ENTITLEMENTS).flat();
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(FARM_DESKTOP_PERMISSIONS.length);

    // Undeclared, or from a core that resolves no permissions: the config is unchanged.
    const unchanged = (await generated(base))["electrobun.config.ts"];
    expect(unchanged).not.toContain("entitlements");
    const empty = (await generated({ ...base, desktop: { ...base.desktop, permissions: {} } }))[
      "electrobun.config.ts"
    ];
    expect(empty).toBe(unchanged);
  });

  it("writes the same entitlements for a permission written as { description }", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-desktop-permissions-"));
    roots.push(root);
    const configFor = async (permissions: Record<string, unknown>) =>
      (
        await generated(
          context(root, {
            desktop: resolveFarmDesktopConfig(
              { name: "Notes", id: "com.example.notes", permissions } as never,
              root,
            ),
          }),
        )
      )["electrobun.config.ts"];
    const sentences = Object.fromEntries(
      FARM_DESKTOP_PERMISSIONS.map((key) => [key, ` Needs ${key}. `]),
    );
    const objects = Object.fromEntries(
      FARM_DESKTOP_PERMISSIONS.map((key) => [key, { description: ` Needs ${key}. ` }]),
    );
    expect(await configFor(objects)).toBe(await configFor(sentences));
    expect(await configFor({ camera: { description: "Scans receipts." } })).toContain(
      '"com.apple.security.device.camera": "Scans receipts."',
    );
  });

  it("starts the server through start() and opens the window at the handshake", async () => {
    const files = await generated(context("/app", { basePath: "/notes" }));
    const main = files["main.ts"];
    const output = ts.transpileModule(main, {
      reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    expect(output.diagnostics).toEqual([]);
    expect(main).toContain('from "electrobun/main"');
    expect(main).toContain("const { start } = await import(entry);");
    expect(main).toContain("start({ secret, handshakeToken, dataDir })");
    expect(main).toContain("Utils.paths.userData");
    expect(main).toContain('"serverEntry": "farm/server/index.mjs"');
    expect(main).toContain('"basePath": "/notes"');
    expect(main).toContain('const HANDSHAKE_PATH = "/__farm/desktop/handshake";');
    expect(main).toContain('setNavigationRules(["^*", farm.origin + "/*"])');
    // Page content gets no Electrobun RPC (Electrobun defaults to sandbox: false).
    expect(/new BrowserWindow\(\{([^}]|\{[^}]*\})*\}\)/.exec(main)?.[0]).toMatch(
      /\n  sandbox: true,\n/,
    );
    expect(main).toContain("Utils.openExternal(url)");
    expect(main).toContain('Electrobun.events.on("before-quit"');
    // The token never reaches the shell's logs.
    expect(main).not.toMatch(/console\.log\([^)]*handshakeToken/);
    expect(main).toContain("const farmDesktopHooks = {};");
  });

  it("closes the window before draining the server on quit", async () => {
    const main = (await generated(context("/app")))["main.ts"];
    const quit = main.slice(main.indexOf('Electrobun.events.on("before-quit"'));
    // The window's open streams end with it, so the drain doesn't wait them out.
    expect(quit.indexOf("win.close();")).toBeGreaterThan(-1);
    expect(quit.indexOf("win.close();")).toBeLessThan(quit.indexOf(".stop()"));
    // Closing the last window asks to quit again; that second request starts nothing new.
    expect(main).toContain('win.on("close", () => {');
    expect(quit).toContain("if (stopping) return;");
  });

  it("closes the window by default, and hides it with desktop.window.hideOnClose", async () => {
    const closes = (await generated(context("/app")))["main.ts"];
    expect(closes).toContain('"hideOnClose": false');

    const base = context("/app");
    const desktop = { ...base.desktop, window: { ...base.desktop.window, hideOnClose: true } };
    const main = (await generated({ ...base, desktop }))["main.ts"];
    const output = ts.transpileModule(main, {
      reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    expect(output.diagnostics).toEqual([]);
    expect(main).toContain('"hideOnClose": true');
    // Closing hides the window unless the app is quitting; the Dock icon shows it again.
    expect(main).toContain('win.on("will-close"');
    expect(main).toContain("event.response = { allow: false };");
    expect(main).toContain("win.hide();");
    expect(main).toContain('Electrobun.events.on("reopen", () => win.show());');
  });

  it("imports src/desktop.ts relative to the shell project", async () => {
    const files = await generated(context("/app", { hooksFile: "/app/src/desktop.ts" }));
    expect(files["main.ts"]).toContain(
      'import farmDesktopHooks from "../../../../src/desktop.ts";',
    );
    expect(files["main.ts"]).toContain("await farmDesktopHooks.onReady?.(");
  });

  it("writes the Farm icon into the icon set unless the app sets desktop.icon", async () => {
    const files = (await shell.generateMain(context("/app"))).map((file) => file.path);
    expect(files).toContain("icon.iconset/icon_512x512@2x.png");
    expect(Buffer.from((await generatedIcon(context("/app"))) as Uint8Array)).toEqual(
      await readFile(DEFAULT_ICON),
    );

    const root = await mkdtemp(path.join(os.tmpdir(), "farm-electrobun-"));
    roots.push(root);
    const icon = path.join(root, "app-icon.png");
    await writeFile(icon, "app icon bytes");
    const base = context(root);
    const appIcon = await generatedIcon({ ...base, desktop: { ...base.desktop, icon } });
    expect(Buffer.from(appIcon as Uint8Array).toString()).toBe("app icon bytes");
  });

  it("says how to install electrobun when it is missing", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-electrobun-"));
    roots.push(root);
    await writeFile(path.join(root, "package.json"), "{}");
    expect(() => resolveElectrobunCli(root)).toThrow(/pnpm add -D electrobun/);
    const cli = path.join(root, "node_modules", "electrobun", "bin", "electrobun.cjs");
    await mkdir(path.dirname(cli), { recursive: true });
    await writeFile(cli, "");
    expect(resolveElectrobunCli(path.join(root, "nested"))).toBe(cli);
  });
});
