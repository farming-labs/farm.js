// Graders import this as `./__agent_eval__/farm-test-utils.mjs`. The eval setup copies it into
// each sandbox, and `scripts/check-fixtures.mjs` copies it into each fixture check.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const farmEnv = {
  ...process.env,
  FARM_TELEMETRY_DISABLED: "1",
  DO_NOT_TRACK: "1",
  NODE_ENV: "production",
};

/** Marks errors that mean the app never got far enough to be graded. */
export const FARM_EVAL_SETUP_FAILURE = "[farm-eval setup]";

function farmBin(cwd) {
  const bin = join(cwd, "node_modules", "@farm.js", "cli", "bin", "farm.js");
  if (!existsSync(bin)) {
    throw new Error(
      `${FARM_EVAL_SETUP_FAILURE} @farm.js/cli is not installed in ${cwd}. Install the app's dependencies before grading it.`,
    );
  }
  return bin;
}

/**
 * Build the app for Node with `farm build --preset node-server`, whatever deployment target the
 * app configures, so every grader serves the same kind of output.
 */
export async function buildFarmApp({ cwd = process.cwd() } = {}) {
  const bin = farmBin(cwd);
  await new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [bin, "build", "--preset", "node-server"],
      { cwd, env: farmEnv, timeout: 300_000, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error(`${FARM_EVAL_SETUP_FAILURE} farm build failed:\n${stdout}\n${stderr}`, {
              cause: error,
            }),
          );
        } else {
          resolve();
        }
      },
    );
  });
}

function findServerEntry(cwd) {
  for (const candidate of [".output/server/index.mjs", ".farm/.output/server/index.mjs"]) {
    const entry = join(cwd, candidate);
    if (existsSync(entry)) return entry;
  }
  throw new Error(
    `${FARM_EVAL_SETUP_FAILURE} The build produced no server entry. Call buildFarmApp() before startFarmServer().`,
  );
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * Start the built Node server on a free port and resolve once it answers HTTP. Any status counts
 * as ready: a grader decides which statuses are correct.
 *
 * @returns {Promise<{ url: string, getOutput: () => string, stop: () => Promise<void> }>}
 */
export async function startFarmServer({ cwd = process.cwd() } = {}) {
  const entry = findServerEntry(cwd);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: { ...farmEnv, HOST: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const exited = new Promise((resolve) => child.once("exit", resolve));

  // The server writes V8's code cache under .output/server when it exits, so wait for the
  // process to go before the caller removes or rebuilds the app.
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const result = await Promise.race([exited, delay(10_000, "timeout")]);
    if (result === "timeout") {
      child.kill("SIGKILL");
      await exited;
    }
  }

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      await response.arrayBuffer();
      return { url, getOutput: () => output, stop };
    } catch {
      await delay(100);
    }
  }
  await stop();
  throw new Error(`${FARM_EVAL_SETUP_FAILURE} The production server did not answer:\n${output}`);
}
