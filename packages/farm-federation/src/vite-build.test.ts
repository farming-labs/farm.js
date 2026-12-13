import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveFederationOptions } from "./config";
import { createFarmFederationVitePlugins } from "./vite";

// In a build, upstream replaces each client entry with a wrapper that starts the federation
// runtime and then imports the entry's own code. The Farm.js islands entry hands names to the
// modules it loads later (its router and page root), and those import them from the entry.
let root: string;

beforeAll(async () => {
  // Upstream returns no plugins under a test runner unless told otherwise.
  vi.stubEnv("MFE_VITE_NO_TEST_ENV_CHECK", "true");
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "farm-federation-build-")));
  await writeFile(path.join(root, "package.json"), '{"name":"host","type":"module"}');
  await writeFile(
    path.join(root, "entry.js"),
    [
      'export const greeting = "entry-greeting";',
      "globalThis.entryRuns = (globalThis.entryRuns ?? 0) + 1;",
      'import("./later.js").then((module) => module.run());',
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "later.js"),
    [
      'import { greeting } from "./entry";',
      "export function run() {",
      "  globalThis.laterGreeting = greeting;",
      "}",
      "",
    ].join("\n"),
  );
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const options = resolveFederationOptions(
  {
    name: "host",
    types: false,
    shared: false,
    remotes: { shop: "http://localhost:9/mf-manifest.json" },
  },
  { name: "react", dedupe: ["react"] },
);

async function buildFixture(outDir: string, plugins: unknown[]) {
  await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: plugins as never,
    build: {
      outDir,
      minify: false,
      rolldownOptions: { input: { main: path.join(root, "entry.js") } },
    },
  });
  const assets = path.join(root, outDir, "assets");
  const files = (await readdir(assets)).filter((file) => file.endsWith(".js"));
  const chunks = await Promise.all(
    files.map(async (file) => ({ file, code: await readFile(path.join(assets, file), "utf8") })),
  );
  // The entry's side effect, which the build keeps in every copy of the entry's code.
  const entryCode = chunks.filter((chunk) => chunk.code.includes("globalThis.entryRuns"));
  const later = chunks.find((chunk) => chunk.code.includes("globalThis.laterGreeting"));
  return { entryCode, later };
}

describe("federation production build", () => {
  it("lets a module the entry loads import from the entry", async () => {
    const { entryCode, later } = await buildFixture(
      "dist-wrapped",
      createFarmFederationVitePlugins(options),
    );

    // One copy of the entry's code: the module it loads shares it instead of running it again.
    expect(entryCode).toHaveLength(1);
    expect(later?.code).toContain(`./${entryCode[0]!.file}`);
  }, 60_000);

  it("leaves imports of an entry upstream did not wrap alone", async () => {
    // Upstream returns no plugins under a test runner, among other cases it skips the wrapper.
    const { entryCode, later } = await buildFixture(
      "dist-unwrapped",
      createFarmFederationVitePlugins(options, () => []),
    );

    expect(entryCode).toHaveLength(1);
    expect(later?.code).toContain(`./${entryCode[0]!.file}`);
  }, 60_000);
});
