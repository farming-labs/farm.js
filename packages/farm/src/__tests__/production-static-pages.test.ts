// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { resolveFarmStaticPagesMode } from "../nitro/static-pages";
import type { FarmStaticPagesMode } from "../types";
import { logger } from "../utils";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const files: Record<string, string> = {
  "src/app/layout.tsx":
    "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
  // Sets no rendering mode and reads nothing: written as a file.
  "src/app/page.tsx":
    "export default function Home() { return <main data-rendered-at={Date.now()}>home</main>; }",
  "src/app/about/page.tsx": `export const dynamic = "auto";
export default function About() { return <main>about</main>; }`,
  "src/app/blog/[slug]/page.tsx": `export function generateStaticParams() { return [{ slug: "a" }, { slug: "b" }]; }
export default function Post({ params }) { return <main>post {params.slug}</main>; }`,
  // The source check passes each of these. Only the render shows they read the request.
  "src/lib/locale.ts": `import { headers } from "@farm.js/core/headers";
export async function locale() { return (await headers()).get("accept-language") ?? "none"; }`,
  "src/app/greeting/page.tsx": `import { locale } from "../../lib/locale";
export default async function Greeting() { return <main>locale {await locale()}</main>; }`,
  // An auth-style helper reads cookies through Farm's current-request resolver.
  "src/lib/session.ts": `export function session() {
  const request = globalThis[Symbol.for("farm.currentRequestResolver")]?.();
  return request?.headers.get("cookie")?.includes("session=") ? "signed-in" : "guest";
}`,
  "src/app/account/page.tsx": `import { session } from "../../lib/session";
export default function Account() { return <main>account {session()}</main>; }`,
  // A read inside a Suspense boundary, after an await: the shell alone reads nothing.
  "src/components/late-visitor.tsx": `import { cookies } from "@farm.js/core/headers";
export default async function LateVisitor() {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return <p>visitor {(await cookies()).get("session")?.value ?? "guest"}</p>;
}`,
  "src/app/streamed-account/page.tsx": `import { Suspense } from "react";
import LateVisitor from "../../components/late-visitor";
export default function StreamedAccount() {
  return <main><Suspense fallback={<p>loading</p>}><LateVisitor /></Suspense></main>;
}`,
  // A boundary that reads nothing: written with its content, not its fallback.
  "src/components/late-total.tsx": `export default async function LateTotal() {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return <p>total 42</p>;
}`,
  "src/app/streamed-report/page.tsx": `import { Suspense } from "react";
import LateTotal from "../../components/late-total";
export default function StreamedReport() {
  return <main><Suspense fallback={<p>loading</p>}><LateTotal /></Suspense></main>;
}`,
  // A boundary that fails at build time would leave the file without its content.
  "src/components/late-failure.tsx": `export default async function LateFailure() {
  await new Promise((resolve) => setTimeout(resolve, 20));
  throw new Error("report service unreachable");
}`,
  "src/app/streamed-broken/page.tsx": `import { Suspense } from "react";
import LateFailure from "../../components/late-failure";
export default function StreamedBroken() {
  return <main><Suspense fallback={<p>loading</p>}><LateFailure /></Suspense></main>;
}`,
  "src/app/broken/page.tsx": `export default function Broken() { throw new Error("database unreachable"); }`,
  // Middleware may answer for it, so the build never renders it.
  "src/app/dashboard/page.tsx":
    "export default function Dashboard() { return <main>dashboard</main>; }",
  "src/app/dashboard/middleware.ts": "export default function middleware() {}",
  // Explicit modes keep their behavior.
  "src/app/live/page.tsx": `export const dynamic = "force-dynamic";
export default function Live() { return <main>live</main>; }`,
  "src/app/pinned/page.tsx": `export const dynamic = "force-static";
export default function Pinned() { return <main>pinned</main>; }`,
};

async function buildApp(
  target: "node-server" | "vercel",
  staticPages: FarmStaticPagesMode,
  options: { csp?: boolean } = {},
) {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-static-pages-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const [relativePath, source] of Object.entries({
    "package.json": '{"type":"module","private":true}',
    ...files,
  })) {
    await fs.mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await fs.writeFile(path.join(root, relativePath), source);
  }

  const info = vi.spyOn(logger, "info");
  const warn = vi.spyOn(logger, "warn");
  // The page that throws logs its error while the build renders it.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      telemetry: false,
      images: { provider: "none" },
      deploy: { target },
      experimental: { staticPages },
      ...(options.csp
        ? { security: { csp: { policy: "default-src 'self'; script-src 'self'", nonce: true } } }
        : {}),
    },
    "production",
  );
  await build(config, { root, preset: config.deploy.preset });
  const outputDir = path.resolve(root, config.deploy.outputDir);
  const publicDir = path.join(outputDir, target === "vercel" ? "static" : "public");
  const pageFile = async (pathname: string) => {
    const base = path.join(publicDir, pathname);
    for (const file of [path.join(base, "index.html"), `${base}.html`]) {
      const html = await fs.readFile(file, "utf8").catch(() => null);
      if (html !== null) return html;
    }
    return null;
  };
  return {
    outputDir,
    pageFile,
    info: info.mock.calls.map(([message]) => String(message)),
    warn: warn.mock.calls.map(([message]) => String(message)),
  };
}

const written = ["/", "/about", "/blog/a", "/blog/b", "/streamed-report", "/pinned"];
const keptOnServer = [
  "/greeting",
  "/account",
  "/streamed-account",
  "/streamed-broken",
  "/broken",
  "/dashboard",
  "/live",
];

