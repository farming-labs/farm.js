// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { startProductionServer, type ProductionServer } from "./production-server";

// A swr or cache route rule hands Farm.js a request without its cookies and headers, so a
// visitor's language was never detected on the pages it covers, though it was in development.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

let root: string | undefined;
let server: ProductionServer;

async function get(pathname: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${server.origin}${pathname}`, {
    headers: { accept: "text/html", "accept-language": "en", ...headers },
    redirect: "manual",
  });
  return {
    status: response.status,
    location: response.headers.get("location"),
    stored: response.headers.get("x-cache"),
    cache: response.headers.get("cache-control"),
    body: await response.text(),
  };
}

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(packageRoot, ".tmp-swr-locale-"));
  const write = async (relativePath: string, source: string) => {
    await fs.mkdir(path.dirname(path.join(root!, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root!, relativePath), source);
  };
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await write("package.json", '{"type":"module","private":true}');
  await write("src/messages/en.json", '{"title":"English title"}');
  await write("src/messages/fr.json", '{"title":"Titre français"}');
  await write(
    "src/app/layout.tsx",
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  );
  await write(
    "src/app/news/page.tsx",
    `import { t } from "@farm.js/core/i18n/server";
export default function News() { return <main>{t("title")} {String(Math.random())}</main>; }`,
  );
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      images: { provider: "none" },
      i18n: { locales: ["en", "fr"], defaultLocale: "en" },
      routeRules: { "/news": { swr: 60 }, "/fr/news": { swr: 60 } },
    },
    "production",
  );
  await build(config, { root, preset: "node-server" });
  server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
}, 180_000);

afterAll(async () => {
  await server?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("locale detection under a swr route rule", () => {
  it.each([{ "accept-language": "fr-CA,fr;q=0.9" }, { cookie: "farm_locale=fr" }])(
    "sends a visitor to their language by %o",
    async (signal) => {
      expect((await get("/news")).body, server.output()).toContain("English title");
      expect(await get("/news", signal)).toMatchObject({ status: 307, location: "/fr/news" });
      // Another visitor still gets the page they asked for.
      expect(await get("/news")).toMatchObject({ status: 200, cache: "private, no-store" });
    },
  );

  it("still stores a page whose URL names the locale", async () => {
    const first = await get("/fr/news", { cookie: "farm_locale=en" });
    const second = await get("/fr/news");
    expect(first.body).toContain("Titre français");
    expect(second.stored).toBe("HIT");
    expect(second.body).toBe(first.body);
  });
});
