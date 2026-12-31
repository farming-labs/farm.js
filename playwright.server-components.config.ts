import { defineConfig, devices } from "@playwright/test";

// The server components contract: one example app, run with the engine named by
// FARM_SERVER_COMPONENTS_MODE ("rsc" or "islands"), and the same tests for both.
// FARM_SERVER_COMPONENTS_SERVER=dev runs them against `farm dev` instead of a production build.
// FARM_SERVER_COMPONENTS_TARGET=cloudflare or vercel builds for that deploy target and serves its
// output (tests/e2e-server-components/serve-target.mjs) instead of the Node server.
// FARM_SERVER_COMPONENTS_CLIENT_PLUGINS=1 builds islands mode with the app's client plugin, which
// loads the client runtime on every page, and runs only the client plugin tests against it.
// FARM_SERVER_COMPONENTS_CSP=nonce builds islands mode with a strict nonce Content Security Policy
// and runs only the CSP tests against it.
const mode = process.env.FARM_SERVER_COMPONENTS_MODE === "islands" ? "islands" : "rsc";
const dev = process.env.FARM_SERVER_COMPONENTS_SERVER === "dev";
const target = dev ? undefined : process.env.FARM_SERVER_COMPONENTS_TARGET;
const islandsPlugins =
  mode === "islands" && process.env.FARM_SERVER_COMPONENTS_CLIENT_PLUGINS === "1";
const cspNonce = mode === "islands" && process.env.FARM_SERVER_COMPONENTS_CSP === "nonce";
const cspOnly = cspNonce && !process.env.FARM_SERVER_COMPONENTS_CSP_ALL;
const port =
  process.env.FARM_SERVER_COMPONENTS_PORT ||
  String(
    (mode === "rsc" ? 4181 : 4182) + (dev ? 2 : 0) + (islandsPlugins ? 4 : 0) + (cspNonce ? 10 : 0),
  );
const baseURL = `http://${dev ? "localhost" : "127.0.0.1"}:${port}`;
const app = "examples/server-components";
const project = {
  name: `chromium-${mode}${islandsPlugins ? "-plugins" : ""}${cspNonce ? "-csp" : ""}${dev ? "-dev" : ""}${target ? `-${target}` : ""}`,
  use: { ...devices["Desktop Chrome"], channel: "chrome" },
};
// Source edits reload every open page. Run them alone after the other files finish,
// on the same dev server. The plugin and CSP variants select their own files.
const separateEdits = process.env.CI && dev && !islandsPlugins && !cspOnly;
const edits = /dev-edits(-islands)?\.spec\.ts$/;
const editProject = `${project.name}-edits`;

export default defineConfig({
  testDir: "./tests/e2e-server-components",
  ...(islandsPlugins ? { testMatch: "client-plugins.spec.ts" } : {}),
  ...(cspOnly ? { testMatch: "csp.spec.ts" } : {}),
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: process.env.CI ? 3 : 1,
  retries: 0,
  use: {
    baseURL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  metadata: { mode, server: dev ? "dev" : (target ?? "production") },
  webServer: {
    command: dev
      ? `FARM_SERVER_COMPONENTS_MODE=${mode} FARM_SKIP_RSC_INSTALL=1 pnpm --dir ${app} exec farm dev --port ${port}`
      : target
        ? [
            `FARM_SERVER_COMPONENTS_TARGET=${target} FARM_SERVER_COMPONENTS_MODE=${mode} FARM_SKIP_RSC_INSTALL=1 pnpm --dir ${app} exec farm build`,
            `node tests/e2e-server-components/serve-target.mjs ${target} ${app}/.farm/.output-${mode}-${target} ${port}`,
          ].join(" && ")
        : [
            `FARM_SERVER_COMPONENTS_MODE=${mode} FARM_SKIP_RSC_INSTALL=1 pnpm --dir ${app} exec farm build --preset node-server`,
            `NODE_ENV=production HOST=127.0.0.1 PORT=${port} node ${app}/.farm/.output-${mode}${islandsPlugins ? "-plugins" : ""}${cspNonce ? "-csp" : ""}/server/index.mjs`,
          ].join(" && "),
    url: baseURL,
    reuseExistingServer: false,
    timeout: 240_000,
  },
  projects: separateEdits
    ? [
        { ...project, testIgnore: edits, teardown: editProject },
        { ...project, name: editProject, testMatch: edits, workers: 1 },
      ]
    : [project],
});
