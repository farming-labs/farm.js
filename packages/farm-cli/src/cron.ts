import { loadConfig, logger, resolveConfig } from "@farm.js/core/internal/cli-runtime";
import type { FarmCronJob, FarmCronResolvedConfig } from "@farm.js/core";
import { Cron } from "croner";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createHttpLocalUrl } from "./local-url";

export interface FarmCronCLIOptions {
  root?: string;
  configPath?: string;
}

export interface RunFarmCronOptions extends FarmCronCLIOptions {
  url?: string;
  host?: string;
  port?: number | string;
  secret?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
  trigger?: "manual" | "development";
}

export interface FarmCronRunResult {
  job: FarmCronJob;
  url: string;
  status: number;
  body: unknown;
  durationMs: number;
}

export interface FarmCronSchedulerEntry {
  job: FarmCronJob;
  schedule: string;
  timer: Cron;
}

export interface FarmCronScheduler {
  entries: FarmCronSchedulerEntry[];
  stop: () => void;
}

export async function loadFarmCronConfig(
  options: FarmCronCLIOptions = {},
): Promise<FarmCronResolvedConfig> {
  const root = path.resolve(options.root || process.cwd());
  const userConfig = await loadConfig(root, options.configPath, "development");
  if (!userConfig) {
    throw new Error("No Farm config found. Create farm.config.ts before configuring cron routes.");
  }

  const resolvedConfig = await resolveConfig({ ...userConfig, root }, "development");
  return resolvedConfig.cron;
}

export async function listFarmCronJobs(options: FarmCronCLIOptions = {}): Promise<FarmCronJob[]> {
  const cron = await loadFarmCronConfig(options);
  return cron.jobs;
}

