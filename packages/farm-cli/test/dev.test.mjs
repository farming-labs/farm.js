import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire, register } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const cliBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/farm.js");

const loadedCliRuntime = () =>
  Object.keys(require.cache).filter((file) => /[\\/]internal[\\/]cli-runtime\.c?js$/.test(file));

test("loading `farm dev` leaves the CLI's copy of core unloaded", () => {
  // The server loads core's ES modules; the CLI runtime would be a second, CommonJS copy.
  require("../dist/dev.js");
  assert.deepEqual(loadedCliRuntime(), []);
});

test("`farm dev` still checks React Server Components packages when core asks", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-cli-dev-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  // Core's dev server calls the check only for `serverComponents`; this stand-in
  // for `@farm.js/core/server` calls it for any app.
  const server = path.join(dir, "core-server.mjs");
  await fs.writeFile(
    server,
    "export async function startDevServer(config, port, options) {\n" +
      "  return options.ensureServerComponentsPackages(\n" +
      '    { serverComponents: { mode: "rsc" } },\n' +
      "    config.root,\n" +
      "  );\n" +
      "}\n",
  );
  const hooks = path.join(dir, "hooks.mjs");
  await fs.writeFile(
    hooks,
    `export async function resolve(specifier, context, next) {\n` +
      `  if (specifier === "@farm.js/core/internal/dev-server" || specifier === "@farm.js/core/server") {\n` +
      `    return { url: ${JSON.stringify(pathToFileURL(server).href)}, shortCircuit: true };\n` +
      `  }\n` +
      `  return next(specifier, context);\n` +
      `}\n`,
  );
  register(pathToFileURL(hooks).href);
  await fs.writeFile(path.join(dir, "package.json"), '{"name":"rsc-app","private":true}');
  await fs.writeFile(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  await fs.mkdir(path.join(dir, "node_modules", "@farm.js", "core"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "node_modules", "@farm.js", "core", "package.json"),
    '{"name":"@farm.js/core","version":"0.1.40"}',
  );

  // CI never changes dependencies, so the check reports the missing packages instead.
  const saved = Object.fromEntries(
    ["CI", "FARM_SKIP_RSC_INSTALL", "FARM_SERVER_COMPONENTS_MODE"].map((key) => [
      key,
      process.env[key],
    ]),
  );
  process.env.CI = "1";
  delete process.env.FARM_SKIP_RSC_INSTALL;
  delete process.env.FARM_SERVER_COMPONENTS_MODE;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const { startDevServer } = require("../dist/dev.js");
  await assert.rejects(
    startDevServer({ root: dir }),
    /CI does not change dependencies: run `pnpm add @farm\.js\/plugin/,
  );
  assert.equal(loadedCliRuntime().length, 1);
});

test("`farm dev` runs the app's own @farm.js/core when it differs from the CLI's", async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-cli-dev-core-")));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, "package.json"), '{"name":"app","private":true}');
  // The app installed another core release than the one the CLI depends on.
  const core = path.join(dir, "node_modules", "@farm.js", "core");
  await fs.mkdir(path.join(core, "dist"), { recursive: true });
  await fs.writeFile(
    path.join(core, "package.json"),
    JSON.stringify({
      name: "@farm.js/core",
      version: "0.0.0-app",
      // A fallback array, as `exports` allows.
      exports: { "./server": [{ types: "./dist/server.d.ts", import: "./dist/server.mjs" }] },
    }),
  );
  await fs.writeFile(
    path.join(core, "dist", "server.mjs"),
    "export async function startDevServer(config, port) {\n" +
      '  return { core: "app", root: config.root, port };\n' +
      "}\n",
  );
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));

  const { startDevServer } = require("../dist/dev.js");
  assert.deepEqual(await startDevServer({ root: dir }, 4321), {
    core: "app",
    root: dir,
    port: 4321,
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /app's @farm\.js\/core 0\.0\.0-app/);
});

test("`farm dev` reports a failed start once", async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "farm-cli-dev-fail-")));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../farm"),
    path.join(dir, "node_modules", "@farm.js", "core"),
    "junction",
  );
  await fs.writeFile(path.join(dir, "package.json"), '{"name":"app","type":"module"}');
  await fs.writeFile(
    path.join(dir, "farm.config.mjs"),
    'throw new Error("DATABASE_URL is required");\n',
  );

  await assert.rejects(
    execFileAsync(process.execPath, [cliBin, "dev", "--root", dir], {
      env: { ...process.env, FARM_TELEMETRY_DISABLED: "1" },
    }),
    (error) => {
      const output = `${error.stdout || ""}\n${error.stderr || ""}`;
      // Core used to log "Failed to create server" before the CLI reported the same error.
      assert.equal(output.match(/Failed to (?:create|start)/g)?.length, 1, output);
      assert.match(output, /^Failed to start development server: .*DATABASE_URL is required/m);
      return true;
    },
  );
});
