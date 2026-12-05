// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { logger } from "../utils";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const files: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/feed/layout.tsx":
    "export default function FeedLayout({ children, modal }) { return <div>{children}{modal}</div>; }",
  "src/app/feed/page.tsx": "export default function Feed() { return <main>feed</main>; }",
  "src/app/feed/@modal/default.tsx": "export default function NoModal() { return null; }",
  "src/app/feed/@modal/(.)photo/[id]/page.tsx":
    "export default function PhotoModal({ params }) { return <dialog open>modal photo {params.id}</dialog>; }",
  // Sets no rendering mode and reads nothing, but a link from /feed opens it as the modal.
  "src/app/feed/photo/[id]/page.tsx": `export function generateStaticParams() { return [{ id: "1" }]; }
export default function Photo({ params }) { return <main>full photo {params.id}</main>; }`,
};

it("keeps a page an intercepting route opens on the server", async () => {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-static-pages-interception-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const [relativePath, source] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }
  const info = vi.spyOn(logger, "info");
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      images: { provider: "none" },
      deploy: { target: "node-server" },
      experimental: { staticPages: "enabled" },
    },
    "production",
  );
  await build(config, { root, preset: config.deploy.preset });
  const outputDir = path.resolve(root, config.deploy.outputDir);

  expect(info.mock.calls.map(([message]) => String(message))).toContain(
    "↪ Keeping /feed/photo/1 server-handled (an intercepting route opens it)",
  );
  const written = async (pathname: string) =>
    (
      await Promise.all(
        [`${pathname}/index.html`, `${pathname}.html`].map((file) =>
          fs.access(path.join(outputDir, "public", file)).then(
            () => true,
            () => false,
          ),
        ),
      )
    ).some(Boolean);
  expect(await written("/feed/photo/1")).toBe(false);
  expect(await written("/feed")).toBe(true);

  const server = await startProductionServer(path.join(outputDir, "server"));
  try {
    const photo = async (headers: Record<string, string> = {}) => {
      const html = await (await fetch(`${server.origin}/feed/photo/1`, { headers })).text();
      const slots = /<script id="__farm_route_slots_data__"[^>]*>([^<]*)<\/script>/.exec(html);
      const payload = JSON.parse(slots?.[1] ?? "[]") as Array<{
        pattern: string;
        interception: boolean;
      }>;
      return { html, interceptions: payload.filter((slot) => slot.interception) };
    };
    // Opened from /feed, the response carries the modal for the browser to show over /feed.
    expect((await photo({ "X-Farm-Intercept-From": "/feed" })).interceptions).toEqual([
      expect.objectContaining({ pattern: "/feed/photo/[id]" }),
    ]);
    const direct = await photo();
    expect(direct.interceptions).toEqual([]);
    expect(direct.html).toContain("full photo <!-- -->1");
  } finally {
    await server.stop();
  }
}, 120_000);
