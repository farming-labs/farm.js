import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Rollup } from "vite";

/**
 * What a server that runs schedules itself (Node, Bun, Deno) starts in place of Nitro's own
 * runner. Nitro's reads the clock once, when the server starts, and hands that time to every
 * run, and it times schedules in the server's time zone. Cron jobs are in UTC on every host.
 * Workflow modules and an app's own Nitro tasks keep the server's time zone.
 */
const createScheduleRunnerSource = (
  cronTasks: readonly string[],
) => `const cronTasks = new Set(${JSON.stringify(cronTasks)});

export function startScheduleRunner({ waitUntil } = {}) {
	if (!scheduledTasks || scheduledTasks.length === 0 || process.env.TEST) {
		return;
	}
	for (const schedule of scheduledTasks) {
		const inUtc = schedule.tasks.filter((name) => cronTasks.has(name));
		const inServerTime = schedule.tasks.filter((name) => !cronTasks.has(name));
		startSchedule(schedule.cron, inUtc, { timezone: "UTC" }, waitUntil);
		startSchedule(schedule.cron, inServerTime, {}, waitUntil);
	}
}

function startSchedule(pattern, names, options, waitUntil) {
	if (names.length === 0) return;
	const readNextRun = () => timer.nextRun()?.getTime();
	const timer = new Cron(pattern, options, async () => {
		const payload = { scheduledTime: nextRun ?? Date.now() };
		nextRun = readNextRun();
		await Promise.all(names.map((name) => runTask(name, {
			payload,
			context: { waitUntil }
		}).catch((error) => {
			console.error(\`Error while running scheduled task "\${name}"\`, error);
		})));
	});
	let nextRun = readNextRun();
}
`;

/** Nitro's own runner, from its signature to the closing brace at the start of a line. */
const NITRO_SCHEDULE_RUNNER =
  /export function startScheduleRunner\(\{ waitUntil \} = \{\}\) \{\n[\s\S]*?\n\}\n/;

/**
 * Serves Nitro's task runtime with {@link createScheduleRunnerSource} in it, under the same
 * module id, so its imports resolve as before. Only presets whose server runs the schedules
 * import the runner.
 */
export function createNitroScheduleRunnerPlugin(
  nitroPackageEntry: string,
  cronTasks: readonly string[],
): Rollup.Plugin {
  const taskFile = path.join(path.dirname(nitroPackageEntry), "internal", "task.mjs");
  const taskIds = new Set([toPosix(taskFile)]);
  try {
    taskIds.add(toPosix(realpathSync(taskFile)));
  } catch {
    // Nitro without this file has another task runtime; the hook then never matches.
  }
  return {
    name: "farm:nitro-schedule-runner",
    load: {
      filter: { id: /[\\/]internal[\\/]task\.mjs$/ },
      handler(id) {
        if (!taskIds.has(toPosix(id))) return null;
        const source = readFileSync(id, "utf8");
        const patched = source.replace(NITRO_SCHEDULE_RUNNER, () =>
          createScheduleRunnerSource(cronTasks),
        );
        // A Nitro with another runner keeps its own.
        return patched === source ? null : patched;
      },
    },
  };
}

function toPosix(file: string): string {
  return file.split(path.sep).join("/");
}
