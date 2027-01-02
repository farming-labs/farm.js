// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { createNitroScheduleRunnerPlugin } from "../nitro/schedule-runner";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hasBun = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0;

const routeFile = `
const runs: string[] = [];

export async function GET(request: Request) {
  const scheduledAt = request.headers.get("x-farm-cron-scheduled-at");
  if (scheduledAt) runs.push(new Date(Number(scheduledAt)).toISOString());
  return Response.json(runs);
}
`;

// Starts the server's clock at 01:59:50 UTC, then lets it run on.
const clockFile = `
const RealDate = Date;
const offset = RealDate.parse("2027-01-15T01:59:50.000Z") - RealDate.now();
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(RealDate.now() + offset);
    else super(...args);
  }
  static now() {
    return RealDate.now() + offset;
  }
};
`;

async function createFixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-production-cron-schedule-"));
  const write = async (file: string, source: string) => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  };
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await write("package.json", JSON.stringify({ private: true, type: "module" }));
  await write("clock.mjs", clockFile);
  await write("src/app/globals.css", "");
  await write(
    "src/app/layout.tsx",
    `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  );
  await write("src/app/page.tsx", `export default function Page() { return <main>Home</main>; }`);
  await write("src/app/api/report/route.ts", routeFile);
  return root;
}

describe("cron jobs of a server that runs its own schedules", () => {
  it.for([
    { preset: "node-server", command: process.execPath, preload: "--import" },
    { preset: "bun", command: "bun", preload: "--preload" },
  ])(
    "run at their UTC time, and say when that was ($preset)",
    async ({ preset, command, preload }, ctx) => {
      ctx.skip(preset === "bun" && !hasBun, "needs Bun");
      const root = await createFixture();

      try {
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            cron: { report: { schedule: "0 2 * * *", path: "/api/report" } },
          },
          "production",
        );
        await build(config, { root, preset });

        const clock = path.join(root, "clock.mjs");
        const server = await startProductionServer(path.join(root, ".farm", ".output", "server"), {
          command,
          args: [preload, command === "bun" ? clock : pathToFileURL(clock).href],
          // Nitro starts no schedules while TEST is set, and vitest sets it.
          env: { TEST: "", TZ: "America/New_York" },
        });
        try {
          const readRuns = async () =>
            (await fetch(`${server.origin}/api/report`)).json() as Promise<string[]>;
          await expect
            .poll(readRuns, { timeout: 40_000, interval: 200 })
            .toEqual(["2027-01-15T02:00:00.000Z"]);
        } finally {
          await server.stop();
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it("give every run its own time, and keep the server's time zone for other tasks", async () => {
    const nitroEntry = createRequire(import.meta.url).resolve("nitro");
    const nitroRuntime = path.dirname(nitroEntry);
    const taskFile = path.join(nitroRuntime, "internal", "task.mjs");
    const croner = path.resolve(nitroRuntime, "../node_modules/croner/dist/croner.js");
    const plugin = createNitroScheduleRunnerPlugin(nitroEntry, ["farm:cron:report"]);
    const source: string = (plugin.load as any).handler(taskFile);
    const runs: { name: string; scheduledTime: number }[] = ((globalThis as any).__cronRuns = []);
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "farm-schedule-runner-"));

    vi.stubEnv("TEST", "");
    vi.stubEnv("TZ", "Asia/Tokyo");
    try {
      await fs.writeFile(
        path.join(folder, "tasks.mjs"),
        `const task = (name) => ({ resolve: () => ({ run: ({ payload }) => {
  globalThis.__cronRuns.push({ name, scheduledTime: payload.scheduledTime });
} }) });
export const tasks = { "farm:cron:report": task("farm:cron:report"), digest: task("digest") };
export const scheduledTasks = [{ cron: "0 2 * * *", tasks: ["farm:cron:report", "digest"] }];
`,
      );
      await fs.writeFile(
        path.join(folder, "task.mjs"),
        source
          .replace("#nitro/virtual/tasks", "./tasks.mjs")
          .replace('"croner"', JSON.stringify(pathToFileURL(croner).href))
          .replace(/^import .* from "h3";$/m, ""),
      );
      const { startScheduleRunner } = await import(
        /* @vite-ignore */ pathToFileURL(path.join(folder, "task.mjs")).href
      );

      vi.useFakeTimers({ now: Date.parse("2027-01-15T12:00:00.000Z") });
      startScheduleRunner();
      await vi.advanceTimersByTimeAsync(2 * 24 * 60 * 60 * 1000);

      const timesOf = (name: string) =>
        runs
          .filter((run) => run.name === name)
          .map((run) => new Date(run.scheduledTime).toISOString());
      expect(timesOf("farm:cron:report")).toEqual([
        "2027-01-16T02:00:00.000Z",
        "2027-01-17T02:00:00.000Z",
      ]);
      // 02:00 in Tokyo.
      expect(timesOf("digest")).toEqual(["2027-01-15T17:00:00.000Z", "2027-01-16T17:00:00.000Z"]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      delete (globalThis as any).__cronRuns;
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});
