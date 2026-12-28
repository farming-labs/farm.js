---
title: "MCP Server"
description: "Connect a coding agent to Farm.js Infra over MCP: deploy, roll back, read build and runtime logs, change environment variables and domains, and manage previews from chat."
section: "Runtime"
---

# MCP Server

Farm.js Infra has an MCP server, so a coding agent can do what the dashboard does: deploy, promote and roll back, read build and runtime logs, change environment variables, domains and build commands, read a project's code, and manage previews.

```txt
https://app.farmjs.dev/api/mcp
```

It works with Claude Code, Cursor, Codex, claude.ai, T3 Code and any other client that speaks Streamable HTTP.

## Connect

Add the URL to your client. In Claude Code:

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

The first time the agent uses it, your browser opens Farm.js Infra to approve the connection. The page shows the app's name, where approving sends you, your account, the organization, and the access to grant:

| Access              | What the agent can do                                                        |
| ------------------- | ---------------------------------------------------------------------------- |
| **Read only**       | List projects, deployments, previews, logs, domains, crons, and code.        |
| **Read and deploy** | Also deploy, promote, roll back, cancel, stop previews, and change settings. |

It starts on **Read only**, even when the app asks for more. Approving gives the agent an API key for that organization, valid for 90 days and listed under **API keys** with the app's name and "(MCP)", where you can revoke it. When it expires or you revoke it, the agent asks you to approve again. Connecting the same app again replaces its key.

A key never does more than your account's role allows: a member without write access to a project can't deploy it, whatever the key says.

### With an API key

For CI and agents without a browser, make a key under **API keys** with `projects:read`, and `projects:write` to deploy, and send it as a header:

```json
{
  "mcpServers": {
    "farmjs": {
      "url": "https://app.farmjs.dev/api/mcp",
      "headers": { "Authorization": "Bearer farmjs_…" }
    }
  }
}
```

## Tools

The agent sees only the tools its key may call. Without write access, the write tools aren't listed.

| Resource    | Read                                                            | Read and deploy                                                                                              |
| ----------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Account     | `whoami`                                                        |                                                                                                              |
| Projects    | `list_projects`, `get_activity_summary`, `get_project_activity` |                                                                                                              |
| Deployments | `list_deployments`, `get_deployment`, `list_branches`           | `deploy`, `promote_deployment`, `rollback`, `cancel_deployment`                                              |
| Logs        | `get_build_logs`, `get_runtime_logs`                            |                                                                                                              |
| Previews    | `list_previews`, `get_preview`                                  | `stop_preview`                                                                                               |
| Settings    | `list_domains`                                                  | `get_env_vars`, `set_env_vars`, `add_domain`, `remove_domain`, `get_build_settings`, `update_build_settings` |
| Cron jobs   | `list_cron_jobs`, `list_cron_runs`                              |                                                                                                              |
| Code        | `list_commits`, `list_files`, `read_file`                       |                                                                                                              |

A few things to ask:

- "Why did the last build fail?" reads the build log.
- "Ship main to production" deploys and follows the build.
- "Roll back production" serves the previous deployment again, with no rebuild.
- "Add STRIPE_KEY from my .env" sets one variable and keeps the rest.
- "Which requests failed on my preview?" reads the preview's request log.

`deploy` makes a preview deployment unless it's asked for production. `set_env_vars` and `update_build_settings` change only the values named. `get_env_vars` needs write access because the values are secrets.

## Previews

[Instant Previews](/docs/preview) are a resource like deployments. `list_previews` shows the previews you opened in the organization, `get_preview` the requests one served, and `stop_preview` closes its URL so it can't reconnect. Previews are personal, as on the dashboard's Previews page: the agent sees your own.

The hosted server can't open a preview, because the tunnel has to start on the machine running the app. To let an agent on your machine open one, add the CLI's local server as well:

```bash
claude mcp add farm -- npx farm preview --mcp
```

See [From a coding agent](/docs/preview#from-a-coding-agent).

## Permissions and limits

- Read tools need `projects:read`, write tools `projects:write`. The OAuth access choices map to these.
- A key limited to some projects reaches only those. Organization-wide tools (`list_projects`, `get_activity_summary`, `list_cron_jobs`) and the preview tools need a key for the whole organization.
- Reading a project's code needs write access to that project, since Infra reads private repositories as its GitHub App. Code reads are limited to 60 a minute per person.
- A refusal comes back as the tool's error, with the same code and message as the dashboard's API.
