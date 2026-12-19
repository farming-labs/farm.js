// @vitest-environment node

import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const repoRoot = path.resolve(packageRoot, "../..");
const webhooksPackageRoot = path.join(repoRoot, "packages", "farm-webhooks");
const integrationUtilsRoot = path.join(repoRoot, "packages", "farm-integration-utils");
const { Webhook } = createRequire(path.join(webhooksPackageRoot, "package.json"))(
  "standardwebhooks",
) as {
  Webhook: new (secret: string) => {
    verify(body: string, headers: Record<string, string>): unknown;
  };
};

const tempRoots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...tempRoots].map((root) => fs.rm(root, { recursive: true, force: true, maxRetries: 10 })),
  );
  tempRoots.clear();
});

async function link(root: string, name: string, target: string) {
  const destination = path.join(root, "node_modules", ...name.split("/"));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.symlink(await fs.realpath(target), destination, "junction");
}

async function createWebhookFixture(
  options: {
    includeCron?: boolean;
    allowLocalUrls?: boolean;
    preset?: "node-server" | "cloudflare-module";
  } = {},
): Promise<string> {
  const includeCron = options.includeCron ?? true;
  const allowLocalUrls = options.allowLocalUrls ?? true;
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-webhooks-prod-"));
  tempRoots.add(root);

  await link(root, "@farm.js/core", packageRoot);
  await link(root, "@farm.js/webhooks", webhooksPackageRoot);
  await link(root, "@farm.js/integration-utils", integrationUtilsRoot);

  // Resolve zod from the webhooks package workspace dependencies.
  const zodEntry = path.resolve(webhooksPackageRoot, "node_modules", "zod");
  await link(root, "zod", zodEntry);

  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "webhooks-prod-fixture", private: true, type: "module" }, null, 2),
  );

  await fs.mkdir(path.join(root, "src", "lib"), { recursive: true });
  await fs.mkdir(path.join(root, "src", "app", "api", "trigger-invoice"), { recursive: true });
  await fs.mkdir(path.join(root, "src", "app", "api", "received-count"), { recursive: true });

  await fs.writeFile(
    path.join(root, "src", "lib", "webhooks.ts"),
    `
import { defineEvents, event } from "@farm.js/webhooks";
import { z } from "zod";

export const events = defineEvents({
  invoicePaid: event({
    type: "invoice.paid",
    schema: z.object({
      id: z.string(),
      amountCents: z.number(),
    }),
  }),
});
`.trim(),
  );

  await fs.writeFile(
    path.join(root, "src", "lib", "integrations.ts"),
    `
import { memoryStorage } from "@farm.js/core/storage";
import { github, webhooks } from "@farm.js/webhooks";
import { events } from "./webhooks";

export const receivedEvents: Array<{ id: string; type: string }> = [];

export const appIntegrations = {
  webhooks: webhooks({
    events,
    storage: memoryStorage(),
    allowLocalUrls: ${JSON.stringify(allowLocalUrls)},
    retryBackoffMs: [0],
    maxAttempts: 3,
    authorize(request) {
      const team = request.headers.get("x-team");
      if (!team) return new Response("Sign in first", { status: 401 });
      return { owner: team };
    },
    receive: {
      github: {
        path: "/api/hooks/github",
        scheme: github(),
        secret: "prod-github-secret",
        onEvent(event) {
          receivedEvents.push({ id: event.id, type: event.type });
        },
      },
    },
  }),
} as const;

export type AppIntegrations = typeof appIntegrations;
`.trim(),
  );

  await fs.writeFile(
    path.join(root, "src", "lib", "api.server.ts"),
    `
import { createIntegrations } from "@farm.js/core/client";
import type { AppIntegrations } from "./integrations";

export const { api } = createIntegrations<AppIntegrations>();
`.trim(),
  );

  await fs.writeFile(
    path.join(root, "src", "app", "api", "trigger-invoice", "route.ts"),
    `
import { api } from "../../../lib/api.server";

export async function POST(request: Request) {
  const body = (await request.json()) as { owner: string; id: string; amountCents: number };
  const result = await api.webhooks.invoicePaid.send({
    body: {
      owner: body.owner,
      data: { id: body.id, amountCents: body.amountCents },
    },
  });
  if (result.error) {
    return Response.json({ error: result.error.message }, { status: result.error.status ?? 500 });
  }
  return Response.json(result.data);
}
`.trim(),
  );

  await fs.writeFile(
    path.join(root, "src", "app", "api", "received-count", "route.ts"),
    `
import { receivedEvents } from "../../../lib/integrations";

export function GET() {
  return Response.json({ count: receivedEvents.length, events: receivedEvents });
}
`.trim(),
  );

  await fs.writeFile(
    path.join(root, "farm.config.ts"),
    `
import { appIntegrations } from "./src/lib/integrations";

export default {
  srcDir: "src",
  renderer: false,
  images: { provider: "none" },
  telemetry: false,
  integrations: appIntegrations,
  ${
    includeCron
      ? `cron: { webhookRetries: { schedule: "* * * * *", path: "/api/webhooks/retry" } },`
      : ""
  }
  ${
    options.preset === "cloudflare-module"
      ? `deploy: { target: "cloudflare", preset: "cloudflare-module" },`
      : ""
  }
};
`.trim(),
  );

  return root;
}

