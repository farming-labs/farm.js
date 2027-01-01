import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { Agent, get } from "node:http";
import { createServer } from "node:net";
import { cpus, loadavg, release, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    rounds: { type: "string", default: "33" },
    requests: { type: "string", default: "500" },
    connections: { type: "string", default: "8" },
    "skip-build": { type: "boolean", default: false },
    save: { type: "boolean", default: false },
  },
});
const rounds = Number(options.rounds);
const requests = Number(options.requests);
const connections = Number(options.connections);
const warmups = 200;

const here = import.meta.dirname;
// Outside the repository, so no framework resolves the Vite, Nitro or Rolldown installed here.
const work = join(realpathSync(tmpdir()), "farmjs-mini-ssr");
const shared = join(here, "../frameworks/apps");
const nitro = ".output/server/index.mjs";
const servers = [
  { name: "Farm.js Mini + React", app: "mini", start: ["react.mjs"] },
  { name: "Farm.js Mini + React, copy", app: "mini", start: ["react.mjs"] },
  { name: "Farm.js Mini + Preact", app: "mini", start: ["preact.mjs"] },
  { name: "node:http + React, by hand", app: "mini", start: ["by-hand.mjs"] },
  { name: "Hono JSX", app: "hono", start: ["server.js"] },
  { name: "Farm.js", app: "farm", start: [".farm/" + nitro] },
  { name: "SvelteKit", app: "sveltekit", start: ["build/index.js"] },
  { name: "Astro", app: "astro", start: ["dist/server/entry.mjs"] },
  { name: "TanStack Start", app: "tanstack", start: [nitro] },
  { name: "Nuxt", app: "nuxt", start: [nitro] },
  {
    name: "Next.js",
    app: "next",
    start: ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1"],
  },
];
const env = {
  ...process.env,
  CI: "1",
  NEXT_TELEMETRY_DISABLED: "1",
  NUXT_TELEMETRY_DISABLED: "1",
  ASTRO_TELEMETRY_DISABLED: "1",
};

function pnpm(cwd, ...args) {
  const { status } = spawnSync("pnpm", args, { cwd, env, stdio: "inherit" });
  if (status !== 0) throw new Error(`\`pnpm ${args.join(" ")}\` failed in ${cwd}.`);
}

/** The page and CSS come from `benchmarks/frameworks`. `apps` adds versions and three servers. */
function build() {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const mini = join(here, "../../packages/farm-mini");
  const { version } = JSON.parse(readFileSync(join(mini, "package.json"), "utf8"));
  pnpm(mini, "pack", "--pack-destination", work);
  renameSync(join(work, `farm.js-mini-${version}.tgz`), join(work, "mini.tgz"));
  for (const app of new Set(servers.map((server) => server.app))) {
    const target = join(work, app);
    if (existsSync(join(shared, app))) cpSync(join(shared, app), target, { recursive: true });
    cpSync(join(here, "apps", app), target, { recursive: true });
    writeFileSync(join(target, "pnpm-workspace.yaml"), "packages: []\n");
  }
  rmSync(join(work, "sveltekit/svelte.config.js"));
  const page = join(shared, "farm/src/app");
  cpSync(join(page, "page.tsx"), join(work, "mini/page.tsx"));
  cpSync(join(page, "globals.css"), join(work, "astro/benchmark.css"));
  for (const app of new Set(servers.map((server) => server.app))) {
    pnpm(join(work, app), "install", "--ignore-scripts");
    pnpm(join(work, app), "run", "build");
  }
}

/** Count each file once: pnpm links packages to each other, and only some apps list TypeScript. */
function folderBytes(folder) {
  let bytes = 0;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isFile()) bytes += statSync(path).size;
    else if (entry.isDirectory() && !entry.name.startsWith("typescript@")) {
      bytes += folderBytes(path);
    }
  }
  return bytes;
}

const row =
  /<li[^>]*>\s*<span[^>]*>(\d+)<\/span>\s*<strong[^>]*>Benchmark item (\d{3})<\/strong>\s*<\/li>/g;

/** Every response must hold all 120 rows in order and have been rendered during its request. */
function check(name, status, html, requestedAt) {
  const rows = [...html.matchAll(row)];
  const renderedAt = Number(/data-rendered-at="(\d+)"/.exec(html)?.[1]);
  if (
    status !== 200 ||
    rows.length !== 120 ||
    rows.some(([, id, label], i) => Number(id) !== i + 1 || Number(label) !== i + 1) ||
    !(renderedAt >= requestedAt && renderedAt <= Date.now())
  ) {
    throw new Error(`${name} sent a wrong or stale page (${status}): ${html.slice(0, 300)}`);
  }
}

