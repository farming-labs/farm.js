---
title: "Bring your own cloud. Push to deploy to your own server."
description: "Farm.js Infra now deploys to servers you own. Run one command on the server, and every push builds there and goes live over HTTPS, with a preview for each branch and your own domain."
---

export const dynamic = "force-static";

# Bring your own cloud. Push to deploy to your own server.

KinfeMichael Tariku · Dec 2026

<BlogVideo src="/videos/farmjs-byoc.mp4" poster="/videos/farmjs-byoc-poster.jpg" title="Bring your own cloud" autoPlay caption="SSH in, run one command, push, add your domain. Sound on." />

You have a server: a VPS, a dedicated box, a machine in the office. Putting an app on it usually means a process manager, a proxy, certificates, a database, and a deploy script.

**Farm.js Infra now deploys to servers you own.** Run one command on the server, once. Every push after that builds there and goes live over HTTPS.

<span id="the-short-version" className="blog-heading-anchor" />

## The short version

- One command sets up the server: the runner, HTTPS, and a Postgres database for each project. No Docker.
- Your main branch deploys to production. Every other branch gets its own URL and a link on its pull request.
- Rollbacks don't rebuild. Every deployment stays on disk as it was built.
- Infra never connects to your server. The server asks Infra for work, so Infra never needs an SSH key.
- It builds Farm.js, Next.js, Nuxt, static sites, and any Node app with a `start` script.

<span id="deploy-it" className="blog-heading-anchor" />

## Deploy it

**1. Install.** In [Farm.js Infra](https://app.farmjs.dev), open **Deployments** and click **Add a server**. Run the command it gives you on the server as root:

```bash
curl -fsSL https://app.farmjs.dev/install/server | sh -s -- --token srv_join_...
```

**2. Add a project.** Pick a GitHub repository. The server builds it and serves it at an address like `https://docs.web-1-k3x9qa.srv.farmjs.dev`.

**3. Push.** Pushes to your main branch deploy production. Pushes to any other branch get a deployment of their own.

**4. Add your domain.** Add it under **Domains** in the project's settings and set the DNS record Infra shows. The certificate arrives with the first request.

<span id="farm-js-apps" className="blog-heading-anchor" />

## Farm.js apps

| Step       | On your server                                       |
| ---------- | ---------------------------------------------------- |
| Build      | `farm build --preset node-server`                    |
| Migrations | `farm migrate`, when `migrations.commands` is set    |
| Database   | The project's own Postgres, passed as `DATABASE_URL` |

The server builds a Node server whatever `deploy.target` says, so an app that deploys to Vercel today deploys here with the same `farm.config.ts`.

<span id="try-it" className="blog-heading-anchor" />

## Try it

Sign up at [app.farmjs.dev](https://app.farmjs.dev), open **Deployments**, and add a server. Any server you can SSH into works.

The [Server Deployments guide](https://farmjs.dev/docs/infra-deployments) covers the rest: what the installer changes, build settings, environment variables, private repositories, domains, limits, and upgrades.