async function startReceiverServer(
  onReceive: (req: { headers: http.IncomingHttpHeaders; body: string }) => number,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const status = onReceive({
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: status >= 200 && status < 300 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/hook`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("@farm.js/webhooks production builds", () => {
  it("fails the production build naming the exact cron entry when missing", async () => {
    const root = await createWebhookFixture({ includeCron: false });
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await expect(build(config, { root, preset: "node-server" })).rejects.toThrow(
      /webhookRetries:\s*\{\s*schedule:\s*"\* \* \* \* \*",\s*path:\s*"\/api\/webhooks\/retry"\s*\}/,
    );
  }, 60_000);

  it("runs outgoing after() delivery, cron retries, auth guards, and receive dedupe in a Node production build", async () => {
    const root = await createWebhookFixture({ includeCron: true, allowLocalUrls: true });
    const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
    let failFirst = true;
    let resolveFirstDelivery!: () => void;
    const firstDeliverySeen = new Promise<void>((resolve) => {
      resolveFirstDelivery = resolve;
    });

    const receiver = await startReceiverServer((req) => {
      received.push(req);
      if (received.length === 1) resolveFirstDelivery();
      if (failFirst) {
        failFirst = false;
        return 503;
      }
      return 200;
    });

    let server: Awaited<ReturnType<typeof startProductionServer>> | undefined;
    try {
      const userConfig = await loadConfig(root, undefined, "production");
      const config = await resolveConfig({ ...userConfig, root }, "production");
      await build(config, { root, preset: "node-server" });

      server = await startProductionServer(path.join(root, ".farm", ".output", "server"), {
        env: { CRON_SECRET: "node-prod-cron-secret" },
      });

      // 1. Unauthenticated HTTP endpoint call gets 401 from authorize; HTTP event send gets 403.
      const unauth = await fetch(`${server.origin}/api/webhooks/endpoints/list`);
      expect(unauth.status).toBe(401);

      const directSend = await fetch(`${server.origin}/api/webhooks/events/invoicePaid/send`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-team": "team_node" },
        body: JSON.stringify({ owner: "team_node", data: { id: "inv_x", amountCents: 100 } }),
      });
      expect(directSend.status).toBe(403);

      // 2. Create endpoint via HTTP API (returns secret once).
      const createdRes = await fetch(`${server.origin}/api/webhooks/endpoints/create`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-team": "team_node" },
        body: JSON.stringify({ url: receiver.url, events: ["invoice.paid"] }),
      });
      expect(createdRes.status).toBe(201);
      const created = (await createdRes.json()) as { id: string; secret: string; owner: string };
      expect(created.owner).toBe("team_node");
      expect(created.secret).toMatch(/^whsec_/);

      // 3. Server API route triggers typed send -> first attempt fires via after() and fails (503).
      const triggerRes = await fetch(`${server.origin}/api/trigger-invoice`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: "team_node", id: "inv_node_1", amountCents: 3500 }),
      });
      expect(triggerRes.status).toBe(200);
      await firstDeliverySeen;

      // Verify signed payload with standardwebhooks reference library.
      const firstHeaders = Object.fromEntries(
        Object.entries(received[0]!.headers).map(([k, v]) => [
          k,
          Array.isArray(v) ? v.join(",") : (v ?? ""),
        ]),
      );
      const verified = new Webhook(created.secret).verify(received[0]!.body, firstHeaders) as {
        type: string;
        data: { id: string; amountCents: number };
      };
      expect(verified.type).toBe("invoice.paid");
      expect(verified.data).toEqual({ id: "inv_node_1", amountCents: 3500 });

      // Wait briefly for the first failed attempt's storage write to settle, then trigger cron retry.
      const retryUnauth = await fetch(`${server.origin}/api/webhooks/retry`);
      expect(retryUnauth.status).toBe(401);

      let retriedDelivered = false;
      for (let i = 0; i < 10; i++) {
        const retryRes = await fetch(`${server.origin}/api/webhooks/retry`, {
          headers: { authorization: "Bearer node-prod-cron-secret" },
        });
        expect(retryRes.status).toBe(200);
        const summary = (await retryRes.json()) as { delivered: number };
        if (summary.delivered === 1) {
          retriedDelivered = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(retriedDelivered).toBe(true);
      expect(received).toHaveLength(2);
      expect(received[1]!.headers["webhook-id"]).toBe(received[0]!.headers["webhook-id"]);

      // 4. Receive GitHub webhook + dedupe duplicate delivery id.
      const ghBody = JSON.stringify({ action: "opened" });
      const ghSig = `sha256=${createHmac("sha256", "prod-github-secret").update(ghBody).digest("hex")}`;
      const ghHeaders = {
        "content-type": "application/json",
        "x-github-delivery": "node-gh-1",
        "x-github-event": "issues",
        "x-hub-signature-256": ghSig,
      };
      const gh1 = await fetch(`${server.origin}/api/hooks/github`, {
        method: "POST",
        headers: ghHeaders,
        body: ghBody,
      });
      expect(gh1.status).toBe(200);
      expect(await gh1.json()).toMatchObject({ received: true, duplicate: false });

      const gh2 = await fetch(`${server.origin}/api/hooks/github`, {
        method: "POST",
        headers: ghHeaders,
        body: ghBody,
      });
      expect(gh2.status).toBe(200);
      expect(await gh2.json()).toMatchObject({ received: true, duplicate: true });

      const countRes = await fetch(`${server.origin}/api/received-count`);
      expect(await countRes.json()).toMatchObject({ count: 1 });
    } finally {
      await server?.stop();
      await receiver.close();
    }
  }, 180_000);

  it("builds and runs on Cloudflare Workers (workerd / cloudflare-module) with destination guard, receive dedupe, and cron retry", async () => {
    const root = await createWebhookFixture({
      includeCron: true,
      allowLocalUrls: false,
      preset: "cloudflare-module",
    });

    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await build(config, { root, preset: "cloudflare-module" });

    const outputDir = path.join(root, ".farm", ".output");
    const serverDir = path.join(outputDir, "server");

    // Verify cron manifest includes the retry route.
    const cronManifest = JSON.parse(
      await fs.readFile(path.join(root, ".farm", "cron-manifest.json"), "utf8"),
    ) as { jobs: Array<{ path: string; schedule: string[] }> };
    expect(cronManifest.jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/api/webhooks/retry", schedule: ["* * * * *"] }),
      ]),
    );

    async function listWorkerModules(
      dir: string,
      rootDir: string,
    ): Promise<Array<{ type: "ESModule"; path: string }>> {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const results: Array<{ type: "ESModule"; path: string }> = [];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          results.push(...(await listWorkerModules(full, rootDir)));
        } else if (entry.name.endsWith(".mjs") || entry.name.endsWith(".js")) {
          results.push({
            type: "ESModule",
            path: path.relative(rootDir, full).replaceAll("\\", "/"),
          });
        }
      }
      return results;
    }

    const allModules = await listWorkerModules(serverDir, serverDir);
    const entryModule = allModules.find((m) => m.path === "index.mjs");
    expect(entryModule).toBeDefined();
    const orderedModules = [entryModule!, ...allModules.filter((m) => m.path !== "index.mjs")];

    const outboundCalls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    let failFirstOutbound = true;
    let resolveOutbound!: () => void;
    const firstOutboundSeen = new Promise<void>((resolve) => {
      resolveOutbound = resolve;
    });

    const { Miniflare } = await import("miniflare");
    const worker = new Miniflare({
      compatibilityDate: "2026-07-01",
      compatibilityFlags: ["nodejs_compat"],
      modulesRoot: serverDir,
      modules: orderedModules.map((mod) => ({
        type: mod.type,
        path: path.join(serverDir, mod.path),
      })),
      bindings: {
        CRON_SECRET: "worker-cron-secret",
      },
      async outboundService(request) {
        const body = await request.text();
        outboundCalls.push({
          url: request.url,
          headers: Object.fromEntries(request.headers.entries()),
          body,
        });
        if (request.url.includes("redirect.example")) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://evil.example/" },
          });
        }
        if (outboundCalls.length === 1) resolveOutbound();
        if (failFirstOutbound) {
          failFirstOutbound = false;
          return new Response("try again", { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    try {
      await worker.ready;

      // 1. Auth & access guards work in workerd.
      const unauth = await worker.dispatchFetch(
        "https://worker.example/api/webhooks/endpoints/list",
      );
      expect(unauth.status).toBe(401);

      const directSend = await worker.dispatchFetch(
        "https://worker.example/api/webhooks/events/invoicePaid/send",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-team": "team_cf" },
          body: JSON.stringify({ owner: "team_cf", data: { id: "inv_1", amountCents: 100 } }),
        },
      );
      expect(directSend.status).toBe(403);

      // 2. Destination guard blocks loopback/private URLs in workerd without allowLocalUrls.
      const blockedEp = await worker.dispatchFetch(
        "https://worker.example/api/webhooks/endpoints/create",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-team": "team_cf" },
          body: JSON.stringify({ url: "http://127.0.0.1:9999/hook", events: ["invoice.paid"] }),
        },
      );
      expect(blockedEp.status).toBe(400);
      expect(await blockedEp.json()).toMatchObject({ error: "ADDRESS_BLOCKED" });

      // 3. Valid public endpoint creates with Web Crypto whsec_ secret and lists without leaking secret.
      const createdRes = await worker.dispatchFetch(
        "https://worker.example/api/webhooks/endpoints/create",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-team": "team_cf" },
          body: JSON.stringify({ url: "https://acme.example/hooks", events: ["invoice.paid"] }),
        },
      );
      expect(createdRes.status).toBe(201);
      const created = (await createdRes.json()) as { id: string; secret: string; owner: string };
      expect(created.owner).toBe("team_cf");
      expect(created.secret).toMatch(/^whsec_/);

      const listRes = await worker.dispatchFetch(
        "https://worker.example/api/webhooks/endpoints/list",
        { headers: { "x-team": "team_cf" } },
      );
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as { endpoints: Array<Record<string, unknown>> };
      expect(list.endpoints).toHaveLength(1);
      expect("secret" in list.endpoints[0]!).toBe(false);

      // 4. Outgoing signed delivery via after()/waitUntil in workerd + standardwebhooks verification + cron retry.
      const triggerRes = await worker.dispatchFetch("https://worker.example/api/trigger-invoice", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: "team_cf", id: "inv_cf_1", amountCents: 7500 }),
      });
      expect(triggerRes.status).toBe(200);
      await firstOutboundSeen;

      expect(outboundCalls).toHaveLength(1);
      const verified = new Webhook(created.secret).verify(
        outboundCalls[0]!.body,
        outboundCalls[0]!.headers,
      ) as { type: string; data: { id: string; amountCents: number } };
      expect(verified.type).toBe("invoice.paid");
      expect(verified.data).toEqual({ id: "inv_cf_1", amountCents: 7500 });

      // Cron retry endpoint requires CRON_SECRET and retries the 503 delivery to success in workerd.
      const unauthRetry = await worker.dispatchFetch("https://worker.example/api/webhooks/retry");
      expect(unauthRetry.status).toBe(401);

      let retriedDelivered = false;
      for (let i = 0; i < 10; i++) {
        const authedRetry = await worker.dispatchFetch(
          "https://worker.example/api/webhooks/retry",
          {
            headers: { authorization: "Bearer worker-cron-secret" },
          },
        );
        expect(authedRetry.status).toBe(200);
        const summary = (await authedRetry.json()) as { delivered: number };
        if (summary.delivered === 1) {
          retriedDelivered = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(retriedDelivered).toBe(true);
      expect(outboundCalls).toHaveLength(2);
      expect(outboundCalls[1]!.headers["webhook-id"]).toBe(outboundCalls[0]!.headers["webhook-id"]);

      // Redirect responses are rejected in workerd and never followed.
      const redirectEpRes = await worker.dispatchFetch(
        "https://worker.example/api/webhooks/endpoints/create",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-team": "team_cf" },
          body: JSON.stringify({ url: "https://redirect.example/hook", events: ["invoice.paid"] }),
        },
      );
      const redirectEp = (await redirectEpRes.json()) as { id: string };
      const redirectTestRes = await worker.dispatchFetch(
        "https://worker.example/api/webhooks/endpoints/test",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-team": "team_cf" },
          body: JSON.stringify({ id: redirectEp.id }),
        },
      );
      const redirectTest = (await redirectTestRes.json()) as {
        delivery: { status: string; lastError: string | null };
      };
      expect(redirectTest.delivery.status).toBe("failed");
      expect(redirectTest.delivery.lastError).toMatch(/redirect/i);

      // 5. Incoming GitHub webhook verifies via Web Crypto and dedupes in workerd.
      const ghBody = JSON.stringify({ action: "closed", number: 2684 });
      const ghSig = `sha256=${createHmac("sha256", "prod-github-secret").update(ghBody).digest("hex")}`;
      const ghHeaders = {
        "content-type": "application/json",
        "x-github-delivery": "cf-gh-1",
        "x-github-event": "issues",
        "x-hub-signature-256": ghSig,
      };
      const gh1 = await worker.dispatchFetch("https://worker.example/api/hooks/github", {
        method: "POST",
        headers: ghHeaders,
        body: ghBody,
      });
      expect(gh1.status).toBe(200);
      expect(await gh1.json()).toMatchObject({ received: true, duplicate: false });

      const gh2 = await worker.dispatchFetch("https://worker.example/api/hooks/github", {
        method: "POST",
        headers: ghHeaders,
        body: ghBody,
      });
      expect(gh2.status).toBe(200);
      expect(await gh2.json()).toMatchObject({ received: true, duplicate: true });

      const countRes = await worker.dispatchFetch("https://worker.example/api/received-count");
      expect(await countRes.json()).toMatchObject({ count: 1 });
    } finally {
      await worker.dispose();
    }
  }, 180_000);
});
