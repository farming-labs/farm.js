---
title: "Mount any Farm.js app as a filesystem."
description: "Every Farm.js site and @farm.js/mcp app now supports mcpfs-style progressive discovery: 0-RTT search and --help, SHA-256 verified skill:// resources, TTL caching, and cross-platform mounts from the Farm.js CLI."
---

export const dynamic = "force-static";

# Mount any Farm.js app as a filesystem.

KinfeMichael Tariku · Dec 2026

Connect a coding agent to a real application with thirty tools, twenty resources, and a handful of runbooks, and most MCP clients do the same thing: dump every JSON Schema into the system prompt before the first user message. Even when the task only needs one read-only query, the model pays for every schema on every turn.

Projects like OpenAI's [`mcpfs`](https://github.com/openai/mcpfs) point at a better interface: treat an MCP server like a Unix directory. Search locally, read `--help` for the one tool you care about, pipe JSON through stdin and stdout, and fetch resources only when opened.

**Every Farm.js site and `@farm.js/mcp` plugin app now speaks that model end to end — both over standard Streamable HTTP for `mcpfs-fusefs` / `mcpfs-virtiofs` on Linux, and through Farm.js's built-in `farm mcp` CLI and cross-platform filesystem projection on macOS, Windows, and Linux.**

This post covers how to use `farm mcp`, how every Farm.js tool and capability source maps into the same tree, how caching and SHA-256 skill verification work under the hood, and how to configure the `@farm.js/mcp` plugin from `farm.config.ts`.

<span id="why-a-filesystem-beats-a-wall-of-schemas" className="blog-heading-anchor" />

## Why a filesystem beats a wall of schemas

Coding agents already know how to navigate a filesystem and a shell. They run a search command, check `--help` on the command that looks right, read a `SKILL.md` file when a task has local conventions, and compose commands with pipes.

Dumping every tool schema into the prompt upfront breaks down as soon as an app grows past a demo:

- **Context bloat.** A medium-sized `@farm.js/mcp` server with endpoints, server functions, and resources easily spends thousands of tokens describing tools the current task will never touch.
- **No progressive disclosure.** Agents cannot list read-only tools first, inspect one schema on demand, or read a skill runbook before invoking a mutating action.
- **OS friction.** Kernel FUSE mounts (`mcpfs-fusefs`) are great inside Linux sandboxes, but developers and local agents on macOS and Windows rarely want to install kernel extensions just to poke a local `farm dev` server.

Farm.js solves both halves at once: the server side stays 100% standard Streamable HTTP MCP (with `skill://` resources, SHA-256 digests, catalog ETags, and TTL hints), while `farm mcp` projects any MCP server into a Unix-native CLI and directory tree with zero kernel dependencies — and hands off to `mcpfs-fusefs` or `mcpfs-virtiofs` on Linux when you pass `--fuse` or `--virtiofs`.

<span id="progressive-discovery-with-farm-mcp" className="blog-heading-anchor" />

## Progressive discovery with the Farm.js CLI

Point `farm mcp connect` at any running Farm.js site, `@farm.js/mcp` app, or third-party Streamable HTTP MCP server:

```bash
# Auto-discovers /.well-known/ai-catalog.json -> server-card -> /api/mcp or /mcp
farm mcp connect http://localhost:3000 --bearer-token-env MY_MCP_TOKEN

# 0-RTT local search across tools, resources, templates, prompts, and skills
farm mcp search item
farm mcp search item --read-only
farm mcp search triage --kind skills

# Optional live search through the server's search tool (e.g. search_pages / search_site)
farm mcp search "server functions" --deep

# 0-RTT local --help generated from the cached JSON Schema
farm mcp help list_items
farm mcp call delete_item --help
```

`connect` runs `initialize`, `tools/list`, `resources/list`, `resources/templates/list`, and `prompts/list` once, then saves the catalog snapshot locally under `~/.farm/mcp` (overridable via `FARM_MCP_HOME`). After that, `search`, `help`, `call <tool> --help`, and `status` make **zero HTTP requests**. Each list follows `nextCursor` to its last page, and `connect` fails closed on a repeated cursor or when one list passes 100,000 entries or 4,096 pages.

When the agent is ready to act, `farm mcp call` turns the tool's JSON Schema into typed CLI flags — including nested dot-path flags, boolean `--no-*` negation, `--input '<json>'`, and piped stdin:

```bash
# Typed flags and nested dot-paths
farm mcp call list_items --filter.tag urgent --no-filter.active

# Piped JSON from another command
echo '{"email":"ada@example.com","subject":"Order 123"}' | farm mcp call open_ticket

# Safety guardrails backed by readOnlyHint and destructiveHint
farm mcp call rename_item --id 1 --name "v2" --read-only   # refused: not read-only
farm mcp call delete_item --id 42                          # refused: destructiveHint requires --yes
farm mcp call delete_item --id 42 --yes                    # executes
```

Resources and Agent Skills are read lazily on demand with local TTL caching:

