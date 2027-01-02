// @vitest-environment node
import { createStorage } from "unstorage";
import memoryDriver from "unstorage/drivers/memory";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defineTasks,
  jobs,
  local,
  task,
  type LocalJobsRuntimeOptions,
} from "../../../farm-integrations/src/jobs/index";
import { createJobsRuntimeConformance } from "../../../farm-jobs/dist/testing.js";
import { FARM_INTEGRATION_INTERNAL_DISPATCH_CONTEXT_KEY } from "../integrations";

type JobsTestRoute = {
  path: string;
  method: string;
  handler(request: Request, context: unknown): Promise<Response>;
};

const serverContext = {
  req: {
    get: (key: string) =>
      key === FARM_INTEGRATION_INTERNAL_DISPATCH_CONTEXT_KEY ? true : undefined,
  },
};

function memory() {
  return createStorage({ driver: memoryDriver() });
}

/** Deterministic defaults: no poller, no retry wait. Each test drives runs with the tick route. */
function testRuntime(options: LocalJobsRuntimeOptions = {}) {
  return local({ storage: memory(), pollIntervalMs: false, retryDelayMs: 0, ...options });
}

/** Fails within vi.waitFor's timeout, instead of the test's, when `promise` never settles. */
async function settled<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  const mark = () => {
    done = true;
  };
  void promise.then(mark, mark);
  await vi.waitFor(() => expect(done, "the promise settled").toBe(true));
  return promise;
}

