---
title: "Farm.js Infra analytics"
description: "Send request and MCP tool analytics to your Farm.js Infra project by setting one API key."
section: "Runtime"
---

# Farm.js Infra analytics

Farm.js reports request and MCP tool activity to your [Farm.js Infra](https://app.farmjs.dev) project
when the server's environment has a Farm.js Infra API key. There's no package to install and nothing
to add to `farm.config.ts`.

```bash title=".env"
FARMJS_API_KEY=farmjs_…
```

Create the key on the [API keys page](https://app.farmjs.dev/dashboard/settings) with the **Site
analytics** preset: it can only send analytics, for the one project you choose, and optionally for
one environment. Farm.js Infra knows the key's project, so nothing else is needed.

Set the variable wherever the server runs: `.env` for `farm dev`, and your host's environment
variables for production. Farm.js reads it when the server starts, so the build doesn't need it. An
app without `FARMJS_API_KEY` sends nothing.

The key `farm login` saves is for [previews](/docs/preview) only and can't send analytics.

## Explore production traffic

Open the [dashboard](https://app.farmjs.dev/dashboard), choose **Projects**, open your project
and select **Agent traffic**. Set the environment to **Production** and choose a time range.

Choose **Crawler pages** to see which AI crawlers requested each path. For example,
`/docs/routing` and `/docs/install` appear separately even if both use `/docs/[slug]`.

- Select `/docs/routing` to see every AI crawler that requested that page.
- Select **GPTBot** to see the paths it requested. Choose **Errors** to find 4xx and 5xx responses.
- Select a request count to see the requests from that crawler to that path. Open a request
  to inspect its HTTP status and route. A 404 means the page wasn't found. A 503 means the
  service was unavailable.

The busiest paths come first. **Last seen** shows when Farm.js Infra last received a matching
request. **Path unavailable** means the sender omitted the path. **Unnamed crawler** means it
reported a crawler without a name. Shared links include the selected path. Check it before sharing.

**Clear filters** keeps the current view. Choose **All traffic** to include other clients.

- **AI requests** includes AI crawlers, agents and coding clients. **AI search crawler** covers
  clients that index pages for answers. An on-demand fetch such as `ChatGPT-User` is an **AI agent**.
- The breakdown shows the five busiest named clients and routes. Search for a client name,
  path or route to find less frequent requests.
- **Routes** groups requests by the route template. Selecting `/products/[id]` includes all
  matching products. **Errors** includes both 4xx and 5xx responses.
- Counts cover all requests that match the filters and time range, across every page.
  Copy the URL to share the filters with another project member. Select a row again to remove it,
  or choose **Clear filters** to keep the environment and time range.

The labels describe what the client reports. They cannot establish who sent the request or
whether a model trained on a page. This dashboard works independently of [local DevTools](/docs/plugins/devtools#inspect-local-traffic)
and `observability.tracing.classifyTraffic`.

## Keys for several projects

A key whose scope is a whole organization or several projects also needs the project to report
to. Copy its ID from the project's page in Farm.js Infra:

```bash title=".env"
FARMJS_API_KEY=farmjs_…
FARMJS_PROJECT_ID=proj_…
```

The project must be in the key's scope. With a key for one project, `FARMJS_PROJECT_ID` is
optional; if you set it, it must be that project.

## Environments

Every event is tagged `production`, `staging` or `development`: `FARMJS_ENVIRONMENT` if set, then
Vercel's environment (preview is staging), then `NODE_ENV`. A key restricted to one environment
only sends for that environment. In any other, such as `farm dev` with a production-only key,
Farm.js stops sending quietly instead of warning on every start.

## Write-only keys

Projects that created a write-only key (`fti_…`) before API keys had permissions can keep using it
in `FARMJS_API_KEY` until it expires. It names its own project and environment. New projects use a
Site analytics key instead.

## Environment variables

| Variable               | Purpose                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `FARMJS_API_KEY`       | A Farm.js Infra API key with the `analytics:write` permission (`farmjs_…`), or an older write-only key (`fti_…`). |
| `FARMJS_PROJECT_ID`    | The project to report to. Only for a key that reaches more than one project.                                      |
| `FARMJS_ENVIRONMENT`   | `production`, `staging` or `development`. Defaults to Vercel's environment (preview is staging), then `NODE_ENV`. |
| `FARMJS_API_URL`       | Farm.js Infra's address, if it isn't `https://app.farmjs.dev`. Must be HTTPS, except for localhost.               |
| `FARMJS_TOOL_PAYLOADS` | `off` stops sending MCP tool call arguments and results. Defaults to `on`.                                        |

A value Farm.js can't use, such as a malformed key or project ID, leaves analytics off and prints one
warning when the server starts. It never stops the app. If Farm.js Infra refuses the key, Farm.js stops
sending until the server restarts and prints one warning that says what to change:

| Farm.js Infra answers                                | Warning                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------ |
| The key reaches several projects and none was named  | Set `FARMJS_PROJECT_ID`, or use a key scoped to one project.       |
| The key can't send analytics, such as `farm login`'s | Create a Site analytics key and set it as `FARMJS_API_KEY`.        |
| The key was revoked or has expired (401)             | Create a new Site analytics key.                                   |
| The key only sends another environment               | None: Farm.js stops quietly.                                       |
| Anything else that refuses the request               | The status, and to check `FARMJS_API_KEY` and `FARMJS_PROJECT_ID`. |

Farm.js never prints the key.

## Turn it off

```ts title="farm.config.ts"
import { defineConfig } from "@farm.js/core";

export default defineConfig({
  analytics: false,
});
```

With `analytics: false`, the production server doesn't include the analytics code at all.
Removing `FARMJS_API_KEY` also turns it off.

## What is sent

- For each request: a random ID, the matched route **template** (such as `/users/[id]`), or a
  docs page's own path, the **path** that was requested (such as `/users/42`), the method, the
  response status and the time until Farm.js returned the response.
- For each registered MCP tool call, including calls to the [docs engine](/docs/docs-engine)'s
  MCP endpoint: the tool name, whether it succeeded, its duration, and its arguments and result,
  linked to its request. See [Tool call payloads](#tool-call-payloads).
- For each [WebMCP](/docs/plugins/webmcp) tool call a page reports: the same fields, under the
  route template and path of the page it ran on instead of a request. See
  [WebMCP tool calls](#webmcp-tool-calls).
- The kind of client that sent each request, and its name when Farm.js knows it. See
  [Which client sent a request](#which-client-sent-a-request).

Farm.js never sends query strings, fragments, origins, headers, cookies, IP addresses, full
user-agents, HTTP request or response bodies, or error messages.

### Tool call payloads

Farm.js Infra shows a tool call's arguments and result in its event details. Before sending them,
Farm.js applies two rules:

- **Secret-looking keys are redacted.** Farm.js replaces the value of every key that looks secret
  with `[redacted]`, at any depth: any key containing `password`, `passwd`, `passphrase`,
  `secret`, `token`, `apikey`, `api_key` or `api-key`, `authorization` or `authorisation`,
  `cookie`, `credential`, `privatekey`, `private_key` or `private-key`, or `session`. The match
  ignores case, so `apiKey`, `API_KEY` and `Authorization` are redacted too.
- **Large or deep payloads are left out.** An argument or result larger than 8 KB as JSON, or
  nested more than 32 levels deep, is left out, and the event says so.

Redaction only looks at key names. A secret inside a string, such as a tool result that prints a
connection string, is sent as it is. Everyone in the Farm.js Infra organization can read the
payloads, and they're kept for a year like the rest of the event.

Only the Farm.js Infra sender reads the payloads. Farm.js's logs, traces and `onEvent` handlers never
receive them. To stop sending them and keep the rest of the analytics:

```bash title=".env"
FARMJS_TOOL_PAYLOADS=off
```

### WebMCP tool calls

A [WebMCP](/docs/plugins/webmcp) tool runs in the visitor's browser, which the server never sees.
With `webmcp()` in `plugins`, the page posts each call to its own server at
`/_farm/webmcp/tool-calls` (below the base path) after the call settles. The server sends it on as
a tool call marked `source: "webmcp"`, with:

- the tool name, `success` or `error` (an input that fails `validate` is an error), and the time
  the call took in the browser;
- the route template and path of the page the tool ran on, matched the way a request for that page
  is, or `/[unmatched]` when no route matches;
- the browser that sent the report, such as Chrome, as in
  [Which client sent a request](#which-client-sent-a-request);
- the call's arguments and its result, under the same [payload rules](#tool-call-payloads),
  including `FARMJS_TOOL_PAYLOADS=off`. The browser doesn't send a payload larger than 8 KB.

A report isn't linked to a request and isn't counted as one. Reporting never delays or changes the
tool's result, and the page stops reporting once the server answers that it takes no reports, as
it does without `FARMJS_API_KEY`.

The endpoint takes only same-origin JSON, at most 32 KB, with exactly these fields. It's public
like any page beacon: anyone who can load the site can send a report, so read WebMCP numbers as
page analytics, not proof that an agent made each call. To stop reporting WebMCP calls and keep
the rest of the analytics:

```ts title="farm.config.ts"
webmcp({ analytics: false });
```

### Which client sent a request

Farm.js reads the request's headers in the app and sends only the result: a kind, a vendor and a
name from Farm.js's own list. The user-agent itself never leaves the app.

| Kind      | How Farm.js tells                                                                                                           | Examples                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `agent`   | A user-agent token an AI vendor documents for fetches a person asked for, or ChatGPT agent's Web Bot Auth `Signature-Agent` | ChatGPT-User, Claude-User, Perplexity-User, ChatGPT agent |
| `crawler` | A documented AI crawler token                                                                                               | GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, CCBot    |
| `harness` | A coding agent's token, the [MCP client](#mcp-clients) Farm.js named, or MCP's Streamable HTTP headers                      | Claude Code, Codex, Cursor, VS Code, any MCP client       |
| `search`  | A search engine crawler token                                                                                               | Googlebot, Bingbot, Applebot, DuckDuckBot                 |
| `preview` | A link preview token                                                                                                        | Slackbot, facebookexternalhit, Twitterbot, Discordbot     |
| `monitor` | An uptime check or scheduler token                                                                                          | UptimeRobot, Vercel Cron, Farm.js clock                   |
| `bot`     | Any other client that calls itself a bot or carries a contact URL, or a headless browser                                    | AhrefsBot, Headless Chrome                                |
| `script`  | An HTTP library or command-line tool                                                                                        | curl, Node.js `fetch`, Bun, python-requests               |
| `browser` | A browser user-agent **and** the `Sec-Fetch-Site` and `Sec-Fetch-Dest` headers every browser sends                          | Chrome, Safari, Firefox, Edge                             |
| `unknown` | None of the above, or tokens from two vendors at once                                                                       |                                                           |

Farm.js Infra counts `agent`, `crawler` and `harness` as agent traffic. A browser user-agent without
fetch metadata is `unknown`, not `browser`: scripts copy browser user-agents, but Node's `fetch`,
curl and most scrapers don't send `Sec-Fetch-Site` or `Sec-Fetch-Dest`.

Every kind is the client's own claim, not a verified identity: any client can send any header.
Use it to understand traffic, never to grant access. `classifyFarmClient(request)` from
`@farm.js/core` returns the same result anywhere you have the request, such as middleware.

### MCP clients

An MCP client names itself in `clientInfo.name`. While analytics is on, Farm.js reads that name from
the request body in the app (up to 64 KiB) and reports each request and tool call as Cursor,
Claude, VS Code, Windsurf, Zed, ChatGPT, Codex, Gemini CLI, the MCP Inspector or another listed
client. Where the name is depends on the protocol version the client speaks:

- **MCP 2026-07-28 and later** has no `initialize` and no sessions. Each request names its client
  in `_meta["io.modelcontextprotocol/clientInfo"]`, and Farm.js reads it from each request.
- **Earlier versions** name the client once, in `initialize`, and Farm.js's MCP servers answer each
  request on its own, so a tool call that comes later can't say who made it. For a client on its
  list, Farm.js answers `initialize` with an `Mcp-Session-Id` that names it, such as
  `farm.cursor.9f2c…`. MCP clients send that header with every later request.

Claude Code and Codex are also named by their user-agents. Clients that reach a remote server
through [`mcp-remote`](https://www.npmjs.com/package/mcp-remote), such as Claude Desktop, are
named by the client it carries (`claude-ai (via mcp-remote 0.17.2)` is Claude), or as `mcp-remote`
for a client Farm.js doesn't list.

- A client Farm.js doesn't list is reported as `MCP client`, and gets no session ID.
- A server that issues its own session IDs keeps them. Its `initialize` names the client, but the
  calls after it are reported as `MCP client`.
- A body larger than 64 KiB isn't read, so a larger tool call on 2026-07-28 is reported as
  `MCP client` unless its user-agent names the client.
- The body never leaves the app, and neither the name nor the session ID grants anything: any
  client can send either.
- Without `FARMJS_API_KEY`, or with `analytics: false`, Farm.js reads no request bodies and adds no
  header.

### What `path` contains

`path` is the path the request asked for, below the app's `basePath`: `/users/42` for a request to
`https://shop.example/users/42?ref=mail`. Farm.js Infra shows it in the request log and keeps the
template for grouping, so Top routes still count `/users/[id]` once.

Farm.js Infra keeps recorded paths with their events for 365 days from receipt. If your paths carry what
shouldn't leave the app, such as a token in a reset link (`/reset/<token>`) or an email address,
set `analytics: false`.

A path longer than 1,024 characters, or one starting with `//`, is left out and the request is
reported by its template alone. Farm.js versions before paths send no `path`.

### What `route` contains

`route` is a template, never the requested path (that's `path`). The one exception is a docs page:
its path is part of your docs, not something a visitor typed, so it's reported as itself:

| Request                                                      | `route`                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------- |
| A page, API, integration, or plugin endpoint route           | Its pattern: `/users/[id]`, `/api/stats`                |
| A Markdown mirror (`/blog/hello.md`)                         | The page's pattern plus `.md`: `/blog/[slug].md`        |
| A docs page (`/docs/routing`) or its Markdown                | The page's path: `/docs/routing`, `/docs/routing.md`    |
| Any other path below the docs (`/docs/missing`)              | The docs route: `/docs/[...slug]`                       |
| The docs API (`/api/docs?query=...`)                         | `/api/docs`, or `/api/docs/[...path]` below it          |
| An MCP server Farm.js or the docs engine serves              | Its endpoint: `/mcp`, plus `/mcp/server-card`           |
| `llms.txt`, `sitemap.xml`, `robots.txt`, `.well-known` files | The fixed path: `/llms.txt`, `/.well-known/farmjs.json` |
| The OpenAPI spec or reference, the image optimizer           | The configured path: `/openapi.json`, `/_farm/image`    |
| Anything nothing answered (a 404, or a 405 with no route)    | `/[unmatched]`                                          |

Farm.js lists your docs pages when it builds (in `farm dev`, on the first docs request and again
after a file is added or removed). A docs adapter that doesn't list its pages, or a page whose path
has characters other than letters, digits, `-`, `_`, `.` and `/`, stays on `/docs/[...slug]`.

A deeper path the docs engine serves outside its pages keeps only its leading segments, such as
`/.well-known/mcp/[...path]`. Static assets and the app's own metadata files (`robots.ts`,
`sitemap.ts`, `opengraph-image`) are not reported.

## Tool discovery: `/.well-known/farmjs.json`

Every Farm.js app serves a public manifest at `/.well-known/farmjs.json` (under its `basePath`), so
Farm.js Infra, agents and other tools can see which Farm.js version it runs and list its MCP tools,
including the ones nothing has called yet, without the app sending anything. It describes:

- `app`: Farm.js's version, the renderer, the base path and the build (the deployment ID, or
  `development`).
- `packages`: the installed versions of the app's `@farm.js/*` and `@farming-labs/*` packages.
- `mcp.servers`: for each MCP server:
  - its name, version and path;
  - `authorization`: `"required"` when it runs `authorize` or a guard covers its path, `"none"`
    for a public server;
  - its tools: name, title, description, whether it's an API endpoint, `defineTool` or a server
    function, the read-only, destructive, idempotent and open-world hints, and the input and
    output JSON Schemas;
  - its resources: name, URI or template, MIME type;
  - its prompts: name, description, argument schema.
- `webmcp`: whether `@farm.js/webmcp` is on, and the browser tools the app's source defines with
  `defineWebMCPTool` or `registerWebMCPTool`: name, title, description, hints, and the input schema
  when it's written out (`inputSchemaSource: "literal"`). A schema built at runtime, such as
  `z.toJSONSchema(...)`, is listed as `"computed"`. Farm.js reads them from your source files, at build
  time in production and on each request in `farm dev`.
- `integrations`: each integration's key, category (`auth`, `payment`, `monitoring`…) and type, such
  as `stripe`. Never its configuration.
- `agent`: the API catalog, `llms.txt` and OpenAPI spec, when they're on.
- `plugins`: the names of the app's plugins.
- `site.url`: the public origin the app is served from, or `null`. See [Site URL](#site-url).

The [docs engine](/docs/docs-engine)'s MCP endpoint is listed in `mcp.servers` too, with the tools
it lists over `tools/list` as standalone tools, without resources or prompts.

It never includes keys, file paths, integration configuration or anything a request carries. The
only value it reads from the environment is the site's own public origin.

Anyone can read it, in `farm dev` and in production, with or without `FARMJS_API_KEY`, and every
reader gets the same document. It's served with CORS for any origin, an `ETag`, and
`Cache-Control: public, max-age=0, must-revalidate`. It lists only what an anonymous MCP client
could already list:

- A server that requires `authorize`, or sits behind a guard written for its path, keeps its
  name, version, path and `authorization: "required"`, with empty `tools`, `resources` and
  `prompts`.
- Endpoint tools never include the endpoint's method and route, which MCP clients never see.

Farm.js Infra reads it from the **Site URL** you set on the project's Settings, as any other client
does, so it lists a protected server's identity but not its tools. `analytics: false` doesn't
change the manifest.

[`agent.manifest`](/docs/configuration#app-manifest) hides what you'd rather not publish: a section
set to `false` is served as `null`, `packages: "names"` drops the versions, `app` can leave out the
version, renderer or build, `mcp` can drop schemas or hide a server or a single tool, and `webmcp`
can hide browser tools. Hidden tools are hidden from Farm.js Infra too.

Turn the manifest off with `agent: { manifest: false }`. Farm.js Infra then can't list the app's tools
either.

### Site URL

`site.url` tells Farm.js Infra and other readers where the app lives, read when each request is
served:

| Source                          | Set by                        | Example                       |
| ------------------------------- | ----------------------------- | ----------------------------- |
| `FARM_SITE_URL`                 | You                           | `https://acme.com`            |
| `VERCEL_PROJECT_PRODUCTION_URL` | Vercel, on every deployment   | `acme.com` (`https://` added) |
| `RENDER_EXTERNAL_URL`           | Render                        | `https://acme.onrender.com`   |
| `RAILWAY_PUBLIC_DOMAIN`         | Railway, with a public domain | `acme.up.railway.app`         |

Farm.js names the first usable one, in this order. Only a public `https` origin is usable: no path,
query, credentials, IP address, `localhost` or single-label host. `FARM_SITE_URL` decides alone when
it's set: an invalid one serves `url: null` rather than a host's guess. Put the app's base path in
`basePath`, not in the URL; readers join the two.

On Vercel the production address is served by preview deployments too, so a preview names the
production site. Netlify sets its `URL` for the build only, so a Netlify app sets `FARM_SITE_URL`.
On Cloudflare, set it as a Worker variable.

An empty **Site URL** on a Farm.js Infra project is filled from `site.url` once Farm.js Infra has
confirmed that the address serves a Farm.js manifest too. A Site URL you set is never replaced.
`agent: { manifest: { site: false } }` serves `site: null`.

Farm.js 0.1.34 served the manifest at `/.well-known/farmjs`. That path still answers the same way, so
tools that read it there keep working; new readers should use `/.well-known/farmjs.json`.

Earlier releases gave Farm.js Infra's signed request (the `farmjs-infra-signature` header) a fuller
view with protected servers' tools and endpoint routes. Apps now ignore that header.

## Delivery

Analytics never delays or changes a response. Events are queued in memory and sent in the
background through the runtime's `waitUntil`:

- **Batches.** Events are sent in batches of up to 50 events and 128 KiB, with a two-second
  timeout per request and bounded retries. An event too large to send on its own is dropped.
- **Queue limit.** At most 500 events are held.
- **Dropped events.** An event is dropped after five minutes or five failed attempts.
- **Shutdown.** When the server shuts down, Farm.js tries once more to send what's queued.

It's best-effort: a crash or a platform's runtime limit can drop events.

## What it can't see

Only requests that reach Farm.js's server runtime are counted. Pages served as static files, by a CDN
cache or blocked by a firewall before reaching the app, aren't. Turning analytics on doesn't make a
static page dynamic. Unhandled exceptions with no final response aren't given an invented status.

It runs on Node-compatible server runtimes. Edge runtimes are not supported yet, and pages there
don't report WebMCP tool calls.

This is separate from Farm.js's own [product telemetry](/docs/telemetry), which is controlled by the
`telemetry` option, and from [OpenTelemetry](/docs/observability).
