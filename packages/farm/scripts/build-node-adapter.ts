import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const NITRO_NOTICES = "THIRD-PARTY-LICENSES.md.gz";

/**
 * Bundles the Node server adapter that `dist` ships (src/nitro/node-adapter.ts), and returns the
 * directories of the npm packages in it, whose licenses must ship with the code.
 */
export async function buildNodeAdapter(packageRoot: string): Promise<Set<string>> {
  await promisify(execFile)(
    process.execPath,
    [path.join(packageRoot, "scripts", "build-node-adapter-app.mjs")],
    { cwd: packageRoot, maxBuffer: 64 * 1024 * 1024 },
  );
  const adapterDir = path.join(packageRoot, "dist", "node-adapter");
  const { adapters } = JSON.parse(
    await fs.readFile(path.join(adapterDir, "manifest.json"), "utf8"),
  ) as { adapters: Record<string, { packages: { name: string; dependencies: number[] }[] }> };

  const nitro = await findPackage("nitro", packageRoot);
  // Nitro inlines more packages in its own files, and publishes their notices.
  await fs.copyFile(
    path.join(nitro, "dist", NITRO_NOTICES),
    path.join(adapterDir, `NITRO-${NITRO_NOTICES}`),
  );
  const directories = new Set([nitro]);
  for (const { packages } of Object.values(adapters)) {
    const visit = async (index: number, directory: string): Promise<void> => {
      for (const next of packages[index]!.dependencies) {
        const dependency = await findPackage(packages[next]!.name, directory);
        if (directories.has(dependency)) continue;
        directories.add(dependency);
        await visit(next, dependency);
      }
    };
    await visit(0, nitro);
  }
  return directories;
}

async function findPackage(name: string, from: string): Promise<string> {
  const searched = createRequire(path.join(await fs.realpath(from), "package.json")).resolve.paths(
    name,
  );
  for (const nodeModules of searched ?? []) {
    const directory = path.join(nodeModules, name);
    if (await fs.stat(path.join(directory, "package.json")).catch(() => null)) {
      return fs.realpath(directory);
    }
  }
  throw new Error(`Cannot find the package ${name} from ${from}.`);
}