export function formatFarmCronJobs(jobs: FarmCronJob[]): string {
  if (jobs.length === 0) {
    return "No cron jobs configured. Add a `cron` entry in farm.config.ts or a `schedule` to a cronRoute().";
  }

  const rows = jobs.map((job) => [
    job.name,
    job.schedule.join(", "),
    job.path,
    job.description || "",
  ]);
  const headings = ["NAME", "SCHEDULE (UTC)", "ROUTE", "DESCRIPTION"];
  const widths = headings.map((heading, column) =>
    Math.max(heading.length, ...rows.map((row) => row[column].length)),
  );

  return [headings, ...rows]
    .map((row) =>
      row
        .map((value, column) => value.padEnd(widths[column]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

export async function runFarmCronJob(
  name: string,
  options: RunFarmCronOptions = {},
): Promise<FarmCronRunResult> {
  const cron = await loadFarmCronConfig(options);
  const job = cron.jobs.find((entry) => entry.name === name);
  if (!job) {
    const available = cron.jobs.map((entry) => entry.name).join(", ");
    throw new Error(
      available
        ? `Cron route ${JSON.stringify(name)} was not found. Available routes: ${available}.`
        : `Cron route ${JSON.stringify(name)} was not found. No cron routes are configured.`,
    );
  }

  return invokeFarmCronJob(job, cron, options);
}

export async function startFarmCronScheduler(
  options: RunFarmCronOptions = {},
): Promise<FarmCronScheduler> {
  return scheduleFarmCronJobs(await loadFarmCronConfig(options), options, new Map());
}

/**
 * Throws when the timer library refuses one of `cron`'s schedules, which can happen for one
 * Farm.js accepts. Replacing a running schedule checks the new one first: its timers are named, so
 * the running ones stop before they start, and a refusal then would leave no schedule running.
 */
function assertFarmCronSchedulesStart(cron: FarmCronResolvedConfig): void {
  for (const job of cron.jobs) {
    for (const schedule of job.schedule) new Cron(schedule, { paused: true }).stop();
  }
}

/**
 * Times each of `cron`'s schedules. Runs are tracked in `activeRuns`, so a schedule that replaces
 * this one with the same map still skips a job this one is running, and stopping it aborts that run.
 */
function scheduleFarmCronJobs(
  cron: FarmCronResolvedConfig,
  options: RunFarmCronOptions,
  activeRuns: Map<string, AbortController>,
): FarmCronScheduler {
  const entries: FarmCronSchedulerEntry[] = [];
  let stopped = false;

  for (const job of cron.jobs) {
    for (const schedule of job.schedule) {
      const timer = new Cron(
        schedule,
        {
          name: `farm:cron:${job.name}:${schedule}`,
          timezone: "UTC",
          protect: () => {
            logger.warn(`Cron ${job.name} skipped an overlapping run.`);
          },
          catch: (error) => {
            logger.error(`Cron ${job.name} failed: ${formatError(error)}`);
          },
        },
        async () => {
          if (stopped) return;
          if (activeRuns.has(job.name)) {
            logger.warn(`Cron ${job.name} skipped an overlapping run.`);
            return;
          }

          const controller = new AbortController();
          activeRuns.set(job.name, controller);
          try {
            logger.info(`Cron ${job.name} -> ${job.path}`);
            const result = await invokeFarmCronJob(job, cron, {
              ...options,
              signal: controller.signal,
              trigger: "development",
            });
            logger.success(`Cron ${job.name} completed in ${result.durationMs}ms.`);
          } catch (error) {
            if (!controller.signal.aborted) throw error;
          } finally {
            activeRuns.delete(job.name);
          }
        },
      );
      entries.push({ job, schedule, timer });
    }
  }

  if (entries.length === 0) {
    logger.info("No cron routes are configured; the development scheduler is idle.");
  } else {
    logger.info(
      `Development cron scheduler started with ${entries.length} UTC schedule${entries.length === 1 ? "" : "s"}.`,
    );
    for (const entry of entries) {
      const nextRun = entry.timer.nextRun();
      logger.info(
        `Cron ${entry.job.name} (${entry.schedule}) next runs ${nextRun?.toISOString() || "never"}.`,
      );
    }
  }

  return {
    entries,
    stop() {
      stopped = true;
      for (const entry of entries) entry.timer.stop();
      for (const controller of activeRuns.values()) controller.abort();
    },
  };
}

/** The parts of a development server `farm dev --cron` follows. */
export interface FarmDevCronServer {
  httpServer?: {
    address(): unknown;
    once(event: "close", listener: () => void): unknown;
  } | null;
  /** Reports edits to the app's files, so a route's `cronRoute()` schedule applies when it changes. */
  watcher?: {
    on(event: "add" | "change" | "unlink", listener: (file: string) => void): unknown;
  } | null;
  /** Set while a config edit replaces the server. */
  __farmRestarting?: boolean;
}

export interface FarmDevCronScheduler {
  /** The running schedule. */
  readonly scheduler: FarmCronScheduler;
  /** Resolves once every schedule change reported so far has applied, or was logged. */
  readonly settled: Promise<void>;
  /**
   * Moves the schedule to the server a config edit started: the edited config's jobs, at the
   * port the server listens on. Resolves once the new schedule runs, or the change was logged.
   */
  follow(server: FarmDevCronServer): Promise<void>;
  stop(): void;
}

/**
 * @internal `farm dev --cron`: a schedule that calls the development server and stops with it.
 * The server a config edit starts gets a schedule loaded from the edited config, and an edit to an
 * API route that adds, changes, or removes a `cronRoute()` schedule applies to the running one.
 */
export async function startFarmDevCronScheduler(
  server: FarmDevCronServer,
  options: Omit<RunFarmCronOptions, "url" | "host" | "port"> = {},
): Promise<FarmDevCronScheduler> {
  const root = path.resolve(options.root || process.cwd());
  const urlOf = (next: FarmDevCronServer) => {
    const address = next.httpServer?.address();
    const port = typeof address === "object" && address && "port" in address ? address.port : 3000;
    return `http://localhost:${port}`;
  };
  let activeRuns = new Map<string, AbortController>();
  let scheduler = scheduleFarmCronJobs(
    await loadFarmCronConfig(options),
    { ...options, url: urlOf(server) },
    activeRuns,
  );
  let current = server;
  let stopped = false;
  let pending = Promise.resolve();
  const stop = () => {
    stopped = true;
    scheduler.stop();
  };
  const jobsOf = (running: FarmCronScheduler) => [
    ...new Set(running.entries.map((entry) => entry.job)),
  ];

  // Reads the schedule again after an edit to the route file at `routePath`. The running one
  // keeps its timers when the jobs are the same, and a run it started finishes either way.
  const reload = async (from: FarmDevCronServer, file: string, routePath: string) => {
    if (stopped || current !== from) return;
    const text = await readFile(file, "utf8").catch(() => "");
    // A route that never mentions cronRoute() and is not scheduled cannot change the schedule,
    // so saving it does not evaluate the config again.
    if (!text.includes("cronRoute") && !jobsOf(scheduler).some((job) => job.path === routePath)) {
      return;
    }
    const displayPath = path.relative(root, file).split(path.sep).join("/");
    let cron: FarmCronResolvedConfig;
    try {
      cron = await loadFarmCronConfig(options);
    } catch (error) {
      logger.error(
        `${displayPath} changed, but the cron schedule did not load, so the previous one keeps running: ${formatError(error)}`,
      );
      return;
    }
    if (stopped || current !== from) return;
    if (JSON.stringify(cron.jobs) === JSON.stringify(jobsOf(scheduler))) return;
    try {
      assertFarmCronSchedulesStart(cron);
    } catch (error) {
      logger.error(
        `${displayPath} changed, but the cron schedule did not start, so the previous one keeps running: ${formatError(error)}`,
      );
      return;
    }
    logger.info(`${displayPath} changed the cron schedule.`);
    for (const entry of scheduler.entries) entry.timer.stop();
    scheduler = scheduleFarmCronJobs(cron, { ...options, url: urlOf(from) }, activeRuns);
  };

  const attach = (next: FarmDevCronServer) => {
    // A restart closes the old server too; only a close that ends `farm dev` stops the schedule.
    next.httpServer?.once("close", () => {
      if (!next.__farmRestarting) stop();
    });
    for (const event of ["add", "change", "unlink"] as const) {
      next.watcher?.on(event, (file) => {
        const routePath = cronRoutePathOf(root, file);
        if (routePath === null) return;
        pending = pending
          .then(() => reload(next, path.resolve(file), routePath))
          .catch((error: unknown) => {
            logger.error(`The cron schedule did not reload: ${formatError(error)}`);
          });
      });
    }
  };
  attach(server);

  return {
    get scheduler() {
      return scheduler;
    },
    get settled() {
      return pending;
    },
    follow(next) {
      current = next;
      attach(next);
      pending = pending
        .then(async () => {
          // A later edit's server is already waiting: that one gets the schedule.
          if (stopped || current !== next) return;
          const cron = await loadFarmCronConfig(options);
          assertFarmCronSchedulesStart(cron);
          if (stopped || current !== next) return;
          scheduler.stop();
          activeRuns = new Map();
          scheduler = scheduleFarmCronJobs(cron, { ...options, url: urlOf(next) }, activeRuns);
          if (stopped) scheduler.stop();
        })
        .catch((error: unknown) => {
          logger.error(
            `The cron scheduler did not restart, so the previous schedule keeps running: ${formatError(error)}`,
          );
        });
      return pending;
    },
    stop,
  };
}

/**
 * The path an API route file under the app's `app/api` directory answers, the one a cron job
 * scanned from its `cronRoute()` options calls; null for any other file.
 */
function cronRoutePathOf(root: string, file: string): string | null {
  const relative = path.relative(root, path.resolve(file)).split(path.sep).join("/");
  if (relative.startsWith("../") || path.isAbsolute(relative)) return null;
  const match = /(?:^|\/)app\/api((?:\/[^/]+)*)\/route\.(?:ts|tsx|js|jsx)$/.exec(relative);
  return match ? `/api${match[1]}` : null;
}

async function invokeFarmCronJob(
  job: FarmCronJob,
  cron: FarmCronResolvedConfig,
  options: RunFarmCronOptions,
): Promise<FarmCronRunResult> {
  const target = resolveCronTarget(job, options);
  const headers = new Headers({
    accept: "application/json",
    "x-farm-cron-name": job.name,
    "x-farm-cron-scheduled-at": String(Date.now()),
    "x-farm-cron-trigger": options.trigger || "manual",
  });
  const secret = options.secret ?? process.env[cron.secretEnv];
  if (secret) headers.set("authorization", `Bearer ${secret}`);

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) abortFromCaller();
  else options.signal?.addEventListener("abort", abortFromCaller, { once: true });

  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? 10_000);
  timeout.unref?.();
  const startedAt = Date.now();

  try {
    const response = await (options.fetch || globalThis.fetch)(target, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    const body = await readResponseBody(response);
    const durationMs = Date.now() - startedAt;
    if (!response.ok) {
      throw new Error(
        `Cron ${job.name} received ${response.status} from ${job.path}${formatResponseDetail(body)}.`,
      );
    }

    return {
      job,
      url: target,
      status: response.status,
      body,
      durationMs,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      if (!timedOut && options.signal?.aborted) {
        throw new Error(`Cron ${job.name} was cancelled.`);
      }
      throw new Error(`Cron ${job.name} timed out after ${options.timeoutMs ?? 10_000}ms.`);
    }
    if (error instanceof TypeError) {
      throw new Error(
        `Could not reach ${target}. Start the Farm dev server or pass --url to a running app.`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

function resolveCronTarget(job: FarmCronJob, options: RunFarmCronOptions): string {
  const baseURL =
    options.url || createHttpLocalUrl(options.host || "localhost", options.port || 3000);
  const normalizedBase = baseURL.endsWith("/") ? baseURL : `${baseURL}/`;
  return new URL(job.path.replace(/^\/+/, ""), normalizedBase).toString();
}

async function readResponseBody(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  if ((response.headers.get("content-type") || "").includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

function formatResponseDetail(body: unknown): string {
  if (body === null || body === undefined || body === "") return "";
  const detail = typeof body === "string" ? body : JSON.stringify(body);
  return detail ? `: ${detail}` : "";
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
