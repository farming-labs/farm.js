---
title: "Preview from your agent. A public URL for your local app, with no deploy."
description: "Ask your coding agent for a preview URL. Instant Preview now works over MCP, so the app running on your machine gets a public HTTPS link in seconds, and nothing is built or deployed."
---

export const dynamic = "force-static";

# Preview from your agent. A public URL for your local app, with no deploy.

KinfeMichael Tariku · Dec 2026

<BlogVideo src="/videos/farmjs-preview-mcp.mp4" poster="/videos/farmjs-preview-mcp-poster.jpg" title="Preview from your agent" autoPlay caption="Ask for a preview, approve once, share the URL. Sound on." />

Your agent just changed the pricing page. You want to open it on your phone, send it to a teammate, or point a webhook at it, and deploying a branch for that takes minutes.

**Now you can ask your agent for a preview URL.** Instant Preview gives the app running on your machine a public HTTPS link, and `farm preview --mcp` lets any MCP client open one.

<span id="the-short-version" className="blog-heading-anchor" />

## The short version

- One command adds it to your agent. It runs on your machine, next to `farm dev`.
- Ask for a preview and get a URL like `https://my-app.preview.farmjs.dev` in seconds.
- Nothing is built or deployed. Requests go through a tunnel to your dev server, so the next edit shows up on the next reload.
- The first time, you approve a code in the browser. After that, previews don't ask.
- A preview closes when you ask, when it expires, or when the agent's session ends.

<span id="add-it-to-your-agent" className="blog-heading-anchor" />

## Add it to your agent

In the app's directory:

```bash
claude mcp add farm -- npx farm preview --mcp
```

For Cursor, Codex, and other clients, add the same command as a stdio server:

```json
{
  "mcpServers": {
    "farm": { "command": "npx", "args": ["farm", "preview", "--mcp"] }
  }
}
```

<span id="ask-for-a-preview" className="blog-heading-anchor" />

## Ask for a preview

Start the dev server, or ask the agent to, then ask it for a preview URL. The agent calls `start_preview`. The first time, the Farm.js Infrastructure sign-in page opens in your browser with a code: check that it matches and approve. Then the agent has the URL:

```txt
Preview ready: https://my-app.preview.farmjs.dev
It forwards to http://localhost:3000. Nothing was built or deployed.
Expires 2026-12-20T22:00:00.000Z.
```

| Tool            | What it does                                                                      |
| --------------- | --------------------------------------------------------------------------------- |
| `start_preview` | Opens a preview for the running app. Takes a port, a name, and how long it lasts. |
| `list_previews` | The previews this session has open.                                               |
| `stop_preview`  | Closes a preview, or all of them.                                                 |

Asking again for the same app returns the URL that's already open, so the agent doesn't pile up tunnels.

<span id="try-it" className="blog-heading-anchor" />

## Try it

Update `@farm.js/cli`, run `farm dev`, and add the server to your agent. Previews sign in with a free [Farm.js Infrastructure](https://app.farmjs.dev) account.

The [Instant Preview guide](https://farmjs.dev/docs/preview#from-a-coding-agent) covers the rest: readable names, expiry, keys for CI, and what a preview serves from your machine.
