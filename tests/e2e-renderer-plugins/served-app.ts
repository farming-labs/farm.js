import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "@playwright/test";

/** The copy of the renderer example this project's server runs (see serve.mjs). */
export async function findServedApp() {
  const prefix = `farm-renderer-plugins-${test.info().project.name}-`;
  const directories = await Promise.all(
    (await readdir(os.tmpdir()))
      .filter((name) => name.startsWith(prefix))
      .map(async (name) => {
        const directory = path.join(os.tmpdir(), name);
        return { directory, created: (await stat(directory)).birthtimeMs };
      }),
  );
  return directories.sort((a, b) => b.created - a.created)[0].directory;
}
