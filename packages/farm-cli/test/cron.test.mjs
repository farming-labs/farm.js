import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  formatFarmCronJobs,
  listFarmCronJobs,
  runFarmCronJob,
  startFarmCronScheduler,
  startFarmDevCronScheduler,
} = require("../dist/index.js");
const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");

test("lists configured cron routes", async () => {
  const root = await createTempProject();

  try {
    const jobs = await listFarmCronJobs({ root });

    assert.deepEqual(jobs, [
      {
        name: "dailyCleanup",
        schedule: ["0 2 * * *"],
        path: "/api/maintenance/cleanup",
        description: "Delete expired sessions.",
      },
    ]);
    assert.match(formatFarmCronJobs(jobs), /SCHEDULE \(UTC\)/);
    assert.match(formatFarmCronJobs(jobs), /dailyCleanup/);
    assert.match(formatFarmCronJobs(jobs), /\/api\/maintenance\/cleanup/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runs a configured route with cron metadata and bearer auth", async () => {
  const root = await createTempProject();
  let request;

  try {
    const result = await runFarmCronJob("dailyCleanup", {
      root,
      url: "http://localhost:4319",
      secret: "test-secret",
      fetch: async (input, init) => {
        request = { input: String(input), init };
        return Response.json({ deleted: 4 });
      },
    });

    assert.equal(request.input, "http://localhost:4319/api/maintenance/cleanup");
    const headers = new Headers(request.init.headers);
    assert.equal(headers.get("authorization"), "Bearer test-secret");
    assert.equal(headers.get("x-farm-cron-name"), "dailyCleanup");
    assert.match(headers.get("x-farm-cron-scheduled-at"), /^\d+$/);
    assert.equal(headers.get("x-farm-cron-trigger"), "manual");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { deleted: 4 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("formats a bare IPv6 cron host as a valid request URL", async () => {
  const root = await createTempProject();
  let requestedUrl;

  try {
    await runFarmCronJob("dailyCleanup", {
      root,
      host: "::1",
      port: 4319,
      fetch: async (input) => {
        requestedUrl = String(input);
        return Response.json({ ok: true });
      },
    });

    assert.equal(requestedUrl, "http://[::1]:4319/api/maintenance/cleanup");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("starts UTC development schedules and stops them cleanly", async () => {
  const root = await createTempProject();

  try {
    const scheduler = await startFarmCronScheduler({
      root,
      url: "http://localhost:4319",
      fetch: async () => Response.json({ ok: true }),
    });

    assert.equal(scheduler.entries.length, 1);
    assert.equal(scheduler.entries[0].timer.options.timezone, "UTC");
    assert.ok(scheduler.entries[0].timer.nextRun() instanceof Date);
    scheduler.stop();
    assert.equal(scheduler.entries[0].timer.isStopped(), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("stopping the development scheduler aborts an active invocation", async () => {
  const root = await createTempProject();
  let requestSignal;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });

  try {
    const scheduler = await startFarmCronScheduler({
      root,
      url: "http://localhost:4319",
      fetch: async (_input, init) => {
        requestSignal = init.signal;
        markStarted();
        await new Promise((_resolve, reject) => {
          requestSignal.addEventListener(
            "abort",
            () => reject(new DOMException("The operation was aborted", "AbortError")),
            { once: true },
          );
        });
      },
    });

    const activeRun = scheduler.entries[0].timer.trigger();
    await started;
    scheduler.stop();

    await assert.doesNotReject(activeRun);
    assert.equal(requestSignal.aborted, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prevents one cron job's schedules from overlapping", async () => {
  const root = await createTempProject({ schedule: ["0 2 * * *", "0 14 * * *"] });
  let finishFirstRun;
  let firstRunStarted;
  const started = new Promise((resolve) => {
    firstRunStarted = resolve;
  });
  let calls = 0;

  try {
    const scheduler = await startFarmCronScheduler({
      root,
      url: "http://localhost:4319",
      fetch: async () => {
        calls += 1;
        if (calls === 1) {
          firstRunStarted();
          await new Promise((resolve) => {
            finishFirstRun = resolve;
          });
        }
        return Response.json({ ok: true });
      },
    });

    const firstRun = scheduler.entries[0].timer.trigger();
    await started;
    await scheduler.entries[1].timer.trigger();
    assert.equal(calls, 1);

    finishFirstRun();
    await firstRun;
    await scheduler.entries[1].timer.trigger();
    assert.equal(calls, 2);
    scheduler.stop();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("`farm dev --cron` moves the schedule to the server a config edit starts", async () => {
  const root = await createTempProject();
  const devServer = (port) => {
    const httpServer = new EventEmitter();
    httpServer.address = () => ({ port });
    return { httpServer };
  };
  const calls = [];
  const first = devServer(4101);
  const cron = await startFarmDevCronScheduler(first, {
    root,
    fetch: async (url) => {
      calls.push(String(url));
      return Response.json({ ok: true });
    },
  });

  try {
    const initial = cron.scheduler;
    await initial.entries[0].timer.trigger();
    assert.equal(calls.at(-1), "http://localhost:4101/api/maintenance/cleanup");

    // The edit moves the job and the port; the old server closes as part of the restart.
    const config = path.join(root, "farm.config.mjs");
    const { readFile } = await import("node:fs/promises");
    await writeFile(
      config,
      (await readFile(config, "utf8")).replace(
        "/api/maintenance/cleanup",
        "/api/maintenance/purge",
      ),
    );
    first.__farmRestarting = true;
    first.httpServer.emit("close");
    const second = devServer(4102);
    await cron.follow(second);

    assert.equal(initial.entries[0].timer.isStopped(), true);
    assert.notEqual(cron.scheduler, initial);
    await cron.scheduler.entries[0].timer.trigger();
    assert.equal(calls.at(-1), "http://localhost:4102/api/maintenance/purge");

    // Closing the server outside a restart ends `farm dev`, and the schedule with it.
    second.httpServer.emit("close");
    assert.equal(cron.scheduler.entries[0].timer.isStopped(), true);
  } finally {
    cron.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("`farm dev --cron` keeps the schedule when a config edit's schedule cannot start", async () => {
  const root = await createTempProject();
  const devServer = (port) => {
    const httpServer = new EventEmitter();
    httpServer.address = () => ({ port });
    return { httpServer };
  };
  const first = devServer(4104);
  const cron = await startFarmDevCronScheduler(first, {
    root,
    fetch: async () => Response.json({ ok: true }),
  });
  const config = path.join(root, "farm.config.mjs");
  const source = await readFile(config, "utf8");
  const restart = async (from, port, schedule) => {
    await writeFile(config, source.replace("0 2 * * *", schedule));
    from.__farmRestarting = true;
    from.httpServer.emit("close");
    const next = devServer(port);
    await cron.follow(next);
    return next;
  };

  try {
    const initial = cron.scheduler;
    const second = await restart(first, 4105, "*/100 * * * *");
    assert.equal(cron.scheduler, initial);
    assert.equal(initial.entries[0].timer.isStopped(), false);

    await restart(second, 4106, "*/5 * * * *");
    assert.equal(initial.entries[0].timer.isStopped(), true);
    assert.deepEqual(
      cron.scheduler.entries.map((entry) => entry.schedule),
      ["*/5 * * * *"],
    );
  } finally {
    cron.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("`farm dev --cron` applies a cronRoute() schedule saved while it runs", async () => {
  const root = await createTempProject();
  // Counts the config's evaluations: an edit that cannot change the schedule must not load it.
  const config = path.join(root, "farm.config.mjs");
  await writeFile(
    config,
    `globalThis[Symbol.for(${JSON.stringify(root)})] = (globalThis[Symbol.for(${JSON.stringify(root)})] ?? 0) + 1;\n${await readFile(config, "utf8")}`,
  );
  const configLoads = () => globalThis[Symbol.for(root)];
  const httpServer = new EventEmitter();
  httpServer.address = () => ({ port: 4103 });
  const server = { httpServer, watcher: new EventEmitter() };
  const calls = [];
  let cleanupStarted;
  const started = new Promise((resolve) => {
    cleanupStarted = resolve;
  });
  let finishCleanup;
  const cron = await startFarmDevCronScheduler(server, {
    root,
    fetch: async (url, init) => {
      calls.push({ url: String(url), signal: init.signal });
      if (String(url).endsWith("/api/maintenance/cleanup")) {
        cleanupStarted();
        await new Promise((resolve) => {
          finishCleanup = resolve;
        });
      }
      return Response.json({ ok: true });
    },
  });
  const save = async (file, source) => {
    const event = source === null ? "unlink" : existsSync(file) ? "change" : "add";
    if (source === null) await rm(file);
    else {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, source);
    }
    server.watcher.emit(event, file);
    await cron.settled;
  };
  const tick = path.join(root, "src", "app", "api", "tick", "route.ts");
  const tickRoute = (schedule) =>
    `import { cronRoute } from "@farm.js/core/cron";\nexport const GET = cronRoute(async () => Response.json({ ok: true }), { name: "tick", schedule: ${JSON.stringify(schedule)} });\n`;
  const schedules = () =>
    cron.scheduler.entries.map((entry) => `${entry.job.name} ${entry.job.path} ${entry.schedule}`);

  try {
    assert.deepEqual(schedules(), ["dailyCleanup /api/maintenance/cleanup 0 2 * * *"]);
    assert.equal(configLoads(), 1);
    const cleanup = cron.scheduler.entries[0].timer.trigger();
    await started;

    // A new route's schedule runs, and the run the previous schedule started is not aborted.
    await save(tick, tickRoute("*/5 * * * *"));
    assert.deepEqual(schedules(), [
      "dailyCleanup /api/maintenance/cleanup 0 2 * * *",
      "tick /api/tick */5 * * * *",
    ]);
    assert.equal(calls[0].signal.aborted, false);
    await cron.scheduler.entries[1].timer.trigger();
    assert.equal(calls.at(-1).url, "http://localhost:4103/api/tick");
    // The job the previous schedule is running is still skipped instead of overlapping.
    await cron.scheduler.entries[0].timer.trigger();
    assert.equal(calls.filter((call) => call.url.endsWith("/cleanup")).length, 1);

    // An API route without cronRoute() leaves the schedule and the config alone.
    const running = cron.scheduler;
    const loads = configLoads();
    await save(
      path.join(root, "src", "app", "api", "other", "route.ts"),
      "export const GET = () => new Response('ok');\n",
    );
    assert.equal(cron.scheduler, running);
    assert.equal(configLoads(), loads);

    await save(tick, tickRoute("*/10 * * * *"));
    assert.deepEqual(schedules().slice(1), ["tick /api/tick */10 * * * *"]);

    // A schedule that does not parse keeps the running one.
    await save(tick, tickRoute("every minute"));
    assert.deepEqual(schedules().slice(1), ["tick /api/tick */10 * * * *"]);

    // So does one Farm.js accepts but the timer library refuses, with its timers still running,
    // and saving the previous schedule again leaves them running.
    const accepted = cron.scheduler;
    await save(tick, tickRoute("*/100 * * * *"));
    assert.equal(cron.scheduler, accepted);
    assert.equal(
      accepted.entries.some((entry) => entry.timer.isStopped()),
      false,
    );
    await save(tick, tickRoute("*/10 * * * *"));
    assert.equal(cron.scheduler, accepted);
    assert.equal(
      accepted.entries.some((entry) => entry.timer.isStopped()),
      false,
    );

    // Removing the schedule, or the route, takes the job out.
    await save(tick, "export const GET = () => new Response('ok');\n");
    assert.deepEqual(schedules(), ["dailyCleanup /api/maintenance/cleanup 0 2 * * *"]);
    await save(tick, tickRoute("*/5 * * * *"));
    assert.equal(schedules().length, 2);
    await save(tick, null);
    assert.deepEqual(schedules(), ["dailyCleanup /api/maintenance/cleanup 0 2 * * *"]);

    finishCleanup();
    await cleanup;
  } finally {
    cron.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("runs cron list and cron run through the CLI", async () => {
  const root = await createTempProject();
  const server = await createTestServer();

  try {
    const listed = await execFileAsync(process.execPath, [cliBin, "cron", "list", "--root", root]);
    assert.match(listed.stdout, /dailyCleanup/);
    assert.match(listed.stdout, /0 2 \* \* \*/);

    const run = await execFileAsync(process.execPath, [
      cliBin,
      "cron",
      "run",
      "dailyCleanup",
      "--root",
      root,
      "--url",
      server.url,
      "--secret",
      "test-secret",
    ]);
    assert.match(run.stdout, /completed with 200/);
    assert.match(run.stdout, /"authorized": true/);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function createTempProject(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-cron-"));
  const schedule = JSON.stringify(options.schedule || "0 2 * * *");
  await writeFile(
    path.join(root, "farm.config.mjs"),
    [
      "export default {",
      "  cron: {",
      "    dailyCleanup: {",
      `      schedule: ${schedule},`,
      "      path: '/api/maintenance/cleanup',",
      "      description: 'Delete expired sessions.',",
      "    },",
      "  },",
      "};",
      "",
    ].join("\n"),
    "utf8",
  );
  return root;
}

async function createTestServer() {
  const server = createServer((request, response) => {
    response.statusCode = 200;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        path: request.url,
        authorized: request.headers.authorization === "Bearer test-secret",
      }),
    );
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not start test server.");

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
