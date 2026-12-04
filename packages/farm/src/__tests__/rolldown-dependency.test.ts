// @vitest-environment node

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

function readManifest(file: string): {
  dependencies?: Record<string, string>;
} {
  return JSON.parse(readFileSync(file, "utf8"));
}

describe("rolldown dependency", () => {
  // `farm dev` loads rolldown through Vite and through core (the config loader, scanners and
  // transforms). When core's range lets a package manager pick a newer rolldown than the one
  // the pinned Vite accepts, every dev start loads two rolldown builds and two native bindings.
  it("asks for the rolldown range of the Vite release core pins", () => {
    const core = readManifest(require.resolve("../../package.json"));
    const vite = readManifest(require.resolve("vite/package.json"));

    expect(core.dependencies?.vite).toMatch(/^\d+\.\d+\.\d+$/);
    expect(core.dependencies?.rolldown).toBe(vite.dependencies?.rolldown);
  });
});
