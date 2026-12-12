import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { convex } from "../index.js";
import { component } from "../component.js";

const url = "https://happy-otter-123.convex.cloud";

const CONVEX_CONFIG = `import { defineApp } from "convex/server";
import betterAuth from "@convex-dev/better-auth/convex.config";
import stripe from "@convex-dev/stripe/convex.config";
import rateLimiter from "@convex-dev/rate-limiter/convex.config";

const app = defineApp();
app.use(betterAuth);
app.use(stripe);
app.use(rateLimiter);
export default app;
`;

function useAppRoot(convexConfig = CONVEX_CONFIG): string {
  const root = mkdtempSync(path.join(tmpdir(), "farm-convex-detect-"));
  mkdirSync(path.join(root, "convex"));
  writeFileSync(path.join(root, "convex", "convex.config.ts"), convexConfig);
  vi.spyOn(process, "cwd").mockReturnValue(root);
  return root;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("detecting services from convex.config.ts", () => {
  it("turns on the helpers for installed components with no `use` list", () => {
    useAppRoot();
    const integration = convex({ url, dev: false });
    expect(integration.routes?.map((route) => route.path)).toEqual(["/api/auth/[...auth]"]);
    expect(integration.providers?.[0]?.props).toEqual({ url, tokenPath: "/api/auth/convex/token" });
    expect(integration.providers?.[0]?.component).toEqual({
      module: "@farm.js/convex/client",
      export: "ConvexClientProvider",
    });
  });

  it("lets an entry in `use` replace the detected helper for the same component", () => {
    useAppRoot();
    const integration = convex({
      url,
      dev: false,
      use: [component("@convex-dev/stripe", { webhooks: true })],
    });
    expect(integration.routes?.map((route) => route.path)).toEqual([
      "/api/auth/[...auth]",
      "/api/webhooks/stripe",
    ]);
  });

  it("detects nothing when detect is false", () => {
    useAppRoot();
    const integration = convex({ url, dev: false, detect: false });
    expect(integration.routes ?? []).toEqual([]);
    expect(integration.providers?.[0]?.props).toEqual({ url });
  });

  it("skips a detected service whose home is Farm", () => {
    useAppRoot();
    const integration = convex({ url, dev: false, home: { auth: "farm" } });
    expect(integration.routes ?? []).toEqual([]);
  });
});

describe("a new app without a deployment", () => {
  it("starts in farm dev without CONVEX_URL and mounts nothing yet", () => {
    useAppRoot();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("CONVEX_URL", "");
    vi.stubEnv("VITE_CONVEX_URL", "");
    const integration = convex();
    expect(integration.providers ?? []).toEqual([]);
    expect(integration.routes ?? []).toEqual([]);
    expect(integration.plugins?.map((plugin) => plugin.name)).toEqual(["farm:convex"]);
  });

  it("still fails fast in a production build", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CONVEX_URL", "");
    vi.stubEnv("VITE_CONVEX_URL", "");
    expect(() => convex()).toThrow(/requires CONVEX_URL/);
  });

  it("says farm dev connects once the deployment is in .env.local, not to restart it", () => {
    const root = useAppRoot();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("CONVEX_URL", "");
    vi.stubEnv("VITE_CONVEX_URL", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const [plugin] = convex({ dev: false }).plugins ?? [];
    const configure = plugin?.configure as (config: object, context: object) => void;
    const server = plugin?.dev?.server as (vite: object, context: object) => void;
    configure({ root }, {});
    server({}, { state: {}, lifecycle: { onShutdown: () => () => {} } });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("farm dev connects to it once it is in .env.local"),
    );
    expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/restart/i));
  });
});

describe("detecting services in a built server", () => {
  function useBuiltServer(components: readonly string[]): void {
    // The server runs where the app's source is absent, as on a serverless platform.
    vi.spyOn(process, "cwd").mockReturnValue(mkdtempSync(path.join(tmpdir(), "farm-convex-out-")));
    vi.stubGlobal("__FARM_CONVEX_COMPONENTS__", components);
  }

  it("uses the components the build found in convex.config.ts", () => {
    useBuiltServer(["@convex-dev/better-auth"]);
    const integration = convex({ url, dev: false });
    expect(integration.routes?.map((route) => route.path)).toEqual(["/api/auth/[...auth]"]);
    expect(integration.providers?.[0]?.props).toEqual({ url, tokenPath: "/api/auth/convex/token" });
  });

  it("applies homes and `use` to the components the build found", () => {
    useBuiltServer(["@convex-dev/better-auth", "@convex-dev/stripe"]);
    const integration = convex({
      url,
      dev: false,
      home: { auth: "farm" },
      use: [component("@convex-dev/stripe", { webhooks: true })],
    });
    expect(integration.routes?.map((route) => route.path)).toEqual(["/api/webhooks/stripe"]);
  });
});
