---
title: "Bring your own cloud. Push to deploy to your own server."
description: "Farm.js Infra now deploys to servers you own. Run one command on the server, and every push builds there and goes live over HTTPS, with a preview for each branch and your own domain."
---

export const dynamic = "force-static";

# Bring your own cloud. Push to deploy to your own server.

KinfeMichael Tariku · Dec 2026

<BlogVideo src="/videos/farmjs-byoc.mp4" poster="/videos/farmjs-byoc-poster.jpg" title="Bring your own cloud" autoPlay caption="SSH in, run one command, push, add your domain. Sound on." />

You have a server. A VPS you pay a few dollars a month for, a dedicated box, a machine in the office.

Putting an app on it is the part nobody enjoys. Install Node. Pick a process manager. Write a Caddy config. Get certificates. Set up a database. Write a deploy script, then find out on a Friday that it can't roll back.

**Farm.js Infra now deploys to servers you own.** You run one command on the server, once. After that, every push to GitHub builds on that server and goes live over HTTPS: production from your main branch, a deployment for every other branch, and your own domain when you add one.

<span id="the-short-version" className="blog-heading-anchor" />

## The short version

- **One command sets up the server:** the runner, HTTPS, a Postgres database for each project, swap on a small machine, and a service that comes back after a reboot. No Docker.
- **Push to deploy.** The production branch goes to production. Every other branch gets a deployment at its own URL, and its pull request gets a comment with the link.
- **Roll back without a rebuild.** Every deployment stays on disk as it was built, so promote and roll back only move a name.
- **Your own domain.** Add it in Infra, set the DNS record it shows you, and the certificate arrives with the first request.
- **Infra never connects to your server.** The server asks Infra for work, so you never hand Infra an SSH key.
- **Not only Farm.js.** It also builds Next.js, Nuxt, static sites, and any Node app with a `start` script.

<span id="four-steps-like-the-video" className="blog-heading-anchor" />

## Four steps, like the video

**1. SSH in and run one command.** In [Farm.js Infra](https://app.farmjs.dev), open **Deployments**, click **Add a server**, and give it a name. Infra makes a command with a one-time token. Run it on the server as root:

```bash
curl -fsSL https://app.farmjs.dev/install/server | sh -s -- --token srv_join_...
```

The token works once, within an hour. Add `--plan` to print every step without taking any. When it finishes, the server has a name like `web-1-k3x9qa.srv.farmjs.dev` and one wildcard certificate for everything under it.

**2. Add a project.** Click **Add a project** on the server and pick a GitHub repository. With **Deploy main to production now** ticked, the server clones it, installs with the package manager the repository pins, builds, and serves it at `https://<project>.<server name>`.

**3. Push.** A push to the production branch deploys production. A push to any other branch builds a deployment of its own. The Deployments page shows each one move from Queued to Building to Ready without a reload.

**4. Add your domain.** In the project's settings, under **Domains**, add `example.com`. Infra shows the record to set: an A record to the server's address for a root domain, or a CNAME to the project's hostname for a subdomain like `www.example.com`. Once the record is right it says **Valid configuration**, and the server gets the certificate on the first request.

<span id="farm-js-apps-need-no-changes" className="blog-heading-anchor" />

## Farm.js apps need no changes

The server builds a Farm.js app as a Node server, whatever `deploy.target` says. An app that deploys to Vercel today deploys here with the same `farm.config.ts`: a plain `farm build` script runs as `farm build --preset node-server`.

If the app declares [one-shot migrations](https://farmjs.dev/docs/configuration#one-shot-migrations) in `migrations.commands`, `farm migrate` runs after the build. It runs against the project's own Postgres database on the server, unless you set `DATABASE_URL` yourself.

<span id="measured-on-a-small-server" className="blog-heading-anchor" />

## Measured on a small server

I ran our Better Auth starter, a Farm.js app with a Postgres database, on a Hetzner server with 1 vCPU, 1 GB of memory, and the 2 GB of swap the installer added:

| Step                                                       | Time  |
| ---------------------------------------------------------- | ----- |
| First build (install 6.5 s, build 11.5 s, then migrations) | 22 s  |
| Redeploy of the same commit                                | 0.8 s |
| Promote a deployment to production                         | 2.3 s |

The redeploy is fast because nothing the build reads had changed. The server reuses the last build with the same git trees, settings, and Node version instead of building again.

<span id="what-it-doesnt-do" className="blog-heading-anchor" />

## What it doesn't do

- **Spread an app across machines.** A project runs on one server. There is no edge cache and no second region.
- **Sandbox apps from each other.** Each deployment is its own process with its own port and environment, and that's all. Run your own code on it, not other people's.
- **Back up your database.** Postgres runs on the server, so backups are yours to schedule.
- **Set up everything without root.** Without it, the installer still installs the runner and its service. HTTPS and the database are then yours to run.

<span id="try-it" className="blog-heading-anchor" />

## Try it

Sign up at [app.farmjs.dev](https://app.farmjs.dev), open **Deployments**, and add a server. Any server you can SSH into works: a cloud VM, a dedicated server, or a machine in your office.

The [Server Deployments guide](https://farmjs.dev/docs/infra-deployments) has the details: what the installer changes, build settings, environment variables, databases, private repositories, domains, and how to upgrade or remove a server.
