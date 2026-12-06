import { describe, expect, it } from "vitest";
import { mergeFarmClientEntryStylesheets } from "../nitro/client-entry-stylesheet";

const chunk = (
  fileName: string,
  imports: string[],
  css: string[],
  extra: { entry?: string } = {},
) => ({
  type: "chunk",
  fileName,
  imports,
  viteMetadata: { importedCss: new Set(css) },
  ...(extra.entry ? { isEntry: true, name: extra.entry } : {}),
});
const asset = (fileName: string, source: string | Uint8Array) => ({
  type: "asset",
  fileName,
  source,
});

function clientBundle() {
  return {
    // A stub entry, as under strict execution order: its code and globals.css are in entry.js.
    "farm-client-h1.js": chunk("farm-client-h1.js", ["chunks/entry.js"], [], {
      entry: "farm-client",
    }),
    "chunks/entry.js": chunk(
      "chunks/entry.js",
      ["chunks/shared.js"],
      ["assets/farm-client-entry-h1.css"],
    ),
    // Shared by the root layout and a page.
    "chunks/shared.js": chunk("chunks/shared.js", [], ["assets/shared-h1.css"]),
    "chunks/page.js": chunk("chunks/page.js", ["chunks/shared.js"], ["assets/page-h1.css"]),
    "assets/farm-client-entry-h1.css": asset("assets/farm-client-entry-h1.css", "body{margin:0}"),
    "assets/shared-h1.css": asset("assets/shared-h1.css", new TextEncoder().encode(".nav{}")),
    "assets/page-h1.css": asset("assets/page-h1.css", ".page{}"),
  };
}

describe("mergeFarmClientEntryStylesheets", () => {
  it("merges the entry's stylesheets, its imports' first, and leaves the routes' alone", () => {
    const bundle = clientBundle();
    expect(mergeFarmClientEntryStylesheets(bundle, "farm-client")).toEqual({
      files: ["assets/shared-h1.css", "assets/farm-client-entry-h1.css"],
      source: ".nav{}\nbody{margin:0}",
      emitted: true,
    });
    expect(Object.keys(bundle)).not.toContain("assets/shared-h1.css");
    expect(Object.keys(bundle)).not.toContain("assets/farm-client-entry-h1.css");
    expect(Object.keys(bundle)).toContain("assets/page-h1.css");
  });

  it("merges into the entry chunk's own farm-client.css in place, keeping its name", () => {
    // Rolldown reserves a deleted asset's name: emitting farm-client.css again would write
    // farm-client2.css.
    const bundle = {
      "farm-client-h1.js": chunk("farm-client-h1.js", ["chunks/shared.js"], ["farm-client.css"], {
        entry: "farm-client",
      }),
      "chunks/shared.js": chunk("chunks/shared.js", [], ["assets/shared-h1.css"]),
      "farm-client.css": asset("farm-client.css", "body{margin:0}"),
      "assets/shared-h1.css": asset("assets/shared-h1.css", ".nav{}"),
    };
    expect(mergeFarmClientEntryStylesheets(bundle, "farm-client")).toMatchObject({
      files: ["assets/shared-h1.css", "farm-client.css"],
      emitted: false,
    });
    expect(Object.keys(bundle)).toEqual([
      "farm-client-h1.js",
      "chunks/shared.js",
      "farm-client.css",
    ]);
    expect(bundle["farm-client.css"].source).toBe(".nav{}\nbody{margin:0}");
  });

  it("takes the merged stylesheets out of every chunk's importedCss", () => {
    // Vite's preload helper adds a chunk's importedCss before a navigation runs it: a page that
    // shares a chunk with the entry would otherwise load the global CSS a second time.
    const bundle = clientBundle();
    mergeFarmClientEntryStylesheets(bundle, "farm-client");
    expect([...bundle["chunks/page.js"].viteMetadata.importedCss]).toEqual(["assets/page-h1.css"]);
    expect([...bundle["chunks/shared.js"].viteMetadata.importedCss]).toEqual([]);
  });

  it("merges the client entry module's CSS when a plugin loads it with a dynamic import", () => {
    // Module federation keeps a stub of the entry module in the entry and imports its code from
    // a bootstrap chunk, the same file with a query, outside the entry's static imports.
    const entryModule = "/app/.farm/tmp/client-entry-1/farm-client-entry.tsx";
    const bundle = {
      "farm-client-h1.js": {
        ...chunk("farm-client-h1.js", [], [], { entry: "farm-client" }),
        facadeModuleId: entryModule,
        moduleIds: [entryModule],
      },
      "chunks/bootstrap.js": {
        ...chunk("chunks/bootstrap.js", [], ["assets/farm-client-entry-h1.css"]),
        facadeModuleId: `${entryModule}?mf-entry-bootstrap`,
        moduleIds: [`${entryModule}?mf-entry-bootstrap`],
      },
      "assets/farm-client-entry-h1.css": asset("assets/farm-client-entry-h1.css", ":root{}"),
    };
    expect(mergeFarmClientEntryStylesheets(bundle, "farm-client")).toBeNull();
    expect(mergeFarmClientEntryStylesheets(bundle, "farm-client", entryModule)).toEqual({
      files: ["assets/farm-client-entry-h1.css"],
      source: ":root{}",
      emitted: true,
    });
    expect([...bundle["chunks/bootstrap.js"].viteMetadata.importedCss]).toEqual([]);
  });

  it("returns null for an entry without CSS, or a bundle without the entry", () => {
    const bundle = clientBundle();
    bundle["chunks/entry.js"].viteMetadata.importedCss.clear();
    bundle["chunks/shared.js"].viteMetadata.importedCss.clear();
    expect(mergeFarmClientEntryStylesheets(bundle, "farm-client")).toBeNull();
    expect(mergeFarmClientEntryStylesheets(clientBundle(), "other-entry")).toBeNull();
  });
});
