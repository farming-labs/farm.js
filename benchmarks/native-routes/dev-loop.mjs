#!/usr/bin/env node
// Measures the wait in `farm dev` between saving a route and its next answer, and how long a
// route's first build takes, in TypeScript, Rust, and Blood. Run `run.mjs` first: it links the app.
//
//   node benchmarks/native-routes/dev-loop.mjs --edits 10 --builds 3

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = path.resolve(here, "../..");
const { values: flags } = parseArgs({
  options: {
    edits: { type: "string", default: "10" },
    builds: { type: "string", default: "3" },
    out: { type: "string", default: path.join(here, "results/dev-loop.json") },
  },
});

// Each edit makes the route answer with a new number, so an old answer can't pass for the new one.
const routes = {
  ts: {
    file: "primes-ts/route.ts",
    edit: (s, n) => s.replace("let primes = 0", `let primes = ${n}`),
  },
  rust: {
    file: "primes-rust/route.rs",
    edit: (s, n) => s.replace(".count();", `.count() + ${n};`),
  },
  blood: {
    file: "primes-blood/route.blood",
    edit: (s, n) => s.replace("let primes: u32 = 0", `let primes: u32 = ${n}`),
  },
};

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[Math.floor(middle)] + sorted[Math.ceil(middle) - 1]) / 2;
}

const port = await new Promise((resolve) => {
  const socket = net.createServer().listen(0, "127.0.0.1", () => {
    const { port: free } = socket.address();
    socket.close(() => resolve(free));
  });
});

// The edits go to a copy inside the benchmark's directory, so the app's own files stay as they are.
const app = mkdtempSync(path.join(here, ".dev-app-"));
const report = { edits: {}, builds: {} };
let child;
try {
  cpSync(path.join(here, "app"), app, {
    recursive: true,
    filter: (file) => !path.basename(file).startsWith(".farm"),
  });
  child = spawn(
    process.execPath,
    [path.join(repo, "packages/farm-cli/bin/farm.js"), "dev", "--port", String(port)],
    {
      cwd: app,
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, HOST: "127.0.0.1" },
    },
  );
  const ask = async (language) => {
    try {
      const response = await fetch(`http://localhost:${port}/api/primes-${language}?limit=2`);
      return response.ok ? (await response.json()).primes : undefined;
    } catch {
      return undefined;
    }
  };
  const until = async (language, expected) => {
    const deadline = performance.now() + 180_000;
    while ((await ask(language)) !== expected) {
      if (performance.now() > deadline) throw new Error(`${language} never answered ${expected}.`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  for (const language of Object.keys(routes)) await until(language, 0);

  for (let edit = 1; edit <= Number(flags.edits); edit++) {
    for (const [language, route] of Object.entries(routes)) {
      const file = path.join(app, "src/app/api", route.file);
      const original = readFileSync(path.join(here, "app/src/app/api", route.file), "utf8");
      const edited = route.edit(original, edit);
      assert.notEqual(edited, original, `The edit doesn't match ${route.file}`);
      const started = performance.now();
      writeFileSync(file, edited);
      await until(language, edit);
      (report.edits[language] ??= []).push(performance.now() - started);
    }
  }
} finally {
  child?.kill();
  rmSync(app, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// A route's first build in a project: the project's cache is empty, and the toolchain's own is not.
const polyroute = realpathSync(path.join(here, "app/node_modules/@farming-labs/polyroute"));
const { findLanguage } = await import(
  pathToFileURL(path.join(polyroute, "dist/languages/index.js")).href
);
for (let build = 0; build < Number(flags.builds); build++) {
  for (const language of ["rust", "blood"]) {
    const routeFile = path.join(here, "app/src/app/api", routes[language].file);
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), "farm-native-routes-"));
    try {
      const started = performance.now();
      await findLanguage(routeFile).build({ routeFile, label: routes[language].file, cacheDir });
      (report.builds[language] ??= []).push(performance.now() - started);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  }
}
writeFileSync(flags.out, `${JSON.stringify(report, null, 2)}\n`);
for (const [kind, title] of [
  ["edits", "Save to next answer in farm dev"],
  ["builds", "First build of a route in a project"],
]) {
  console.log(title);
  for (const [language, samples] of Object.entries(report[kind])) {
    const range = `${Math.min(...samples).toFixed(0)} to ${Math.max(...samples).toFixed(0)}`;
    console.log(`  ${language.padEnd(6)} median ${median(samples).toFixed(0)} ms (${range})`);
  }
}
