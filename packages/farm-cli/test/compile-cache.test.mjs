import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire, enableCompileCache } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);

test(
  "Ctrl+C on `farm dev` writes the compile cache and still ends the process by the signal",
  {
    skip:
      process.platform === "win32"
        ? "Windows ends a process on SIGINT without running its handlers"
        : !enableCompileCache && "this Node release has no compile cache",
  },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-cli-compile-cache-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    // A stand-in for core's dev server that stays up, as `farm dev` does, until it is stopped.
    const server = path.join(dir, "core-server.mjs");
    await fs.writeFile(
      server,
      "export async function startDevServer() {\n" +
        "  setInterval(() => {}, 60_000);\n" +
        '  console.log("ready");\n' +
        "  return {};\n" +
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
    const register = path.join(dir, "register.mjs");
    await fs.writeFile(
      register,
      `import { register } from "node:module";\nregister(${JSON.stringify(pathToFileURL(hooks).href)});\n`,
    );
    // Node keeps the cache under the temporary directory unless told otherwise.
    const tmp = path.join(dir, "tmp");
    await fs.mkdir(tmp);
    const env = { ...process.env, TMPDIR: tmp, FARM_TELEMETRY_DISABLED: "1" };
    delete env.NODE_COMPILE_CACHE;
    delete env.NODE_DISABLE_COMPILE_CACHE;

    const child = spawn(
      process.execPath,
      ["--import", pathToFileURL(register).href, require.resolve("../bin/farm.js"), "dev"],
      { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const exited = new Promise((resolve) =>
      child.on("exit", (code, signal) => resolve({ code, signal })),
    );
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (chunk) => String(chunk).includes("ready") && resolve());
      exited.then(() => reject(new Error(`farm dev exited before it was ready: ${stderr}`)));
    });
    // Stopped well within the 10 seconds after which the cache is also written on a timer.
    child.kill("SIGINT");

    assert.deepEqual(await exited, { code: null, signal: "SIGINT" });
    const entries = await fs.readdir(path.join(tmp, "node-compile-cache"), { recursive: true });
    const files = [];
    for (const entry of entries) {
      const stat = await fs.stat(path.join(tmp, "node-compile-cache", entry));
      if (stat.isFile()) files.push(entry);
    }
    assert.ok(files.length > 0, "no compile cache entries were written");
  },
);
