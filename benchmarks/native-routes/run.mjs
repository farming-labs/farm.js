#!/usr/bin/env node
// Measures the same API routes in TypeScript, Rust, and Blood on a production Farm.js server.
//
//   node benchmarks/native-routes/run.mjs --polyroute <packages/polyroute directory>
//   node benchmarks/native-routes/run.mjs --skip-build --rounds 10 --duration 1

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { languages, workloads } from "./workloads.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = path.resolve(here, "../..");
const app = path.join(here, "app");
const { values: flags } = parseArgs({
  options: {
    polyroute: { type: "string" },
    "skip-build": { type: "boolean", default: false },
    rounds: { type: "string", default: "10" },
    duration: { type: "string", default: "1" },
    warmup: { type: "string", default: "0.4" },
    connections: { type: "string", default: "1,10" },
    out: { type: "string", default: path.join(here, "results/latest.json") },
  },
});
const rounds = Number(flags.rounds);
const durationMs = Number(flags.duration) * 1000;
const warmupMs = Number(flags.warmup) * 1000;
const connectionCounts = flags.connections.split(",").map(Number);

function link(name, target) {
  const file = path.join(app, "node_modules", name);
  mkdirSync(path.dirname(file), { recursive: true });
  rmSync(file, { force: true, recursive: true });
  symlinkSync(realpathSync(target), file, "junction");
}

function build() {
  const polyroute = flags.polyroute ?? path.join(here, "node_modules/@farming-labs/polyroute");
  if (!existsSync(path.join(polyroute, "dist/index.js"))) {
    throw new Error(`Pass --polyroute the directory of a built @farming-labs/polyroute package.`);
  }
  link("@farm.js/core", path.join(repo, "packages/farm"));
  link("@farming-labs/polyroute", path.resolve(polyroute));
  rmSync(path.join(app, ".farm"), { recursive: true, force: true });
  execFileSync(
    process.execPath,
    [path.join(repo, "packages/farm-cli/bin/farm.js"), "build", "--preset", "node-server"],
    { cwd: app, stdio: "inherit" },
  );
}

const serverDir = path.join(app, ".farm/.output/server");

