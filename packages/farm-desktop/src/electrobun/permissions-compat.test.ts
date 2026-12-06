import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DesktopShellContext } from "@farm.js/core/desktop";
import { resolveFarmDesktopConfig } from "../../../farm/src/desktop/config";
import { FARM_DESKTOP_PERMISSIONS } from "../../../farm/src/desktop/permissions";
import { createElectrobunConfig } from "./templates";

// The snapshots were written by the adapter and core from before `desktop.permissions` took
// objects, so a config of sentences must keep producing exactly this electrobun.config.ts.

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const CASES: Record<string, Record<string, string> | undefined> = {
  none: undefined,
  some: { microphone: "Notes records voice memos.", location: "Tags a note with where it is." },
  every: Object.fromEntries(
    FARM_DESKTOP_PERMISSIONS.map((name) => [name, ` Needs ${name} for "notes" & <more>. `]),
  ),
};

describe("desktop.permissions written as sentences", () => {
  for (const [name, permissions] of Object.entries(CASES)) {
    it(`writes the same electrobun.config.ts as before: ${name}`, async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "farm-desktop-permissions-"));
      roots.push(root);
      const desktop = resolveFarmDesktopConfig(
        { name: "Notes", id: "com.example.notes", version: "1.0.0", permissions } as never,
        root,
      );
      const config = createElectrobunConfig({
        root,
        basePath: "",
        shellDir: path.join(root, ".farm", "output", "desktop", "shell"),
        serverDir: path.join(root, ".farm", "output", "desktop", "server"),
        desktop,
      } as DesktopShellContext);
      await expect(config).toMatchFileSnapshot(
        `__snapshots__/permissions-compat/${name}.electrobun.config.txt`,
      );
    });
  }
});
