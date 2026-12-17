import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { _runWithAfterRequest } from "@farm.js/core/after";
import { createIntegrations, createIntegrationServerClient } from "@farm.js/core/client";
import { FARM_INTEGRATION_INTERNAL_DISPATCH_CONTEXT_KEY } from "@farm.js/core/integrations";
import { localStorage, memoryStorage } from "@farm.js/core/storage";
import { Webhook } from "standardwebhooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineEvents,
  event,
  github,
  signWebhook,
  validateDestinationUrl,
  WebhookDestinationError,
  webhooks,
  type WebhookEndpointDisabledEvent,
} from "./index.js";

const invoiceEvents = defineEvents({
  invoicePaid: event({
    type: "invoice.paid",
    schema: z.object({
      id: z.string(),
      amountCents: z.number().int().positive(),
      paidAt: z.string(),
    }),
  }),
  invoiceRefunded: event({
    type: "invoice.refunded",
    schema: z.object({
      id: z.string(),
      reason: z.string(),
    }),
  }),
});

type IntegrationRouteLike = {
  path: string;
  methods: readonly string[];
  handler(request: Request, context: unknown): Promise<Response>;
};

const httpContext = {
  req: {
    get: () => undefined,
    set: () => {},
    delete: () => {},
  },
};

const internalContext = {
  req: {
    get: (key: string) =>
      key === FARM_INTEGRATION_INTERNAL_DISPATCH_CONTEXT_KEY ? true : undefined,
    set: () => {},
    delete: () => {},
  },
};

function findRoute(
  integration: { routes?: readonly unknown[] },
  path: string,
): IntegrationRouteLike {
  const route = (integration.routes as IntegrationRouteLike[] | undefined)?.find(
    (entry) => entry.path === path,
  );
  if (!route) throw new Error(`Route not found: ${path}`);
  return route;
}

