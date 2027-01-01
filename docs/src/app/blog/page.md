---
title: "The Farm.js blog"
description: "Releases, engineering notes, and ideas from the people building Farm.js."
---

# The Farm.js blog

Releases, engineering notes, and ideas.

## [Farm.js 0.2. From an API route to a native screen.](/blog/0.2)

What changed since Farm.js 0.1, from backend-only apps and Rust endpoints to React rendering, native screens, and Farm.js Infra.

## [Farm.js Mini. Lightweight SSR, the fastest we've measured.](/blog/farmjs-mini)

A 38 KB server renderer for docs, blogs, and live pages. It used less CPU than the seven frameworks I measured it against, and it serves your sitemap, Markdown, `llms.txt`, and MCP from the same files.

## [Infra, from your agent. Deploy, debug, and preview from any MCP client.](/blog/infra-from-your-agent)

Farm.js Infra has an MCP server. Connect Claude Code, Cursor, or any MCP client, approve once, and your agent can deploy, roll back, read logs, change settings, and manage previews.

## [Bring your own cloud. Push to deploy to your own server.](/blog/bring-your-own-cloud)

Farm.js Infra now deploys to servers you own. Run one command on the server, and every push builds there and goes live over HTTPS, with a preview for each branch and your own domain.

## [Mount any Farm.js app as a filesystem.](/blog/mcpfs-and-farm-mcp)

Every Farm.js site and `@farm.js/mcp` app now supports `mcpfs`-style progressive discovery: 0-RTT search and `--help`, SHA-256 verified `skill://` resources, TTL caching, and cross-platform mounts from the Farm.js CLI.

## [Farm.js on OpenShip. Your app, your servers.](/blog/openship)

Farm.js is now an official OpenShip integration. OpenShip recognizes a Farm.js app from its config, builds it, and runs it on OpenShip Cloud or a Linux server you own.

## [Why build on Farm.js. One app for people and their agents.](/blog/why-farmjs)

The case for building on Farm.js, one claim at a time: agents that ship with your app, Markdown on every page, fast dev and builds, less JavaScript, your choice of renderer and language, native screens, and any host.

## [Three ways to compile React. One table to compare them.](/blog/react-compilers-compared)

React Compiler, Million.js, and Farm.js's compiler on one keyed table, with the same React, the same browser, and a correctness check before any timing.

## [Ship your agent with your website. Same functions. Same auth. One deploy.](/blog/ship-your-agent-with-your-website)

Put the agent in the app it works for. It calls the server functions your pages call, passes the same auth check, and ships in the same build.

## [Your server functions are already MCP tools.](/blog/server-functions-as-mcp-tools)

Give a server function a tool name and list it once. An agent then calls the same schema, middleware, and handler as your form, and Farm.js keeps the defaults safe.

## [Rust and Go API routes are in public beta](/blog/rust-and-go-routes)

Farm.js now serves route.rs and route.go next to route.ts through the experimental Polyroute plugin. How to try it, how it works, what the numbers say, and what the beta does not do yet.

## [Build durable agents with Farm.js. Wait for a person, resume after a deploy.](/blog/durable-agents)

Keep your agent framework and your web app. agent-unit saves each finished step, and Farm.js Infra can store the run, wake it on time, and collect the approval.

## [Build your own renderer, build your own full-stack framework](/blog/bring-your-own-renderer)

A step-by-step guide to plugging any UI library into Farm.js: a descriptor, three small modules, hooks over Farm.js's stores, islands, and two ways to use ui-sdk components. Every snippet comes from a working app you can clone, farming-labs/leaf.

## [I asked 105 developer sites for Markdown. A third answered with HTML.](/blog/agent-markdown-scan)

What 105 developer-tool sites send an AI agent that asks for Markdown. A third answer with only HTML, the median docs page is 35 times bigger as HTML, and the frameworks and build tools developers use are furthest behind.

## [How Farm.js draws a page natively, and when it bails out](/blog/native-internals)

How a `page.tsx` becomes Android views and UIKit with no JavaScript on the phone, the three layers of bailout that fall back to the web page, and why a JSON tree from the server is not the bridge React Native removed.

## [Making your site agent-native](/blog/agent-native)

Agents meet your site in four layers: content they can read, an index that points at it, rules about who may use it, and tools they can call. Most "AI-ready" work stops at the first. What the other three take, with the requests and responses to prove each one.

## [Your web app, native](/blog/web-to-native)

Farm.js's analyzer reads each page and picks a tier — a native screen with no JavaScript, a React Native screen, or a web screen. How it maps your components and decides.

## [Farm.js v0.1.0: Stable, Integrated, and Agent-Native](/blog/0.1.0)

Farm.js 0.1 is the first release with a compatibility promise. A tour of what shipped: DevTools, the plugin and integration ecosystems, five renderers, a CLI that explains your app, and apps built for agents.
