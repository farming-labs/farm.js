// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig, type FarmUserConfig } from "../config";
import type { FarmVercelRoute } from "../nitro/vercel-assets";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function buildVercelApp(userConfig: FarmUserConfig = {}) {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-vercel-skew-protection-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  const write = async (relativePath: string, source: string) => {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  };
  await write("package.json", '{"type":"module","private":true}');
  await write(
    "src/app/layout.tsx",
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  );
  await write("src/app/page.tsx", "export default function Home() { return <main>home</main>; }");
  await write(
    "src/app/about/page.tsx",
    "export default function About() { return <main>about</main>; }",
  );

  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      // A header route for a page, which Vercel's routing stops at.
      routeRules: { "/about": { headers: { "x-about": "1" } } },
      ...userConfig,
      deploy: { target: "vercel", ...userConfig.deploy },
    },
    "production",
  );
  await build(config, { root, preset: "vercel" });
  const outputDir = path.resolve(root, config.deploy.outputDir);
  return JSON.parse(await fs.readFile(path.join(outputDir, "config.json"), "utf8")) as {
    deploymentId?: string;
    routes: FarmVercelRoute[];
  };
}

/** The headers Vercel's routing gives a document request for `pathname`, up to the filesystem. */
function documentHeaders(routes: FarmVercelRoute[], pathname: string) {
  const headers: Record<string, string> = {};
  for (const route of routes) {
    if (route.handle === "filesystem") break;
    if (!route.src || !new RegExp(`^${route.src}$`).test(pathname)) continue;
    const matches = (route.has ?? []).every(
      (condition) =>
        condition.key.toLowerCase() === "sec-fetch-dest" && condition.value === "document",
    );
    if (!matches) continue;
    Object.assign(headers, route.headers);
    if (route.continue !== true) break;
  }
  return headers;
}

describe("Vercel Skew Protection", () => {
  // Nitro's Vercel preset reads these variables once, when it loads, so this build runs first.
  it("pins every document to the deployment Vercel builds", async () => {
    vi.stubEnv("VERCEL_SKEW_PROTECTION_ENABLED", "1");
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_hosted");
    const { routes } = await buildVercelApp();

    const cookie = "__vdpl=dpl_hosted; Path=/; SameSite=Lax; Secure; HttpOnly";
    expect(documentHeaders(routes, "/")["Set-Cookie"]).toBe(cookie);
    expect(documentHeaders(routes, "/about")).toMatchObject({
      "Set-Cookie": cookie,
      "x-about": "1",
    });
    expect(routes.filter((route) => route.headers?.["Set-Cookie"])).toHaveLength(1);
  }, 120_000);

  it("writes a new custom deployment ID for each prebuilt upload", async () => {
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "");
    const first = await buildVercelApp({ deploy: { vercel: { skewProtection: true } } });
    const second = await buildVercelApp({ deploy: { vercel: { skewProtection: true } } });

    expect(first.deploymentId).toMatch(/^farm-[a-z0-9]+-[a-f0-9]{12}$/);
    expect(second.deploymentId).not.toBe(first.deploymentId);
    expect(documentHeaders(first.routes, "/about")["Set-Cookie"]).toBe(
      `__vdpl=${first.deploymentId}; Path=/; SameSite=Lax; Secure; HttpOnly`,
    );
  }, 240_000);

  it("sets no cookie when the app turns it off", async () => {
    vi.stubEnv("VERCEL_SKEW_PROTECTION_ENABLED", "1");
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_hosted");
    const { deploymentId, routes } = await buildVercelApp({
      deploy: { vercel: { skewProtection: false } },
    });

    expect(deploymentId).toBeUndefined();
    expect(routes.filter((route) => route.headers?.["Set-Cookie"])).toEqual([]);
  }, 120_000);
});