function request(server) {
  const requestedAt = Date.now();
  return new Promise((resolve, reject) => {
    get(server.url, { agent: server.agent }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        try {
          check(server.name, res.statusCode, body.toString(), requestedAt);
          resolve(body);
        } catch (error) {
          reject(error);
        }
      });
    }).on("error", reject);
  });
}

async function load(server, count) {
  let left = count;
  const connection = async () => {
    while (left-- > 0) await request(server);
  };
  await Promise.all(Array.from({ length: connections }, connection));
}

function cpuTime({ child }) {
  return new Promise((resolve, reject) => {
    child.once("message", ({ cpu }) => resolve(cpu));
    child.send("cpu", (error) => error && reject(error));
  });
}

function freePort() {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function start(server) {
  const port = await freePort();
  const preload = pathToFileURL(join(here, "cpu.mjs")).href;
  const child = spawn(process.execPath, ["--import", preload, ...server.start], {
    cwd: join(work, server.app),
    env: { ...env, NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  Object.assign(server, {
    child,
    url: `http://127.0.0.1:${port}/`,
    agent: new Agent({ keepAlive: true, maxSockets: connections }),
    samples: [],
  });
  for (const deadline = Date.now() + 60_000; ; await delay(20)) {
    if (child.exitCode !== null) throw new Error(`${server.name} exited with ${child.exitCode}.`);
    try {
      const body = await request(server);
      server.bytes = body.length;
      server.scripts = body.toString().split("<script").length - 1;
      return;
    } catch (error) {
      if (error.code !== "ECONNREFUSED" || Date.now() > deadline) throw error;
    }
  }
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = (sorted.length - 1) / 2;
  return (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2;
}

if (!options["skip-build"]) build();
const loads = [loadavg()[0]];
try {
  for (const server of servers) await start(server);
  // The first round warms every server up and is not recorded.
  for (let round = 0; round <= rounds; round++) {
    const first = round % servers.length;
    const order = [...servers.slice(first), ...servers.slice(0, first)];
    if (round % 2) order.reverse();
    for (const server of order) {
      await load(server, warmups);
      const before = await cpuTime(server);
      await load(server, requests);
      const used = (await cpuTime(server)) - before;
      if (round) server.samples.push(used / requests);
    }
    loads.push(loadavg()[0]);
    console.error(`round ${round} of ${rounds}, load ${loads.at(-1).toFixed(0)}`);
  }
} finally {
  for (const { child } of servers) child?.kill("SIGKILL");
}

const [mini] = servers;
const report = {
  date: new Date().toISOString().slice(0, 10),
  host: [cpus()[0].model, process.platform, process.arch, release()].join(" "),
  node: process.version,
  load: [Math.round(Math.min(...loads)), Math.round(Math.max(...loads))],
  rounds,
  requests,
  connections,
  versions: Object.fromEntries(
    servers.flatMap(({ app }) => {
      const { dependencies, devDependencies } = JSON.parse(
        readFileSync(join(here, "apps", app, "package.json"), "utf8"),
      );
      return Object.entries({ ...dependencies, ...devDependencies });
    }),
  ),
  results: servers.map(({ name, app, samples, bytes, scripts }) => ({
    name,
    installedMegabytes: Math.round(folderBytes(join(work, app, "node_modules")) / 1e6),
    cpuMicroseconds: Number(median(samples).toFixed(1)),
    timesMini: Number(median(samples.map((cpu, i) => cpu / mini.samples[i])).toFixed(2)),
    roundsMiniWon: samples.filter((cpu, i) => mini.samples[i] < cpu).length,
    bytes,
    scripts,
    samples: samples.map((cpu) => Number(cpu.toFixed(1))),
  })),
};
console.log(`${report.host}, Node.js ${report.node}, load ${report.load.join(" to ")}`);
console.log(`Server CPU per request: median of ${rounds} rounds of ${requests} requests.`);
console.table(
  report.results.map(({ samples, ...result }) => ({
    ...result,
    lowest: Math.min(...samples),
    highest: Math.max(...samples),
  })),
);
if (options.save) {
  writeFileSync(join(here, "results/latest.json"), JSON.stringify(report, null, 2) + "\n");
}
