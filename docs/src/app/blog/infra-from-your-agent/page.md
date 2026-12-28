---
title: "Infra, from your agent. Deploy, debug, and preview from any MCP client."
description: "Farm.js Infra has an MCP server. Connect Claude Code, Cursor, or any MCP client, approve once, and your agent can deploy, roll back, read logs, change settings, and manage previews."
---

export const dynamic = "force-static";

# Infra, from your agent. Deploy, debug, and preview from any MCP client.

KinfeMichael Tariku · Dec 2026

<BlogVideo src="/videos/farmjs-mcp.mp4" poster="/videos/farmjs-mcp-poster.jpg" title="Infra, from your agent" autoPlay caption="Connect, approve once, then ask. Sound on." />

Your agent writes the change, then you switch to the dashboard to see why the build failed, add a variable, check a preview, and ship. The agent could do those too, if it could reach Infra.

**Now it can.** Farm.js Infra has an MCP server. Connect your agent once, and it can deploy, roll back, read logs, change settings, and manage previews from the same chat.

<span id="the-short-version" className="blog-heading-anchor" />

## The short version

- One URL, `https://app.farmjs.dev/api/mcp`, for Claude Code, Cursor, Codex, claude.ai, and any client that speaks Streamable HTTP.
- You approve the connection once in the browser. It starts on read only; you choose whether the agent may deploy.
- 28 tools across projects, deployments, logs, previews, environment variables, domains, build settings, cron jobs, and code.
- The agent can do what your account can do and no more, with the same checks as the dashboard.
- The key lasts 90 days. Revoke it any time under **API keys**.

<span id="connect" className="blog-heading-anchor" />

## Connect

In Claude Code:

```bash
claude mcp add --transport http farmjs https://app.farmjs.dev/api/mcp
```

In clients configured with JSON:

```json
{
  "mcpServers": {
    "farmjs": { "url": "https://app.farmjs.dev/api/mcp" }
  }
}
```

The first time the agent uses it, Farm.js Infra opens in your browser. The page shows which app is asking, where approving sends you, and the access: **Read only**, or **Read and deploy**. Approve, and the agent is connected.

<span id="what-it-can-read" className="blog-heading-anchor" />

## What your agent can read

Ask in plain words, and the agent picks the tool.

| Ask                                     | What the agent reads                                   |
| --------------------------------------- | ------------------------------------------------------ |
| "Why did the last build fail?"          | The build log, with `get_build_logs`.                  |
| "Any 500s in production today?"         | Runtime logs, with `get_runtime_logs`.                 |
| "What's live right now?"                | Deployments and their status, with `list_deployments`. |
| "Which requests failed on my preview?"  | The preview's request log, with `get_preview`.         |
| "Did last night's cron run?"            | Its runs, with `list_cron_runs`.                       |
| "What changed in the last few commits?" | The repository, with `list_commits` and `read_file`.   |

With **Read only** access, that's all it can do.

<span id="what-it-can-do" className="blog-heading-anchor" />

## What your agent can do

With **Read and deploy**, it can change things too, with the same checks as the dashboard.

| Ask                                  | What the agent does                                                  |
| ------------------------------------ | -------------------------------------------------------------------- |
| "Ship main to production"            | Deploys with `deploy` and follows the build.                         |
| "Roll back production"               | Serves the previous deployment again with `rollback`, no rebuild.    |
| "Add STRIPE_KEY from my .env"        | Sets one variable with `set_env_vars` and keeps the rest.            |
| "Point shop.example.com at this app" | Adds the domain with `add_domain` and returns the DNS record to set. |
| "Close my preview"                   | Stops it with `stop_preview`, so the URL can't reconnect.            |

> **Opening a preview.** The hosted server reads and stops [Instant Previews](/docs/preview); opening one runs on your machine. Add `npx farm preview --mcp` to your agent, and "give me a preview URL" returns one with nothing deployed. See [From a coding agent](/docs/preview#from-a-coding-agent).

<span id="try-it" className="blog-heading-anchor" />

## Try it

Sign up at [app.farmjs.dev](https://app.farmjs.dev), add the server to your agent, and ask it what's deployed.

The [MCP Server guide](/docs/infra-mcp) covers the rest: every tool, API keys for CI, permissions, and limits.
