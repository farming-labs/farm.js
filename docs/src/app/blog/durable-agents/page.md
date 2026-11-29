---
title: "Build durable agents with Farm.js. Wait for a person, resume after a deploy."
description: "Keep your agent framework and your web app. agent-unit saves each finished step, and Farm Infra can store the run, wake it on time, and collect the approval."
---

# Build durable agents with Farm.js. Wait for a person, resume after a deploy.

KinfeMichael Tariku · Nov 2026

A customer asks for a $36 refund. Your agent looks up the order, asks someone on the team to approve it, and waits. The reviewer answers the next morning. Overnight, you ship a new version of the app.

**A durable agent saves its progress outside the process, so a run can continue after the request, the process, or the deployment that started it is gone.**

This post builds that refund agent with [agent-unit](https://github.com/farming-labs/agent-unit), the open-source run engine behind Farm's agent integration. You keep the agent framework you already use and the web app you already have. Farm Infra is optional. It can store runs, wake them on time, and give reviewers a place to answer.

<span id="why-an-ordinary-agent-loop-loses-the-refund" className="blog-heading-anchor" />

## Why an ordinary agent loop loses the refund

Most agent code is one long `await` inside a request handler. That works until the wait is longer than the process.

- **The request ends.** Serverless functions have a time limit, and people close tabs. Nobody holds an HTTP request open overnight.
- **The process ends.** A deploy replaces the server. The order the agent loaded and the question it asked lived in memory, so they go with it.
- **Starting over repeats work.** Running the handler again from the top calls the model again. If the process died while the refund call was in flight, the customer can be refunded twice.

The fix is to write down each finished step and each open question, then continue from that record on whichever server receives the answer.

<span id="start-with-a-refund-that-waits" className="blog-heading-anchor" />

## Save each step, pause for the person

Here is the whole agent, in `agents/refund.ts`. The order and the refund result are demo data, so the control flow is easy to see.

```ts
import { defineAgent } from "agent-unit";

export default defineAgent(async (input: { orderId: string }, run) => {
  const order = await run.step("load-order", async () => ({
    id: input.orderId,
    amountCents: 3600,
    currency: "USD",
  }));

  const decision = await run.interrupt<{ approved: boolean }>("approve-refund", order);

  if (!decision.approved) {
    return { orderId: order.id, status: "declined" };
  }

  return run.step("refund-order", async () => ({
    orderId: order.id,
    status: "refunded",
    amountCents: order.amountCents,
  }));
});
```

`run.step` runs a function once and saves its result in the run's journal. `run.interrupt` saves a question, with the details a reviewer needs, and parks the run. A parked run holds no request open and uses no compute.

This request starts a run.

```http
POST /agents/refund/runs
Content-Type: application/json

{"input":{"orderId":"bag-order-123"}}
```

The run gets an ID, and its status becomes `interrupted` with the order in the `approve-refund` payload. The next day, the reviewer's answer goes to that run.

```http
POST /runs/<run-id>/resume
Content-Type: application/json

{"answer":{"approved":true}}
```

The run finishes with `{"orderId":"bag-order-123","status":"refunded","amountCents":3600}`. Answering `false` returns `"status":"declined"` and never reaches the refund step. These are the engine's default paths; mounting it under `/api/agents` adds that prefix.

Here is what the two invocations do. The second can run on a different server, a day later, after a deploy.

```text
Tuesday, app v12    POST /agents/refund/runs
  load-order        runs, saves the order
  approve-refund    parks the run (interrupted)

Wednesday, app v13  POST /runs/<run-id>/resume
  load-order        replays the saved order
  approve-refund    returns { approved: true }
  refund-order      runs, completes the run
```

On resume, agent-unit calls the function from the top again. Finished steps return their saved results without running, and the interrupt returns the answer. That is why the agent reads like an ordinary async function.

<span id="make-the-real-side-effect-safe-to-repeat" className="blog-heading-anchor" />

## Make the refund safe to repeat

A step is saved when it finishes. If the process dies during a step, recovery runs that step again. For a lookup, that costs nothing. For a refund, it has to be harmless.

Every step gets an idempotency key: an identifier that stays the same when that step runs again and differs for every other step and run. Give it to the payment provider, and a repeated call returns the original refund instead of creating a second one.

```ts
const refund = await run.step("refund-order", ({ idempotencyKey }) =>
  stripe.refunds.create({ payment_intent: order.paymentId }, { idempotencyKey }),
);
```

Here `stripe` is your authenticated client, and `order.paymentId` comes from your order database.

That leaves one rule for the code between steps: given the same saved results, it must make the same decisions. Keep network calls, the clock, and random values inside steps. Load the amount and the payment ID from the order record, and let the request supply only the order ID.

<span id="use-your-agent-framework" className="blog-heading-anchor" />

## Keep the agent framework you use

The plain function makes the pause easy to see. An AI SDK agent asks for the same approval inside a tool.

```ts
// agents/support.ts
import { openai } from "@ai-sdk/openai";
import { stepCountIs, tool, ToolLoopAgent } from "ai";
import { useRun } from "agent-unit";
import { z } from "zod";

export default new ToolLoopAgent({
  model: openai("gpt-4.1-mini"),
  instructions: "Help with refunds. Use requestRefund for the order the customer names.",
  tools: {
    requestRefund: tool({
      description: "Ask a person to approve a demo refund.",
      inputSchema: z.object({ orderId: z.string() }),
      execute: async ({ orderId }) => {
        const decision = await useRun().interrupt<{ approved: boolean }>("approve-refund", {
          orderId,
        });
        return { orderId, approved: decision.approved };
      },
    }),
  },
  stopWhen: stepCountIs(5),
});
```

`useRun()` gives the tool the run it belongs to. Put the real refund behind the decision, and pass `useRun().idempotencyKey()`, the key for that tool call, to the payment provider. The model key stays in the server environment.

Each framework keeps its own way of asking.

| Your agent        | Export from the agent file | How it asks for approval          |
| ----------------- | -------------------------- | --------------------------------- |
| AI SDK            | A `ToolLoopAgent`          | `useRun().interrupt()` in a tool  |
| Mastra            | A Mastra `Agent`           | Tool approval or `suspend()`      |
| OpenAI Agents SDK | An SDK `Agent`             | A tool with `needsApproval: true` |
| LangGraph         | A compiled graph           | `interrupt()` in a node           |
| Plain TypeScript  | `defineAgent(...)`         | `run.interrupt()`                 |

agent-unit picks the adapter from the packages in your `package.json`, or you can name one with `framework: "ai-sdk"` in `agent-unit.config.ts`. The adapters keep model and tool results, or the framework's own checkpoints, so the engine can resume the run. Other frameworks can ship an adapter through `defineAdapter`. A framework with its own server and persistence can keep both through the `server` option, and then it owns its runs and recovery. [Framework adapters and server options](https://github.com/farming-labs/agent-unit/blob/5bb0d40725236bcf436926408c37e79711ad9b7d/README.md#bring-your-framework)

<span id="keep-your-existing-web-app" className="blog-heading-anchor" />

## Mount it in the app you already have

The engine is a Web `Request` → `Response` handler. Create it once.

```ts
// src/agent-server.ts
import { createAgentUnit } from "agent-unit/server";
import refund from "../agents/refund";

export const unit = createAgentUnit({
  agents: { refund },
  storage: "farmjs",
  basePath: "/api/agents",
});
```

In Hono, it is one route. Run your existing authentication and authorization before it.

```ts
app.all("/api/agents/*", (c) => unit.handler(c.req.raw));
```

In Next.js, it is a catch-all route at `app/api/agents/[...path]/route.ts`.

```ts
import { unit } from "@/src/agent-server";

export const GET = (request: Request) => unit.handler(request);
export const POST = GET;
export const DELETE = GET;
```

Without a host `waitUntil`, start and resume requests wait until the work finishes or pauses. Hosts that have one can pass it as `unit.handler(request, { waitUntil })`. A unit you create by hand receives its adapters explicitly, so an AI SDK agent also needs `adapters: [aiSdkAdapter]` from `agent-unit/adapters/ai-sdk`.

<span id="how-farm-discovers-your-agents" className="blog-heading-anchor" />

## On Farm, a file is an agent

In a Farm app, the `@farm.js/agent` integration does the mounting. Install it with `agent-unit` and register it once.

```ts
// farm.config.ts
import { defineConfig } from "@farm.js/core";
import { agent } from "@farm.js/agent";

export default defineConfig({
  integrations: {
    agent: agent(),
  },
});
```

Each file in `src/agents` becomes an agent named after the file, served under `/api/agent`.

```text
src/agents/refund.ts           POST /api/agent/agents/refund/runs
src/agents/support/index.ts    POST /api/agent/agents/support/runs
src/agents/support/tools.ts    a helper the support entry imports
src/agents/_shared.ts          skipped
```

`farm dev` loads agents from source and reloads them when you save. `farm build` bundles them, with the adapters your dependencies select, into the server output for your deployment target. Farm middleware runs on these paths, so your app's own rules decide who can start, read, and answer a run. Renaming a file renames the agent, so check `GET /api/agent/manifest.json` after a rename.

The [Durable Agents guide](https://farmjs.dev/docs/integrations/agent) has the full request list.

<span id="agent-options" className="blog-heading-anchor" />

## Every option, and when you need it

`agent()` with no options serves every file in `src/agents` under `/api/agent`, loads an adapter for each agent framework in your `package.json`, and keeps runs on disk in `farm dev`. Each option changes one of those defaults or adds one behavior. Here is `AgentOptions` from `@farm.js/agent`, flattened and grouped by job.

```ts
interface AgentOptions {
  // Which agents, and where they answer
  basePath?: string;
  agentsDir?: string;
  agents?: Record<string, unknown>;
  name?: string;

  // Which framework runs them
  framework?: "ai-sdk" | "mastra" | "langgraph" | "openai-agents";
  adapters?: AgentAdapter[];

  // Where runs live, and for how long
  storage?: "farmjs" | "memory" | StorageConfig;
  retention?: string | number;
  budget?: string | number | false;
  sweep?: string | false;

  // Who can reach them
  authorize?: (
    request: Request,
    context: AuthorizeContext,
  ) => boolean | Response | Promise<boolean | Response>;
  origin?: string;
  maxBodyBytes?: number;

  // What happens around a run
  onInterrupt?: InterruptHook;
  tasks?: Record<string, TaskConfig>;

  // Different settings per deploy target
  presets?: Record<string, PresetConfig>;
}
```

**Which agents, and where they answer**

- `basePath`: where the agent API is mounted. Defaults to `/api/agent` and has to sit under `/api`, so Farm middleware runs on every agent request. The API owns every path below it, and Farm throws if one of your own API routes lands there.
- `agentsDir`: the folder of agent files. Defaults to `src/agents`.
- `agents`: agents by name, in code, instead of a scanned folder.
- `name`: what the manifest, the MCP server, and the A2A card call the app. Defaults to the `package.json` name.

**Which framework runs them**

- `framework`: serve one framework instead of every one your `package.json` declares. It has to be installed. `defineAgent` agents and plain functions work either way.
- `adapters`: adapters you write with `defineAdapter`, tried before the built-in ones.

**Where runs live, and for how long**

- `storage`: `"farmjs"`, `"memory"`, or an [unstorage](https://unstorage.unjs.io) driver such as `{ driver: "redis", url: process.env.REDIS_URL }`. Leave it out and the build decides: Farm.js storage when the build has `FARMJS_API_KEY`, otherwise `.data/agent-unit` on a Node server. A Vercel, Netlify, Lambda, or Workers build without the key stops and asks you to pick one.
- `retention`: how long finished runs are kept, as a duration like `"30d"`. Defaults to 30 days on Farm.js storage, and to forever everywhere else.
- `budget`: how long a run works before it hands itself to a fresh invocation, so it ends inside the host's time limit. Defaults to 240 seconds on Vercel, 25 on Workers, and no limit on a long-lived server.
- `sweep`: the cron schedule of the job that wakes sleeping runs and recovers stalled ones. Every minute by default, and `false` turns it off.

**Who can reach them**

- `authorize`: runs before every request except the agent card. Besides the request, it gets the action (`start`, `read`, `resume`, `cancel`, and the rest) and, for an existing run, the agent and thread from the stored run. Middleware sees a URL with a run ID in it; `authorize` sees who that run belongs to. Return `false` for a `401`, or return your own `Response`.
- `origin`: the deployment's public URL, used to continue a long run in a fresh invocation and as the address Infra wakes. Defaults to `AGENT_UNIT_URL` or the platform's own URL. It is never read from a request's `Host` header.
- `maxBodyBytes`: the largest request body accepted. Defaults to 1 MB.

**What happens around a run**

- `onInterrupt`: called with `{ run, interrupt }` once a run starts waiting on a person, so you can post to Slack or send an email. It is best effort: the engine waits at most two seconds for it, and an error is logged without failing the run. With `FARMJS_API_KEY` set, it runs alongside Infra's approval inbox.
- `tasks`: named schedules on the host's own scheduler, which is in-process cron on Node, Bun, and Deno, Cron Triggers on Workers, and Vercel Cron on Vercel. A task starts a run of one of your agents or calls a module's default export. An agent task starts one run per scheduled time, even if the scheduler fires twice. On Vercel, set `CRON_SECRET`, because Farm answers scheduled calls without it with a `401`.

**Different settings per deploy target**

- `presets`: settings for one Nitro preset, such as `vercel` or `cloudflare-module`, so one app can keep runs in Redis on Vercel and on disk on a Node server. A setting there replaces the top-level value whole.

Here is what the refund app adds before it goes live.

```ts
// farm.config.ts
import { defineConfig } from "@farm.js/core";
import { agent } from "@farm.js/agent";
import { getSessionUser } from "./src/server/session";

export default defineConfig({
  integrations: {
    agent: agent({
      storage: "farmjs",
      authorize: async (request, { action }) => {
        const user = await getSessionUser(request);
        if (!user) return false;
        return action === "start" || user.role === "reviewer";
      },
      onInterrupt: async ({ run, interrupt }) => {
        await fetch(process.env.SLACK_WEBHOOK_URL!, {
          method: "POST",
          body: JSON.stringify({ text: `${run.agent} is waiting on ${interrupt.name}` }),
        });
      },
    }),
  },
});
```

Any signed-in customer can start a refund. Everything else, such as listing, reading, answering, or cancelling runs, needs a reviewer, and the team hears about each new approval in Slack. `getSessionUser` is your app's own session lookup. Infra's approval callbacks skip `authorize`, because the engine checks their signature itself.

Five agent-unit settings are left out on purpose. `server`, `preset`, `runtime`, `cloudflare`, and `nitro` describe the host and the build, and in a Farm app `deploy.target` and the rest of `farm.config.ts` own those.

<span id="choose-what-farm-infra-handles" className="blog-heading-anchor" />

## Let Farm Infra hold the run, the clock, and the decision

Storing a run, waking it, and answering it are separate jobs. Pick the ones your app needs.

| What you need               | Configuration                    | Where it happens                     |
| --------------------------- | -------------------------------- | ------------------------------------ |
| Hosted run history          | `storage: "farmjs"`              | Farm Infra stores run state          |
| Hosted wake-ups             | Runtime key and a deployment URL | Infra calls the app when work is due |
| Approval inbox              | The same key and URL             | An owner or admin answers in Infra   |
| Your Redis, Infra approvals | `AGENT_UNIT_CLOCK=local`         | Your timers wake runs                |

Create a project in [Farm Infra](https://app.farmjs.dev) and a project-scoped API key with `agents:runtime`, then set these on the server.

```dotenv
FARMJS_API_KEY=<project-scoped-runtime-key>
AGENT_UNIT_URL=https://agents.example.com
FARMJS_ENVIRONMENT=production
```

`AGENT_UNIT_URL` is your deployment's public HTTPS URL. The engine's base path is added to the callback routes, and they have to get through any deployment protection. By default, `agent-unit dev` stores runs on your disk and does not contact Infra. To try the hosted path, run the built deployment with the key and URL set. [Storage and runtime configuration](https://github.com/farming-labs/agent-unit/blob/5bb0d40725236bcf436926408c37e79711ad9b7d/README.md#farmjs-storage)

### Answer the refund from the dashboard

When the run reaches `run.interrupt`, the question appears under **Agents → Approvals**. An organization owner or admin can approve, reject, add a note, or cancel the run. Infra sends a signed callback to your deployment, and the engine resumes that exact pause with this answer.

```ts
{
  approved: true,
  by: "reviewer-id",
  note: "Return received."
}
```

The refund agent only reads `approved`. Add `by` and `note` to the decision type if you want them on record. A late answer cannot resume a later pause that has the same name. Keep the signed callback endpoints reachable through your middleware. [Approval callbacks](https://github.com/farming-labs/agent-unit/blob/5bb0d40725236bcf436926408c37e79711ad9b7d/README.md#approve-interrupts-in-farmjs-infra)

### Wake the run tomorrow

An agent can also park until a time passes.

```ts
await run.sleep("1d");
await run.step("send-reminder", ({ idempotencyKey }) =>
  sendReminder({ orderId: input.orderId, idempotencyKey }),
);
```

`sendReminder` is your delivery function, and it uses the key to send once. With hosted wake-ups, Infra calls your deployment when the run is due and your app runs the agent code. On Node, Bun, and Deno, in-process timers also handle due work, and Cloudflare's Durable Objects runtime uses its own alarms. [Wake-up behavior by host](https://github.com/farming-labs/agent-unit/blob/5bb0d40725236bcf436926408c37e79711ad9b7d/README.md#wake-runs-with-farmjs-infra)

### Keep your Redis

An app that already stores runs in Redis can keep them there and still use the approval inbox.

```ts
// agent-unit.config.ts
import { defineConfig } from "agent-unit";

export default defineConfig({
  storage: { driver: "redis", url: process.env.REDIS_URL },
});
```

Set `AGENT_UNIT_CLOCK=local` with the same runtime key. Infra then handles approvals only, and your own timers or a scheduled sweep recover runs and wake sleeping work.

<span id="check-the-pause-before-adding-a-real-payment-provider" className="blog-heading-anchor" />

## Test the restart before you ship

The engine's test helper runs the agent against an in-memory store. This test parks a run, replaces the engine while the approval is pending, and answers the saved run from the new one.

```ts
import assert from "node:assert/strict";
import { createTestUnit } from "agent-unit/testing";
import refund from "./agents/refund";

const unit = createTestUnit({ refund });

const pending = await unit.run("refund", { orderId: "bag-order-123" });
assert.equal(pending.status, "interrupted");

unit.close();
const restarted = createTestUnit({ refund }, { storage: unit.storage });
const finished = await restarted.resume(pending.id, { approved: true });
assert.equal(finished.output.status, "refunded");

const another = await restarted.run("refund", { orderId: "bag-order-456" });
const declined = await restarted.resume(another.id, { approved: false });
assert.equal(declined.output.status, "declined");
restarted.close();
```

Then do it for real. Park a run on the deployed app, redeploy, and answer the saved run ID. Check that the lookup replays and that the payment provider sees the same idempotency key if an unfinished refund runs again.

<span id="try-it" className="blog-heading-anchor" />

## Try it

Put the refund agent in `agents/refund.ts` and start the engine.

```sh
npm install agent-unit
npx agent-unit dev
```

It serves the agents in `agents/` at `http://localhost:3000`. Send the two requests from earlier, and restart the dev server between them to watch the run continue.

In a Farm app, install `@farm.js/agent` and `agent-unit`, register `agent()`, and move the file to `src/agents/refund.ts`. As the flow grows, Farm Infra's [webhooks](https://farmjs.dev/docs/integrations/webhooks) can deliver payment events to it, [cron jobs](https://farmjs.dev/docs/cron#run-by-farmjs-infra) can call a nightly reconciliation route, and [previews](https://farmjs.dev/docs/preview) let a teammate try it before it ships.

[agent-unit](https://github.com/farming-labs/agent-unit) · [Durable Agents guide](https://farmjs.dev/docs/integrations/agent) · [Example app](https://github.com/farming-labs/farm.js/tree/main/examples/agent) · [Farm Infra](https://app.farmjs.dev)

The agent code says what to do. The journal remembers what already happened. Whichever server is running when the answer arrives picks up from there.
