# Farm.js Better Auth Starter

A standalone authentication starter built with Farm.js, Better Auth, your selected UI renderer,
and Neon Postgres.

This project was generated from the Better Auth template included with `@farm.js/create-app`.

## Included

- email and password sign-up and sign-in
- Better Auth session cookies
- a server-middleware-protected `/dashboard`
- pooled Postgres persistence and explicit Better Auth migrations
- a dark-first, one-page welcome screen set in Geist Sans and Geist Mono
- pending, error, unauthorized, loading, and not-found states
- responsive starter UI
- exact Farm.js package versions for reproducible installs

## Quick start

```bash
pnpm create @farm.js/app my-app --template better-auth --renderer solid
cd my-app
cp .env.example .env.local
```

Generate a secret and place it in `BETTER_AUTH_SECRET`:

```bash
openssl rand -base64 32
```

Then install and start the app:

```bash
pnpm install
pnpm auth:migrate
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000), create an account, and continue to the protected dashboard.

## How it is wired

- [`src/lib/auth.ts`](./src/lib/auth.ts) creates the Better Auth instance and configures the pooled
  Postgres connection without touching the database during a build.
- [`src/lib/migrate-auth.ts`](./src/lib/migrate-auth.ts) runs schema migrations only when requested.
- [`farm.config.ts`](./farm.config.ts) mounts that instance through `@farm.js/better-auth`.
- [`src/lib/auth-client.ts`](./src/lib/auth-client.ts) exposes the browser client.
- [`src/lib/session.ts`](./src/lib/session.ts) resolves the current request session on the server.
- [`src/app/dashboard/middleware.ts`](./src/app/dashboard/middleware.ts) redirects unauthenticated requests before the dashboard route runs.
- `src/app/dashboard/page.*` reads the already-authorized session and renders the account UI in the
  selected renderer.

Farm.js owns the catch-all integration route, so the starter does not need a manual API route:

```text
/api/auth/[...auth]
```

## Environment

| Variable             | Purpose                                   |
| -------------------- | ----------------------------------------- |
| `BETTER_AUTH_URL`    | Public origin, required in production     |
| `BETTER_AUTH_SECRET` | Secret used to sign and encrypt auth data |
| `DATABASE_URL`       | Pooled Postgres connection string         |

Without `BETTER_AUTH_URL`, `farm dev` trusts the origin it is serving the request on when the host
is `localhost`, `*.localhost`, or an IP address, so another port, the Android emulator's
`http://10.0.2.2:<port>`, and LAN devices under `farm dev --host` can sign in. A page on another
origin is still rejected. Set `BETTER_AUTH_URL` for a custom dev hostname; production trusts only
that origin.

Never commit `.env.local` or expose the database connection string.

## Deployment note

The starter uses `pg` with a small connection pool suitable for a pooled Neon endpoint. Add
`DATABASE_URL`, `BETTER_AUTH_SECRET`, and the production `BETTER_AUTH_URL` to your deployment
environment for both build and runtime.

Run `pnpm auth:migrate` (or `farm migrate`) as an explicit deployment step before serving traffic.
The production build itself never runs database migrations.

`pnpm run deploy` deploys to Vercel. `pnpm build` detects Vercel, Netlify, and Cloudflare Pages builds and
outputs for that platform; anywhere else it builds a Node server that `pnpm start` runs, so the app
also deploys to Dokploy, Railway, or your own server. Set `deploy.target` in
[`farm.config.ts`](./farm.config.ts) to pin one.

The `start` script runs `node .farm/.output/server/index.mjs`. This Node command skips dotenv
files and inherits any values your shell or package manager already loaded. To use `.env.local`
after `pnpm build`, set `BETTER_AUTH_URL` in that file to your local origin and run
`pnpm exec farm start`.

## Commands

```bash
pnpm dev         # start the development server
pnpm auth:migrate # apply Better Auth database migrations
pnpm type-check  # run TypeScript checks
pnpm build       # create the production build
pnpm start       # run the production build as a Node server
pnpm check       # type-check and build
pnpm run deploy -- --prod  # deploy the prebuilt Farm.js output to Vercel
```

## License

MIT
