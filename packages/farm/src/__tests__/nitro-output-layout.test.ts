// @vitest-environment node

import { describe, expect, it } from "vitest";
import { loadOptions } from "nitro/builder";
import path from "node:path";
import { resolveCloudflareNodeModuleFlags, resolveCloudflareProcessEnvFlags } from "../deployment";
import { resolveFarmNitroOutputConfig } from "../nitro/universal-build";

describe("Farm Nitro output layout", () => {
  it("keeps Farm's server/public layout for node-server", () => {
    expect(resolveFarmNitroOutputConfig("node-server", "/tmp/farm-output")).toEqual({
      dir: "/tmp/farm-output",
      serverDir: path.join("/tmp/farm-output", "server"),
      publicDir: path.join("/tmp/farm-output", "public"),
    });
  });

  it("uses Vercel's native Build Output layout for vercel", () => {
    expect(resolveFarmNitroOutputConfig("vercel", "/tmp/farm-output")).toEqual({
      dir: "/tmp/farm-output",
      serverDir: path.join("/tmp/farm-output", "functions", "__nitro.func"),
      publicDir: path.join("/tmp/farm-output", "static"),
    });
  });

  it.each(["cloudflare-pages", "cloudflare-module", "netlify", "netlify-edge"])(
    "leaves the %s preset's native directories untouched",
    (preset) => {
      expect(resolveFarmNitroOutputConfig(preset, "/tmp/farm-output")).toEqual({
        dir: "/tmp/farm-output",
      });
    },
  );

  it("lets Nitro resolve Cloudflare Pages' worker and public directories", async () => {
    const outputDir = "/tmp/farm-output";
    const options = await loadOptions({
      preset: "cloudflare-pages",
      rootDir: process.cwd(),
      serverDir: process.cwd(),
      output: resolveFarmNitroOutputConfig("cloudflare-pages", outputDir),
    });

    expect(options.output?.serverDir).not.toBe(path.join(outputDir, "server"));
    expect(options.output?.publicDir).not.toBe(path.join(outputDir, "public"));
    expect(options.output?.serverDir).toContain("_worker.js");
  });

  // Nitro moved to `.netlify/v1/functions`. Netlify reads this folder too, and it is the one
  // Farm.js documents.
  it("keeps Farm's documented Netlify folder, with Nitro's public files", async () => {
    const rootDir = process.cwd();
    const native = await loadOptions({ preset: "netlify", rootDir, serverDir: rootDir });
    const farm = await loadOptions({
      preset: "netlify",
      rootDir,
      serverDir: rootDir,
      output: resolveFarmNitroOutputConfig(
        "netlify",
        path.join(rootDir, ".netlify", "functions-internal"),
      ),
    });

    expect(farm.output?.publicDir).toBe(native.output?.publicDir);
    expect(path.resolve(farm.output?.serverDir ?? "")).toBe(
      path.join(rootDir, ".netlify", "functions-internal", "server"),
    );
  });
});

describe("Cloudflare process.env flag", () => {
  it("populates process.env for a compatibility date before it became the default", () => {
    expect(
      resolveCloudflareProcessEnvFlags({
        compatibility_date: "2024-12-01",
        compatibility_flags: ["nodejs_compat"],
      }),
    ).toEqual(["nodejs_compat", "nodejs_compat_populate_process_env"]);
  });

  it.each([
    ["a date that already populates it", "2025-04-01", ["nodejs_compat"]],
    ["the flag already set", "2024-12-01", ["nodejs_compat", "nodejs_compat_populate_process_env"]],
    [
      "an explicit opt-out",
      "2024-12-01",
      ["nodejs_compat", "nodejs_compat_do_not_populate_process_env"],
    ],
    ["no Node.js compatibility", "2024-12-01", []],
  ])("leaves a config with %s unchanged", (_label, date, flags) => {
    expect(
      resolveCloudflareProcessEnvFlags({ compatibility_date: date, compatibility_flags: flags }),
    ).toBeUndefined();
  });
});

describe("Cloudflare flags for packages written for Node.js", () => {
  const resolve = (date: string, flags: string[]) =>
    resolveCloudflareNodeModuleFlags({ compatibility_date: date, compatibility_flags: flags });

  it("turn on what Workers do by default only after the compatibility date", () => {
    const flags = resolve("2024-12-01", ["nodejs_compat"]);
    expect(flags?.[0]).toBe("nodejs_compat");
    expect(flags).toEqual(
      expect.arrayContaining([
        "enable_nodejs_fs_module",
        "enable_nodejs_http_modules",
        "enable_nodejs_process_v2",
        "enable_nodejs_tty_module",
        "require_returns_default_export",
      ]),
    );
    expect(resolve("2025-12-04", ["nodejs_compat"])).toEqual([
      "nodejs_compat",
      "require_returns_default_export",
      "enable_nodejs_dgram_module",
      "enable_nodejs_inspector_module",
      "enable_nodejs_child_process_module",
      "enable_nodejs_perf_hooks_module",
      "enable_nodejs_readline_module",
      "enable_nodejs_repl_module",
      "enable_nodejs_tty_module",
      "enable_nodejs_v8_module",
      "enable_nodejs_worker_threads_module",
    ]);
  });

  it("leave what the app already turned on or off", () => {
    const own = [
      "nodejs_compat",
      "disable_nodejs_fs_module",
      "enable_nodejs_os_module",
      "require_returns_namespace",
    ];
    const flags = resolve("2024-12-01", own);
    expect(flags?.slice(0, own.length)).toEqual(own);
    expect(flags?.slice(own.length)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/nodejs_(fs|os)_module|require_returns/)]),
    );
    expect(new Set(flags).size).toBe(flags?.length);
  });

  it("change nothing for a date that has them all, or without Node.js compatibility", () => {
    expect(resolve("2026-03-17", ["nodejs_compat"])).toBeUndefined();
    expect(resolve("2024-12-01", [])).toBeUndefined();
  });
});
