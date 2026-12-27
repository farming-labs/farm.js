import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateSsrEntry } from "./entries/ssr.js";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";
import { createWorkerSocketsPlugin } from "./worker-sockets.js";

const fixtures: string[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    if (existsSync(fixture)) rmSync(fixture, { recursive: true, force: true });
  }
});

async function resolveConfig(
  preset: string,
  command: "build" | "serve",
  experimental: Record<string, unknown> = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-workers-"));
  fixtures.push(root);
  linkRscFixtureDependencies(root);
  const configPlugin = farmRsc({ preset }).find(
    (candidate) => candidate.name === "@farm.js/plugin/rsc:config",
  );
  const configHook = configPlugin?.config as (
    config: Record<string, unknown>,
    env: { command: "build" | "serve"; mode: string },
  ) => Promise<any>;
  return configHook(
    { root, srcDir: "src", experimental: { serverComponents: true, ...experimental } },
    { command, mode: command === "build" ? "production" : "development" },
  );
}

function keepsReactProductionOnly(preset: string, command: "build" | "serve") {
  const plugin = farmRsc({ preset }).find(
    (candidate) => candidate.name === "farm-react-production-mode",
  );
  const apply = plugin?.apply as (
    config: Record<string, unknown>,
    env: { command: "build" | "serve"; mode: string },
  ) => boolean;
  return apply({}, { command, mode: command === "build" ? "production" : "development" });
}

describe("RSC builds for Cloudflare Workers", () => {
  it("bundle the server's packages, built for workerd", async () => {
    const resolved = await resolveConfig("cloudflare-pages", "build");

    expect(resolved.environments.rsc.resolve).toMatchObject({
      conditions: ["react-server", "workerd", "worker", "module"],
      noExternal: true,
    });
    expect(resolved.environments.ssr.resolve).toEqual({
      conditions: ["workerd", "worker", "module"],
      noExternal: true,
    });
    // Nothing is left for a node_modules the worker doesn't have.
    expect(resolved.ssr).toBeUndefined();
  });

  it("leave only cloudflare:sockets external when the builder ignores hook filters", () => {
    const { handler } = createWorkerSocketsPlugin().resolveId as { handler(id: string): unknown };
    expect(handler("./entry.rsc.tsx")).toBeNull();
    expect(handler("postgres")).toBeNull();
    expect(handler("cloudflare:sockets-extra")).toBeNull();
    expect(handler("cloudflare:sockets")).toEqual({ id: "cloudflare:sockets", external: true });
  });

  it("ship only React's production builds, which Node builds and dev load from node_modules", () => {
    expect(keepsReactProductionOnly("cloudflare-pages", "build")).toBe(true);
    expect(keepsReactProductionOnly("cloudflare-module", "build")).toBe(true);
    expect(keepsReactProductionOnly("node-server", "build")).toBe(false);
    expect(keepsReactProductionOnly("cloudflare-pages", "serve")).toBe(false);
  });

  it("refuse the optimized boundary, whose Strata loader needs Node", async () => {
    await expect(
      resolveConfig("cloudflare-pages", "build", { optimizedBoundary: true }),
    ).rejects.toThrow(
      /`experimental.optimizedBoundary` loads Strata.*Cloudflare Workers can't run/,
    );
  });

  it("leave Node builds and dev on Node's builds and node_modules", async () => {
    for (const resolved of [
      await resolveConfig("node-server", "build"),
      await resolveConfig("cloudflare-pages", "serve"),
    ]) {
      expect(resolved.environments.rsc.resolve.conditions).toEqual(["react-server", "node"]);
      expect(resolved.environments.rsc.resolve.noExternal).toBeUndefined();
      expect(resolved.environments.ssr.resolve).toEqual({ conditions: ["node"] });
      expect(resolved.ssr.external).toEqual(expect.arrayContaining(["react", "react-dom/server"]));
    }
  });

  it("server-render to web streams, which workerd has, instead of Node streams", () => {
    const context = {
      srcDir: "src",
      outDir: "dist",
      basePath: "/",
      actionsEnabled: false,
      serverActions: { allowedOrigins: [], bodySizeLimit: 500_000 },
      deploymentId: "test",
      debug: false,
    } as Parameters<typeof generateSsrEntry>[0];

    const workers = generateSsrEntry({ ...context, workers: true });
    expect(workers).toContain("import { renderToReadableStream } from 'react-dom/server';");
    expect(workers).not.toContain("renderToPipeableStream(");
    expect(workers).not.toContain("import('stream')");

    const node = generateSsrEntry(context);
    expect(node).toContain("import { renderToPipeableStream } from 'react-dom/server';");
    expect(node).not.toContain("renderToReadableStream");
  });
});
