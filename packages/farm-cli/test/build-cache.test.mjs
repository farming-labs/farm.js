import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");
const { FARM_BUILD_CACHE: _ignored, ...baseEnv } = process.env;
const REUSED = "Reused the previous build";
const NODE_DEPLOY = '{ target: "node", outputDir: "out" }';

async function makeApp(root, routeSource, { config = "", deploy = NODE_DEPLOY } = {}) {
  await mkdir(path.join(root, "src/app/api/value"), { recursive: true });
  // Nitro resolves through the app's own @farm.js/core, as in an installed project.
  await mkdir(path.join(root, "node_modules/@farm.js"), { recursive: true });
  await symlink(
    path.resolve(testDir, "../../farm"),
    path.join(root, "node_modules/@farm.js/core"),
    "junction",
  );
  await writeFile(
    path.join(root, "package.json"),
    '{ "name": "build-cache-app", "type": "module" }\n',
  );
  await writeFile(
    path.join(root, "farm.config.mjs"),
    `export default { renderer: false, telemetry: false, images: { provider: "none" },${config} deploy: ${deploy} };\n`,
  );
  await writeFile(path.join(root, "src/app/api/value/route.js"), routeSource);
}

async function farmBuild(root, env = {}) {
  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    [cliBin, "build", "--root", root],
    { env: { ...baseEnv, FARM_TELEMETRY_DISABLED: "1", ...env } },
  );
  return `${stdout}\n${stderr}`;
}

async function outputIncludes(dir, text) {
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    if ((await readFile(file, "utf8")).includes(text)) return true;
  }
  return false;
}