function makeHttpRequest(
  path: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const method = options.method ?? (options.body !== undefined ? "POST" : "GET");
  return new Request(`https://app.example${path}`, {
    method,
    headers: {
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
    ...(options.body !== undefined
      ? { body: typeof options.body === "string" ? options.body : JSON.stringify(options.body) }
      : {}),
  });
}

async function startLocalHttpServer(
  handler: (req: {
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }) => { status: number; headers?: Record<string, string>; body?: string },
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const result = handler({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(result.status, result.headers);
      res.end(result.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("defineEvents and event", () => {
  it("validates event definitions and rejects reserved keys or duplicate types", () => {
    expect(() => event({ type: "", schema: z.object({}) })).toThrow(TypeError);
    expect(() => event({ type: "*", schema: z.object({}) })).toThrow(TypeError);
    expect(() => event({ type: "a", schema: {} as never })).toThrow(TypeError);

    expect(() =>
      defineEvents({
        endpoints: event({ type: "endpoint.created", schema: z.object({}) }),
      }),
    ).toThrow(TypeError);

    expect(() =>
      defineEvents({
        a: event({ type: "invoice.paid", schema: z.object({}) }),
        b: event({ type: "invoice.paid", schema: z.object({}) }),
      }),
    ).toThrow(/Duplicate webhook event type/);
  });
});

describe("destination guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses private, loopback, link-local, non-http, and credentialed URLs even in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    const blocked = [
      "http://localhost:3000/hook",
      "https://api.localhost/hook",
      "http://service.local/hook",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://127.0.0.1:8080/hook",
      "http://10.0.0.5/hook",
      "http://169.254.169.254/latest/meta-data",
      "http://172.16.0.1/hook",
      "http://192.168.1.10/hook",
      "http://[::1]:3000/hook",
      "http://[::ffff:127.0.0.1]/hook",
      "http://[fe80::1]/hook",
      "http://0.0.0.0/hook",
      "http://2130706433/hook",
      "file:///etc/passwd",
      "ftp://hooks.example/file",
      "https://user:pass@hooks.example/hook",
    ];
    for (const url of blocked) {
      expect(() => validateDestinationUrl(url)).toThrow(WebhookDestinationError);
    }
    expect(validateDestinationUrl("https://acme.example/hooks").href).toBe(
      "https://acme.example/hooks",
    );
    expect(
      validateDestinationUrl("http://127.0.0.1:4000/hook", { allowLocalUrls: true }).href,
    ).toBe("http://127.0.0.1:4000/hook");
  });

  it("blocks DNS rebinding to private addresses on Node and never follows redirects", async () => {
    const server = await startLocalHttpServer((req) => {
      if (req.url === "/redirect") {
        return { status: 302, headers: { location: "/target" } };
      }
      return { status: 200, body: "ok" };
    });

    try {
      // 1. Public hostname resolving to 127.0.0.1 must be blocked by safe-fetch DNS pinning.
      const rebindIntegration = webhooks({
        events: invoiceEvents,
        storage: memoryStorage(),
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      });
      const rebindApi = createIntegrationServerClient(
        { integrations: { webhooks: rebindIntegration } },
        { request: new Request("https://app.example/") },
      );
      const createdRebind = await rebindApi.webhooks.endpoints.create({
        body: { owner: "team_1", url: "https://rebind.example/hook", events: ["invoice.paid"] },
      });
      expect(createdRebind.error).toBeNull();
      const testRebind = await rebindApi.webhooks.endpoints.test({
        body: { owner: "team_1", id: createdRebind.data!.id },
      });
      expect(testRebind.data?.delivery.status).toBe("failed");
      expect(testRebind.data?.delivery.lastError).toMatch(/private|blocked|address|127\.0\.0\.1/i);

      // 2. Even with allowLocalUrls: true, redirects are refused and never followed.
      let targetHit = false;
      const redirectServer = await startLocalHttpServer((req) => {
        if (req.url === "/redirect") {
          return { status: 302, headers: { location: "/target" } };
        }
        targetHit = true;
        return { status: 200, body: "should not reach" };
      });
      try {
        const localIntegration = webhooks({
          events: invoiceEvents,
          storage: memoryStorage(),
          allowLocalUrls: true,
        });
        const localApi = createIntegrationServerClient(
          { integrations: { webhooks: localIntegration } },
          { request: new Request("https://app.example/") },
        );
        const createdLocal = await localApi.webhooks.endpoints.create({
          body: {
            owner: "team_1",
            url: `${redirectServer.url}/redirect`,
            events: ["invoice.paid"],
          },
        });
        const testRedirect = await localApi.webhooks.endpoints.test({
          body: { owner: "team_1", id: createdLocal.data!.id },
        });
        expect(testRedirect.data?.delivery.status).toBe("failed");
        expect(testRedirect.data?.delivery.lastError).toMatch(/redirect/i);
        expect(targetHit).toBe(false);
      } finally {
        await redirectServer.close();
      }
    } finally {
      await server.close();
    }
  });
});

describe("webhooks integration sending, retries, lifecycle, and access control", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sends typed schema-validated events via after(), verifies with standardwebhooks, and retries with the same webhook-id", async () => {
    let currentTime = Date.now();
    const received: Array<{ url: string; headers: Headers; body: string }> = [];
    let shouldFail = true;

    const customFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      received.push({
        url,
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ""),
      });
      if (shouldFail) {
        return new Response("upstream down", { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const integration = webhooks({
      events: invoiceEvents,
      storage: memoryStorage(),
      maxAttempts: 3,
      retryBackoffMs: [60_000, 300_000],
      fetch: customFetch,
      now: () => currentTime,
    });
    const api = createIntegrationServerClient(
      { integrations: { webhooks: integration } },
      { request: new Request("https://app.example/") },
    );

    // Create two endpoints for team_1 (one subscribed, one for another event) and one for team_2.
    const ep1 = await api.webhooks.endpoints.create({
      body: { owner: "team_1", url: "https://acme.example/hooks", events: ["invoice.paid"] },
    });
    const epOtherEvent = await api.webhooks.endpoints.create({
      body: {
        owner: "team_1",
        url: "https://acme.example/refunds",
        events: ["invoice.refunded"],
      },
    });
    const epOtherOwner = await api.webhooks.endpoints.create({
      body: { owner: "team_2", url: "https://other.example/hooks", events: ["*"] },
    });
    expect(ep1.data?.secret).toMatch(/^whsec_/);
    expect(epOtherEvent.data?.id).toBeTruthy();
    expect(epOtherOwner.data?.id).toBeTruthy();

    // Schema validation rejects invalid data before queueing anything.
    const badSend = await api.webhooks.invoicePaid.send({
      body: {
        owner: "team_1",
        data: { id: "inv_1", amountCents: -10 as number, paidAt: "2026-12-17T12:00:00Z" },
      },
    });
    expect(badSend.data).toBeNull();
    expect(badSend.error?.status).toBe(400);
    expect(received).toHaveLength(0);

    // Trigger inside Farm.js after() lifecycle and confirm first attempt runs post-response.
    const sendRoute = findRoute(integration, "/api/webhooks/events/invoicePaid/send");
    let waitUntilPromise: Promise<void> | undefined;
    const response = await _runWithAfterRequest(
      new Request("https://app.example/checkout", { method: "POST" }),
      async () => {
        const res = await sendRoute.handler(
          makeHttpRequest("/api/webhooks/events/invoicePaid/send", {
            body: {
              owner: "team_1",
              data: { id: "inv_42", amountCents: 4900, paidAt: "2026-12-17T12:00:00Z" },
            },
          }),
          internalContext,
        );
        // First attempt has not run yet while the response is still being built.
        expect(received).toHaveLength(0);
        return res;
      },
      {
        waitUntil(promise) {
          waitUntilPromise = promise;
        },
      },
    );
    expect(response.status).toBe(200);
    const sentPayload = (await response.json()) as {
      event: string;
      deliveries: Array<{ id: string; endpointId: string }>;
    };
    expect(sentPayload.event).toBe("invoice.paid");
    expect(sentPayload.deliveries).toHaveLength(1);
    expect(sentPayload.deliveries[0]?.endpointId).toBe(ep1.data!.id);

    // Drain the response stream so after() starts, then await waitUntil.
    expect(waitUntilPromise).toBeDefined();
    await waitUntilPromise;

    expect(received).toHaveLength(1);
    expect(received[0]!.url).toBe("https://acme.example/hooks");

    // Verify signature against the `standardwebhooks` reference library!
    const firstHeaders = Object.fromEntries(received[0]!.headers.entries());
    const verified = new Webhook(ep1.data!.secret).verify(received[0]!.body, firstHeaders) as {
      type: string;
      data: { id: string; amountCents: number };
    };
    expect(verified.type).toBe("invoice.paid");
    expect(verified.data).toEqual({
      id: "inv_42",
      amountCents: 4900,
      paidAt: "2026-12-17T12:00:00Z",
    });

    // Delivery is now `retrying` with 1 failed attempt.
    const deliveryId = sentPayload.deliveries[0]!.id;
    const afterFirst = await api.webhooks.deliveries.get({
      query: { owner: "team_1", id: deliveryId },
    });
    expect(afterFirst.data?.delivery.status).toBe("retrying");
    expect(afterFirst.data?.delivery.attemptCount).toBe(1);
    expect(afterFirst.data?.delivery.lastStatusCode).toBe(503);

    // Retry route respects CRON_SECRET.
    vi.stubEnv("CRON_SECRET", "super-secret-cron");
    const retryRoute = findRoute(integration, "/api/webhooks/retry");
    const unauthCron = await retryRoute.handler(
      makeHttpRequest("/api/webhooks/retry"),
      httpContext,
    );
    expect(unauthCron.status).toBe(401);

    // Before backoff window elapses (30s < 60s), retry tick does not re-attempt yet.
    currentTime += 30_000;
    const earlyTickRes = await retryRoute.handler(
      makeHttpRequest("/api/webhooks/retry", {
        headers: { authorization: "Bearer super-secret-cron" },
      }),
      httpContext,
    );
    expect(earlyTickRes.status).toBe(200);
    expect(await earlyTickRes.json()).toMatchObject({ attempted: 0 });
    expect(received).toHaveLength(1);

    // Advance past 60s backoff, recover receiver, and run retry tick.
    currentTime += 35_000;
    shouldFail = false;
    const retryTickRes = await retryRoute.handler(
      makeHttpRequest("/api/webhooks/retry", {
        headers: { authorization: "Bearer super-secret-cron" },
      }),
      httpContext,
    );
    expect(retryTickRes.status).toBe(200);
    expect(await retryTickRes.json()).toMatchObject({ attempted: 1, delivered: 1 });
    expect(received).toHaveLength(2);

    // Retry MUST reuse the exact same `webhook-id` so receivers can dedupe.
    expect(received[1]!.headers.get("webhook-id")).toBe(received[0]!.headers.get("webhook-id"));
    expect(received[1]!.headers.get("webhook-id")).toBe(deliveryId);

    const afterRetry = await api.webhooks.deliveries.get({
      query: { owner: "team_1", id: deliveryId },
    });
    expect(afterRetry.data?.delivery.status).toBe("delivered");
    expect(afterRetry.data?.delivery.attemptCount).toBe(2);
    expect(afterRetry.data?.delivery.attempts).toHaveLength(2);
  });

  it("enforces 403 without authorize, derives owner exclusively from authorize, and prevents cross-owner access", async () => {
    const noAuthIntegration = webhooks({
      events: invoiceEvents,
      storage: memoryStorage(),
    });
    for (const [path, body] of [
      [
        "/api/webhooks/endpoints/create",
        { url: "https://acme.example/h", events: ["invoice.paid"] },
      ],
      ["/api/webhooks/endpoints/list", undefined],
      ["/api/webhooks/endpoints/update", { id: "wh_ep_1" }],
      ["/api/webhooks/endpoints/rotate-secret", { id: "wh_ep_1" }],
      ["/api/webhooks/endpoints/delete", { id: "wh_ep_1" }],
      ["/api/webhooks/endpoints/test", { id: "wh_ep_1" }],
      ["/api/webhooks/deliveries/list", undefined],
      ["/api/webhooks/deliveries/get?id=msg_1", undefined],
      ["/api/webhooks/deliveries/replay", { id: "msg_1" }],
      ["/api/webhooks/events/invoicePaid/send", { owner: "team_1", data: {} }],
    ] as const) {
      const routePath = path.split("?")[0]!;
      const route = findRoute(noAuthIntegration, routePath);
      const res = await route.handler(makeHttpRequest(path, { body }), httpContext);
      expect(res.status).toBe(403);
    }

    // With authorize: returns custom 401 when unauthenticated, uses authorize's owner (ignoring request owner).
    const authedIntegration = webhooks({
      events: invoiceEvents,
      storage: memoryStorage(),
      fetch: async () => new Response("ok", { status: 200 }),
      authorize(request) {
        const team = request.headers.get("x-test-team");
        if (!team) return new Response("Sign in first", { status: 401 });
        return { owner: team };
      },
    });

    // Event send route is ALWAYS 403 over HTTP even when authorize returns an owner!
    const sendRoute = findRoute(authedIntegration, "/api/webhooks/events/invoicePaid/send");
    const httpSend = await sendRoute.handler(
      makeHttpRequest("/api/webhooks/events/invoicePaid/send", {
        headers: { "x-test-team": "team_a" },
        body: {
          owner: "team_a",
          data: { id: "inv_1", amountCents: 100, paidAt: "2026-12-17T00:00:00Z" },
        },
      }),
      httpContext,
    );
    expect(httpSend.status).toBe(403);

    // Unauthenticated HTTP request receives authorize's 401 Response.
    const createRoute = findRoute(authedIntegration, "/api/webhooks/endpoints/create");
    const unauth = await createRoute.handler(
      makeHttpRequest("/api/webhooks/endpoints/create", {
        body: { url: "https://acme.example/h", events: ["invoice.paid"] },
      }),
      httpContext,
    );
    expect(unauth.status).toBe(401);

    // Attacker passes `owner: "team_victim"` in body, but authorize returns `team_a`.
    const createdRes = await createRoute.handler(
      makeHttpRequest("/api/webhooks/endpoints/create", {
        headers: { "x-test-team": "team_a" },
        body: {
          owner: "team_victim",
          url: "https://acme.example/h",
          events: ["invoice.paid"],
        },
      }),
      httpContext,
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { id: string; owner: string; secret?: string };
    expect(created.owner).toBe("team_a");
    expect(created.secret).toMatch(/^whsec_/);

    // List does not expose secrets, and team_b cannot see or mutate team_a's endpoint.
    const listRoute = findRoute(authedIntegration, "/api/webhooks/endpoints/list");
    const listARes = await listRoute.handler(
      makeHttpRequest("/api/webhooks/endpoints/list?owner=team_b", {
        headers: { "x-test-team": "team_a" },
      }),
      httpContext,
    );
    const listA = (await listARes.json()) as { endpoints: Array<Record<string, unknown>> };
    expect(listA.endpoints).toHaveLength(1);
    expect("secret" in listA.endpoints[0]!).toBe(false);
    expect("previousSecret" in listA.endpoints[0]!).toBe(false);

    const deleteRoute = findRoute(authedIntegration, "/api/webhooks/endpoints/delete");
    const crossDelete = await deleteRoute.handler(
      makeHttpRequest("/api/webhooks/endpoints/delete", {
        headers: { "x-test-team": "team_b" },
        body: { id: created.id, owner: "team_a" },
      }),
      httpContext,
    );
    expect(crossDelete.status).toBe(404);
  });

  it("rotates secrets with dual-signing during grace period, auto-disables failing endpoints with hook, replays deliveries, and prunes after retentionDays", async () => {
    let currentTime = Date.now();
    const deliveredRequests: Array<{ headers: Headers; body: string }> = [];
    let statusToReturn = 200;
    const disabledEvents: WebhookEndpointDisabledEvent[] = [];

    const integration = webhooks({
      events: invoiceEvents,
      storage: memoryStorage(),
      maxAttempts: 2,
      retryBackoffMs: [1000],
      disableAfterFailures: 3,
      retentionDays: 2,
      secretRotationGraceSeconds: 3600,
      now: () => currentTime,
      fetch: async (_input, init) => {
        deliveredRequests.push({
          headers: new Headers(init?.headers),
          body: String(init?.body ?? ""),
        });
        return new Response(statusToReturn === 200 ? "ok" : "boom", { status: statusToReturn });
      },
      onEndpointDisabled(ev) {
        disabledEvents.push(ev);
      },
    });
    const api = createIntegrationServerClient(
      { integrations: { webhooks: integration } },
      { request: new Request("https://app.example/") },
    );

    // 1. Create endpoint and rotate secret.
    const created = await api.webhooks.endpoints.create({
      body: { owner: "team_1", url: "https://acme.example/hooks", events: ["invoice.paid"] },
    });
    const oldSecret = created.data!.secret;
    const rotated = await api.webhooks.endpoints.rotateSecret({
      body: { owner: "team_1", id: created.data!.id, gracePeriodSeconds: 3600 },
    });
    const newSecret = rotated.data!.secret;
    expect(newSecret).not.toBe(oldSecret);
    expect(rotated.data!.previousSecretExpiresAt).toBe(
      new Date(currentTime + 3600 * 1000).toISOString(),
    );

    // During grace period, delivery is signed with BOTH old and new secrets.
    const testDuringGrace = await api.webhooks.endpoints.test({
      body: { owner: "team_1", id: created.data!.id },
    });
    expect(testDuringGrace.data?.delivery.status).toBe("delivered");
    const graceReq = deliveredRequests[deliveredRequests.length - 1]!;
    const graceHeaders = Object.fromEntries(graceReq.headers.entries());
    expect(graceHeaders["webhook-signature"]!.split(" ")).toHaveLength(2);
    expect(new Webhook(oldSecret).verify(graceReq.body, graceHeaders)).toBeTruthy();
    expect(new Webhook(newSecret).verify(graceReq.body, graceHeaders)).toBeTruthy();

    // After grace period expires, delivery is signed ONLY with the new secret.
    currentTime += 3601 * 1000;
    await api.webhooks.endpoints.test({
      body: { owner: "team_1", id: created.data!.id },
    });
    const afterGraceReq = deliveredRequests[deliveredRequests.length - 1]!;
    const afterGraceHeaders = Object.fromEntries(afterGraceReq.headers.entries());
    expect(afterGraceHeaders["webhook-signature"]!.split(" ")).toHaveLength(1);
    // Use verifyWebhook with toleranceSeconds or match currentTime with fake timers.
    vi.useFakeTimers({ now: currentTime });
    try {
      expect(new Webhook(newSecret).verify(afterGraceReq.body, afterGraceHeaders)).toBeTruthy();
      expect(() => new Webhook(oldSecret).verify(afterGraceReq.body, afterGraceHeaders)).toThrow();
    } finally {
      vi.useRealTimers();
    }

    // 2. Auto-disable after 3 consecutive failures and invoke onEndpointDisabled.
    statusToReturn = 500;
    const f1 = await api.webhooks.endpoints.test({
      body: { owner: "team_1", id: created.data!.id },
    });
    expect(f1.data?.delivery.status).toBe("failed");
    expect(disabledEvents).toHaveLength(0);

    await api.webhooks.endpoints.test({ body: { owner: "team_1", id: created.data!.id } });
    expect(disabledEvents).toHaveLength(0);

    const f3 = await api.webhooks.endpoints.test({
      body: { owner: "team_1", id: created.data!.id },
    });
    expect(f3.data?.delivery.status).toBe("failed");
    expect(disabledEvents).toHaveLength(1);
    expect(disabledEvents[0]!.endpoint.enabled).toBe(false);
    expect(disabledEvents[0]!.consecutiveFailures).toBe(3);

    // Replaying while disabled returns 409; re-enabling resets failures and allows replay.
    const blockedReplay = await api.webhooks.deliveries.replay({
      body: { owner: "team_1", id: f3.data!.delivery.id },
    });
    expect(blockedReplay.error?.status).toBe(409);

    const reenabled = await api.webhooks.endpoints.update({
      body: { owner: "team_1", id: created.data!.id, enabled: true },
    });
    expect(reenabled.data?.endpoint.enabled).toBe(true);
    expect(reenabled.data?.endpoint.consecutiveFailures).toBe(0);

    statusToReturn = 200;
    const replayed = await api.webhooks.deliveries.replay({
      body: { owner: "team_1", id: f3.data!.delivery.id },
    });
    expect(replayed.data?.delivery.status).toBe("delivered");
    expect(replayed.data?.delivery.replayedFrom).toBe(f3.data!.delivery.id);
    expect(replayed.data?.delivery.body).toBe(f3.data!.delivery.body);

    // 3. Retention pruning removes finished deliveries older than retentionDays (2 days).
    const beforePrune = await api.webhooks.deliveries.list({ query: { owner: "team_1" } });
    expect(beforePrune.data!.deliveries.length).toBeGreaterThanOrEqual(6);

    currentTime += 3 * 86_400_000;
    const tick = await integration.instance.runRetryTick();
    expect(tick.prunedDeliveries).toBeGreaterThanOrEqual(6);

    const afterPrune = await api.webhooks.deliveries.list({ query: { owner: "team_1" } });
    expect(afterPrune.data!.deliveries).toHaveLength(0);
  });
});

describe("webhooks integration receive and deduplication", () => {
  it("verifies standardWebhooks and github presets, dedupes duplicate event ids in shared storage, and releases dedupe key when onEvent throws", async () => {
    const storage = memoryStorage();
    const receivedStandard: Array<{ id: string; type: string; data: unknown }> = [];
    const receivedGithub: Array<{ id: string; type: string; data: unknown }> = [];
    let failFirstGithub = true;

    const stdSecret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
    const ghSecret = "github-webhook-secret";

    const integration = webhooks({
      storage,
      receive: {
        billing: {
          path: "/api/hooks/billing",
          secret: stdSecret,
          schema: z.object({
            type: z.literal("charge.succeeded"),
            data: z.object({ amount: z.number() }),
          }),
          async onEvent(ev) {
            receivedStandard.push({ id: ev.id, type: ev.type, data: ev.data });
          },
        },
        github: {
          path: "/api/hooks/github",
          scheme: github(),
          secret: ghSecret,
          async onEvent(ev) {
            if (failFirstGithub) {
              failFirstGithub = false;
              throw new Error("temporary db failure");
            }
            receivedGithub.push({ id: ev.id, type: ev.type, data: ev.data });
          },
        },
      },
    });

    // 1. Standard Webhooks receive + duplicate drop.
    const billingRoute = findRoute(integration, "/api/hooks/billing");
    const stdBody = JSON.stringify({ type: "charge.succeeded", data: { amount: 2500 } });
    const stdHeaders = await signWebhook({ secret: stdSecret, body: stdBody, id: "msg_dedupe_1" });

    const firstStd = await billingRoute.handler(
      makeHttpRequest("/api/hooks/billing", { headers: stdHeaders, body: stdBody }),
      httpContext,
    );
    expect(firstStd.status).toBe(200);
    expect(await firstStd.json()).toMatchObject({
      received: true,
      duplicate: false,
      eventId: "msg_dedupe_1",
    });
    expect(receivedStandard).toHaveLength(1);

    const dupStd = await billingRoute.handler(
      makeHttpRequest("/api/hooks/billing", { headers: stdHeaders, body: stdBody }),
      httpContext,
    );
    expect(dupStd.status).toBe(200);
    expect(await dupStd.json()).toMatchObject({
      received: true,
      duplicate: true,
      eventId: "msg_dedupe_1",
    });
    expect(receivedStandard).toHaveLength(1);

    // Invalid signature returns 400 and never calls onEvent.
    const badSig = await billingRoute.handler(
      makeHttpRequest("/api/hooks/billing", {
        headers: { ...stdHeaders, "webhook-signature": "v1,invalid" },
        body: stdBody,
      }),
      httpContext,
    );
    expect(badSig.status).toBe(400);

    // 2. GitHub preset: failed onEvent releases dedupe key so retry succeeds, then duplicate is dropped.
    const ghRoute = findRoute(integration, "/api/hooks/github");
    const ghBody = JSON.stringify({ action: "opened", number: 2684 });
    const ghSig = `sha256=${createHmac("sha256", ghSecret).update(ghBody).digest("hex")}`;
    const ghHeaders = {
      "x-github-delivery": "gh-delivery-1",
      "x-github-event": "issues",
      "x-hub-signature-256": ghSig,
    };

    await expect(
      ghRoute.handler(
        makeHttpRequest("/api/hooks/github", { headers: ghHeaders, body: ghBody }),
        httpContext,
      ),
    ).rejects.toThrow("temporary db failure");
    expect(receivedGithub).toHaveLength(0);

    const ghRetry = await ghRoute.handler(
      makeHttpRequest("/api/hooks/github", { headers: ghHeaders, body: ghBody }),
      httpContext,
    );
    expect(ghRetry.status).toBe(200);
    expect(await ghRetry.json()).toMatchObject({
      received: true,
      duplicate: false,
      provider: "github",
      eventId: "gh-delivery-1",
      type: "issues",
    });
    expect(receivedGithub).toHaveLength(1);

    const ghDup = await ghRoute.handler(
      makeHttpRequest("/api/hooks/github", { headers: ghHeaders, body: ghBody }),
      httpContext,
    );
    expect(await ghDup.json()).toMatchObject({ received: true, duplicate: true });
    expect(receivedGithub).toHaveLength(1);
  });
});

describe("build-time cron validation", () => {
  it("fails production validation naming the exact cron entry when missing, and passes when configured", () => {
    const integration = webhooks({
      events: invoiceEvents,
      storage: memoryStorage(),
    });

    // Missing cron in production fails with exact config entry.
    expect(() =>
      integration.validate?.({
        isProd: true,
        isDev: false,
        config: { cron: false },
      } as never),
    ).toThrow(
      /webhookRetries:\s*\{\s*schedule:\s*"\* \* \* \* \*",\s*path:\s*"\/api\/webhooks\/retry"\s*\}/,
    );

    // Dev does not require cron.
    expect(() =>
      integration.validate?.({
        isProd: false,
        isDev: true,
        config: { cron: false },
      } as never),
    ).not.toThrow();

    // Production with matching cron entry passes.
    expect(() =>
      integration.validate?.({
        isProd: true,
        isDev: false,
        config: {
          cron: {
            webhookRetries: { schedule: "* * * * *", path: "/api/webhooks/retry" },
          },
        },
      } as never),
    ).not.toThrow();

    // Receive-only integration does not require a retry cron entry.
    const receiveOnly = webhooks({
      storage: memoryStorage(),
      receive: {
        github: { path: "/api/hooks/github", scheme: github(), secret: "s" },
      },
    });
    expect(() =>
      receiveOnly.validate?.({
        isProd: true,
        isDev: false,
        config: { cron: false },
      } as never),
    ).not.toThrow();
  });

  it("persists endpoints, deliveries, and receive dedupe across real localStorage (fs-lite) and exposes typed apiClient", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-webhooks-fs-"));
    try {
      const storage = localStorage({ base: dir });
      const delivered: string[] = [];
      const integration = webhooks({
        events: invoiceEvents,
        storage,
        fetch: async (_input, init) => {
          delivered.push(String(init?.body ?? ""));
          return new Response("ok", { status: 200 });
        },
        receive: {
          github: {
            path: "/api/hooks/github",
            scheme: github(),
            secret: "fs-gh-secret",
            onEvent() {},
          },
        },
      });

      const appIntegrations = { webhooks: integration } as const;
      type AppIntegrations = typeof appIntegrations;
      const clients = createIntegrations<AppIntegrations>(appIntegrations, {
        baseURL: "https://app.example",
        fetch: async () => Response.json({ endpoints: [] }),
      });
      vi.stubGlobal("window", { location: { origin: "https://app.example" } });
      try {
        const browserList = await clients.apiClient.webhooks.endpoints.list();
        expect(browserList.error).toBeNull();
        expect(browserList.data?.endpoints).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
      }

      const api = createIntegrationServerClient(
        { integrations: appIntegrations },
        { request: new Request("https://app.example/") },
      );

      const ep = await api.webhooks.endpoints.create({
        body: {
          owner: "org:with/special",
          url: "https://acme.example/hook",
          events: ["invoice.paid"],
        },
      });
      expect(ep.data?.secret).toMatch(/^whsec_/);

      const sent = await api.webhooks.invoicePaid.send({
        body: {
          owner: "org:with/special",
          data: { id: "inv_fs", amountCents: 999, paidAt: "2026-12-17T00:00:00Z" },
        },
      });
      expect(sent.data?.deliveries).toHaveLength(1);
      await integration.instance.waitForInFlight();
      expect(delivered).toHaveLength(1);

      const log = await api.webhooks.deliveries.list({ query: { owner: "org:with/special" } });
      expect(log.data?.deliveries[0]?.status).toBe("delivered");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