```bash
farm mcp read app://status
farm mcp read page:///docs/plugins/mcp
farm mcp read skill://triage/SKILL.md
```

And if your agent prefers walking a directory directly, `farm mcp mount` projects the entire server into a portable folder on macOS, Windows, and Linux:

```bash
farm mcp mount http://localhost:3000 ./mnt/app
```

```text
mnt/app/
├── .mcpfs.json              # Marker used by `farm mcp unmount`
├── README.md                # Server summary & quick commands
├── search                   # 0-RTT local catalog search (+ search.cmd on Windows)
├── read                     # Lazy TTL-cached resource reader (+ read.cmd)
├── status                   # Active profile & ETag status
├── tools/
│   ├── list_items           # Executable shim with embedded 0-RTT --help
│   └── delete_item
├── resources/
│   ├── INDEX.json           # Fixed resources & URI templates
│   └── README.md
├── skills/
│   └── triage/
│       ├── SKILL.md         # SHA-256 verified before writing to disk
│       └── scripts/check.sh
└── prompts/
    └── review_incident.md
```

Running `./mnt/app/tools/list_items --help` prints the tool's documentation inline from the shim without spawning a network call. Running `./mnt/app/tools/list_items --filter.tag urgent` executes the live MCP call. When you are done, `farm mcp unmount ./mnt/app` checks `.mcpfs.json` and removes only directories that `farm mcp mount` created. On Linux, pass `--fuse` or `--virtiofs` (with optional `--dry-run`) to hand the exact endpoint and token env mapping straight to `mcpfs-fusefs` or `mcpfs-virtiofs`.

<span id="every-capability-source-in-one-tree" className="blog-heading-anchor" />

## Every capability source in one tree

One goal of this work was making sure you never have to rewrite existing Farm.js primitives to get progressive discovery. Every capability source plugs into the same Streamable HTTP server and projects cleanly into `farm mcp` and `mcpfs`:

| Farm.js source                                | How it appears in MCP & `farm mcp`                                                                                                          | Default annotations                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Default `/mcp` site server                    | `list_pages`, `search_pages`, `read_page`, `page://` resources, `page://{+path}` template, `public/.well-known/agent-skills/` as `skill://` | `readOnlyHint: true`, `destructiveHint: false`                              |
| `createEndpoint()` & `createRouteFactory()`   | Tools reusing route validation, middleware, and handler                                                                                     | `GET`/`HEAD` read-only; `DELETE` destructive; `POST`/`PUT`/`PATCH` mutating |
| `createServerQuery()`                         | Read-only query tool returning unwrapped application data                                                                                   | `readOnlyHint: true`, `destructiveHint: false`                              |
| `createServerFn()`                            | Action tool running full schema, middleware, and invalidation pipeline                                                                      | `readOnlyHint: false`, `destructiveHint: true` (overridable)                |
| `defineTool()`                                | Standalone tool with Zod or Standard Schema validation                                                                                      | Conservative defaults unless specified                                      |
| `defineResource()`                            | Fixed URI or `uriTemplate` + `list()`, with optional per-resource `cache.ttlMs`                                                             | Read-only                                                                   |
| `definePrompt()`                              | Reusable prompt template projected under `prompts/`                                                                                         | Read-only                                                                   |
| `defineSkill()` / `loadSkillsFromDirectory()` | MCP Skills extension: `skills/list` gives each `skill://` file's SHA-256 digest and byte size                                               | Read-only, integrity-verified                                               |

Even an app that never installs `@farm.js/mcp` gets this out of the box: Farm.js's default read-only `/mcp` server now answers `resources/list`, `resources/templates/list` (`page://{+path}`), and `resources/read` for both `page://` Markdown mirrors and any skills placed in `public/.well-known/agent-skills/`, and lists those skills through `skills/list` so `mcpfs` can verify them.

<span id="how-it-works-under-the-hood" className="blog-heading-anchor" />

## How it works under the hood

Four small protocol and client design choices make the workflow fast without introducing stale state or silent security holes:

