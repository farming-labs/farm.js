// @vitest-environment node

import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { resolveFarmPrerenderWorkers } from "../nitro/universal-build";
import { definePlugin } from "../plugin";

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

function resolveFixtureConfig(root: string) {
  return resolveConfig(
    {
      root,
      srcDir: "src",
      images: { provider: "none" },
      telemetry: false,
      deploy: { target: "node-server" },
    },
    "production",
  );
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
    const config = await resolveFixtureConfig(root);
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
    const config = await resolveFixtureConfig(root);
    await build(config, { root, preset: config.deploy.preset });

    const publicDir = path.join(root, ".farm", ".output", "public");
    for (let index = 0; index < 60; index++) {
      await expect(
        fs.readFile(path.join(publicDir, "posts", String(index), "index.html"), "utf8"),
      ).resolves.toContain(`>post-${index}</main>`);
    }
  }, 120_000);

  it("fails the build if a worker drops a page before sending a response", async () => {
    const root = await createFixture(3);
    const config = await resolveFixtureConfig(root);
    // Reject one request in Nitro's own worker client. A server returning 500 still sends a
    // response, which follows a different path through Nitro's error handling.
    const nitro = createRequire(import.meta.url).resolve("nitro/builder");
    const runner = createRequire(nitro).resolve("env-runner");
    const { EnvServer } = await import(pathToFileURL(runner).href);
    const originalFetch = EnvServer.prototype._fetch;
    const transport = vi.spyOn(EnvServer.prototype, "_fetch").mockImplementation(async function (
      this: unknown,
      request: Request,
      init?: RequestInit,
    ) {
      if (request.headers.get("x-nitro-prerender") === "/posts/1") {
        throw new Error("read ECONNRESET");
      }
      return originalFetch.call(this, request, init);
    });
    const output = path.join(root, ".farm", ".output", "public", "posts");
    await expect(build(config, { root, preset: config.deploy.preset })).rejects.toThrow(
      "Prerendering did not finish for /posts/1.",
    );
    await expect(fs.stat(path.join(output, "1", "index.html"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    transport.mockRestore();
    await build(config, { root, preset: config.deploy.preset });
    for (const id of ["0", "1", "2"]) {
      await expect(fs.readFile(path.join(output, id, "index.html"), "utf8")).resolves.toContain(
        `>post-${id}</main>`,
      );
    }
  }, 120_000);

  it("reports a failed write without counting ignored routes or public files", async () => {
    const root = await createFixture(4);
    const posts = path.join(root, "public", "posts");
    const output = path.join(root, ".farm", ".output", "public", "posts");
    await fs.mkdir(posts, { recursive: true });
    await fs.writeFile(path.join(posts, "3"), "public file");
    const ignore = vi.fn((route: string) => route === "/posts/1");
    let failOnError = true;
    const config = await resolveFixtureConfig(root);
    config.plugins.push(
      definePlugin({
        name: "test:prerender-ignore",
        build: {
          configure(nitroConfig) {
            nitroConfig.prerender.failOnError = failOnError;
            nitroConfig.prerender.ignore = [ignore];
            nitroConfig.prerender.ignoreUnprefixedPublicAssets = true;
            nitroConfig.hooks = {
              ...nitroConfig.hooks,
              async "prerender:generate"({ route }: { route: string }) {
                // Block the directory for index.html after Nitro has scanned public files.
                if (route === "/posts/2") await fs.writeFile(path.join(output, "2"), "collision");
              },
            };
            return nitroConfig;
          },
        },
      }),
    );
    await expect(build(config, { root, preset: config.deploy.preset })).rejects.toThrow(
      "Prerendering did not finish for /posts/2.",
    );
    expect(ignore.mock.calls.filter(([route]) => route === "/posts/1")).toHaveLength(1);
    await expect(fs.readFile(path.join(output, "2"), "utf8")).resolves.toBe("collision");
    await expect(fs.readFile(path.join(output, "3"), "utf8")).resolves.toBe("public file");
    await expect(fs.readFile(path.join(output, "0", "index.html"), "utf8")).resolves.toContain(
      ">post-0</main>",
    );

    failOnError = false;
    await build(config, { root, preset: config.deploy.preset });
  }, 120_000);

  it("fails the build when the prerender server cannot load", async () => {
    const root = await createFixture(1);
    await fs.writeFile(
      path.join(root, "src", "instrumentation.ts"),
      'if (process.env.FARM_PRERENDER === "1") throw new Error("startup failed");\nexport function register() {}\n',
    );
    const config = await resolveFixtureConfig(root);
    await expect(build(config, { root, preset: config.deploy.preset })).rejects.toThrow(
      /Prerendered 0 routes/,
    );
    await expect(
      fs.stat(path.join(root, ".farm", ".output", "public", "posts", "0", "index.html")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }, 120_000);
});
