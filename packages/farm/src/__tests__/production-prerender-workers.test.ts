// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { resolveFarmPrerenderWorkers } from "../nitro/universal-build";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

/**
 * An app with `count` prerendered posts. Each page prints a token its module draws once when it
 * loads, so pages rendered by the same prerender worker share a token.
 */
async function createFixture(count: number): Promise<string> {
  // Inside the package so the pages resolve React through the workspace.
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-prerender-workers-"));
  temporaryRoots.push(root);
  const write = async (relativePath: string, source: string) => {
    const filePath = path.join(root, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, source);
  };
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await write("package.json", '{"private":true,"type":"module"}');
  await write(
    "src/app/layout.tsx",
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  );
  await write(
    "src/app/posts/[id]/page.tsx",
    `const worker = Math.random().toString(36).slice(2);
export const ssg = true;
export function getStaticPaths() {
  return Array.from({ length: ${count} }, (_, index) => ({ id: String(index) }));
}
export default function Post({ params }) {
  return <main data-worker={worker}>{"post-" + params.id}</main>;
}`,
  );
  return root;
}

describe("prerender workers", () => {
  it("adds a worker per 50 routes, keeps a core free and stops at four", () => {
    const cores = vi.spyOn(os, "availableParallelism");

    cores.mockReturnValue(8);
    expect([1, 50, 51, 100, 101, 151, 249, 10_000].map(resolveFarmPrerenderWorkers)).toEqual([
      1, 1, 2, 2, 3, 4, 4, 4,
    ]);

    cores.mockReturnValue(4);
    expect(resolveFarmPrerenderWorkers(249)).toBe(3);

    for (const count of [2, 1]) {
      cores.mockReturnValue(count);
      expect(resolveFarmPrerenderWorkers(249)).toBe(1);
    }
  });

  it("renders a large site's pages across several workers", async () => {
    vi.spyOn(os, "availableParallelism").mockReturnValue(8);
    const root = await createFixture(120);
    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        images: { provider: "none" },
        telemetry: false,
        deploy: { target: "node-server" },
      },
      "production",
    );
    await build(config, { root, preset: config.deploy.preset });

    const serverFiles = await fs.readdir(path.join(root, ".farm", ".output", "server"), {
      recursive: true,
    });
    expect(serverFiles.some((file) => file.includes("nitro-prerenderer"))).toBe(false);
    const publicDir = path.join(root, ".farm", ".output", "public");
    const workers = new Set<string>();
    for (let index = 0; index < 120; index++) {
      const html = await fs.readFile(path.join(publicDir, "posts", String(index), "index.html"), {
        encoding: "utf8",
      });
      expect(html).toContain(`>post-${index}</main>`);
      workers.add(html.match(/data-worker="([a-z0-9]+)"/)![1]!);
    }
    expect(workers.size).toBe(3);
  }, 120_000);

  it("waits for workers whose server takes seconds to start", async () => {
    vi.spyOn(os, "availableParallelism").mockReturnValue(8);
    const root = await createFixture(60);
    // Longer than the ~3 s a request waits for a worker that is still starting.
    await fs.writeFile(
      path.join(root, "src", "instrumentation.ts"),
      "await new Promise((resolve) => setTimeout(resolve, 4_000));\nexport function register() {}\n",
    );
    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        images: { provider: "none" },
        telemetry: false,
        deploy: { target: "node-server" },
      },
      "production",
    );
    await build(config, { root, preset: config.deploy.preset });

    const publicDir = path.join(root, ".farm", ".output", "public");
    for (let index = 0; index < 60; index++) {
      await expect(
        fs.readFile(path.join(publicDir, "posts", String(index), "index.html"), "utf8"),
      ).resolves.toContain(`>post-${index}</main>`);
    }
  }, 120_000);

  it("fails the build when the prerender server cannot load", async () => {
    const root = await createFixture(1);
    await fs.writeFile(
      path.join(root, "src", "instrumentation.ts"),
      'if (process.env.FARM_PRERENDER === "1") throw new Error("startup failed");\nexport function register() {}\n',
    );
    const config = await resolveConfig(
      {
        root,
        srcDir: "src",
        images: { provider: "none" },
        telemetry: false,
        deploy: { target: "node-server" },
      },
      "production",
    );
    await expect(build(config, { root, preset: config.deploy.preset })).rejects.toThrow(
      /Prerendered 0 routes/,
    );
    await expect(
      fs.stat(path.join(root, ".farm", ".output", "public", "posts", "0", "index.html")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }, 120_000);
});
