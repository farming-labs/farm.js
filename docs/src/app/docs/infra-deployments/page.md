---
title: "Server Deployments"
description: "Deploy from GitHub to a server you own with Farm.js Infra: one install command, push to deploy, a deployment for every branch, rollbacks, HTTPS, Postgres, and your own domain."
section: "Runtime"
---

# Server Deployments

Farm.js Infra builds and serves your apps on a server you own. Run one command on the server, add a project in [Farm.js Infra](https://app.farmjs.dev), and every push to GitHub builds on that server and goes live over HTTPS.

- **The server does the work.** It clones, installs, builds, and runs each deployment. There is no Docker and no image to build.
- **Infra holds the settings.** Projects, branches, build commands, environment variables, and domains live in Infra, along with every deployment and its build log.
- **Infra never connects to the server.** The server asks Infra for work every 5 seconds and reports each deployment back, so you never give Infra an SSH key.

It deploys Farm.js apps with no config changes, and it also runs Next.js, Nuxt, static sites, and any Node app with a `start` script.

## Quick start

1. Sign in to [app.farmjs.dev](https://app.farmjs.dev), open **Deployments**, and click **Add a server**. Give the server a name and click **Make the command**.
2. SSH into the server and run the command as root:

   ```bash
   curl -fsSL https://app.farmjs.dev/install/server | sh -s -- --token srv_join_...
   ```

3. Back in Infra, click **Add a project** on the new server and pick a GitHub repository. Leave **Deploy main to production now** ticked.
4. Push to the repository. A push to the production branch deploys production, and a push to any other branch makes a deployment of its own.

The project is live at `https://<project>.<server name>`, for example `https://docs.web-1-k3x9qa.srv.farmjs.dev`. To serve it at your own domain, see [Domains](#domains).

## Requirements

| Need    | Details                                                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Machine | Linux or macOS on x64 or arm64: a cloud VM, a dedicated server, or a machine in your office.                                                    |
| Tools   | `curl`, `tar`, `git`, and `bash`. The installer stops and names any that are missing.                                                           |
| Node.js | Nothing to install. The installer uses the machine's Node 22.13+ with corepack, or downloads Node 24 for the runner alone.                      |
| Root    | For the full setup: HTTPS, Postgres, swap, and the firewall need root on Linux. Without root, the installer sets up the runner and its service. |
| Network | Outbound HTTPS to `app.farmjs.dev` and GitHub. For HTTPS on the server, ports 80 and 443 open to the internet.                                  |

A cloud provider's own firewall (an AWS security group, a Hetzner firewall) is separate from the server's. Open 80 and 443 there too, or the server can't get certificates.

## What the installer sets up

The command from **Add a server** installs the runner, joins it to your Infra organization with the one-time token, and keeps it running as a service. As root on Linux it also sets up everything a site needs. Add `--plan` to print each step for this machine without changing anything:

```bash
curl -fsSL https://app.farmjs.dev/install/server | sh -s -- --token srv_join_... --plan
```

| Part     | What it does                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node     | Downloads Node 24 from nodejs.org, checked against its SHA-256, when the machine has no Node 22.13+ with corepack.                                            |
| Runner   | Installs the runner and `farm-deploy` in `~/.farm/deploy`.                                                                                                    |
| Join     | Trades the token for the server's own API key, named `Server <name>`, with the `deployments` and `previews` permissions. It's saved in `~/.farm/deploy/data`. |
| Swap     | Adds a 2 GB `/swapfile` when the machine has under 2 GB of memory and no swap, so a build doesn't run out of memory. `--no-swap` skips it.                    |
| Postgres | Installs PostgreSQL from the distribution's packages, so each project can get [its own database](#databases). `--no-database` skips it.                       |
| HTTPS    | Installs Caddy 2.11.9, checked against its SHA-512, and gets the server its [name and certificate](#server-names-and-https). `--no-https` skips it.           |
| Firewall | Opens ports 80 and 443 when ufw or firewalld is on. `--no-https` skips it too.                                                                                |
| Service  | Runs the runner at boot and after a crash: a systemd unit on Linux, or a launchd agent on macOS. `--no-service` skips it.                                     |

The join token works once and expires an hour after Infra makes it. If it has expired, make a new command with **Add a server**.

Outside `~/.farm/deploy`, the installer changes only the service file and, as root on Linux, the swap file, PostgreSQL, and the firewall's ports 80 and 443.

### Installer options

| Option              | Effect                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--token <token>`   | Join with this one-time token from **Add a server**.                                                                                                 |
| `--plan`            | Print what would happen and change nothing.                                                                                                          |
| `--force`           | Join again with a new token, replacing this machine's key.                                                                                           |
| `--domain <domain>` | Serve deployments at `<project>.<domain>` instead of at the server's name from Infra. See [Use your own server domain](#use-your-own-server-domain). |
| `--infra-domain`    | Switch a server set up with `--domain` back to its name from Infra.                                                                                  |
| `--no-service`      | Install and join without a service, for a container or a machine without systemd or launchd.                                                         |
| `--no-https`        | As root on Linux, leave out Caddy and HTTPS.                                                                                                         |
| `--no-database`     | As root on Linux, leave out PostgreSQL.                                                                                                              |
| `--no-swap`         | As root on Linux, add no swap.                                                                                                                       |
| `--https`           | Without root, serve `https://` URLs behind a TLS proxy you run yourself.                                                                             |
| `--dir <path>`      | Install somewhere other than `~/.farm/deploy` (an absolute path).                                                                                    |
| `--uninstall`       | Remove the service, the runner, its Caddy, and its Node. See [Remove a server](#remove-a-server).                                                    |

`FARM_NODE_MIRROR` replaces `https://nodejs.org/dist` for machines that reach Node through a mirror. Pass `--help` for the full list:

```bash
curl -fsSL https://app.farmjs.dev/install/server | sh -s -- --help
```

## Server names and HTTPS

A server gets a name from Infra under `srv.farmjs.dev`: its own name plus a code for your team, such as `web-1-k3x9qa.srv.farmjs.dev`. The code is derived from your organization's ID, never its name, because certificates are logged publicly.

- **DNS.** Infra points `*.<name>` at the public IPv4 address the server connects from. The server checks its name every hour, so a server whose address changes moves its name with it.
- **One certificate.** The server gets one wildcard certificate for `*.<name>` from Let's Encrypt, with a DNS challenge that Infra answers for that name only. The certificate's key is made on the server and never leaves it. It renews when a third of its life is left.
- **Every URL is HTTPS from its first request.** Projects and deployments under the name share the certificate, so nothing waits for one, and deployment hostnames don't appear in certificate logs.

Production for each project answers at `https://<project>.<name>`.

### Use your own server domain

Pass `--domain` to serve every project under a domain of your own instead of the name from Infra:

```bash
curl -fsSL https://app.farmjs.dev/install/server | sh -s -- --token srv_join_... --domain apps.example.com
```

Point `*.apps.example.com` at the server with an A record. Each project then answers at `https://<project>.apps.example.com`, and Caddy gets a certificate for each host on its first visit. Let's Encrypt issues at most 50 certificates per registered domain per week, and every deployment URL is a new host.

To serve a single project at a domain such as `example.com`, keep the server's name from Infra and add the domain to the project instead. See [Domains](#domains).

## Projects

Click **Add a project** on a server in the **Servers** tab and pick a repository. One that isn't in Infra yet is imported from GitHub in the same dialog. The server clones it at the project's production branch and root directory, and with **Deploy main to production now** ticked it deploys that branch to production on its next sync.

The project's settings (**Deployments**, **Settings**, then the project) have these sections:

| Section               | What it holds                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| Git                   | The repository, production branch, root directory, the server it's on, and whether pushes deploy. |
| Domains               | [Your own domains](#domains) for production.                                                      |
| Build and deployment  | [Install, build, and start commands](#build-settings).                                            |
| Environment variables | [Variables](#environment-variables) for each build and the running app.                           |
| Danger zone           | Remove the project.                                                                               |

A change to the repository, branch, or root directory applies to the next build. Moving a project to another server, or removing it, stops the old server from building it. Its deployments stay on that machine and stay listed in Infra.

### Frameworks

The server reads the app's `package.json` and lockfile to decide how to build and run it:

| Framework     | Detected by                          | Runs                                                                     |
| ------------- | ------------------------------------ | ------------------------------------------------------------------------ |
| Farm.js       | `@farm.js/core` or `@farm.js/cli`    | `.farm/.output/server/index.mjs`                                         |
| Next.js       | `next`                               | `.next/standalone/server.js`, or `next start`                            |
| Nuxt, Nitro   | `nuxt`                               | `.output/server/index.mjs`                                               |
| Static sites  | `vite` or `astro`, no `start` script | The files in `dist`, `build`, or `out`, served from disk with no process |
| Anything else | A `start` script                     | `start`, with `PORT` and `HOST` set                                      |

It installs with the package manager and version the app pins (`packageManager`, or the lockfile's format) through corepack, and keeps a package store and the framework's build cache (`.farm/cache`, `.next/cache`) on the server between builds. `installCommand` and `buildCommand` in a `vercel.json` are honored.

A build that produces nothing the server can run fails the deployment with the fix in its message, instead of failing its first request.

### Farm.js apps

A Farm.js app needs no changes. The server builds it as a Node server whatever `deploy.target` says, so an app configured for Vercel deploys here with the same `farm.config.ts`:

- A `build` script that is exactly `farm build` runs as `farm build --preset node-server`.
- A `build` script that does more runs as written. It must then produce a Node server: add `--preset node-server` to its `farm build`, or set `deploy: { target: "node" }`.
- When the app declares [one-shot migrations](/docs/configuration#one-shot-migrations) in `migrations.commands`, `farm migrate` runs after the build, with the same environment as the build.

### Build settings

Under **Build and deployment**, set an install, build, or start command to replace the detected one. Leave a command blank and the server detects it. A command is one line (join steps with `&&`) of at most 1,024 characters. A changed command always makes a new build.

The server skips a build when nothing the build reads has changed: a deployment of the same git tree, with the same settings and Node version, reuses the last build. A redeploy of an unchanged commit takes about a second.

### Environment variables

Under **Environment variables**, add the variables each build and the running app get. Paste a `.env` file into a name field to add all of its lines at once.

- Infra stores them encrypted and shows them only to owners and admins.
- The server logs their names, never their values.
- Saving can redeploy the production branch, and every deploy asks Infra for the latest values first.
- Each deployment keeps the variables it was built with, so a rollback runs with the values it had.

### Databases

When the installer set up Postgres, each project gets its own role and database on the server. A build and its app get `DATABASE_URL` for it, unless the project sets its own `DATABASE_URL`. The URL stays the same from one deployment to the next.

The server doesn't back the database up, and it doesn't move it when the project moves to another server. Schedule your own backups, or set `DATABASE_URL` to a managed database.

### Private repositories

Private repositories need nothing on the server. Before each fetch, the server asks Infra for a token. Infra makes one from its GitHub App installation that can read only that repository's contents, for one hour, and gives it only to the server the project is on. The token reaches git through its environment, never a URL, a file, or a log.

## Deploy

| How                           | What happens                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| Push to the production branch | Deploys production on every server that builds a project from the repository.          |
| Push to any other branch      | Makes a deployment of its own, at its own URL. Tags and deleted branches don't deploy. |
| **Deploy** in Infra           | Deploys a branch, tag, or commit, to production or not.                                |
| **Promote to production**     | Points production at an existing deployment, with no rebuild.                          |
| **Roll back**                 | Points production back at the previous production deployment, with no rebuild.         |
| **Cancel deployment**         | Stops a queued or building deployment.                                                 |

A deployment shows up in **Deployments** as soon as Infra receives the push or the click. It moves from **Queued** (Waiting, then Starting once its server has picked it up) to **Building** to **Ready** or **Error** without a reload. Each deployment's page shows its build time, CPU time, and build logs, and a failed step shows its output under it.

A server builds one deployment of a repository at a time. A second one waits as Queued until the first finishes.

### Pull request comments

When a branch that one of your servers deploys has an open pull request, Infra's GitHub App comments on it with the deployment's state and a link:

- One comment per pull request, edited in place from Queued to Building to Ready, with the preview link, or Error.
- **Inspect** opens the deployment in Infra.
- The production branch gets no comment.
- If you delete the comment, a new one is written on the next change.

### Deployment URLs

| What                                                 | URL                                         |
| ---------------------------------------------------- | ------------------------------------------- |
| Production                                           | `https://<project>.<server name>`           |
| Any deployment, on a server with its name from Infra | `https://<project>-<id>.preview.farmjs.dev` |
| Any deployment, on a server with `--domain`          | `https://<project>-<id>.<domain>`           |
| Your own domains                                     | Production only                             |

On a server with its name from Infra, deployment URLs go through the same gateway as [Instant Preview](/docs/preview), over an outbound connection from the server. These deployments stay online there:

- Production.
- The newest deployment of each branch deployed in the last 14 days, so a pull request's link keeps working.
- The 5 newest deployments of each project.

Through the gateway, a response is buffered and can be at most 5 MiB, so a streamed response arrives whole, and WebSocket upgrades don't pass through. Production and your own domains are served by the server directly, without these limits.

### Starting on demand

The server starts a deployment's process on its first request and stops it after 15 minutes without one. The next request starts it again. Static sites are served from disk with no process.

## Domains

Serve a project's production deployment at your own domain:

1. Deploy the project to production.
2. In the project's settings, under **Domains**, add the domain, such as `example.com` or `www.example.com`.
3. Set the DNS record Infra shows you at your DNS provider, then click **Refresh**:

   | Domain                         | Record                                                         |
   | ------------------------------ | -------------------------------------------------------------- |
   | A root domain, `example.com`   | An `A` record at `@`, pointing to the server's address.        |
   | A subdomain, `www.example.com` | A `CNAME` record at `www`, pointing to the project's hostname. |

4. When the record is right, Infra shows **Valid configuration**. The server gets the domain on its next sync, and its certificate on the first request.

A new record can take a few minutes to show up. A project can have up to 20 domains. Wildcards and IP addresses are refused, and each domain belongs to one project.

Infra takes the last two labels of a domain as the registered domain. Under a suffix like `.co.uk`, the CNAME name it shows has one label too many; the `A` record still applies.

## Operate a server

Everything the runner keeps is in `~/.farm/deploy` (or `--dir`):

| Path              | Holds                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `runner/`         | The runner.                                                                              |
| `bin/farm-deploy` | The runner's command line.                                                               |
| `node/`           | The Node the installer downloaded, when the machine had none.                            |
| `data/`           | Deployments, git mirrors, package stores, build caches, certificates, logs, and the key. |

Follow the service's log with `journalctl -u farm-deploy -f` for a system-wide unit, `journalctl --user -u farm-deploy -f` for a user's own, or `tail -f ~/.farm/deploy/data/logs/serve.log` on macOS.

### Upgrade

Run the install command again without `--token`:

```bash
curl -fsSL https://app.farmjs.dev/install/server | sh
```

Infra serves the installer and the runner from the same build, so a server always gets the runner that matches the Infra it joined. An upgrade keeps the server's domain, HTTPS, and other options.

### Remove a server

On the server, run the installer with `--uninstall`:

```bash
curl -fsSL https://app.farmjs.dev/install/server | sh -s -- --uninstall
```

It removes the service, the runner, its Caddy, and its Node, and keeps `data/`, plus the Postgres, swap, and firewall rules it set up. Then revoke the server's key, `Server <name>`, on the [API keys page](https://app.farmjs.dev/dashboard/settings). Infra takes the server's DNS records down and keeps its name for your team for a week, so the same server joining again gets it back.

## Limits

- **One machine per project.** A project runs on one server. There is no edge cache and no second region, and each deployment runs one process.
- **No sandbox between apps.** Each deployment is its own process with its own port and environment, and that is all. Run your own code on a server, not other people's.
- **No database backups.** See [Databases](#databases).
- **Requests don't survive a restart.** A request the runner took and never finished, because it was stopped mid-build, shows as failed in Infra after 30 minutes. Send it again.
- **No service on Windows**, or anywhere without systemd or launchd. Use `--no-service` and run `~/.farm/deploy/bin/farm-deploy serve` under your own supervisor.
- **A Mac needs automatic login.** A launchd agent runs only while its user is logged in.

## Troubleshooting

| Symptom                                                                  | Fix                                                                                                                    |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `This join token is unknown, expired or already used.`                   | Make a new command with **Add a server**. A token works once, within an hour.                                          |
| `Install git first` (or `curl`, `tar`, `bash`)                           | Install the tool with the machine's package manager and run the command again.                                         |
| The server's URLs time out over HTTPS.                                   | Open ports 80 and 443 in the cloud provider's firewall, not only on the server.                                        |
| A Farm.js build fails with `build with farm build --preset node-server`. | The `build` script does more than `farm build`. Add `--preset node-server` to it, or set `deploy: { target: "node" }`. |
| A domain shows **Invalid configuration**.                                | Set the record Infra shows, wait a few minutes, and click **Refresh**.                                                 |
| A deploy you started from Infra failed with no build.                    | The runner was stopped before it finished. Deploy again.                                                               |