// The Node adapter bundles the server for `node`; Nitro bundles it for the other targets.
for (const { target, deploy, outputDir } of [
  { target: "node", deploy: NODE_DEPLOY, outputDir: "out" },
  { target: "vercel", deploy: '{ target: "vercel" }', outputDir: ".vercel/output" },
]) {
  test(`reuses an unchanged ${target} build by default and rebuilds when a bundled package changes`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-cache-"));
    const output = path.join(root, outputDir);

    try {
      // Left external by the SSR bundle, so the server bundle is the one that reads the package.
      await makeApp(
        root,
        'import { value } from "cache-probe";\nexport function GET() { return new Response(value); }\n',
        { config: ' vite: { ssr: { external: ["cache-probe"] } },', deploy },
      );
      const probeDir = path.join(root, "node_modules/cache-probe");
      const probeEntry = path.join(probeDir, "index.mjs");
      await mkdir(probeDir, { recursive: true });
      await writeFile(
        path.join(probeDir, "package.json"),
        '{ "name": "cache-probe", "type": "module", "exports": "./index.mjs" }\n',
      );
      await writeFile(probeEntry, 'export const value = "cache-probe-1";\n');
      // Installed packages are older than the build that reads them.
      const installedAt = new Date(Date.now() - 60 * 60 * 1000);
      await utimes(probeEntry, installedAt, installedAt);

      // Core's dist is a module the build reads: a build within 2 s of rebuilding core writes no
      // manifest, so the second build would not be reused.
      assert.doesNotMatch(await farmBuild(root), new RegExp(REUSED));
      assert.match(await farmBuild(root), new RegExp(REUSED));
      assert.ok(await outputIncludes(output, "cache-probe-1"));

      // Same size, so only the stamp the build recorded for the package file can tell.
      await writeFile(probeEntry, 'export const value = "cache-probe-2";\n');
      assert.doesNotMatch(await farmBuild(root), new RegExp(REUSED));
      assert.ok(await outputIncludes(output, "cache-probe-2"));
      assert.ok(!(await outputIncludes(output, "cache-probe-1")));

      assert.doesNotMatch(await farmBuild(root, { FARM_BUILD_CACHE: "0" }), new RegExp(REUSED));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("rebuilds when a package farm.config imports returns new redirects", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-cache-config-package-"));
  // Stands in for a CMS: the redirects come from the network, so no file the build reads changes.
  let destination = "/cms-destination-1";
  const cms = http.createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify([{ source: "/old", destination, permanent: false }]));
  });
  await new Promise((resolve) => cms.listen(0, "127.0.0.1", resolve));

  try {
    await makeApp(root, 'export function GET() { return new Response("ok"); }\n', {
      config: " redirects: cmsRedirects,",
    });
    const configFile = path.join(root, "farm.config.mjs");
    await writeFile(
      configFile,
      `import { cmsRedirects } from "cms-redirects";\n${await readFile(configFile, "utf8")}`,
    );
    const packageDir = path.join(root, "node_modules/cms-redirects");
    const packageEntry = path.join(packageDir, "index.mjs");
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      path.join(packageDir, "package.json"),
      '{ "name": "cms-redirects", "type": "module", "exports": "./index.mjs" }\n',
    );
    await writeFile(
      packageEntry,
      `export async function cmsRedirects() {\n  const response = await fetch("http://127.0.0.1:${cms.address().port}/redirects");\n  return response.json();\n}\n`,
    );
    const installedAt = new Date(Date.now() - 60 * 60 * 1000);
    await utimes(packageEntry, installedAt, installedAt);

    await farmBuild(root);
    assert.match(await farmBuild(root), new RegExp(REUSED));
    assert.ok(await outputIncludes(path.join(root, "out"), "/cms-destination-1"));

    destination = "/cms-destination-2";
    assert.doesNotMatch(await farmBuild(root), new RegExp(REUSED));
    assert.ok(await outputIncludes(path.join(root, "out"), "/cms-destination-2"));
    assert.ok(!(await outputIncludes(path.join(root, "out"), "/cms-destination-1")));
  } finally {
    await new Promise((resolve) => cms.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test("rebuilds when a module imported from outside the app changes", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-cache-outside-"));
  const root = path.join(base, "app");
  const shared = path.join(base, "shared/value.mjs");

  try {
    await mkdir(path.dirname(shared), { recursive: true });
    await writeFile(shared, 'export const value = "outside-value-1";\n');
    await makeApp(
      root,
      'import { value } from "../../../../../shared/value.mjs";\nexport function GET() { return new Response(value); }\n',
    );

    await farmBuild(root);
    await farmBuild(root);
    assert.ok(await outputIncludes(path.join(root, "out"), "outside-value-1"));

    await writeFile(shared, 'export const value = "outside-value-2";\n');
    assert.doesNotMatch(await farmBuild(root), new RegExp(REUSED));
    assert.ok(await outputIncludes(path.join(root, "out"), "outside-value-2"));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("reuses a node build after its server started and wrote V8's compile cache", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-cache-compile-cache-"));
  const serverDir = path.join(root, "out/server");

  try {
    await makeApp(root, 'export function GET() { return new Response("served"); }\n');
    await farmBuild(root);
    // The build compiled the server into the cache its first start reads.
    const built = await readdir(path.join(serverDir, ".compile-cache"), { recursive: true });
    assert.ok(built.length > 0);
    assert.match(await farmBuild(root), new RegExp(REUSED));

    // `node out/server/index.mjs` keeps V8's code cache inside the output it starts from.
    const port = await new Promise((resolve) => {
      const probe = http.createServer().listen(0, "127.0.0.1", () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
      });
    });
    const env = { ...baseEnv, PORT: String(port), HOST: "127.0.0.1" };
    delete env.NODE_COMPILE_CACHE;
    delete env.NODE_DISABLE_COMPILE_CACHE;
    const server = spawn(process.execPath, [path.join(serverDir, "index.mjs")], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    const exited = new Promise((resolve) => server.on("exit", resolve));
    try {
      await new Promise((resolve, reject) => {
        const onData = (chunk) => {
          log += chunk;
          if (log.includes("Listening on")) resolve();
        };
        server.stdout.on("data", onData);
        server.stderr.on("data", onData);
        exited.then((code) => reject(new Error(`the built server exited with ${code}: ${log}`)));
      });
      const response = await fetch(`http://127.0.0.1:${port}/api/value`);
      assert.equal(await response.text(), "served");
    } finally {
      server.kill();
      await exited;
    }
    assert.ok((await readdir(path.join(serverDir, ".compile-cache"))).length > 0);

    assert.match(await farmBuild(root), new RegExp(REUSED));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