1. **Discovery without guesswork.** Given an origin like `https://app.example.com`, `farm mcp connect` checks `/.well-known/ai-catalog.json`, follows the matching server card to its `streamable-http` remote URL, and falls back to probing `/api/mcp` then `/mcp`. If a server does not advertise `skill://` resources via MCP, the client also bridges `/.well-known/agent-skills/index.json` automatically.
2. **Deterministic catalog ETags.** Both `@farm.js/mcp` and the default `/mcp` server compute a weak ETag (`X-Farm-MCP-Catalog-ETag: W/"..."`) from the server identity, tool names, resources, prompts, and skill digests, and emit it on 2xx MCP responses as well as `/server-card`. Running `farm mcp status --check-stale` tells you immediately when a deploy added or changed capabilities.
3. **TTL resource caching invalidated on writes.** Servers advertise a default resource cache window via `X-Farm-MCP-Cache-Ttl-Ms` (default 30 seconds). `farm mcp read` serves repeated reads from local disk within that window, and `farm mcp call` clears cached resource reads for the profile right after any tool executes so subsequent reads never return pre-mutation data.
4. **Fail-closed security boundaries.**
   - **SHA-256 skill integrity:** `@farm.js/core` ships an edge-safe synchronous FIPS 180-4 SHA-256 implementation alongside Web Crypto (`crypto.subtle`) verification so workers and Node runtimes both verify `skill://` digests without pulling Node built-ins into edge bundles. Both the server and `farm mcp` fail closed on any digest mismatch. `mcpfs` checks each skill file it opens against the digest and byte size `skills/list` gives for it; a skill served by a loader function is listed as `"dynamic"` and read unverified.
   - **No tokens on disk:** `--bearer-token-env MY_TOKEN` stores only the environment variable name in `profiles.json`, never the secret itself.
   - **Path containment:** `farm mcp mount` validates every tool, prompt, and skill path segment against path traversal before writing a single byte, and `farm mcp unmount` refuses to delete any directory lacking a valid `.mcpfs.json` marker created by `farm mcp mount`.

<span id="customizing-skills-caching-and-access" className="blog-heading-anchor" />

## Customizing skills, caching, and access

Custom tools, resources, prompts, skills, and authorization are provided by the official **`@farm.js/mcp` plugin**. Install it first:

```bash
pnpm add @farm.js/mcp
```

Then configure it with the `mcp` key in `farm.config.ts`. Farm.js loads the plugin only when that key is set:

```ts title="farm.config.ts"
import { defineConfig } from "@farm.js/core";
import {
  definePrompt,
  defineResource,
  defineSkill,
  defineTool,
  loadSkillsFromDirectory,
} from "@farm.js/mcp";
import { z } from "zod";
import { listItems, deleteItem } from "./src/app/api/items/route";
import { openTicket, openTickets } from "./src/features/support/server";
import { getSession } from "./src/lib/session";

const repoSkills = await loadSkillsFromDirectory("./public/.well-known/agent-skills");

export default defineConfig({
  mcp: {
    name: "support-ops",
    version: "1.0.0",
    cache: { ttlMs: 30_000, cacheScope: "private" },
    tools: [
      listItems,
      deleteItem,
      openTicket,
      openTickets,
      defineTool({
        name: "ping_service",
        description: "Check upstream service connectivity.",
        readOnlyHint: true,
        destructiveHint: false,
        inputSchema: z.object({ region: z.string().default("us-east") }),
        execute: ({ region }) => ({ ok: true, region }),
      }),
    ],
    resources: [
      defineResource({
        name: "status",
        uri: "app://status",
        description: "Live queue depth and health counters.",
        mimeType: "application/json",
        cache: { ttlMs: 5_000 },
        read: () => ({ json: { healthy: true } }),
      }),
    ],
    prompts: [
      definePrompt({
        name: "triage_ticket",
        description: "Draft a triage note for a support ticket.",
        arguments: z.object({ ticketId: z.string() }),
        render: ({ ticketId }) => `Summarize root cause and next steps for ticket ${ticketId}.`,
      }),
    ],
    skills: [
      ...repoSkills,
      defineSkill({
        name: "escalation",
        description: "Escalation policy for Sev-1 incidents.",
        content: "# Escalation\n\nVerify `app://status` before paging on-call.\n",
      }),
    ],
    authorize: async ({ request, tools }) => {
      const session = await getSession(request);
      if (!session) return false;
      const isAdmin = session.scopes.includes("ops:write");
      return {
        subject: session.user.id,
        tools: tools
          .filter((tool) => isAdmin || tool.name !== "delete_item")
          .map((tool) => tool.name),
        skills: isAdmin ? ["escalation", "triage"] : ["triage"],
      };
    },
  },
});
```

Notice how `authorization.skills` mirrors `authorization.tools`: callers only see and read the skills their principal is allowed to access, and unknown skill names fail closed. For public servers (`allowUnauthenticated: true`), Farm.js also mirrors static skills at `/.well-known/agent-skills/index.json` automatically; authenticated servers keep them behind `authorize`.

<span id="try-it" className="blog-heading-anchor" />

## Try it

Start any Farm.js app to connect to its built-in read-only `/mcp` server right away, or add `@farm.js/mcp` for custom tools, resources, prompts, and skills:

```bash
# Optional: add the @farm.js/mcp plugin for custom tools & skills on /api/mcp
pnpm add @farm.js/mcp

farm dev
farm mcp connect http://localhost:3000
farm mcp search
farm mcp mount http://localhost:3000 ./mnt/app
```

- Read the `@farm.js/mcp` plugin setup, `defineSkill()`, and caching reference in [API MCP](/docs/plugins/mcp).
- See every `farm mcp` command and flag in [CLI](/docs/cli#mcp-cli-and-filesystem-projection).
- Check what the zero-config default `/mcp` server exposes in [Configuration](/docs/configuration#default-mcp-server).
