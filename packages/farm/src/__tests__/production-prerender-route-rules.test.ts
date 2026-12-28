// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { logger } from "../utils";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    roots
      .splice(0)
      .map((root) =>
        fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
      ),
  );
});

const page = (text: string) => `export default function Page() { return <main>${text}</main>; }`;

const files: Record<string, string> = {
  "package.json": '{"type":"module","private":true}',
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  "src/app/page.tsx": page("home"),
  "src/app/pricing/page.tsx": page("pricing"),
  "src/app/unlisted/page.tsx": page("unlisted"),
  "src/app/blog/[slug]/page.tsx": `export function generateStaticParams() { return [{ slug: "a" }, { slug: "b" }]; }
export default function Post({ params }) { return <main>post {params.slug}</main>; }`,
  "src/app/news/[slug]/page.tsx": `export function generateStaticParams() { return [{ slug: "a" }, { slug: "b" }]; }
export default function News({ params }) { return <main>news {params.slug}</main>; }`,
  // The page's source shows that it reads the request.
  "src/app/account/page.tsx": `import { cookies } from "@farm.js/core/headers";
export default async function Account() {
  return <main>user {(await cookies()).get("user")?.value ?? "none"}</main>;
}`,
  // Only its render shows it.
  "src/lib/visitor.ts": `import { cookies } from "@farm.js/core/headers";
export async function visitor() { return (await cookies()).get("user")?.value ?? "none"; }`,
  "src/app/greeting/page.tsx": `import { visitor } from "../../lib/visitor";
export default async function Greeting() { return <main>hello {await visitor()}</main>; }`,
  "src/app/shop/terms/page.tsx": page("terms of sale"),
  "src/app/shop/cart/page.tsx": page("cart"),
  "src/app/shop/stock/page.tsx": page("stock"),
  "src/app/shop/sale/page.tsx": page("sale"),
  "src/app/admin/page.tsx": page("admin"),
  "src/app/admin/middleware.ts": `export default function middleware(request) {
  if (!request.headers.get("cookie")?.includes("session=")) return new Response("sign in", { status: 401 });
}`,
};

const routeRules = {
  "/": { prerender: true },
  "/pricing": { render: "static" as const },
  "/blog/**": { prerender: true },
  "/news/a": { prerender: true },
  "/account": { prerender: true },
  "/greeting": { prerender: true },
  "/admin": { prerender: true },
  // More specific rules make exceptions to a wildcard.
  "/shop/**": { prerender: true },
  "/shop/cart": { prerender: false },
  "/shop/stock": { render: "dynamic" as const },
  "/shop/sale": { prerender: false, swr: 60 },
};

async function buildApp(
  preset: "node-server" | "vercel",
  options: { basePath?: string; extraFiles?: Record<string, string> } = {},
) {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-prerender-rules-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  // Junctions need no Windows privilege; the type is ignored on POSIX.
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const [file, source] of Object.entries({ ...files, ...options.extraFiles })) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  const info = vi.spyOn(logger, "info");
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      basePath: options.basePath,
      routeRules,
      images: { provider: "none" },
      telemetry: false,
    },
    "production",
  );
  await build(config, { root, preset });

  const publicDir =
    preset === "vercel"
      ? path.join(root, ".vercel", "output", "static")
      : path.join(root, ".farm", ".output", "public");
  const pages = (await fs.readdir(publicDir, { recursive: true }))
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => file.endsWith("index.html"))
    .sort();
  const log = info.mock.calls.map(([message]) => String(message)).join("\n");
  return { root, pages, log };
}

const writtenPages = [
  "blog/a/index.html",
  "blog/b/index.html",
  "index.html",
  "news/a/index.html",
  "pricing/index.html",
  "shop/terms/index.html",
];

describe("route rules that prerender pages", () => {
  it("writes the pages they name and keeps request-bound pages on the server", async () => {
    const { root, pages, log } = await buildApp("node-server");
    expect(pages).toEqual(writtenPages);
    expect(log).toContain("Keeping /admin server-handled (app middleware)");
    expect(log).toContain("Keeping /account server-handled (a route rule prerenders it, but");
    expect(log).toContain(
      "Keeping /greeting server-handled (the render read the request's headers or cookies)",
    );

    const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
    try {
      const get = async (pathname: string) => {
        const response = await fetch(`${server.origin}${pathname}`, {
          headers: { cookie: "user=ann" },
        });
        return {
          status: response.status,
          body: (await response.text()).replaceAll("<!-- -->", ""),
        };
      };
      expect((await get("/pricing")).body).toContain("pricing");
      expect((await get("/account")).body).toContain("user ann");
      expect((await get("/greeting")).body).toContain("hello ann");
      expect(await get("/admin")).toEqual({ status: 401, body: "sign in" });
    } finally {
      await server.stop();
    }
  }, 180_000);

  it("decides the same when another page is prerendered too", async () => {
    // Nitro used to prerender every ruled page then, the guarded one included.
    const { pages } = await buildApp("node-server", {
      extraFiles: {
        "src/app/terms/page.tsx": `export const dynamic = "force-static";\n${page("terms")}`,
      },
    });
    expect(pages).toEqual([...writtenPages, "terms/index.html"].sort());
  }, 180_000);

  it("writes them below the basePath, on Vercel as well", async () => {
    const { pages } = await buildApp("vercel", { basePath: "/site" });
    expect(pages).toEqual(writtenPages.map((file) => `site/${file}`));
  }, 180_000);
});