describe("experimental.staticPages", () => {
  it("writes the pages whose render reads no request state, and serves the rest", async () => {
    const app = await buildApp("node-server", "enabled");

    for (const pathname of written) expect(await app.pageFile(pathname), pathname).not.toBeNull();
    for (const pathname of keptOnServer) expect(await app.pageFile(pathname), pathname).toBeNull();
    expect(await app.pageFile("/blog/a")).toContain("post <!-- -->a");
    const report = await app.pageFile("/streamed-report");
    expect(report).toContain("<p>total 42</p>");
    expect(report).not.toContain("loading");

    expect(app.info).toContain(
      "↪ Keeping /greeting server-handled (the render read the request's headers or cookies)",
    );
    expect(app.info).toContain(
      "↪ Keeping /account server-handled (the render read cookies through a helper, such as an auth or api client)",
    );
    expect(app.info).toContain(
      "↪ Keeping /streamed-account server-handled (the render read the request's headers or cookies)",
    );
    expect(app.info).toContain("↪ Keeping /dashboard server-handled (app middleware)");
    for (const pathname of ["/broken", "/streamed-broken"]) {
      expect(app.warn).toContainEqual(
        expect.stringContaining(
          `↪ Keeping ${pathname} server-handled: its build-time render answered 500`,
        ),
      );
    }
    expect(app.info).toContainEqual(expect.stringContaining("📄 Prerendered 5 page(s)"));

    const server = await startProductionServer(path.join(app.outputDir, "server"));
    try {
      const get = (pathname: string, headers: Record<string, string> = {}) =>
        fetch(`${server.origin}${pathname}`, { headers, redirect: "manual" });

      // The file answers, with Farm's prerender headers, every time.
      const home = await get("/");
      expect(home.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
      const homeHtml = await home.text();
      expect(homeHtml).toBe(await app.pageFile("/"));
      expect(await (await get("/")).text()).toBe(homeHtml);

      // Pages kept on the server render each visitor's request.
      const guest = await get("/account");
      expect(guest.headers.get("cache-control")).toBe("private, no-store");
      expect(await guest.text()).toContain("account <!-- -->guest");
      expect(await (await get("/account", { cookie: "session=1" })).text()).toContain(
        "account <!-- -->signed-in",
      );
      const streamed = await get("/streamed-account", { cookie: "session=alice" });
      expect(streamed.headers.get("cache-control")).toBe("private, no-store");
      expect(await streamed.text()).toContain("alice");
      expect(await (await get("/greeting", { "accept-language": "fr" })).text()).toContain(
        "locale <!-- -->fr",
      );
      expect((await get("/broken")).status).toBe(500);
    } finally {
      await server.stop();
    }
  });

  it('reports what "enabled" would do and writes no new files with "analyze"', async () => {
    const app = await buildApp("node-server", "analyze");

    expect(await app.pageFile("/pinned")).not.toBeNull();
    for (const pathname of [...written.filter((p) => p !== "/pinned"), ...keptOnServer]) {
      expect(await app.pageFile(pathname), pathname).toBeNull();
    }
    expect(app.warn).toEqual([]);
    const report = app.info.find((message) => message.startsWith("experimental.staticPages"));
    expect(report).toBe(
      [
        'experimental.staticPages ("analyze") wrote no files. With "enabled":',
        "  5 page(s) would be written as files:",
        "    /",
        "    /about",
        "    /blog/a",
        "    /blog/b",
        "    /streamed-report",
        "  6 page(s) would stay server-handled:",
        "    /account (the render read cookies through a helper, such as an auth or api client)",
        "    /broken (its build-time render answered 500)",
        "    /dashboard (app middleware)",
        "    /greeting (the render read the request's headers or cookies)",
        "    /streamed-account (the render read the request's headers or cookies)",
        "    /streamed-broken (its build-time render answered 500)",
      ].join("\n"),
    );
  });

  it('keeps the CSP nonce of the pages "analyze" leaves on the server', async () => {
    const app = await buildApp("node-server", "analyze", { csp: true });
    const server = await startProductionServer(path.join(app.outputDir, "server"));
    try {
      // The build rendered /about once; its response must not carry that render's script hashes.
      for (const request of [1, 2]) {
        const response = await fetch(`${server.origin}/about?visit=${request}`);
        const policy = response.headers.get("content-security-policy") ?? "";
        const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
        expect(nonce, policy).toBeTruthy();
        expect(policy).not.toContain("'sha256-");
        const html = await response.text();
        // Every inline script that runs carries it; JSON data blocks never run.
        const inlineScripts = [...html.matchAll(/<script(?![^>]*\s(?:src|type)=)([^>]*)>/g)];
        expect(inlineScripts.length).toBeGreaterThan(0);
        for (const [, attributes] of inlineScripts)
          expect(attributes).toContain(`nonce="${nonce}"`);
      }
    } finally {
      await server.stop();
    }
  });

  it("serves the written pages as Vercel static files", async () => {
    const app = await buildApp("vercel", "enabled");

    for (const pathname of written) expect(await app.pageFile(pathname), pathname).not.toBeNull();
    for (const pathname of keptOnServer) expect(await app.pageFile(pathname), pathname).toBeNull();
  });

  it("fails closed on a value it doesn't know", () => {
    expect(resolveFarmStaticPagesMode(undefined)).toBe("off");
    expect(resolveFarmStaticPagesMode("analyze")).toBe("analyze");
    expect(() => resolveFarmStaticPagesMode(true)).toThrow(
      '`experimental.staticPages` must be "off", "analyze" or "enabled", got true.',
    );
  });
});
