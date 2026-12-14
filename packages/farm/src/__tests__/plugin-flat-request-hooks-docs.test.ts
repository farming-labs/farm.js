import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The flat request hooks are called only by the Vite dev server (vite.ts); the universal
// production runtime never calls them. Docs and JSDoc that call them "Node-only" or say they
// "remain supported" read as if Node production output runs them, which it does not.
// docs/versions/0.1 is a frozen snapshot and is intentionally not checked.
const repoRoot = path.resolve(__dirname, "../../../..");
const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");

const FLAT_REQUEST_HOOKS = [
  "beforeRequest",
  "afterResponse",
  "beforeApiHandler",
  "afterApiHandler",
];

const MIGRATION_TABLES = [
  "docs/src/app/docs/upgrading/page.md",
  "docs/src/app/docs/plugins/create-plugin/page.md",
  "PLUGIN_SYSTEM.md",
];

describe("flat request hook docs", () => {
  it("does not describe the flat request hooks as Node-only or still supported", () => {
    for (const path of [
      "docs/src/app/docs/plugins/page.md",
      "packages/farm/src/plugin.ts",
      "packages/farm/src/plugins/logger.ts",
      ...MIGRATION_TABLES,
    ]) {
      const source = read(path);
      expect(source, path).not.toContain("Node-only flat hooks");
      expect(source, path).not.toMatch(/Node-specific `beforeRequest`/);
      expect(source, path).not.toMatch(/`beforeRequest`[^.]*remain supported/);
    }
  });

  it("says the plugin guide's flat request hooks run only in farm dev", () => {
    const guide = read("docs/src/app/docs/plugins/page.md");
    const paragraph = guide
      .split("\n\n")
      .find((block) => block.startsWith("The flat request hooks"));
    expect(paragraph).toBeDefined();
    for (const hook of FLAT_REQUEST_HOOKS) expect(paragraph).toContain(`\`${hook}\``);
    expect(paragraph).toContain("run only in `farm dev`");
    expect(paragraph).toContain("`runtime.before` and `runtime.after`");
  });

  it("notes the dev-only request hooks under every migration table", () => {
    for (const path of MIGRATION_TABLES) {
      expect(read(path), path).toContain(
        "`beforeRequest`, `afterResponse`, `beforeApiHandler`, and `afterApiHandler` run only in `farm dev`;",
      );
    }
  });

  // buildStart runs only in the dev server's setup (create-server.ts), while build.before maps to
  // beforeBundle, which only farm build runs, so the table's buildStart -> build.before row moves
  // a hook between commands.
  it("notes that buildStart and build.before never run in the same command", () => {
    for (const path of MIGRATION_TABLES) {
      expect(read(path).replace(/\s+/g, " "), path).toContain(
        "`buildStart` runs only when `farm dev` starts and `build.before` runs only in `farm build`, so moving one to the other changes which command runs it. Move startup work that both commands need to `setup`, or to `dev.server` when only `farm dev` needs it.",
      );
    }
  });

  it("says which command calls the deprecated buildStart and buildEnd hooks", () => {
    const plugin = read("packages/farm/src/plugin.ts");
    for (const [hook, note] of [
      ["buildStart", "Only `farm dev` calls `buildStart`"],
      ["buildEnd", "Only `farm build` calls `buildEnd`"],
    ] as const) {
      const doc = plugin.match(new RegExp(`/\\*\\*((?:(?!\\*/)[\\s\\S])*)\\*/\\s*${hook}\\?:`));
      expect(doc?.[1], hook).toMatch(/@deprecated/);
      expect(doc?.[1].replace(/\s*\*\s*/g, " "), hook).toContain(note);
    }
  });

  it("marks each flat request hook property as dev-only in its JSDoc", () => {
    const plugin = read("packages/farm/src/plugin.ts");
    for (const hook of FLAT_REQUEST_HOOKS) {
      const doc = plugin.match(new RegExp(`/\\*\\*((?:(?!\\*/)[\\s\\S])*)\\*/\\s*${hook}\\?:`));
      expect(doc?.[1], hook).toMatch(/@deprecated/);
      expect(doc?.[1].replace(/\s*\*\s*/g, " "), hook).toContain("Only `farm dev` calls");
    }

    const logger = read("packages/farm/src/plugins/logger.ts");
    for (const hook of ["beforeRequest", "afterResponse"]) {
      const doc = logger.match(new RegExp(`/\\*\\*((?:(?!\\*/)[\\s\\S])*)\\*/\\s*${hook}\\?:`));
      expect(doc?.[1], hook).toMatch(/@deprecated/);
      expect(doc?.[1].replace(/\s*\*\s*/g, " "), hook).toContain("only `farm dev` calls");
    }
  });

  it("marks the built-in plugins' flat request callback options as dev-only", () => {
    for (const name of ["compression", "env", "headers", "redirects", "rewrites"]) {
      const source = read(`packages/farm/src/plugins/${name}.ts`);
      for (const hook of ["beforeRequest", "afterResponse"]) {
        const doc = source.match(new RegExp(`/\\*\\*((?:(?!\\*/)[\\s\\S])*)\\*/\\s*${hook}\\?:`));
        expect(doc?.[1].replace(/\s*\*\s*/g, " "), `${name}: ${hook}`).toContain(
          "only `farm dev` calls",
        );
      }
    }
  });
});
