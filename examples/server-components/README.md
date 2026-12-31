# Server components

React Server Components turned on in `farm.config.ts`, with no Vite config of its own. Every page
is a server component; files that start with `"use client"` are client components.

The same source builds with either engine of `serverComponents`:

```sh
pnpm build:rsc       # { mode: "rsc" }: React's Flight pipeline
pnpm build:islands   # { mode: "islands" }: Farm's islands engine (RFC 0003)
```

Set `FARM_SERVER_COMPONENTS_TARGET=vercel` and run `pnpm build` to test a prebuilt Vercel
deployment. Set `FARM_SERVER_COMPONENTS_MODE` to `rsc` or `islands` to select the engine.
This example enables `deploy.vercel.skewProtection` for that target. With no Vercel-assigned
ID, the build writes the same new ID to `deploymentId` and the `__vdpl` cookie route in the
output's `config.json`. Enable Skew Protection in the Vercel project before deploying.

Each page covers one part of the server components contract, and
`tests/e2e-server-components` checks all of them in both modes.

To check that `after()` leaves the response free to finish, open
`/after?token=demo&hold=demo` with a fresh token. The page loads while
`/api/after?token=demo` reports a pending write. Visit `/stream?release=demo` to
release the work, then check the record. Omit `hold` for the ordinary example.

From the repository root, `pnpm test:packed-islands` installs this app with locally packed Farm
packages outside the checkout, type-checks it, and runs the production islands contract. Build the
packages with `pnpm build` first and install Google Chrome for the shared browser configuration.
