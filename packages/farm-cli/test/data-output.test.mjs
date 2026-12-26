import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const cliBin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/farm.js");
const SQL = 'create table "user" ("id" text not null primary key);\n';

/** An app whose config logs in every way that Node prints to stdout by default. */
async function noisyProject(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-data-output-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const authDirectory = path.join(root, "node_modules/@farm.js/auth");
  await mkdir(authDirectory, { recursive: true });
  await mkdir(path.join(root, "src/app"), { recursive: true });
  await Promise.all([
    writeFile(path.join(root, "package.json"), JSON.stringify({ name: "noisy", type: "module" })),
    writeFile(
      path.join(root, "src/app/layout.tsx"),
      "export default function RootLayout({ children }) { return children; }\n",
    ),
    writeFile(path.join(root, "src/app/page.tsx"), "export default () => null;\n"),
    writeFile(
      path.join(root, "farm.config.mjs"),
      `console.log("noise from console.log");
console.info("noise from console.info");
console.table(["noise from console.table"]);
console.dir("noise from console.dir");
export default {
  auth: true,
  cron: { cleanup: { schedule: "0 2 * * *", path: "/api/cleanup" } },
  mobile: { id: "com.example.noisy", server: "https://noisy.example.com" },
};
`,
    ),
    writeFile(
      path.join(authDirectory, "package.json"),
      JSON.stringify({
        name: "@farm.js/auth",
        version: "0.0.0",
        type: "module",
        exports: { "./internal": "./internal.mjs" },
      }),
    ),
    writeFile(
      path.join(authDirectory, "internal.mjs"),
      `export function createFarmAuthIntegration() {
  return {
    kind: "farm-integration",
    category: "auth",
    type: "farm-auth",
    instance: { kind: "farm-auth-runtime" },
    routes: [],
  };
}
export async function compileFarmAuthMigration() {
  return ${JSON.stringify(SQL)};
}
`,
    ),
  ]);
  return root;
}

/** Runs the CLI; a report that found problems still counts, since it exits 1 after printing. */
async function runFarm(root, args) {
  const env = { ...process.env, FARM_TELEMETRY_DISABLED: "1" };
  return await execFileAsync(process.execPath, [cliBin, ...args, "--root", root], { env }).catch(
    (error) => error,
  );
}

test("keeps what the app logs out of the data a command prints", async (t) => {
  const root = await noisyProject(t);
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end('{"deleted":3}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;

  for (const [args, check] of [
    [["doctor", "--offline", "--json"], (report) => assert.equal(report.source, "project")],
    [["explain", "/", "--json"], (route) => assert.equal(route.filePath, "src/app/page.tsx")],
    [["cron", "list", "--json"], (jobs) => assert.equal(jobs[0].name, "cleanup")],
    [
      ["cron", "run", "cleanup", "--url", url, "--json"],
      (result) => assert.deepEqual(result.body, { deleted: 3 }),
    ],
    [["schema", "check", "--json"], (report) => assert.equal(report.ok, true)],
    [
      ["config", "inspect", "--mobile", "--os", "ios"],
      (config) => assert.equal(config.mobile.id, "com.example.noisy"),
    ],
  ]) {
    await t.test(`farm ${args.join(" ")}`, async () => {
      const { stdout, stderr } = await runFarm(root, args);
      check(JSON.parse(stdout));
      for (const method of ["log", "info", "table", "dir"]) {
        assert.ok(stderr.includes(`noise from console.${method}`), `${method} reaches stderr`);
      }
    });
  }

  await t.test("farm auth migrate --dry-run", async () => {
    const { stdout, stderr } = await runFarm(root, ["auth", "migrate", "--dry-run"]);
    assert.equal(stdout, SQL);
    assert.match(stderr, /noise from console\.log/);
  });
});

test("leaves the console alone when a command prints text", async (t) => {
  const root = await noisyProject(t);
  const { stdout, stderr } = await runFarm(root, ["cron", "list"]);

  assert.match(stdout, /noise from console\.log/);
  assert.match(stdout, /SCHEDULE \(UTC\)/);
  assert.doesNotMatch(stderr, /noise/);
});