function harness<TTasks extends Parameters<typeof jobs>[0]["tasks"]>(
  tasks: TTasks,
  options: LocalJobsRuntimeOptions = {},
) {
  const integration = jobs({ runtime: testRuntime(options), tasks });
  const routes = integration.routes as unknown as JobsTestRoute[];
  const send = async (method: string, path: string, body?: unknown, headers?: HeadersInit) => {
    const url = new URL(path, "http://farm.test");
    const route = routes.find((entry) => entry.method === method && entry.path === url.pathname);
    if (!route) throw new Error(`No route for ${method} ${url.pathname}`);
    const response = await route.handler(
      new Request(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      serverContext,
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  return {
    integration,
    send,
    trigger: (taskPath: string, body: unknown) =>
      send("POST", `/api/jobs/${taskPath}/trigger`, body),
    status: (taskPath: string, handleId: string) =>
      send("GET", `/api/jobs/${taskPath}/status?handleId=${handleId}`),
    tick: (headers?: HeadersInit) =>
      send("GET", "/api/jobs/_runtime/local/tick", undefined, headers),
  };
}

describe("local() jobs runtime", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe("conformance suite", () => {
    for (const conformance of createJobsRuntimeConformance({
      runtime: () => testRuntime(),
      async drive(suite) {
        const result = await suite.runtimeRoute("GET", "tick");
        if (result.status !== 200) throw new Error(`tick answered ${result.status}`);
      },
    })) {
      it(conformance.name, conformance.run);
    }
  });

  it("calls run with the input, run id, and attempt, and stores the output", async () => {
    const seen: unknown[] = [];
    const jobsHarness = harness(
      defineTasks({
        sendWelcomeEmail: task({
          async run(input: { userId: string }, context) {
            seen.push(input, context.runtime, context.task, context.run);
            return { messageId: `msg_${input.userId}` };
          },
        }),
      }),
    );
    const queued = await jobsHarness.trigger("send-welcome-email", { userId: "usr_1" });
    expect(queued.status).toBe(200);
    expect(queued.body).toMatchObject({ task: "sendWelcomeEmail", runtime: "local" });
    expect(queued.body.handleId).toMatch(/^run_[a-f0-9]{32}$/);

    expect((await jobsHarness.status("send-welcome-email", queued.body.handleId)).body.status).toBe(
      "queued",
    );
    expect((await jobsHarness.tick()).body).toMatchObject({ started: 1, completed: 1 });

    const status = await jobsHarness.status("send-welcome-email", queued.body.handleId);
    expect(status.body).toMatchObject({
      status: "completed",
      output: { messageId: "msg_usr_1" },
      error: null,
      runtime: "local",
      raw: { attempt: 1, maxAttempts: 3, nextAttemptAt: null },
    });
    expect(seen).toEqual([
      { userId: "usr_1" },
      "local",
      { key: "sendWelcomeEmail", id: "send-welcome-email" },
      { id: queued.body.handleId, attempt: 1 },
    ]);
  });

  it("retries a failing run up to defaults.retry.attempts and keeps the last error", async () => {
    let calls = 0;
    const jobsHarness = harness(
      defineTasks({
        flaky: task({
          defaults: { retry: { attempts: 3 } },
          async run() {
            calls += 1;
            if (calls < 3) throw new Error(`attempt ${calls} failed`);
            return { calls };
          },
        }),
      }),
    );
    const { body } = await jobsHarness.trigger("flaky", {});
    expect((await jobsHarness.tick()).body).toMatchObject({ started: 1, retried: 1 });
    const retrying = await jobsHarness.status("flaky", body.handleId);
    expect(retrying.body.status).toBe("queued");
    expect(retrying.body.error).toEqual({ name: "Error", message: "attempt 1 failed" });

    expect((await jobsHarness.tick()).body).toMatchObject({ retried: 1 });
    expect((await jobsHarness.tick()).body).toMatchObject({ completed: 1 });
    const done = await jobsHarness.status("flaky", body.handleId);
    expect(done.body).toMatchObject({ status: "completed", output: { calls: 3 }, error: null });
    expect(done.body.raw.attempt).toBe(3);
  });

  it("fails after the last attempt and backs off between attempts", async () => {
    const delays: number[] = [];
    const jobsHarness = harness(
      defineTasks({
        broken: task({
          defaults: { retry: { attempts: 2 } },
          async run() {
            throw new Error("still broken");
          },
        }),
      }),
      {
        retryDelayMs: (attempt) => {
          delays.push(attempt);
          return 0;
        },
      },
    );
    const { body } = await jobsHarness.trigger("broken", {});
    await jobsHarness.tick();
    await jobsHarness.tick();
    const status = await jobsHarness.status("broken", body.handleId);
    expect(status.body).toMatchObject({
      status: "failed",
      error: { name: "Error", message: "still broken" },
    });
    expect(delays).toEqual([1]);
  });

  it("does not start a delayed run before its time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const jobsHarness = harness(defineTasks({ remind: task({ run: () => "sent" }) }));
    const scheduled = await jobsHarness.send("POST", "/api/jobs/remind/schedule", {
      $schedule: { after: "10m" },
    });
    expect(scheduled.status).toBe(200);
    expect(scheduled.body.scheduledFor).toBe("10m");

    expect((await jobsHarness.tick()).body.started).toBe(0);
    expect((await jobsHarness.status("remind", scheduled.body.handleId)).body).toMatchObject({
      status: "delayed",
      raw: { nextAttemptAt: "2026-01-01T00:10:00.000Z" },
    });

    vi.setSystemTime(new Date("2026-01-01T00:10:00.000Z"));
    expect((await jobsHarness.tick()).body).toMatchObject({ started: 1, completed: 1 });
  });

  it("refuses a past or malformed schedule before storing anything", async () => {
    const jobsHarness = harness(defineTasks({ remind: task({ run: () => "sent" }) }));
    const past = await jobsHarness.send("POST", "/api/jobs/remind/schedule", {
      $schedule: { at: "2020-01-01T00:00:00Z" },
    });
    expect(past.status).toBe(400);
    expect(past.body.details).toMatchObject({ code: "JOBS_INVALID_SCHEDULE", runtime: "local" });
    const malformed = await jobsHarness.send("POST", "/api/jobs/remind/schedule", {
      $schedule: { after: "soon" },
    });
    expect(malformed.status).toBe(400);
    // 2099 is not a leap year: Date.parse would roll Feb 29 into Mar 1 and
    // run the job a day late instead of refusing the malformed date.
    const nonExistentDate = await jobsHarness.send("POST", "/api/jobs/remind/schedule", {
      $schedule: { at: "2099-02-29T10:00:00Z" },
    });
    expect(nonExistentDate.status).toBe(400);
    expect(nonExistentDate.body.details).toMatchObject({
      code: "JOBS_INVALID_SCHEDULE",
      runtime: "local",
    });
    expect((await jobsHarness.tick()).body.started).toBe(0);
  });

  it("expires a run that was not started within its ttl", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const run = vi.fn(() => "late");
    const jobsHarness = harness(defineTasks({ fresh: task({ defaults: { ttl: 30 }, run }) }));
    const { body } = await jobsHarness.trigger("fresh", {});

    vi.setSystemTime(new Date("2026-01-01T00:00:31.000Z"));
    expect((await jobsHarness.tick()).body).toMatchObject({ started: 0, expired: 1 });
    expect((await jobsHarness.status("fresh", body.handleId)).body.status).toBe("expired");
    expect(run).not.toHaveBeenCalled();
  });

  it("returns the existing run for a repeated idempotency key", async () => {
    const jobsHarness = harness(defineTasks({ charge: task({ run: () => "charged" }) }));
    const [first, second] = await Promise.all([
      jobsHarness.trigger("charge", { $options: { idempotencyKey: "order_1" } }),
      jobsHarness.trigger("charge", { $options: { idempotencyKey: "order_1" } }),
    ]);
    expect(first.body.handleId).toBe(second.body.handleId);
    const other = await jobsHarness.trigger("charge", { $options: { idempotencyKey: "order_2" } });
    expect(other.body.handleId).not.toBe(first.body.handleId);
    expect((await jobsHarness.tick()).body.started).toBe(2);
  });

  it.each([
    { idempotencyKey: undefined, failingWrite: 1 },
    { idempotencyKey: undefined, failingWrite: 2 },
    { idempotencyKey: "order_1", failingWrite: 1 },
    { idempotencyKey: "order_1", failingWrite: 2 },
    { idempotencyKey: "order_1", failingWrite: 3 },
  ])(
    "leaves nothing behind when write $failingWrite of a trigger fails (idempotencyKey: $idempotencyKey)",
    async ({ idempotencyKey, failingWrite }) => {
      const storage = memory();
      const run = vi.fn(() => "charged");
      const jobsHarness = harness(defineTasks({ charge: task({ run }) }), { storage });
      const setItem = storage.setItem.bind(storage);
      let writes = 0;
      vi.spyOn(storage, "setItem").mockImplementation(async (key, value, opts) => {
        writes += 1;
        if (writes === failingWrite) throw new Error("storage write failed");
        return setItem(key, value, opts);
      });
      const body = idempotencyKey ? { $options: { idempotencyKey } } : {};

      expect((await jobsHarness.trigger("charge", body)).status).toBe(500);
      expect(await storage.getKeys()).toEqual([]);

      // The caller retries the failed trigger, and the task runs once.
      expect((await jobsHarness.trigger("charge", body)).status).toBe(200);
      expect((await jobsHarness.tick()).body).toMatchObject({ started: 1, completed: 1 });
      expect(run).toHaveBeenCalledOnce();
    },
  );

  it("reports a removal that fails while cleaning up a failed trigger", async () => {
    const storage = memory();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const jobsHarness = harness(defineTasks({ charge: task({ run: () => "charged" }) }), {
      storage,
    });
    const setItem = storage.setItem.bind(storage);
    vi.spyOn(storage, "setItem").mockImplementation(async (key, value, opts) => {
      if (key.startsWith("due:")) throw new Error("storage write failed");
      return setItem(key, value, opts);
    });
    vi.spyOn(storage, "removeItem").mockRejectedValue(new Error("storage remove failed"));

    expect((await jobsHarness.trigger("charge", {})).status).toBe(500);
    expect(consoleError).toHaveBeenCalledWith(
      "[farm:jobs:local]",
      expect.stringMatching(/could not be stored, and removing runs:run_[a-f0-9]{32} failed:$/),
      "storage remove failed",
    );
  });

  it("cancels a running run, aborts its signal, and keeps it canceled", async () => {
    let release!: () => void;
    let signal: AbortSignal | undefined;
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    const jobsHarness = harness(
      defineTasks({
        slow: task({
          async run(_input: unknown, context) {
            signal = context.signal;
            release();
            await new Promise((resolve) => context.signal?.addEventListener("abort", resolve));
            return "finished anyway";
          },
        }),
      }),
    );
    const { body } = await jobsHarness.trigger("slow", {});
    const ticking = jobsHarness.tick();
    await started;

    const canceled = await jobsHarness.send("POST", "/api/jobs/slow/cancel", {
      handleId: body.handleId,
    });
    expect(canceled.body).toEqual({
      handleId: body.handleId,
      task: "slow",
      runtime: "local",
      canceled: true,
    });
    expect(signal?.aborted).toBe(true);
    await ticking;

    expect((await jobsHarness.status("slow", body.handleId)).body).toMatchObject({
      status: "canceled",
      output: null,
    });
    const again = await jobsHarness.send("POST", "/api/jobs/slow/cancel", {
      handleId: body.handleId,
    });
    expect(again.status).toBe(409);
  });

  it.each(["claim", "retry"])("recovers an interrupted %s index write", async (phase) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const storage = memory();
    let interruptIndex = phase === "claim";
    const tasks = defineTasks({
      work: task({
        run(_input: unknown, context) {
          if (phase === "retry" && context.run?.attempt === 1) {
            interruptIndex = true;
            throw new Error("Retry this task");
          }
          return "recovered";
        },
      }),
    });
    const first = harness(tasks, { storage, leaseMs: 1000 });
    const { body } = await first.trigger("work", {});
    const setItem = storage.setItem.bind(storage);
    vi.spyOn(storage, "setItem").mockImplementation(async (key, value, opts) => {
      if (interruptIndex && key.startsWith("due:")) {
        interruptIndex = false;
        throw new Error("Interrupted due index write");
      }
      return setItem(key, value, opts);
    });

    expect((await first.tick()).status).toBe(500);
    const recovered = harness(tasks, { storage, leaseMs: 1000 });
    expect((await recovered.tick()).body.started).toBe(0);
    vi.setSystemTime(Date.now() + 2000);
    expect((await recovered.tick()).body.completed).toBe(1);
    expect((await recovered.status("work", body.handleId)).body.output).toBe("recovered");
  });

  it("recovers a run whose process stopped mid-attempt once the lease ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const storage = memory();
    let attempts = 0;
    const tasks = defineTasks({
      work: task({
        async run(_input: unknown, context) {
          attempts += 1;
          // The first attempt never settles, standing in for a process that died.
          if (context.run?.attempt === 1) return new Promise<never>(() => {});
          return "recovered";
        },
      }),
    });
    const first = harness(tasks, { storage, leaseMs: 60_000 });
    const { body } = await first.trigger("work", {});
    void first.tick();
    await vi.waitFor(() => expect(attempts).toBe(1));

    const second = harness(tasks, { storage, leaseMs: 60_000 });
    expect((await second.tick()).body.started).toBe(0);
    // waitFor advances the fake clock while it polls, so step well past the lease.
    vi.setSystemTime(new Date("2026-01-01T00:02:00.000Z"));
    expect((await second.tick()).body).toMatchObject({ started: 1, completed: 1 });
    expect((await second.status("work", body.handleId)).body).toMatchObject({
      status: "completed",
      output: "recovered",
      raw: { attempt: 2 },
    });
  });

  it("keeps ticking past a task that ignores its signal once its lease ends", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let hungAttempts = 0;
    let signal: AbortSignal | undefined;
    const quick = vi.fn(() => "done");
    const jobsHarness = harness(
      defineTasks({
        hang: task({
          run(_input: unknown, context) {
            hungAttempts += 1;
            signal = context.signal;
            // Ignores its signal and never settles.
            return new Promise<never>(() => {});
          },
        }),
        quick: task({ run: quick }),
      }),
      { leaseMs: 60_000 },
    );
    const hung = await jobsHarness.trigger("hang", {});
    const first = jobsHarness.tick();
    await vi.waitFor(() => expect(hungAttempts).toBe(1));
    const other = await jobsHarness.trigger("quick", {});
    const second = jobsHarness.tick();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal?.aborted).toBe(true);
    expect((await settled(second)).body).toMatchObject({ started: 1, completed: 1 });
    expect((await first).body).toMatchObject({ started: 1, completed: 0, failed: 0, retried: 0 });
    expect(quick).toHaveBeenCalledOnce();
    expect((await jobsHarness.status("quick", other.body.handleId)).body.status).toBe("completed");

    // The lease ended, but this process still runs attempt 1, so it starts no second one.
    expect((await jobsHarness.tick()).body.started).toBe(0);
    expect(hungAttempts).toBe(1);
    expect((await jobsHarness.status("hang", hung.body.handleId)).body).toMatchObject({
      status: "running",
      raw: { attempt: 1 },
    });
  });

  it("leaves a run this process still executes out of the tick's tickLimit", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let hungAttempts = 0;
    const quick = vi.fn(() => "done");
    const jobsHarness = harness(
      defineTasks({
        hang: task({
          run() {
            hungAttempts += 1;
            // Ignores its signal and never settles.
            return new Promise<never>(() => {});
          },
        }),
        quick: task({ run: quick }),
      }),
      { leaseMs: 60_000, tickLimit: 1 },
    );
    await jobsHarness.trigger("hang", {});
    const first = jobsHarness.tick();
    await vi.waitFor(() => expect(hungAttempts).toBe(1));
    await vi.advanceTimersByTimeAsync(60_000);
    await settled(first);

    // The hung run's lease entry is due again and sorts first, yet this process still runs it.
    const other = await jobsHarness.trigger("quick", {});
    expect((await jobsHarness.tick()).body).toMatchObject({ started: 1, completed: 1 });
    expect(quick).toHaveBeenCalledOnce();
    expect((await jobsHarness.status("quick", other.body.handleId)).body.status).toBe("completed");
    expect(hungAttempts).toBe(1);
  });

  it("records the result of an attempt that outlived its lease once it returns", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const finishes: Array<(value: string) => void> = [];
    const jobsHarness = harness(
      defineTasks({
        stubborn: task({
          run: () => new Promise<string>((resolve) => finishes.push(resolve)),
        }),
      }),
      { leaseMs: 60_000 },
    );
    const { body } = await jobsHarness.trigger("stubborn", {});
    const first = jobsHarness.tick();
    await vi.waitFor(() => expect(finishes).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await settled(first)).body).toMatchObject({ started: 1, completed: 0 });
    expect((await jobsHarness.tick()).body.started).toBe(0);

    finishes[0]!("late");
    await vi.waitFor(async () => {
      expect((await jobsHarness.status("stubborn", body.handleId)).body).toMatchObject({
        status: "completed",
        output: "late",
        raw: { attempt: 1 },
      });
    });
    expect((await jobsHarness.tick()).body.started).toBe(0);
    expect(finishes).toHaveLength(1);
  });

  it("reports an attempt that outlived its lease and then failed to store its result", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const storage = memory();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let finish: ((value: string) => void) | undefined;
    const jobsHarness = harness(
      defineTasks({
        stubborn: task({
          run: () =>
            new Promise<string>((resolve) => {
              finish = resolve;
            }),
        }),
      }),
      { storage, leaseMs: 60_000 },
    );
    await jobsHarness.trigger("stubborn", {});
    const first = jobsHarness.tick();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await vi.advanceTimersByTimeAsync(60_000);
    await settled(first);

    vi.spyOn(storage, "setItem").mockRejectedValue(new Error("storage is down"));
    finish!("late");
    await vi.waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith(
        "[farm:jobs:local]",
        expect.stringContaining("outlived its lease and failed to record its result"),
        "storage is down",
      ),
    );
  });

  it("does not queue another poll tick while one is still running", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const storage = memory();
    const getKeys = vi.spyOn(storage, "getKeys");
    const dueScans = () => getKeys.mock.calls.filter(([base]) => base === "due").length;
    let finish: (() => void) | undefined;
    const jobsHarness = harness(
      defineTasks({
        slow: task({
          run: () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        }),
      }),
      { storage, pollIntervalMs: 1_000, leaseMs: 3_600_000 },
    );
    await jobsHarness.trigger("slow", {});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(finish).toBeTypeOf("function");
    expect(dueScans()).toBe(1);

    finish!();
    // The route's tick queues behind every pending tick, so it answers after they all ran.
    await jobsHarness.tick();
    expect(dueScans()).toBe(2);
    await (
      jobsHarness.integration as unknown as { dispose(context: unknown): Promise<void> }
    ).dispose({});
  });

  describe("when listing the storage is slow", () => {
    const toFake = [
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
      "Date",
      "performance",
    ] as const;

    /** A storage that takes `ms` to list its keys, and when each listing of due runs began. */
    function slowStorage(ms: number) {
      const storage = memory();
      const getKeys = storage.getKeys.bind(storage);
      const listings: number[] = [];
      const start = Date.now();
      vi.spyOn(storage, "getKeys").mockImplementation(async (base, options) => {
        if (base === "due") listings.push(Date.now() - start);
        await new Promise((resolve) => setTimeout(resolve, ms));
        return getKeys(base, options);
      });
      return { storage, listings };
    }

    const dispose = (jobsHarness: { integration: unknown }) =>
      (jobsHarness.integration as { dispose(context: unknown): Promise<void> }).dispose({});

    it("pauses between listings and still starts its own runs on time", async () => {
      vi.useFakeTimers({ toFake: [...toFake] });
      const start = Date.now();
      const { storage, listings } = slowStorage(500);
      const started: [string, number][] = [];
      const jobsHarness = harness(
        defineTasks({
          note: task({
            async run(input: { name: string }, { run }) {
              started.push([`${input.name} ${run.attempt}`, Date.now() - start]);
              if (input.name === "flaky" && run.attempt === 1) throw new Error("once");
            },
          }),
        }),
        { storage, pollIntervalMs: 1_000, retryDelayMs: 4_000 },
      );
      await jobsHarness.trigger("note", { name: "late", $options: { delay: "15s" } });
      await jobsHarness.trigger("note", { name: "flaky", $options: { delay: "5s" } });
      await vi.advanceTimersByTimeAsync(60_000);

      // Each pass lists the due and the finished runs, which takes a second.
      expect(listings).toEqual([1_000, 22_000, 43_000]);
      expect(started).toEqual([
        ["flaky 1", 5_000],
        ["flaky 2", 9_000],
        ["late 1", 15_000],
      ]);
      await dispose(jobsHarness);
    });

    it("starts the runs that a process before it left behind on time", async () => {
      vi.useFakeTimers({ toFake: [...toFake] });
      const start = Date.now();
      const { storage, listings } = slowStorage(500);
      const started: number[] = [];
      const tasks = defineTasks({
        note: task({ run: () => void started.push(Date.now() - start) }),
      });
      await harness(tasks, { storage }).trigger("note", { $options: { delay: "9s" } });

      const jobsHarness = harness(tasks, { storage, pollIntervalMs: 1_000 });
      // Any use of the runtime starts its poller.
      await jobsHarness.trigger("note", { $options: { delay: "1h" } });
      await vi.advanceTimersByTimeAsync(20_000);

      expect(listings).toEqual([1_000]);
      expect(started).toEqual([9_000]);
      await dispose(jobsHarness);
    });

    it("also pauses when a due run cannot be claimed", async () => {
      vi.useFakeTimers({ toFake: [...toFake] });
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { storage, listings } = slowStorage(500);
      let started = 0;
      const jobsHarness = harness(defineTasks({ note: task({ run: () => void (started += 1) }) }), {
        storage,
        pollIntervalMs: 1_000,
      });
      await jobsHarness.trigger("note", { $options: { delay: "1s" } });
      const setItem = vi.spyOn(storage, "setItem").mockRejectedValue(new Error("storage is down"));
      await vi.advanceTimersByTimeAsync(6_000);
      expect(listings).toEqual([1_000]);
      expect(started).toBe(0);

      // The run is still known, so it starts once the storage works again.
      setItem.mockRestore();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(listings).toEqual([1_000]);
      expect(started).toBe(1);
      await dispose(jobsHarness);
    });

    it("lists on every poll while that is quick", async () => {
      vi.useFakeTimers({ toFake: [...toFake] });
      const { storage, listings } = slowStorage(1);
      const jobsHarness = harness(defineTasks({ note: task({ run: () => null }) }), {
        storage,
        pollIntervalMs: 1_000,
      });
      await jobsHarness.trigger("note", { $options: { delay: "1h" } });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(listings).toEqual([1_000, 2_000, 3_000, 4_000, 5_000]);
      await dispose(jobsHarness);
    });
  });

  it("hides runs from other tasks and unknown handles", async () => {
    const jobsHarness = harness(
      defineTasks({ a: task({ run: () => "a" }), b: task({ run: () => "b" }) }),
    );
    const { body } = await jobsHarness.trigger("a", {});
    expect((await jobsHarness.status("b", body.handleId)).status).toBe(404);
    expect((await jobsHarness.status("a", "run_../../idem")).status).toBe(404);
    const cancel = await jobsHarness.send("POST", "/api/jobs/b/cancel", {
      handleId: body.handleId,
    });
    expect(cancel.status).toBe(404);
  });

  it("removes finished runs after retentionMs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const storage = memory();
    const jobsHarness = harness(defineTasks({ once: task({ run: () => "done" }) }), {
      storage,
      retentionMs: 60_000,
    });
    const { body } = await jobsHarness.trigger("once", { $options: { idempotencyKey: "k" } });
    await jobsHarness.tick();
    expect((await jobsHarness.status("once", body.handleId)).body.status).toBe("completed");

    vi.setSystemTime(new Date("2026-01-01T00:01:00.000Z"));
    expect((await jobsHarness.tick()).body.removed).toBe(1);
    expect((await jobsHarness.status("once", body.handleId)).status).toBe(404);
    expect(await storage.getKeys()).toEqual([]);
  });

  it("still removes a finished run after a deploy raised retentionMs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const storage = memory();
    const tasks = defineTasks({ once: task({ run: () => "done" }) });
    const before = harness(tasks, { storage, retentionMs: 60_000 });
    const { body } = await before.trigger("once", { $options: { idempotencyKey: "k" } });
    await before.tick();

    const after = harness(tasks, { storage, retentionMs: 180_000 });
    vi.setSystemTime(new Date("2026-01-01T00:01:00.000Z"));
    // Due under the old retention, but the new one keeps the run for two more minutes.
    expect((await after.tick()).body.removed).toBe(0);
    expect((await after.status("once", body.handleId)).body.status).toBe("completed");

    vi.setSystemTime(new Date("2026-01-01T00:03:00.000Z"));
    expect((await after.tick()).body.removed).toBe(1);
    expect((await after.status("once", body.handleId)).status).toBe(404);
    expect(await storage.getKeys()).toEqual([]);
  });

  it("refuses task defaults it cannot honor at setup", () => {
    expect(() =>
      jobs({
        runtime: testRuntime(),
        tasks: defineTasks({
          email: task({
            defaults: { queue: "email", concurrencyKey: "user" },
            run: () => null,
          }),
        }),
      }),
    ).toThrowError(/`defaults.queue`, `defaults.concurrencyKey`, which the "local" jobs runtime/);
  });

  it("reports every invalid option at once", () => {
    expect(() =>
      local({ pollIntervalMs: 0, leaseMs: -1, tickLimit: 1.5, retryDelayMs: -5, storage: "" }),
    ).toThrowError(/pollIntervalMs[\s\S]*leaseMs[\s\S]*tickLimit[\s\S]*retryDelayMs[\s\S]*storage/);
  });

  it("refuses timer options longer than a timer can wait", () => {
    // setTimeout and setInterval run a longer delay after 1 ms, which aborted every attempt.
    expect(() =>
      local({ leaseMs: 2 ** 31, pollIntervalMs: 30 * 24 * 60 * 60 * 1000 }),
    ).toThrowError(
      /pollIntervalMs` must be at most 2147483647[\s\S]*leaseMs` must be at most 2147483647/,
    );
    expect(() => local({ leaseMs: 2 ** 31 - 1, pollIntervalMs: 2 ** 31 - 1 })).not.toThrow();
  });

  it("refuses the in-memory default storage in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const integration = jobs({
      runtime: local({ pollIntervalMs: false }),
      tasks: defineTasks({ once: task({ run: () => "done" }) }),
    });
    const route = (integration.routes as unknown as JobsTestRoute[]).find((entry) =>
      entry.path.endsWith("/once/trigger"),
    );
    const response = await route!.handler(
      new Request("http://farm.test/api/jobs/once/trigger", { method: "POST", body: "{}" }),
      serverContext,
    );
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.details).toMatchObject({ code: "JOBS_LOCAL_STORAGE_NOT_PERSISTENT" });
    expect(body.error).toContain('"jobs" storage namespace');
  });

  it("refuses the in-memory default storage on a Cloudflare worker, where NODE_ENV is unset", async () => {
    // What a built worker sees: no NODE_ENV, and its bindings on globalThis.__env__.
    vi.stubEnv("NODE_ENV", undefined);
    vi.stubGlobal("__env__", { CRON_SECRET: "s3cret" });
    try {
      const integration = jobs({
        runtime: local({ pollIntervalMs: false }),
        tasks: defineTasks({ once: task({ run: () => "done" }) }),
      });
      const route = (integration.routes as unknown as JobsTestRoute[]).find((entry) =>
        entry.path.endsWith("/once/trigger"),
      );
      const response = await route!.handler(
        new Request("http://farm.test/api/jobs/once/trigger", { method: "POST", body: "{}" }),
        serverContext,
      );
      expect(response.status).toBe(500);
      expect((await response.json()).details).toMatchObject({
        code: "JOBS_LOCAL_STORAGE_NOT_PERSISTENT",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("guards the tick route with the cron secret outside development", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "s3cret");
    const jobsHarness = harness(defineTasks({ once: task({ run: () => "done" }) }));
    expect((await jobsHarness.tick()).status).toBe(401);
    expect((await jobsHarness.tick({ authorization: "Bearer wrong" })).status).toBe(401);
    const allowed = await jobsHarness.tick({ authorization: "Bearer s3cret" });
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual({
      started: 0,
      completed: 0,
      failed: 0,
      retried: 0,
      expired: 0,
      removed: 0,
    });
  });

  it("polls for due runs after the app is ready and stops on dispose", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const run = vi.fn(() => "polled");
    const integration = jobs({
      runtime: local({ storage: memory(), pollIntervalMs: 1_000, retryDelayMs: 0 }),
      tasks: defineTasks({ once: task({ run }) }),
    }) as unknown as {
      routes: JobsTestRoute[];
      ready(context: unknown): Promise<void>;
      dispose(context: unknown): Promise<void>;
    };
    await integration.ready({});
    const route = integration.routes.find((entry) => entry.path.endsWith("/once/trigger"));
    await route!.handler(
      new Request("http://farm.test/api/jobs/once/trigger", { method: "POST", body: "{}" }),
      serverContext,
    );
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());

    await integration.dispose({});
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts a running attempt on dispose and hands its run back uncounted", async () => {
    const storage = memory();
    const signals: AbortSignal[] = [];
    const tasks = defineTasks({
      report: task({
        defaults: { retry: false },
        run(_input: unknown, context) {
          const signal = context.signal!;
          signals.push(signal);
          if (signals.length > 1) return "done";
          // Stops when its signal aborts, and returns a value that must not be stored.
          return new Promise<string>((resolve) => {
            signal.addEventListener("abort", () => resolve("stopped"));
          });
        },
      }),
    });
    const first = harness(tasks, { storage, leaseMs: 60_000 });
    const { body } = await first.trigger("report", {});
    const ticking = first.tick();
    await vi.waitFor(() => expect(signals).toHaveLength(1));

    const dispose = () =>
      (first.integration as unknown as { dispose(context: unknown): Promise<void> }).dispose({});
    await dispose();
    expect(signals[0]!.aborted).toBe(true);
    expect((signals[0]!.reason as Error).message).toContain("shutting down");
    expect((await ticking).body).toMatchObject({ started: 1, completed: 0, failed: 0 });
    expect((await first.status("report", body.handleId)).body).toMatchObject({
      status: "queued",
      startedAt: null,
      raw: { attempt: 0 },
    });

    // The next process picks the run up at once, and its only attempt is still left.
    const next = harness(tasks, { storage, leaseMs: 60_000 });
    expect((await next.tick()).body).toMatchObject({ started: 1, completed: 1 });
    expect((await next.status("report", body.handleId)).body).toMatchObject({
      status: "completed",
      output: "done",
      raw: { attempt: 1 },
    });
    await dispose();
    expect((await next.status("report", body.handleId)).body.status).toBe("completed");
  });

  it("keeps a run handed back on dispose from expiring under its ttl", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const storage = memory();
    let attempts = 0;
    const tasks = defineTasks({
      report: task({
        defaults: { ttl: 60 },
        run(_input: unknown, context) {
          attempts += 1;
          if (attempts > 1) return "done";
          return new Promise<string>((resolve) => {
            context.signal!.addEventListener("abort", () => resolve("stopped"));
          });
        },
      }),
    });
    const first = harness(tasks, { storage, leaseMs: 600_000 });
    const { body } = await first.trigger("report", {});
    void first.tick();
    await vi.waitFor(() => expect(attempts).toBe(1));
    await (first.integration as unknown as { dispose(context: unknown): Promise<void> }).dispose(
      {},
    );

    // The run started within its ttl, so a restart after the ttl still runs it.
    vi.setSystemTime(new Date("2026-01-01T00:05:00.000Z"));
    const next = harness(tasks, { storage, leaseMs: 600_000 });
    expect((await next.tick()).body).toMatchObject({ started: 1, completed: 1, expired: 0 });
    expect((await next.status("report", body.handleId)).body.status).toBe("completed");
  });

  it("reports a run dispose cannot hand back and leaves it to its lease", async () => {
    const storage = memory();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let started = false;
    const jobsHarness = harness(
      defineTasks({
        report: task({
          run(_input: unknown, context) {
            started = true;
            return new Promise<string>((resolve) => {
              context.signal!.addEventListener("abort", () => resolve("stopped"));
            });
          },
        }),
      }),
      { storage, leaseMs: 60_000 },
    );
    const { body } = await jobsHarness.trigger("report", {});
    void jobsHarness.tick();
    await vi.waitFor(() => expect(started).toBe(true));

    // Only the hand-back's write fails; the run's other writes still succeed.
    const setItem = storage.setItem.bind(storage);
    let failed = false;
    vi.spyOn(storage, "setItem").mockImplementation(async (key, value, opts) => {
      if (!failed && key === `runs:${body.handleId}`) {
        failed = true;
        throw new Error("storage is down");
      }
      return setItem(key, value, opts);
    });
    await (
      jobsHarness.integration as unknown as { dispose(context: unknown): Promise<void> }
    ).dispose({});
    expect(consoleError).toHaveBeenCalledWith(
      "[farm:jobs:local]",
      expect.stringContaining(`Run ${body.handleId} could not be handed back at shutdown`),
      "storage is down",
    );
    // What the aborted task returned is not stored as the run's result.
    expect((await jobsHarness.status("report", body.handleId)).body).toMatchObject({
      status: "running",
      output: null,
      raw: { attempt: 1 },
    });
  });

  it("stops waiting for a task that ignores its signal on dispose and drops its late result", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const storage = memory();
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const finishes: Array<(value: string) => void> = [];
    const tasks = defineTasks({
      stubborn: task({
        run: () => new Promise<string>((resolve) => finishes.push(resolve)),
      }),
    });
    const first = harness(tasks, { storage, leaseMs: 600_000 });
    const { body } = await first.trigger("stubborn", {});
    void first.tick();
    await vi.waitFor(() => expect(finishes).toHaveLength(1));

    const disposing = (
      first.integration as unknown as { dispose(context: unknown): Promise<void> }
    ).dispose({});
    // The run is handed back before dispose() waits for the task.
    await vi.waitFor(async () =>
      expect((await first.status("stubborn", body.handleId)).body.status).toBe("queued"),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await settled(disposing);
    expect(consoleWarn).toHaveBeenCalledWith(
      "[farm:jobs:local]",
      expect.stringContaining(`Run ${body.handleId} did not stop within 5000 ms of shutdown`),
    );

    // Another process runs the run again; the first task's late result does not overwrite it.
    const next = harness(tasks, { storage, leaseMs: 600_000 });
    const second = next.tick();
    await vi.waitFor(() => expect(finishes).toHaveLength(2));
    finishes[1]!("second");
    expect((await second).body).toMatchObject({ started: 1, completed: 1 });
    finishes[0]!("late");
    await vi.advanceTimersByTimeAsync(0);
    expect((await next.status("stubborn", body.handleId)).body).toMatchObject({
      status: "completed",
      output: "second",
      raw: { attempt: 1 },
    });
  });

  it.each(["reads", "writes"] as const)(
    "starts no attempt when dispose() runs while a claim %s storage",
    async (phase) => {
      const storage = memory();
      const run = vi.fn(() => "ran");
      const jobsHarness = harness(defineTasks({ once: task({ run }) }), { storage });
      const { body } = await jobsHarness.trigger("once", {});
      const runKey = `runs:${body.handleId}`;
      const stored = async () => ({
        record: await storage.getItem(runKey),
        keys: (await storage.getKeys()).sort(),
      });
      const before = await stored();

      // Holds the claim's first read or write of the run record until dispose() has run.
      let paused = false;
      let reached!: () => void;
      const reachedStorage = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let resume!: () => void;
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const hold = async (key: string, method: "getItem" | "setItem") => {
        if (paused || key !== runKey || method !== (phase === "reads" ? "getItem" : "setItem")) {
          return;
        }
        paused = true;
        reached();
        await gate;
      };
      const getItem = storage.getItem.bind(storage);
      vi.spyOn(storage, "getItem").mockImplementation(async (key, opts) => {
        const value = await getItem(key, opts);
        await hold(key, "getItem");
        return value;
      });
      const setItem = storage.setItem.bind(storage);
      vi.spyOn(storage, "setItem").mockImplementation(async (key, value, opts) => {
        await hold(key, "setItem");
        return setItem(key, value, opts);
      });

      const ticking = jobsHarness.tick();
      await reachedStorage;
      await (
        jobsHarness.integration as unknown as { dispose(context: unknown): Promise<void> }
      ).dispose({});
      resume();

      expect((await ticking).body).toMatchObject({ started: 0, completed: 0 });
      expect(run).not.toHaveBeenCalled();
      expect(await stored()).toEqual(before);
    },
  );
});
