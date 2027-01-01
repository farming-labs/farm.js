import { describe, expect, it } from "vitest";
import { definePlugin } from "../plugin";
import {
  farmPluginMayAffectRuntimePath,
  normalizeFarmPluginRuntimeEndpointPath,
} from "../plugin-runtime-endpoint";

describe("plugin runtime endpoints", () => {
  it("keeps endpoint-only plugins scoped to their exact paths", () => {
    const plugin = definePlugin({
      name: "health",
      setup() {
        return { ready: true };
      },
      runtime: {
        endpoints: [{ path: "/health/ready/", handler: () => new Response() }],
        close() {},
      },
    });

    expect(farmPluginMayAffectRuntimePath(plugin, "/products")).toBe(false);
    expect(farmPluginMayAffectRuntimePath(plugin, "/health/ready")).toBe(true);
    expect(farmPluginMayAffectRuntimePath(plugin, "/health/ready/")).toBe(true);
  });

  it("keeps plugins with global request hooks on the dynamic path", () => {
    const plugin = definePlugin({
      name: "security",
      runtime: {
        endpoints: [{ path: "/status", handler: () => new Response() }],
        after() {},
      },
    });

    expect(farmPluginMayAffectRuntimePath(plugin, "/products")).toBe(true);
  });

  it("keeps pages static when a render hook does the same for every request", () => {
    const html = (document: string) => document;
    const plugin = definePlugin({ name: "snippet", render: { static: true, html } });
    const perRequest = definePlugin({ name: "per-request", render: { html } });
    const guarded = definePlugin({
      name: "guarded",
      render: { static: true, html },
      runtime: { before() {} },
    });

    expect(farmPluginMayAffectRuntimePath(plugin, "/products")).toBe(false);
    expect(farmPluginMayAffectRuntimePath(perRequest, "/products")).toBe(true);
    expect(farmPluginMayAffectRuntimePath(guarded, "/products")).toBe(true);
  });

  it("preserves legacy request hooks when an endpoint is also registered", () => {
    const beforeRequest = definePlugin({
      name: "legacy-before",
      runtime: {
        endpoints: [{ path: "/status", handler: () => new Response() }],
      },
      beforeRequest() {},
    });
    const afterResponse = definePlugin({
      name: "legacy-after",
      runtime: {
        endpoints: [{ path: "/health", handler: () => new Response() }],
      },
      afterResponse() {},
    });

    expect(farmPluginMayAffectRuntimePath(beforeRequest, "/products")).toBe(true);
    expect(farmPluginMayAffectRuntimePath(afterResponse, "/products")).toBe(true);
  });

  it("rejects dynamic, unsafe, and ambiguous endpoint paths", () => {
    for (const path of [
      "status",
      "/status?full=1",
      "/status/*",
      "/../status",
      "/%2fstatus",
      "/status/%00hidden",
    ]) {
      expect(() => normalizeFarmPluginRuntimeEndpointPath(path)).toThrow();
    }
  });
});