async function startServer() {
  const child = spawn(process.execPath, ["index.mjs"], {
    cwd: serverDir,
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const origin = await new Promise((resolve, reject) => {
    let output = "";
    const read = (chunk) => {
      output += chunk;
      const match = /https?:\/\/[^\s/]+:(\d+)/.exec(output);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    };
    child.stdout.setEncoding("utf8").on("data", read);
    child.stderr.setEncoding("utf8").on("data", read);
    child.once("exit", (code) => reject(new Error(`The server exited with ${code}:\n${output}`)));
  });
  return { child, origin };
}

/** The server's CPU time so far, in microseconds, all threads included. */
function cpuTime(pid) {
  if (process.platform !== "linux") return undefined;
  const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ");
  // utime and stime, in ticks of 10 ms.
  return (Number(fields[11]) + Number(fields[12])) * 10_000;
}

function request(agent, origin, entry) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const outgoing = http.request(origin + entry.path, { method: entry.method, agent }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const elapsed = performance.now() - started;
        resolve({ elapsed, status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    outgoing.on("error", reject);
    if (entry.body !== undefined) {
      outgoing.setHeader("content-type", "application/json");
      outgoing.setHeader("content-length", Buffer.byteLength(entry.body));
    }
    outgoing.end(entry.body);
  });
}

async function measure(agent, server, entry, connections, forMs) {
  const samples = [];
  const cpuBefore = cpuTime(server.child.pid);
  const started = performance.now();
  await Promise.all(
    Array.from({ length: connections }, async () => {
      while (performance.now() - started < forMs) {
        const { elapsed, status, body } = await request(agent, server.origin, entry);
        assert.equal(status, 200, entry.path);
        assert.equal(body, entry.answer, entry.path);
        samples.push(elapsed);
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  const cpuAfter = cpuTime(server.child.pid);
  samples.sort((a, b) => a - b);
  const at = (share) => samples[Math.ceil(samples.length * share) - 1];
  return {
    requests: samples.length,
    rps: samples.length / seconds,
    p50: at(0.5),
    p95: at(0.95),
    ...(cpuBefore === undefined ? {} : { cpuUs: (cpuAfter - cpuBefore) / samples.length }),
  };
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[Math.floor(middle)] + sorted[Math.ceil(middle) - 1]) / 2;
}

function toolVersion(command, args) {
  try {
    return execFileSync(command, args, { encoding: "utf8" }).trim().split("\n")[0];
  } catch {
    return undefined;
  }
}

/** Each native route's core modules, by the route file that Polyroute's label names. */
function moduleSizes() {
  const sizes = {};
  for (const chunk of readdirSync(serverDir, { recursive: true, encoding: "utf8" })) {
    if (!/\.m?js$/.test(chunk)) continue;
    const code = readFileSync(path.join(serverDir, chunk), "utf8");
    const pattern =
      /route:\s*["'`]src\/app\/api\/([\w-]+)\/route\.(?:rs|blood)["'`][\s\S]{0,4000}?polyroute\/([a-f0-9]{32})\//g;
    for (const [, route, key] of code.matchAll(pattern)) {
      const dir = path.join(serverDir, path.dirname(chunk), "polyroute", key);
      const files = readdirSync(dir).map((name) => readFileSync(path.join(dir, name)));
      sizes[route] = {
        bytes: files.reduce((sum, file) => sum + file.byteLength, 0),
        gzip: files.reduce((sum, file) => sum + gzipSync(file, { level: 9 }).byteLength, 0),
      };
    }
  }
  return sizes;
}

if (!flags["skip-build"]) build();

const entries = workloads.flatMap((workload) =>
  [...languages, workload.route === "primes" ? "control" : "tuned"].map((language) => ({
    workload: workload.name,
    language,
    path: `/api/${workload.route}-${language}${workload.query ?? ""}`,
    method: workload.method ?? "GET",
    body: workload.body,
    answer: workload.answer,
  })),
);

const server = await startServer();
const agent = new http.Agent({ keepAlive: true, maxSockets: Math.max(...connectionCounts) });
try {
  // Every language must give the same bytes before anything is timed.
  for (const workload of workloads) {
    for (const entry of entries.filter((candidate) => candidate.workload === workload.name)) {
      const { status, body } = await request(agent, server.origin, entry);
      assert.equal(status, 200, `${entry.path}: ${body}`);
      workload.answer ??= body;
      entry.answer = workload.answer;
      assert.equal(body, entry.answer, `${entry.path} doesn't give the same answer`);
    }
  }
  console.log("Every route gives the same answer in every language.");

  const loadBefore = os.loadavg()[0];
  const results = new Map();
  for (let round = 0; round < rounds; round++) {
    for (const connections of connectionCounts) {
      // Rotate and alternate the order, so no route always runs first or after the same one.
      const turn = entries.map((_, index) => entries[(index + round) % entries.length]);
      if (round % 2 === 1) turn.reverse();
      for (const entry of turn) {
        await measure(agent, server, entry, connections, warmupMs);
        const result = await measure(agent, server, entry, connections, durationMs);
        const key = `${entry.workload}/${entry.language}/${connections}`;
        if (!results.has(key)) results.set(key, []);
        results.get(key).push(result);
      }
    }
    console.log(`Round ${round + 1} of ${rounds} done.`);
  }

  const summary = [...results].map(([key, samples]) => {
    const [workload, language, connections] = key.split("/");
    const pick = (field) => median(samples.map((sample) => sample[field]));
    return {
      workload,
      language,
      connections: Number(connections),
      requests: samples.reduce((sum, sample) => sum + sample.requests, 0),
      rps: pick("rps"),
      p50: pick("p50"),
      p95: pick("p95"),
      ...(samples[0].cpuUs === undefined ? {} : { cpuUs: pick("cpuUs") }),
      rounds: samples,
    };
  });
  const report = {
    date: new Date().toISOString(),
    machine: {
      cpu: os.cpus()[0]?.model,
      cores: os.cpus().length,
      memoryGb: Math.round(os.totalmem() / 2 ** 30),
      platform: `${os.type()} ${os.release()} ${os.arch()}`,
      load: [loadBefore, os.loadavg()[0]],
    },
    versions: {
      node: process.version,
      farm: JSON.parse(readFileSync(path.join(repo, "packages/farm/package.json"), "utf8")).version,
      rust: toolVersion("rustc", ["--version"]),
      blood: toolVersion("blood", ["--version"]),
    },
    settings: { rounds, durationMs, warmupMs, connections: connectionCounts },
    moduleSizes: moduleSizes(),
    summary,
  };
  mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
  writeFileSync(flags.out, `${JSON.stringify(report, null, 2)}\n`);

  for (const { name, title } of workloads) {
    for (const connections of connectionCounts) {
      console.log(`\n${title}, ${connections} connection${connections === 1 ? "" : "s"}`);
      for (const row of summary) {
        if (row.workload !== name || row.connections !== connections) continue;
        const cpu = row.cpuUs === undefined ? "" : `  cpu ${row.cpuUs.toFixed(0).padStart(6)} us`;
        console.log(
          `  ${row.language.padEnd(8)} ${row.rps.toFixed(0).padStart(6)} req/s  p50 ${row.p50.toFixed(2).padStart(7)} ms  p95 ${row.p95.toFixed(2).padStart(7)} ms${cpu}`,
        );
      }
    }
  }
  console.log("\nCore modules, bytes (gzip)");
  for (const [route, size] of Object.entries(report.moduleSizes).sort()) {
    console.log(`  ${route.padEnd(14)} ${size.bytes} (${size.gzip})`);
  }
} finally {
  agent.destroy();
  server.child.kill();
}
