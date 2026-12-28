// @vitest-environment node
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { createIntegrationServerClient } from "../integration-client";
import {
  defineTasks,
  inngest,
  jobs,
  supportsJobsRuntimeCapability,
  task,
  trigger,
  type InferJobsTaskInput,
  type InferJobsTaskOutput,
  type JobsRuntimeCapabilities,
} from "../../../farm-integrations/src/jobs/index";

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

// The handler context of an HTTP request: not an in-process `api` call.
const httpContext = { req: { get: () => undefined } };

type JobsTestRoute = {
  path: string;
  method: string;
  handler(request: Request, context: unknown): Promise<Response>;
};

describe("jobs integration", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("rejects malformed and non-object JSON before dispatching a job", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const integration = jobs({
      runtime: trigger({ apiKey: "tr_dev_test" }),
      tasks: defineTasks({
        sendEmail: task({
          async run(input: { recipient: string }) {
            return input;
          },
        }),
      }),
      authorize: () => true,
    });
    const routes = integration.routes as JobsTestRoute[];
    const triggerRoute = routes.find((route) => route.path.endsWith("/trigger"));

    // A bare array is a valid payload for array-input tasks; see
    // jobs-trigger-payload.test.ts.
    for (const body of ["{", "null", '"recipient"']) {
      const response = await triggerRoute!.handler(
        new Request("https://farmjs.dev/api/jobs/send-email/trigger", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }),
        httpContext,
      );
      expect(response.status).toBe(400);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects scalar batch items, as trigger rejects a scalar body", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => jsonResponse({ id: "batch_1", runs: ["run_1"] }));
    const integration = jobs({
      runtime: trigger({ apiKey: "tr_dev_test" }),
      tasks: defineTasks({
        countTokens: task({
          async run(input: number) {
            return input;
          },
        }),
      }),
      authorize: () => true,
    });
    const routes = integration.routes as JobsTestRoute[];
    const batchRoute = routes.find((route) => route.path.endsWith("/batch-trigger"));

    for (const [items, index] of [
      [[42], 0],
      [[{ $value: 1 }, "hello"], 1],
      [[{ $value: 1 }, { $value: 2 }, null], 2],
    ] as const) {
      const response = await batchRoute!.handler(
        new Request("https://farmjs.dev/api/jobs/count-tokens/batch-trigger", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items }),
        }),
        httpContext,
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe(
        `Batch item ${index} must be a JSON object or array. Send a scalar input as { "$value": ... }.`,
      );
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects launch options of the wrong type before dispatching a job", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => jsonResponse({ id: "run_1", runs: ["run_1"] }));
    const integration = jobs({
      runtime: trigger({ apiKey: "tr_dev_test" }),
      tasks: defineTasks({
        countTokens: task({
          async run(input: number) {
            return input;
          },
        }),
      }),
      authorize: () => true,
    });
    const routes = integration.routes as JobsTestRoute[];
    const send = async (operation: string, body: unknown) => {
      const route = routes.find((entry) => entry.path.endsWith(`/count-tokens/${operation}`));
      const response = await route!.handler(
        new Request(`https://farmjs.dev/api/jobs/count-tokens/${operation}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        httpContext,
      );
      return { status: response.status, error: ((await response.json()) as any).error };
    };

    const refused: Array<[string, unknown, string]> = [
      [
        "trigger",
        { $value: 1, $options: { tags: "urgent" } },
        "$options.tags must be an array of strings.",
      ],
      ["trigger", { $value: 1, $options: "urgent" }, "$options must be an object."],
      [
        "trigger",
        { $value: 1, $options: { tags: [1] } },
        "$options.tags must be an array of strings.",
      ],
      [
        "trigger",
        { $value: 1, $options: { idempotencyKey: 5 } },
        "$options.idempotencyKey must be a string.",
      ],
      [
        "trigger",
        { $value: 1, $options: { debounce: "1s" } },
        "$options.debounce must be an object with key and delay.",
      ],
      [
        "trigger",
        { $value: 1, $options: { debounce: { key: 5, delay: "1s" } } },
        "$options.debounce.key must be a string.",
      ],
      [
        "trigger",
        { input: 1, options: { tags: "urgent" } },
        "options.tags must be an array of strings.",
      ],
      [
        "batch-trigger",
        { items: [{ $value: 1 }, { $value: 2, $options: { tags: "urgent" } }] },
        "$options.tags must be an array of strings.",
      ],
      [
        "schedule",
        { $value: 1, $schedule: { after: "1h", tags: "urgent" } },
        "$schedule.tags must be an array of strings.",
      ],
      [
        "schedule",
        { $value: 1, $options: { tags: "urgent" }, $schedule: { after: "1h" } },
        "$options.tags must be an array of strings.",
      ],
      ["schedule", { $value: 1, $schedule: "1h" }, "$schedule must be an object."],
    ];
    for (const [operation, body, error] of refused) {
      expect(await send(operation, body), JSON.stringify(body)).toEqual({ status: 400, error });
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // Well-typed options, and options left out with null, still go through.
    const accepted = await send("trigger", {
      $value: 1,
      $options: { tags: ["urgent"], idempotencyKey: null, debounce: null },
    });
    expect(accepted.status).toBe(200);
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)).options.tags).toEqual(["urgent"]);
  });

  it("answers HTTP requests only when authorize allows them", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tasks = defineTasks({
      sendEmail: task({
        async run(input: { recipient: string }) {
          return input;
        },
      }),
    });
    const requests = [
      ["GET", "https://farmjs.dev/api/jobs/tasks"],
      ["POST", "https://farmjs.dev/api/jobs/send-email/trigger", { recipient: "a@b.c" }],
      ["POST", "https://farmjs.dev/api/jobs/send-email/batch-trigger", { items: [{}] }],
      ["POST", "https://farmjs.dev/api/jobs/send-email/schedule", { after: "1m" }],
      ["GET", "https://farmjs.dev/api/jobs/send-email/status?handleId=run_1"],
      ["POST", "https://farmjs.dev/api/jobs/send-email/cancel", { handleId: "run_1" }],
    ] as const;
    const call = (
      integration: ReturnType<typeof jobs>,
      [method, url, body]: (typeof requests)[number],
    ) => {
      const pathname = new URL(url).pathname;
      const route = (integration.routes as JobsTestRoute[]).find(
        (candidate) => candidate.method === method && candidate.path === pathname,
      )!;
      return route.handler(
        new Request(url, {
          method,
          headers: body ? { "content-type": "application/json" } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        }),
        httpContext,
      );
    };

    // Without authorize, no HTTP caller reaches the provider.
    const closed = jobs({ runtime: trigger({ apiKey: "tr_dev_test" }), tasks });
    for (const request of requests) {
      const response = await call(closed, request);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: string }).error).toContain("authorize");
    }

    const denied = jobs({
      runtime: trigger({ apiKey: "tr_dev_test" }),
      tasks,
      authorize: () => false,
    });
    for (const request of requests) expect((await call(denied, request)).status).toBe(403);

    const answered = jobs({
      runtime: trigger({ apiKey: "tr_dev_test" }),
      tasks,
      authorize: () => new Response("sign in", { status: 401 }),
    });
    for (const request of requests) expect((await call(answered, request)).status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();

    // An allowed request sees the task and operation, and can read the body
    // without consuming it for the route.
    fetchSpy.mockResolvedValueOnce(jsonResponse({ id: "run_1" }));
    const seen: unknown[] = [];
    const allowed = jobs({
      runtime: trigger({ apiKey: "tr_dev_test" }),
      tasks,
      async authorize(request, context) {
        seen.push({ ...context, body: await request.json() });
        return true;
      },
    });
    const response = await call(allowed, requests[1]);
    expect(response.status).toBe(200);
    expect(seen).toEqual([
      { task: "sendEmail", operation: "trigger", body: { recipient: "a@b.c" } },
    ]);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("does not read or cancel another task's Trigger.dev run", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        jsonResponse({ id: "run_other", output: { secret: "x" }, taskIdentifier: "charge-card" }),
      );
    const integration = jobs({
      runtime: trigger({ apiKey: "tr_dev_test" }),
      tasks: defineTasks({
        sendEmail: task({
          async run(input: { recipient: string }) {
            return input;
          },
        }),
      }),
    });
    const api = createIntegrationServerClient(
      { integrations: { jobs: integration } },
      { request: new Request("https://farmjs.dev/jobs") },
    );

    const status = await api.jobs.sendEmail.status({ query: { handleId: "run_other" } });
    expect(status.data).toBeNull();
    expect(status.error?.status).toBe(404);
    expect(JSON.stringify(status.error)).not.toContain("secret");

    const cancel = await api.jobs.sendEmail.cancel({ body: { handleId: "run_other" } });
    expect(cancel.data).toBeNull();
    expect(cancel.error?.status).toBe(404);
    // Only the two lookups: the cancel request itself is never sent.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const [url] of fetchSpy.mock.calls) {
      expect(url).toBe("https://api.trigger.dev/api/v3/runs/run_other");
    }
  });

  it("infers task input/output types and exposes task metadata", async () => {
    const tasks = defineTasks({
      sendWelcomeEmail: task({
        description: "Send a welcome email after signup.",
        defaults: {
          queue: {
            name: "email",
            concurrencyLimit: 2,
          },
          retry: {
            attempts: 3,
          },
          ttl: "5m",
          tags: ["system"],
          concurrencyKey(input: { userId: string }) {
            return `user:${input.userId}`;
          },
          idempotencyKey(input: { userId: string }) {
            return `welcome:${input.userId}`;
          },
        },
        async run(input: { userId: string }) {
          return {
            messageId: `msg_${input.userId}`,
          };
        },
      }),
      nightlyCleanup: task<void, { deleted: number }>({
        description: "Delete expired sessions every night.",
        schedule: {
          cron: "0 2 * * *",
          timezone: "Africa/Addis_Ababa",
        },
        async run() {
          return {
            deleted: 12,
          };
        },
      }),
    });

    expectTypeOf<InferJobsTaskInput<(typeof tasks)["sendWelcomeEmail"]>>().toEqualTypeOf<{
      userId: string;
    }>();
    expectTypeOf<InferJobsTaskOutput<(typeof tasks)["sendWelcomeEmail"]>>().toEqualTypeOf<{
      messageId: string;
    }>();

    const integration = jobs({
      runtime: trigger({
        apiKey: "tr_dev_test",
      }),
      tasks,
    });
    const api = createIntegrationServerClient(
      {
        integrations: {
          jobs: integration,
        },
      },
      {
        request: new Request("https://farmjs.dev/dashboard"),
      },
    );

    const result = await api.jobs.tasks.list();

    expect(result.error).toBeNull();
    expect(result.data).toEqual([
      {
        key: "sendWelcomeEmail",
        id: "send-welcome-email",
        remoteId: "send-welcome-email",
        description: "Send a welcome email after signup.",
        schedule: null,
        runtime: "trigger",
        configured: true,
        capabilities: {
          delay: true,
          schedule: true,
          debounce: true,
          tags: true,
          cancel: true,
          batchTrigger: true,
          queue: true,
          retry: true,
          ttl: true,
          concurrencyKey: true,
          idempotencyKey: true,
        },
        paths: {
          trigger: "/api/jobs/send-welcome-email/trigger",
          schedule: "/api/jobs/send-welcome-email/schedule",
          batchTrigger: "/api/jobs/send-welcome-email/batch-trigger",
          status: "/api/jobs/send-welcome-email/status",
          cancel: "/api/jobs/send-welcome-email/cancel",
        },
        defaults: {
          queue: {
            name: "email",
            concurrencyLimit: 2,
          },
          retryAttempts: 3,
          ttl: "5m",
          tags: ["system"],
          hasConcurrencyKey: true,
          hasIdempotencyKey: true,
        },
      },
      {
        key: "nightlyCleanup",
        id: "nightly-cleanup",
        remoteId: "nightly-cleanup",
        description: "Delete expired sessions every night.",
        schedule: {
          cron: "0 2 * * *",
          timezone: "Africa/Addis_Ababa",
        },
        runtime: "trigger",
        configured: true,
        capabilities: {
          delay: true,
          schedule: true,
          debounce: true,
          tags: true,
          cancel: true,
          batchTrigger: true,
          queue: true,
          retry: true,
          ttl: true,
          concurrencyKey: true,
          idempotencyKey: true,
        },
        paths: {
          trigger: "/api/jobs/nightly-cleanup/trigger",
          schedule: "/api/jobs/nightly-cleanup/schedule",
          batchTrigger: "/api/jobs/nightly-cleanup/batch-trigger",
          status: "/api/jobs/nightly-cleanup/status",
          cancel: "/api/jobs/nightly-cleanup/cancel",
        },
        defaults: {
          queue: null,
          retryAttempts: null,
          ttl: null,
          tags: [],
          hasConcurrencyKey: false,
          hasIdempotencyKey: false,
        },
      },
    ]);
  });

  it("merges trigger defaults into Trigger.dev launch payloads and normalizes run status", async () => {
    const tasks = defineTasks({
      sendWelcomeEmail: task({
        defaults: {
          queue: {
            name: "email",
            concurrencyLimit: 2,
          },
          retry: {
            attempts: 3,
          },
          ttl: "5m",
          tags: ["system"],
          concurrencyKey(input: { userId: string }) {
            return `user:${input.userId}`;
          },
          idempotencyKey(input: { userId: string }) {
            return `welcome:${input.userId}`;
          },
        },
        async run(input: { userId: string }) {
          return {
            messageId: `msg_${input.userId}`,
          };
        },
      }),
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ id: "run_123" }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: "run_123",
          status: "COMPLETED",
          createdAt: "2026-04-15T08:00:00.000Z",
          startedAt: "2026-04-15T08:01:00.000Z",
          finishedAt: "2026-04-15T08:02:00.000Z",
          output: {
            messageId: "msg_usr_123",
          },
          tags: ["system", "signup"],
          taskIdentifier: "send-welcome-email",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ id: "run_123", status: "EXECUTING", taskIdentifier: "send-welcome-email" }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true }));

    const integration = jobs({
      runtime: trigger({
        apiKey: "tr_dev_test",
      }),
      tasks,
    });
    const api = createIntegrationServerClient(
      {
        integrations: {
          jobs: integration,
        },
      },
      {
        request: new Request("https://farmjs.dev/jobs"),
      },
    );

    const triggerResult = await api.jobs.sendWelcomeEmail.trigger({
      body: {
        userId: "usr_123",
        $options: {
          delay: new Date("2026-04-15T08:10:00.000Z"),
          debounce: {
            key: "welcome:usr_123",
            delay: "30s",
          },
          tags: ["signup"],
        },
      },
    });

    expect(triggerResult.error).toBeNull();
    expect(triggerResult.data).toMatchObject({
      handleId: "run_123",
      task: "sendWelcomeEmail",
      runtime: "trigger",
      providerTaskId: "send-welcome-email",
    });

    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "https://api.trigger.dev/api/v1/tasks/send-welcome-email/trigger",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          authorization: "Bearer tr_dev_test",
        }),
      }),
    );

    const triggerBody = JSON.parse(
      String(fetchSpy.mock.calls[0]?.[1] && (fetchSpy.mock.calls[0][1] as RequestInit).body),
    );
    expect(triggerBody).toEqual({
      payload: {
        userId: "usr_123",
      },
      context: {
        source: "farmjs/jobs",
        task: "sendWelcomeEmail",
      },
      options: {
        idempotencyKey: "welcome:usr_123",
        concurrencyKey: "user:usr_123",
        queue: {
          name: "email",
          concurrencyLimit: 2,
        },
        maxAttempts: 3,
        ttl: "5m",
        tags: ["system", "signup"],
        delay: "2026-04-15T08:10:00.000Z",
        debounce: {
          key: "welcome:usr_123",
          delay: "30s",
        },
      },
    });

    const statusResult = await api.jobs.sendWelcomeEmail.status({
      query: {
        handleId: "run_123",
      },
    });

    expect(statusResult.error).toBeNull();
    expect(statusResult.data).toEqual({
      handleId: "run_123",
      providerRunId: "run_123",
      task: "sendWelcomeEmail",
      runtime: "trigger",
      status: "completed",
      providerStatus: "COMPLETED",
      queuedAt: "2026-04-15T08:00:00.000Z",
      startedAt: "2026-04-15T08:01:00.000Z",
      finishedAt: "2026-04-15T08:02:00.000Z",
      output: {
        messageId: "msg_usr_123",
      },
      error: null,
      tags: ["system", "signup"],
      raw: {
        id: "run_123",
        status: "COMPLETED",
        createdAt: "2026-04-15T08:00:00.000Z",
        startedAt: "2026-04-15T08:01:00.000Z",
        finishedAt: "2026-04-15T08:02:00.000Z",
        output: {
          messageId: "msg_usr_123",
        },
        tags: ["system", "signup"],
        taskIdentifier: "send-welcome-email",
      },
    });

    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      "https://api.trigger.dev/api/v3/runs/run_123",
      expect.objectContaining({
        method: "GET",
      }),
    );

    const cancelResult = await api.jobs.sendWelcomeEmail.cancel({
      body: {
        handleId: "run_123",
      },
    });

    expect(cancelResult.error).toBeNull();
    expect(cancelResult.data).toEqual({
      handleId: "run_123",
      task: "sendWelcomeEmail",
      runtime: "trigger",
      canceled: true,
    });
    // Cancel looks the run up first, to act only on this task's runs.
    expect(fetchSpy).toHaveBeenNthCalledWith(
      3,
      "https://api.trigger.dev/api/v3/runs/run_123",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      4,
      "https://api.trigger.dev/api/v2/runs/run_123/cancel",
      expect.objectContaining({
        method: "POST",
      }),
    );
  });

  it("schedules a one-off Trigger.dev run with at or after timing", async () => {
    const tasks = defineTasks({
      sendWelcomeEmail: task({
        defaults: {
          tags: ["system"],
          idempotencyKey(input: { userId: string }) {
            return `welcome:${input.userId}`;
          },
        },
        async run(input: { userId: string }) {
          return {
            messageId: `msg_${input.userId}`,
          };
        },
      }),
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        id: "run_scheduled_123",
      }),
    );

    const integration = jobs({
      runtime: trigger({
        apiKey: "tr_dev_test",
      }),
      tasks,
    });
    const api = createIntegrationServerClient(
      {
        integrations: {
          jobs: integration,
        },
      },
      {
        request: new Request("https://farmjs.dev/jobs"),
      },
    );

    const result = await api.jobs.sendWelcomeEmail.schedule({
      body: {
        userId: "usr_123",
        $schedule: {
          at: new Date("2026-04-15T10:00:00.000Z"),
          tags: ["scheduled"],
        },
      },
    });

    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({
      handleId: "run_scheduled_123",
      task: "sendWelcomeEmail",
      runtime: "trigger",
      providerTaskId: "send-welcome-email",
      scheduledFor: "2026-04-15T10:00:00.000Z",
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.trigger.dev/api/v1/tasks/send-welcome-email/trigger",
      expect.objectContaining({
        method: "POST",
      }),
    );

    expect(
      JSON.parse(
        String(fetchSpy.mock.calls[0]?.[1] && (fetchSpy.mock.calls[0][1] as RequestInit).body),
      ),
    ).toEqual({
      payload: {
        userId: "usr_123",
      },
      context: {
        source: "farmjs/jobs",
        task: "sendWelcomeEmail",
      },
      options: {
        idempotencyKey: "welcome:usr_123",
        tags: ["system", "scheduled"],
        delay: "2026-04-15T10:00:00.000Z",
      },
    });
  });

  it("batch triggers Trigger.dev runs for fan-out workflows", async () => {
    const tasks = defineTasks({
      sendWelcomeEmail: task({
        defaults: {
          retry: {
            attempts: 2,
          },
          tags: ["system"],
          idempotencyKey(input: { userId: string }) {
            return `welcome:${input.userId}`;
          },
        },
        async run(input: { userId: string }) {
          return {
            messageId: `msg_${input.userId}`,
          };
        },
      }),
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        batchId: "batch_123",
        runs: ["run_1", "run_2"],
      }),
    );

    const integration = jobs({
      runtime: trigger({
        apiKey: "tr_dev_test",
      }),
      tasks,
    });
    const api = createIntegrationServerClient(
      {
        integrations: {
          jobs: integration,
        },
      },
      {
        request: new Request("https://farmjs.dev/jobs"),
      },
    );

    const result = await api.jobs.sendWelcomeEmail.batchTrigger({
      body: {
        items: [
          {
            userId: "usr_1",
            $options: {
              tags: ["batch"],
            },
          },
          {
            userId: "usr_2",
            $options: {
              delay: "5m",
            },
          },
        ],
      },
    });

    expect(result.error).toBeNull();
    expect(result.data).toEqual({
      batchId: "batch_123",
      task: "sendWelcomeEmail",
      runtime: "trigger",
      providerTaskId: "send-welcome-email",
      runs: [
        {
          index: 0,
          handleId: "run_1",
          queuedAt: expect.any(String),
        },
        {
          index: 1,
          handleId: "run_2",
          queuedAt: expect.any(String),
        },
      ],
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.trigger.dev/api/v1/tasks/send-welcome-email/batch",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          authorization: "Bearer tr_dev_test",
        }),
      }),
    );

    expect(
      JSON.parse(
        String(fetchSpy.mock.calls[0]?.[1] && (fetchSpy.mock.calls[0][1] as RequestInit).body),
      ),
    ).toEqual({
      items: [
        {
          payload: {
            userId: "usr_1",
          },
          options: {
            idempotencyKey: "welcome:usr_1",
            maxAttempts: 2,
            tags: ["system", "batch"],
          },
        },
        {
          payload: {
            userId: "usr_2",
          },
          options: {
            idempotencyKey: "welcome:usr_2",
            maxAttempts: 2,
            tags: ["system"],
            delay: "5m",
          },
        },
      ],
    });
  });

  it("does not read another task's Inngest run", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).endsWith("/runs")
        ? jsonResponse({
            data: [{ run_id: "run_x", status: "Completed", output: { secret: "x" } }],
          })
        : jsonResponse({ data: { id: "evt_other", name: "farm/charge-card", data: {} } }),
    );
    const integration = jobs({
      runtime: inngest({ eventKey: "evt_test_key", signingKey: "sign_test_key" }),
      tasks: defineTasks({
        importCsv: task({
          async run(input: { fileId: string }) {
            return input;
          },
        }),
      }),
    });
    const api = createIntegrationServerClient(
      { integrations: { jobs: integration } },
      { request: new Request("https://farmjs.dev/jobs") },
    );

    const status = await api.jobs.importCsv.status({ query: { handleId: "evt_other" } });
    expect(status.data).toBeNull();
    expect(status.error?.status).toBe(404);
    expect(JSON.stringify(status.error)).not.toContain("secret");
    // The runs, and their output, are never fetched for a foreign event.
    expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.inngest.com/v1/events/evt_other",
    ]);

    // An event the provider does not know answers 404 with no provider body.
    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: "event not found" }, 404));
    const missing = await api.jobs.importCsv.status({ query: { handleId: "evt_gone" } });
    expect(missing.error?.status).toBe(404);
  });

  it("keeps an HTTP caller's idempotency key to the task and caller", async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String((init as RequestInit).body));
      for (const event of Array.isArray(body) ? body : [body]) sent.push(event);
      return jsonResponse({ ids: (Array.isArray(body) ? body : [body]).map((_, i) => `evt_${i}`) });
    });
    const tasks = defineTasks({
      importCsv: task({
        id: "import-csv",
        async run(input: { fileId: string }) {
          return input;
        },
      }),
      sendWelcome: task({
        id: "send-welcome",
        defaults: {
          idempotencyKey(input: { userId: string }) {
            return `welcome:${input.userId}`;
          },
        },
        async run(input: { userId: string }) {
          return input;
        },
      }),
    });
    let caller: string | undefined;
    const integration = jobs({
      runtime: inngest({ eventKey: "evt_test_key", signingKey: "sign_test_key" }),
      tasks,
      authorize: () => (caller ? { caller } : true),
    });
    const post = (path: string, body: unknown) => {
      const route = (integration.routes as JobsTestRoute[]).find(
        (candidate) => candidate.method === "POST" && candidate.path === path,
      )!;
      return route.handler(
        new Request(`https://farmjs.dev${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        httpContext,
      );
    };

    caller = "usr_1";
    await post("/api/jobs/import-csv/trigger", {
      fileId: "f1",
      $options: { idempotencyKey: "import:f1" },
    });
    await post("/api/jobs/import-csv/schedule", {
      fileId: "f1",
      $schedule: { after: "5m", idempotencyKey: "import:f1" },
    });
    await post("/api/jobs/import-csv/batch-trigger", {
      items: [{ fileId: "f1", $options: { idempotencyKey: "import:f1" } }],
    });
    caller = "a:b";
    await post("/api/jobs/import-csv/trigger", {
      fileId: "f1",
      $options: { idempotencyKey: "import:f1" },
    });
    caller = undefined;
    await post("/api/jobs/import-csv/trigger", {
      fileId: "f1",
      $options: { idempotencyKey: "import:f1" },
    });
    // The task's own key is not the caller's to replace.
    await post("/api/jobs/send-welcome/trigger", {
      userId: "usr_2",
      $options: { idempotencyKey: "welcome:usr_victim" },
    });

    expect(sent.map((event) => event.id)).toEqual([
      "farm-http:import-csv:usr_1:import:f1",
      "farm-http:import-csv:usr_1:import:f1",
      "farm-http:import-csv:usr_1:import:f1",
      "farm-http:import-csv:a%3Ab:import:f1",
      "farm-http:import-csv::import:f1",
      "welcome:usr_2",
    ]);

    // Server code is trusted with the key as given.
    const api = createIntegrationServerClient(
      { integrations: { jobs: integration } },
      { request: new Request("https://farmjs.dev/jobs") },
    );
    await api.jobs.importCsv.trigger({
      body: { fileId: "f1", $options: { idempotencyKey: "import:f1" } },
    });
    expect(sent.at(-1)?.id).toBe("import:f1");
  });

  it("namespaces an HTTP caller's Trigger.dev idempotency key", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => jsonResponse({ id: "run_1" }));
    const integration = jobs({
      runtime: trigger({ apiKey: "tr_dev_test" }),
      tasks: defineTasks({
        sendEmail: task({
          async run(input: { recipient: string }) {
            return input;
          },
        }),
      }),
      authorize: () => ({ caller: "usr_1" }),
    });
    const route = (integration.routes as JobsTestRoute[]).find((candidate) =>
      candidate.path.endsWith("/send-email/trigger"),
    )!;
    const response = await route.handler(
      new Request("https://farmjs.dev/api/jobs/send-email/trigger", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipient: "a@b.c", $options: { idempotencyKey: "welcome" } }),
      }),
      httpContext,
    );
    expect(response.status).toBe(200);
    const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
    expect(body.options.idempotencyKey).toBe("farm-http:send-email:usr_1:welcome");
  });

  it("triggers Inngest events and resolves run status from the event handle", async () => {
    const tasks = defineTasks({
      importCsv: task({
        id: "import-csv",
        defaults: {
          idempotencyKey(input: { fileId: string }) {
            return `import:${input.fileId}`;
          },
        },
        async run(input: { fileId: string }) {
          return {
            processed: input.fileId.length,
          };
        },
      }),
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({
          ids: ["evt_123"],
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ data: { id: "import:file_1", name: "farm/import-csv", data: {} } }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {
              run_id: "run_ing_123",
              status: "Completed",
              run_started_at: "2026-04-15T09:00:00.000Z",
              ended_at: "2026-04-15T09:01:00.000Z",
              output: {
                processed: 6,
              },
            },
          ],
        }),
      );

    const integration = jobs({
      runtime: inngest({
        appId: "farm-app",
        eventKey: "evt_test_key",
        signingKey: "sign_test_key",
      }),
      tasks,
    });
    const api = createIntegrationServerClient(
      {
        integrations: {
          jobs: integration,
        },
      },
      {
        request: new Request("https://farmjs.dev/jobs"),
      },
    );

    const triggerResult = await api.jobs.importCsv.trigger({
      body: {
        fileId: "file_1",
      },
    });

    expect(triggerResult.error).toBeNull();
    expect(triggerResult.data).toMatchObject({
      handleId: "evt_123",
      task: "importCsv",
      runtime: "inngest",
      providerTaskId: "farm/import-csv",
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "https://inn.gs/e/evt_test_key",
      expect.objectContaining({
        method: "POST",
      }),
    );
    expect(
      JSON.parse(
        String(fetchSpy.mock.calls[0]?.[1] && (fetchSpy.mock.calls[0][1] as RequestInit).body),
      ),
    ).toEqual({
      name: "farm/import-csv",
      data: {
        fileId: "file_1",
      },
      id: "import:file_1",
    });

    const statusResult = await api.jobs.importCsv.status({
      query: {
        handleId: "evt_123",
      },
    });

    expect(statusResult.error).toBeNull();
    expect(statusResult.data).toEqual({
      handleId: "evt_123",
      providerRunId: "run_ing_123",
      task: "importCsv",
      runtime: "inngest",
      status: "completed",
      providerStatus: "Completed",
      queuedAt: "2026-04-15T09:00:00.000Z",
      startedAt: "2026-04-15T09:00:00.000Z",
      finishedAt: "2026-04-15T09:01:00.000Z",
      output: {
        processed: 6,
      },
      error: null,
      tags: [],
      raw: {
        data: [
          {
            run_id: "run_ing_123",
            status: "Completed",
            run_started_at: "2026-04-15T09:00:00.000Z",
            ended_at: "2026-04-15T09:01:00.000Z",
            output: {
              processed: 6,
            },
          },
        ],
      },
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      "https://api.inngest.com/v1/events/evt_123",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      3,
      "https://api.inngest.com/v1/events/evt_123/runs",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          authorization: "Bearer sign_test_key",
        }),
      }),
    );
  });

  it("schedules idempotent Inngest events with absolute and relative timing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-15T08:00:00.000Z"));
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ ids: ["evt_at"] }))
      .mockResolvedValueOnce(jsonResponse({ ids: ["evt_after"] }))
      .mockResolvedValueOnce(jsonResponse({ ids: ["evt_delayed"] }));
    const integration = jobs({
      runtime: inngest({
        eventKey: "evt_test_key",
        signingKey: "sign_test_key",
      }),
      tasks: defineTasks({
        importCsv: task({
          async run(input: { fileId: string }) {
            return {
              processed: input.fileId.length,
            };
          },
        }),
      }),
    });
    const api = createIntegrationServerClient(
      {
        integrations: {
          jobs: integration,
        },
      },
      {
        request: new Request("https://farmjs.dev/jobs"),
      },
    );

    const capabilities = integration.instance.tasks[0]!.capabilities;
    expect(supportsJobsRuntimeCapability(capabilities, "schedule")).toBe(true);
    expect(supportsJobsRuntimeCapability(capabilities, "debounce")).toBe(false);
    if (supportsJobsRuntimeCapability(capabilities, "schedule")) {
      expectTypeOf(capabilities).toMatchTypeOf<JobsRuntimeCapabilities & { schedule: true }>();
    }

    const at = await api.jobs.importCsv.schedule({
      body: {
        fileId: "file_at",
        $schedule: {
          at: "2026-04-15T10:00:00-04:00",
          idempotencyKey: "import:file_at",
        },
      },
    });
    const after = await api.jobs.importCsv.schedule({
      body: {
        fileId: "file_after",
        $schedule: {
          after: "5m",
          idempotencyKey: "import:file_after",
        },
      },
    });
    const delayed = await api.jobs.importCsv.trigger({
      body: {
        fileId: "file_delayed",
        $options: {
          delay: "30s",
          idempotencyKey: "import:file_delayed",
        },
      },
    });

    expect(at.error).toBeNull();
    expect(at.data).toMatchObject({
      handleId: "evt_at",
      runtime: "inngest",
      scheduledFor: "2026-04-15T10:00:00-04:00",
    });
    expect(after.error).toBeNull();
    expect(after.data).toMatchObject({
      handleId: "evt_after",
      runtime: "inngest",
      scheduledFor: "5m",
    });
    expect(delayed.data).toMatchObject({
      handleId: "evt_delayed",
      runtime: "inngest",
    });
    expect(
      fetchSpy.mock.calls.map((call) =>
        JSON.parse(String(call[1] && (call[1] as RequestInit).body)),
      ),
    ).toEqual([
      {
        name: "farm/import-csv",
        data: {
          fileId: "file_at",
        },
        id: "import:file_at",
        ts: Date.parse("2026-04-15T10:00:00-04:00"),
      },
      {
        name: "farm/import-csv",
        data: {
          fileId: "file_after",
        },
        id: "import:file_after",
        ts: Date.parse("2026-04-15T08:05:00.000Z"),
      },
      {
        name: "farm/import-csv",
        data: {
          fileId: "file_delayed",
        },
        id: "import:file_delayed",
        ts: Date.parse("2026-04-15T08:00:30.000Z"),
      },
    ]);
  });

  it("batch triggers Inngest events for fan-out imports", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        ids: ["evt_1", "evt_2", "evt_3"],
        status: 200,
      }),
    );

    const integration = jobs({
      runtime: inngest({
        eventKey: "evt_test_key",
        signingKey: "sign_test_key",
      }),
      tasks: defineTasks({
        importCsv: task({
          defaults: {
            idempotencyKey(input: { fileId: string }) {
              return `import:${input.fileId}`;
            },
          },
          async run(input: { fileId: string }) {
            return {
              processed: input.fileId.length,
            };
          },
        }),
      }),
    });
    const api = createIntegrationServerClient(
      {
        integrations: {
          jobs: integration,
        },
      },
      {
        request: new Request("https://farmjs.dev/jobs"),
      },
    );

    const result = await api.jobs.importCsv.batchTrigger({
      body: {
        items: [
          {
            fileId: "file_1",
          },
          {
            fileId: "file_2",
          },
          {
            fileId: "file_3",
          },
        ],
      },
    });

    expect(result.error).toBeNull();
    expect(result.data).toEqual({
      batchId: null,
      task: "importCsv",
      runtime: "inngest",
      providerTaskId: "farm/import-csv",
      runs: [
        {
          index: 0,
          handleId: "evt_1",
          queuedAt: expect.any(String),
        },
        {
          index: 1,
          handleId: "evt_2",
          queuedAt: expect.any(String),
        },
        {
          index: 2,
          handleId: "evt_3",
          queuedAt: expect.any(String),
        },
      ],
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://inn.gs/e/evt_test_key",
      expect.objectContaining({
        method: "POST",
      }),
    );
    expect(
      JSON.parse(
        String(fetchSpy.mock.calls[0]?.[1] && (fetchSpy.mock.calls[0][1] as RequestInit).body),
      ),
    ).toEqual([
      {
        name: "farm/import-csv",
        data: {
          fileId: "file_1",
        },
        id: "import:file_1",
      },
      {
        name: "farm/import-csv",
        data: {
          fileId: "file_2",
        },
        id: "import:file_2",
      },
      {
        name: "farm/import-csv",
        data: {
          fileId: "file_3",
        },
        id: "import:file_3",
      },
    ]);
  });

  it("rejects unsupported and invalid Inngest schedules before a provider request", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-15T08:00:00.000Z"));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const integration = jobs({
      runtime: inngest({
        eventKey: "evt_test_key",
        signingKey: "sign_test_key",
      }),
      tasks: defineTasks({
        importCsv: task({
          async run(input: { fileId: string }) {
            return {
              processed: input.fileId.length,
            };
          },
        }),
      }),
    });
    const api = createIntegrationServerClient(
      {
        integrations: {
          jobs: integration,
        },
      },
      {
        request: new Request("https://farmjs.dev/jobs"),
      },
    );

    const result = await api.jobs.importCsv.trigger({
      body: {
        fileId: "file_1",
        $options: {
          debounce: {
            key: "import:file_1",
            delay: "30s",
          },
        },
      },
    });

    expect(result.data).toBeNull();
    expect(result.error?.message).toContain("Inngest does not support per-call debounce");
    expect(result.error).toMatchObject({
      status: 400,
      data: {
        details: {
          code: "JOBS_RUNTIME_CAPABILITY_UNSUPPORTED",
          runtime: "inngest",
          capability: "debounce",
        },
      },
    });

    const tagged = await api.jobs.importCsv.trigger({
      body: {
        fileId: "file_1",
        $options: {
          tags: ["import"],
        },
      },
    });

    expect(tagged.data).toBeNull();
    expect(tagged.error?.message).toContain("Inngest event sends do not support Farm tags");

    for (const schedule of [
      { at: "2026-04-15T10:00:00" },
      { at: "2020-04-15T10:00:00Z" },
      { after: "next week" },
      { after: 0 },
      { after: "100000000d" },
    ]) {
      const scheduled = await api.jobs.importCsv.schedule({
        body: {
          fileId: "file_1",
          $schedule: schedule,
        },
      });

      expect(scheduled.data).toBeNull();
      expect(scheduled.error?.message).toMatch(/^Inngest (?:at|after)/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
