// Bundles the Node server adapter that the package ships (src/nitro/node-adapter.ts), by building
// an app that adds nothing of its own with the package's own `farm build`. Started by
// build-node-adapter.ts, in a process of its own because it loads the package that was just built.
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Inside the package, so that the app resolves `@farm.js/core` to it.
const root = path.join(packageRoot, ".tmp-node-adapter");
const { build, resolveConfig } = await import("../dist/index.mjs");

for (const name of Object.keys(process.env)) {
  if (/^NITRO_|COMPATIBILITY_DATE$/.test(name)) delete process.env[name];
}
const adapterDir = path.join(packageRoot, "dist/node-adapter");
await rm(adapterDir, { recursive: true, force: true });
await rm(root, { recursive: true, force: true });
try {
  await mkdir(path.join(root, "src/app"), { recursive: true });
  await writeFile(
    path.join(root, "src/app/page.tsx"),
    "export default function Page() {\n  return <h1>Farm.js</h1>;\n}\n",
  );
  // The server entry differs with image optimization: off (sharp is not installed), installed but
  // unused, and in use.
  for (const provider of ["none", undefined, "node"]) {
    const config = await resolveConfig(
      { root, images: provider ? { provider } : {} },
      "production",
    );
    await build(config, { root, preset: "node-server", nodeAdapterTemplateDir: adapterDir });
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
