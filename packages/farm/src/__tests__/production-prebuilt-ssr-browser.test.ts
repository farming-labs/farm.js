// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { reviveDeferredData, type DeferredSettlements } from "../deferred";
import { startProductionServer } from "./production-server";
import {
  createProductionFixture,
  linkReact18,
  resolveInstalledChromiumExecutable,
  runProductionRequest,
} from "./production-prebuilt-ssr-fixture";

// Every test here has a browser half that runs only where Chromium is installed. CI's Test job has no
// Chromium, so ci.yml runs this file again in a job that does. Keep a test without a browser half in
// another production-prebuilt-ssr file: here it would run twice.
describe("production prebuilt SSR output", () => {
  it("runs Farm's scripts and blocks injected ones in the browser under a nonce CSP", async () => {
    const executablePath = await resolveInstalledChromiumExecutable();
    if (!executablePath) return;
    const root = await createProductionFixture();
    try {
      await fs.mkdir(path.join(root, "src", "components"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "components", "counter.tsx"),
        `
"use client";
import { useEffect, useState } from "react";
export default function Counter() {
  const [count, setCount] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return <button data-counter data-hydrated={hydrated ? "true" : "false"} onClick={() => setCount((value) => value + 1)}>count:{count}</button>;
}`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "content.tsx"),
        `export default function Content() { return <p id="nonce-reveal">revealed</p>; }`,
      );
      // A revalidated page: shared caches may keep it, so every response must
      // still carry its own nonce on Farm's scripts.
      await fs.mkdir(path.join(root, "src", "app", "isr"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "isr", "page.tsx"),
        `
import Counter from "../../components/counter";
export const revalidate = 60;
export default function Page() {
  return (
    <main>
      <div dangerouslySetInnerHTML={{ __html: '<script>window.pwned="isr"</script>' }} />
      <Counter />
    </main>
  );
}`,
      );
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `
import React, { lazy, Suspense } from "react";
import { getCspNonce } from "@farm.js/core";
import Counter from "../components/counter";
export const dynamic = "force-dynamic";
const Content = lazy(() => import("./content"));
export default async function Page({ searchParams }) {
  const { bio = "" } = await searchParams;
  return (
    <main>
      <script nonce={getCspNonce()} dangerouslySetInnerHTML={{ __html: "window.appReady=true" }} />
      <div dangerouslySetInnerHTML={{ __html: bio }} />
      <Counter />
      <Suspense fallback={<p id="nonce-loading">loading</p>}><Content /></Suspense>
    </main>
  );
}`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          generateBuildId: () => "production-csp-nonce-browser-test",
          security: { csp: { nonce: true, policy: "default-src 'self'; script-src 'self'" } },
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      await runProductionRequest(
        path.join(root, ".farm", ".output", "server"),
        async (response) => {
          expect(response.status).toBe(200);
          const browser = await chromium.launch({ headless: true, executablePath });
          try {
            const page = await browser.newPage();
            const violations: string[] = [];
            page.on("console", (message) => {
              if (/Content Security Policy/.test(message.text())) violations.push(message.text());
            });
            // The server HTML shows the counter and the streamed content before React hydrates
            // the page, and a click before then is lost. Click once the counter has mounted.
            const counter = page.locator("[data-counter]");
            const clickCounter = async () => {
              await expect
                .poll(() => counter.getAttribute("data-hydrated"), { timeout: 15_000 })
                .toBe("true");
              await counter.click();
              await expect.poll(() => counter.textContent()).toBe("count:1");
            };
            const bio = encodeURIComponent(
              '<script>window.pwned="script"</script>' +
                '<script nonce="guess">window.pwned="guessed"</script>',
            );
            await page.goto(new URL(`/?bio=${bio}`, response.url).toString());
            await page.locator("#nonce-reveal").waitFor({ state: "visible" });
            await clickCounter();
            expect(await page.evaluate(() => (window as any).appReady)).toBe(true);
            expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
            expect(violations.length).toBeGreaterThanOrEqual(2);

            const isrNonces: string[] = [];
            for (let visit = 0; visit < 2; visit++) {
              const isr = await page.goto(new URL("/isr", response.url).toString());
              const policy = isr!.headers()["content-security-policy"] ?? "";
              const nonce = policy.match(/'nonce-([^']+)'/)?.[1];
              const isrHtml = await isr!.text();
              // Farm's executable scripts; the injected one is checked below.
              const tags = Array.from(
                isrHtml.matchAll(/<script\b[^>]*>(?!window\.pwned)/gi),
                ([tag]) => tag,
              );
              expect(nonce).toBeTruthy();
              expect(isr!.headers()["cache-control"]).toContain("s-maxage=60");
              isrNonces.push(nonce!);
              for (const tag of tags) {
                if (tag.includes("application/json")) continue;
                expect(tag).toContain(`nonce="${nonce}"`);
              }
              expect(tags.length).toBeGreaterThanOrEqual(2);
              expect(isrHtml).toContain('<script>window.pwned="isr"</script>');
              await clickCounter();
              expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
            }
            expect(isrNonces[1]).not.toBe(isrNonces[0]);
          } finally {
            await browser.close();
          }
        },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([
    { label: "React 18", useReact18: true },
    { label: "React 19", useReact18: false },
  ])(
    "preserves Unicode full-document Suspense output with $label",
    async ({ useReact18 }) => {
      const root = await createProductionFixture();
      try {
        if (useReact18) await linkReact18(root);
        await fs.writeFile(
          path.join(root, "src", "app", "content.tsx"),
          `
export default function Content() { return <p id="unicode-reveal">stream complete</p>; }
`,
        );
        await fs.writeFile(
          path.join(root, "src", "app", "page.tsx"),
          `
import React, { lazy, Suspense } from "react";
export const dynamic = "force-dynamic";
const Content = lazy(() => import("./content"));
export default function Page() {
  return <main><p>İstanbul 🌱</p><Suspense fallback={<p id="unicode-loading">loading</p>}><Content /></Suspense></main>;
}`,
        );
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            telemetry: false,
            generateBuildId: () => "production-unicode-document-test",
          },
          "production",
        );
        await build(config, { root, preset: "node-server" });
        await runProductionRequest(
          path.join(root, ".farm", ".output", "server"),
          async (response) => {
            expect(response.status).toBe(200);
            const html = await response.text();
            expect(html).toContain("İstanbul 🌱");
            expect(html).toContain('id="unicode-loading"');
            expect(html).toContain('id="unicode-reveal"');
            expect(html).toContain("$RC");
            expect(html.match(/<html\b/gi)).toHaveLength(1);
            expect(html.slice(html.lastIndexOf("</html>") + 7).trim()).toBe("");
            expect(html.indexOf('id="unicode-reveal"')).toBeLessThan(html.lastIndexOf("</body>"));
            const executablePath = await resolveInstalledChromiumExecutable();
            if (executablePath) {
              const browser = await chromium.launch({ headless: true, executablePath });
              try {
                const page = await browser.newPage();
                const errors: string[] = [];
                page.on("pageerror", (error) => errors.push(error.message));
                const headers = Object.fromEntries(response.headers);
                delete headers["content-encoding"];
                delete headers["content-length"];
                // Inspect this first, suspended response, not a second render with
                // an already-resolved lazy import. Assets still use the real server.
                // Without `times: 1`: Playwright turns interception off once no route is left,
                // which is while the page requests its script. Chromium 145 can lose a request
                // made at that moment, and the load event then never fires.
                await page.route(response.url, (route) =>
                  route.fulfill({
                    status: response.status,
                    headers,
                    body: html,
                  }),
                );
                await page.goto(response.url);
                await page.locator("#unicode-reveal").waitFor({ state: "visible" });
                expect(await page.locator("#unicode-loading").count()).toBe(0);
                expect(await page.locator("#unicode-reveal").textContent()).toBe("stream complete");
                expect(errors).toEqual([]);
              } finally {
                await browser.close();
              }
            }
          },
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("holds a submit made before a production page hydrates and stops holding once it has", async () => {
    const root = await createProductionFixture();
    try {
      await fs.mkdir(path.join(root, "src", "app", "hold"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "hold", "page.tsx"),
        `
"use client";
import { useState } from "react";
export default function HoldPage() {
  const [submitted, setSubmitted] = useState("");
  return (
    <main>
      <form
        id="hold-form"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted(String(new FormData(event.currentTarget).get("name")));
        }}
      >
        <input name="name" defaultValue="wheat" />
        <button id="hold-submit" type="submit">Save</button>
      </form>
      <p id="hold-result">{submitted}</p>
      <a id="hold-next-link" href="/hold-next">Next</a>
    </main>
  );
}`,
      );
      await fs.mkdir(path.join(root, "src", "app", "hold-next"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "hold-next", "page.tsx"),
        `
"use client";
import { useState } from "react";
export default function HoldNextPage() {
  const [count, setCount] = useState(0);
  return <button id="hold-next-count" onClick={() => setCount(count + 1)}>{count}</button>;
}`,
      );
      await fs.mkdir(path.join(root, "src", "app", "static-form"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "app", "static-form", "page.tsx"),
        `export default function Page() { return <form><input name="q" /></form>; }`,
      );
      const config = await resolveConfig(
        { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        // The hold runs from the head, before the page's markup can be clicked. A page nothing
        // hydrates over has nothing to replay a held submit, so it holds none.
        const hydrating = await (await fetch(`${production.origin}/hold`)).text();
        const head = hydrating.slice(0, hydrating.indexOf("</head>"));
        expect(head).toContain("__FARM_PREHYDRATION_CLICK_QUEUE__");
        const serverOnly = await (await fetch(`${production.origin}/static-form`)).text();
        expect(serverOnly).not.toContain("__FARM_PREHYDRATION_CLICK_QUEUE__");

        const executablePath = await resolveInstalledChromiumExecutable();
        if (!executablePath) return;
        const browser = await chromium.launch({ headless: true, executablePath });
        try {
          const page = await browser.newPage();
          const navigations: string[] = [];
          page.on("request", (request) => {
            if (request.isNavigationRequest()) navigations.push(request.url());
          });
          // Keep every script waiting until the submit is made, so the page cannot hydrate first.
          let releaseScripts!: () => void;
          const scriptsReleased = new Promise<void>((resolve) => {
            releaseScripts = resolve;
          });
          await page.route("**/*", async (route) => {
            if (route.request().resourceType() === "script") await scriptsReleased;
            await route.continue();
          });
          await page.goto(`${production.origin}/hold`, { waitUntil: "commit" });
          await page.locator("#hold-submit").click({ noWaitAfter: true });
          releaseScripts();

          await expect
            .poll(() => page.locator("#hold-result").textContent(), { timeout: 15_000 })
            .toBe("wheat");
          expect(navigations).toEqual([`${production.origin}/hold`]);
          expect(page.url()).toBe(`${production.origin}/hold`);
          expect(await page.evaluate(() => document.documentElement.dataset.farmHydrated)).toBe(
            "true",
          );

          // The document's hold ends with the first hydration, so it keeps none of the next page's.
          await page.locator("#hold-next-link").click();
          await page.locator("#hold-next-count").waitFor();
          await page.locator("#hold-next-count").click();
          await expect
            .poll(() => page.locator("#hold-next-count").textContent(), { timeout: 5_000 })
            .toBe("1");
          expect(navigations).toEqual([`${production.origin}/hold`]);
        } finally {
          await browser.close();
        }
      } catch (error) {
        throw new Error(`${String(error)}\nProduction output:\n${production.output()}`);
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([
    ["the default engine", undefined],
    ["islands mode", true as const],
  ])(
    "keeps what is clicked and submitted before a page a navigation opened hydrates in %s",
    async (_, serverComponents) => {
      const root = await createProductionFixture();
      try {
        const app = path.join(root, "src", "app");
        await fs.mkdir(path.join(app, "from"), { recursive: true });
        await fs.writeFile(
          path.join(app, "from", "page.tsx"),
          `export default function Page() { return <a id="open" href="/to">open</a>; }`,
        );
        await fs.mkdir(path.join(app, "to"), { recursive: true });
        await fs.writeFile(
          path.join(app, "to", "page.tsx"),
          `
"use client";
import { useState } from "react";
export default function Page() {
  const [count, setCount] = useState(0);
  const [saved, setSaved] = useState("");
  return (
    <main>
      <button id="count" onClick={() => setCount(count + 1)}>{count}</button>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSaved(String(new FormData(event.currentTarget).get("name")));
        }}
      >
        <input name="name" defaultValue="wheat" />
        <button id="save">Save</button>
      </form>
      <p id="saved">{saved}</p>
    </main>
  );
}`,
        );
        const config = await resolveConfig(
          { root, srcDir: "src", images: { provider: "none" }, telemetry: false, serverComponents },
          "production",
        );
        await build(config, { root, preset: "node-server" });
        const production = await startProductionServer(
          path.join(root, ".farm", ".output", "server"),
        );
        try {
          const executablePath = await resolveInstalledChromiumExecutable();
          if (!executablePath) return;
          const browser = await chromium.launch({ headless: true, executablePath });
          try {
            const page = await browser.newPage();
            const navigations: string[] = [];
            page.on("request", (request) => {
              if (request.isNavigationRequest()) navigations.push(request.url());
            });
            await page.goto(`${production.origin}/from`, { waitUntil: "networkidle" });
            // The next page's code arrives after its HTML.
            await page.route("**/*.js", async (route) => {
              await new Promise((resolve) => setTimeout(resolve, 300));
              await route.continue();
            });
            await page.evaluate(() => {
              const observer = new MutationObserver(() => {
                const button = document.querySelector<HTMLElement>("#count");
                if (!button) return;
                observer.disconnect();
                button.click();
                button.click();
                document.querySelector<HTMLElement>("#save")!.click();
              });
              observer.observe(document, { childList: true, subtree: true });
            });
            await page.locator("#open").click();

            await expect
              .poll(() => page.locator("#saved").textContent(), { timeout: 15_000 })
              .toBe("wheat");
            expect(await page.locator("#count").textContent()).toBe("2");
            // The form never posted natively, which would load the page again.
            expect(navigations).toEqual([`${production.origin}/from`]);
            expect(page.url()).toBe(`${production.origin}/to`);
          } finally {
            await browser.close();
          }
        } catch (error) {
          throw new Error(`${String(error)}\nProduction output:\n${production.output()}`);
        } finally {
          await production.stop();
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it.each([
    ["the default engine", undefined],
    ["islands mode", true as const],
  ])(
    "runs a document layout's scripts and loads its frame once in %s",
    async (_, serverComponents) => {
      const root = await createProductionFixture();
      try {
        const app = path.join(root, "src", "app");
        // Counts each run by name.
        await fs.writeFile(
          path.join(root, "src", "runs.tsx"),
          `
const source = (name) => "(window.runs ??= {})." + name + " = (window.runs." + name + " ?? 0) + 1";
export const Run = ({ name }) => <script dangerouslySetInnerHTML={{ __html: source(name) }} />;`,
        );
        await fs.writeFile(
          path.join(app, "layout.tsx"),
          `
import { Run } from "../runs";
export default function Layout({ children }) {
  return (
    <html>
      <body>
        <Run name="top" />
        <header><Run name="header" /><a id="one" href="/one">one</a><a id="two" href="/two">two</a></header>
        <iframe id="frame" src="/frame" title="chat" />
        {children}
        <Run name="end" />
      </body>
    </html>
  );
}`,
        );
        for (const name of ["one", "two"]) {
          await fs.mkdir(path.join(app, name), { recursive: true });
          await fs.writeFile(
            path.join(app, name, "page.tsx"),
            `
import { Run } from "../../runs";
export default function Page() { return <main><h1>${name}</h1><Run name="page" /></main>; }`,
          );
        }
        // One page that hydrates, so the app has the router that keeps shared layouts.
        await fs.mkdir(path.join(app, "client"), { recursive: true });
        await fs.writeFile(
          path.join(app, "client", "page.tsx"),
          `"use client";\nexport default function Page() { return <button>client</button>; }`,
        );
        const config = await resolveConfig(
          { root, srcDir: "src", images: { provider: "none" }, telemetry: false, serverComponents },
          "production",
        );
        await build(config, { root, preset: "node-server" });
        const production = await startProductionServer(
          path.join(root, ".farm", ".output", "server"),
        );
        try {
          const executablePath = await resolveInstalledChromiumExecutable();
          if (!executablePath) return;
          const browser = await chromium.launch({ headless: true, executablePath });
          try {
            const page = await browser.newPage();
            const documents: string[] = [];
            await page.route("**/frame", (route) =>
              route.fulfill({ contentType: "text/html", body: "<p>chat</p>" }),
            );
            page.on("request", (request) => {
              if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
            });
            await page.goto(`${production.origin}/one`, { waitUntil: "networkidle" });
            const runs = () => page.evaluate(() => (window as any).runs);
            expect(await runs()).toEqual({ top: 1, header: 1, page: 1, end: 1 });

            for (const [index, name] of ["two", "one", "two"].entries()) {
              await page.locator(`#${name}`).click();
              await expect
                .poll(() => page.locator("h1").textContent(), { timeout: 15_000 })
                .toBe(name);
              // The page's own script runs with the page. The layout stayed, so its scripts do not.
              await expect.poll(runs).toEqual({ top: 1, header: 1, page: index + 2, end: 1 });
            }
            await page.waitForLoadState("networkidle");
            expect(documents).toEqual(["/one", "/frame"]);
          } finally {
            await browser.close();
          }
        } catch (error) {
          throw new Error(`${String(error)}\nProduction output:\n${production.output()}`);
        } finally {
          await production.stop();
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("runs a client page's server actions in an app without islands", async () => {
    const root = await createProductionFixture();
    try {
      const app = path.join(root, "src", "app");
      await fs.writeFile(
        path.join(root, "src", "actions.ts"),
        `
"use server";
import { redirect } from "@farm.js/core/navigation";
export async function save(previous, form) { return "saved " + form.get("name"); }
export async function leave() { redirect("/done"); }`,
      );
      // The only client component of the app is a page, which is no island.
      await fs.mkdir(path.join(app, "note"), { recursive: true });
      await fs.writeFile(
        path.join(app, "note", "page.tsx"),
        `
"use client";
import { useActionState, useState } from "react";
import { leave, save } from "../../actions";
export default function Page() {
  const [count, setCount] = useState(0);
  const [message, action] = useActionState(save, "none");
  return (
    <main>
      <button id="count" onClick={() => setCount(count + 1)}>{count}</button>
      <form action={action}><input name="name" defaultValue="wheat" /><button id="save">Save</button></form>
      <p id="message">{message}</p>
      <button id="leave" onClick={() => leave()}>Leave</button>
    </main>
  );
}`,
      );
      await fs.mkdir(path.join(app, "done"), { recursive: true });
      await fs.writeFile(
        path.join(app, "done", "page.tsx"),
        `export default function Page() { return <h1>done</h1>; }`,
      );
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          serverComponents: true,
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const executablePath = await resolveInstalledChromiumExecutable();
        if (!executablePath) return;
        const browser = await chromium.launch({ headless: true, executablePath });
        try {
          const page = await browser.newPage();
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          const documents: string[] = [];
          page.on("request", (request) => {
            if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
          });
          await page.goto(`${production.origin}/note`, { waitUntil: "networkidle" });
          await page.locator("#count").click();
          await page.locator("#save").click();
          await expect
            .poll(() => page.locator("#message").textContent(), { timeout: 15_000 })
            .toBe("saved wheat");
          expect(await page.locator("#count").textContent()).toBe("1");

          await page.locator("#leave").click();
          await expect
            .poll(() => page.locator("h1").textContent(), { timeout: 15_000 })
            .toBe("done");
          expect(new URL(page.url()).pathname).toBe("/done");
          expect(documents).toEqual(["/note"]);
          expect(errors).toEqual([]);
        } finally {
          await browser.close();
        }
      } catch (error) {
        throw new Error(`${String(error)}\nProduction output:\n${production.output()}`);
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("hydrates a client layout under a server layout in an app without islands", async () => {
    const root = await createProductionFixture();
    try {
      const app = path.join(root, "src", "app");
      await fs.writeFile(
        path.join(app, "layout.tsx"),
        `
import { Link } from "@farm.js/core";
export default function Layout({ children }) {
  return (
    <html lang="en">
      <head />
      <body>
        <nav><Link id="to-one" href="/desk/one">One</Link><Link id="to-two" href="/desk/two">Two</Link></nav>
        {children}
      </body>
    </html>
  );
}`,
      );
      // The only client component of the app is a layout, which is no island.
      await fs.mkdir(path.join(app, "desk", "one"), { recursive: true });
      await fs.mkdir(path.join(app, "desk", "two"), { recursive: true });
      await fs.writeFile(
        path.join(app, "desk", "layout.tsx"),
        `
"use client";
import { useState } from "react";
export default function Layout({ children }) {
  const [count, setCount] = useState(0);
  return <section><button id="count" onClick={() => setCount(count + 1)}>{count}</button>{children}</section>;
}`,
      );
      for (const name of ["one", "two"]) {
        await fs.writeFile(
          path.join(app, "desk", name, "page.tsx"),
          `export default function Page() { return <h1>${name}</h1>; }`,
        );
      }
      const config = await resolveConfig(
        {
          root,
          srcDir: "src",
          images: { provider: "none" },
          telemetry: false,
          serverComponents: true,
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const executablePath = await resolveInstalledChromiumExecutable();
        if (!executablePath) return;
        const browser = await chromium.launch({ headless: true, executablePath });
        try {
          const page = await browser.newPage();
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          page.on("console", (message) => {
            if (message.type() === "error") errors.push(message.text());
          });
          await page.goto(`${production.origin}/desk/one`, { waitUntil: "networkidle" });
          const count = page.locator("#count");
          await count.click();
          await expect.poll(() => count.textContent(), { timeout: 15_000 }).toBe("1");

          // The next page keeps the layout, with its state.
          await page.locator("#to-two").click();
          await expect
            .poll(() => page.locator("h1").textContent(), { timeout: 15_000 })
            .toBe("two");
          expect(await count.textContent()).toBe("1");
          await count.click();
          expect(await count.textContent()).toBe("2");
          expect(errors).toEqual([]);
        } finally {
          await browser.close();
        }
      } catch (error) {
        throw new Error(`${String(error)}\nProduction output:\n${production.output()}`);
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it.each([
    ["the default engine", undefined],
    ["islands mode", true],
  ] as const)(
    "shows the streamed content of each page below a client root layout in %s",
    async (_, serverComponents) => {
      const root = await createProductionFixture();
      try {
        const app = path.join(root, "src", "app");
        await fs.writeFile(
          path.join(app, "layout.tsx"),
          `
"use client";
import { useState } from "react";
import { Link } from "@farm.js/core";
import { useRouter } from "@farm.js/core/navigation";
export default function Layout({ children }) {
  const [count, setCount] = useState(0);
  const router = useRouter();
  return (
    <section>
      <button id="count" onClick={() => setCount(count + 1)}>{count}</button>
      <button id="refresh" onClick={() => router.refresh()}>Refresh</button>
      <Link id="to-one" href="/one">One</Link>
      <Link id="to-two" href="/two">Two</Link>
      <Link id="to-styled" href="/styled">Styled</Link>
      {children}
    </section>
  );
}`,
        );
        const page = (name: string, link: string) => `
import { Suspense } from "react";
export const dynamic = "force-dynamic";
let renders = 0;
async function Data() {
  await new Promise((resolve) => setTimeout(resolve, 100));
  return <>${link}<p id="data">${name} {String(++renders)}</p></>;
}
export default function Page() {
  return <main><Suspense fallback={<p>Loading</p>}><Data /></Suspense></main>;
}`;
        for (const [name, link] of [
          ["one", ""],
          ["two", ""],
          // Content with a stylesheet of its own, which React waits for.
          ["styled", '<link rel="stylesheet" href="/late.css" precedence="default" />'],
        ]) {
          await fs.mkdir(path.join(app, name!), { recursive: true });
          await fs.writeFile(path.join(app, name!, "page.tsx"), page(name!, link!));
        }
        await fs.mkdir(path.join(root, "public"), { recursive: true });
        await fs.writeFile(path.join(root, "public", "late.css"), "#data { color: rgb(1, 2, 3); }");
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            telemetry: false,
            serverComponents,
          },
          "production",
        );
        await build(config, { root, preset: "node-server" });
        const production = await startProductionServer(
          path.join(root, ".farm", ".output", "server"),
        );
        try {
          const executablePath = await resolveInstalledChromiumExecutable();
          if (!executablePath) return;
          const browser = await chromium.launch({ headless: true, executablePath });
          try {
            const page = await browser.newPage();
            const documents: string[] = [];
            page.on("request", (request) => {
              if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
            });
            const data = page.locator("#data");
            const shows = (text: string) =>
              expect
                .poll(() => data.textContent({ timeout: 1_000 }).catch(() => ""), {
                  timeout: 15_000,
                })
                .toBe(text);
            await page.goto(`${production.origin}/one`, { waitUntil: "networkidle" });
            await shows("one 1");
            await page.locator("#count").click();

            // The layout stays, with its state, and takes the next page.
            await page.locator("#to-two").click();
            await shows("two 1");
            await page.locator("#refresh").click();
            await shows("two 2");
            await page.locator("#to-one").click();
            await shows("one 2");
            expect(await page.locator("#count").textContent()).toBe("1");

            // The refresh dropped the copy that the link had fetched with the first page.
            await page.locator("#to-styled").click();
            await shows("styled 2");
            expect(await data.evaluate((element) => getComputedStyle(element).color)).toBe(
              "rgb(1, 2, 3)",
            );
            await page.locator("#refresh").click();
            await shows("styled 3");
            expect(await page.locator("#count").textContent()).toBe("1");
            expect(documents).toEqual(["/one"]);
          } finally {
            await browser.close();
          }
        } catch (error) {
          throw new Error(`${String(error)}\nProduction output:\n${production.output()}`);
        } finally {
          await production.stop();
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("shows the streamed content of each page in an app without client components", async () => {
    const root = await createProductionFixture();
    try {
      const app = path.join(root, "src", "app");
      await fs.writeFile(
        path.join(app, "layout.tsx"),
        `
export default function Layout({ children }) {
  return (
    <section>
      <script dangerouslySetInnerHTML={{ __html: "window.layoutRuns = (window.layoutRuns || 0) + 1" }} />
      <a id="to-one" href="/one">One</a>
      <a id="to-two" href="/two">Two</a>
      <a id="to-styled" href="/styled">Styled</a>
      {children}
    </section>
  );
}`,
      );
      await fs.writeFile(
        path.join(app, "page.tsx"),
        `export default function Page() { return <main id="home">Home</main>; }`,
      );
      for (const [name, link] of [
        ["one", ""],
        ["two", ""],
        // Content with a stylesheet of its own, which React waits for.
        ["styled", '<link rel="stylesheet" href="/late.css" precedence="default" />'],
      ]) {
        await fs.mkdir(path.join(app, name!), { recursive: true });
        await fs.writeFile(
          path.join(app, name!, "page.tsx"),
          `
import { Suspense } from "react";
export const dynamic = "force-dynamic";
async function Data() {
  await new Promise((resolve) => setTimeout(resolve, 100));
  return <>${link}<p id="data">${name} data</p></>;
}
export default function Page() {
  return <main><Suspense fallback={<p>Loading</p>}><Data /></Suspense></main>;
}`,
        );
      }
      await fs.mkdir(path.join(root, "public"), { recursive: true });
      await fs.writeFile(path.join(root, "public", "late.css"), "#data { color: rgb(1, 2, 3); }");
      const config = await resolveConfig(
        { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const executablePath = await resolveInstalledChromiumExecutable();
        if (!executablePath) return;
        const browser = await chromium.launch({ headless: true, executablePath });
        try {
          const page = await browser.newPage();
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          const documents: string[] = [];
          page.on("request", (request) => {
            if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname);
          });
          // The first document streams nothing, so it brings none of React's scripts.
          await page.goto(`${production.origin}/`, { waitUntil: "networkidle" });
          for (const name of ["one", "two", "one", "styled"]) {
            await page.locator(`#to-${name}`).click();
            // The visible page: React's hidden copy of the content is outside <main>.
            await expect
              .poll(() => page.locator("main").textContent(), { timeout: 15_000 })
              .toBe(`${name} data`);
          }
          expect(
            await page.locator("#data").evaluate((element) => getComputedStyle(element).color),
          ).toBe("rgb(1, 2, 3)");
          // A navigation doesn't run the layout's own script again.
          expect(await page.evaluate(() => (window as any).layoutRuns)).toBe(1);
          expect(documents).toEqual(["/"]);
          expect(errors).toEqual([]);
        } finally {
          await browser.close();
        }
      } catch (error) {
        throw new Error(`${String(error)}\nProduction output:\n${production.output()}`);
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("sends a hydrating page only its own CSS beside the app's, before and after navigation", async () => {
    const root = await createProductionFixture();
    try {
      const app = path.join(root, "src", "app");
      await fs.writeFile(path.join(app, "globals.css"), ".global-rule { color: rgb(1, 1, 1); }\n");
      await fs.writeFile(path.join(app, "shared.css"), ".shared-rule { color: rgb(2, 2, 2); }\n");
      // Hydrating pages and root layout, whose stylesheets reach the client build.
      await fs.writeFile(
        path.join(app, "layout.tsx"),
        `
"use client";
import "./shared.css";
export default function RootLayout({ children }) {
  return <html><body><a id="to-styled" href="/styled">styled</a><div style={{ height: 360 }}>{children}</div></body></html>;
}`,
      );
      await fs.writeFile(
        path.join(app, "page.tsx"),
        `"use client";\nexport default function Page() { return <main id="home">home</main>; }`,
      );
      await fs.mkdir(path.join(app, "styled"), { recursive: true });
      await fs.writeFile(
        path.join(app, "styled", "styled.css"),
        ".styled-rule { color: rgb(3, 3, 3); margin: 0; height: 100%; }\n",
      );
      await fs.writeFile(
        path.join(app, "styled", "page.tsx"),
        `
"use client";
import "../shared.css";
import "./styled.css";
export default function Page() { return <p id="styled" className="styled-rule">styled</p>; }`,
      );
      const config = await resolveConfig(
        { root, srcDir: "src", images: { provider: "none" }, telemetry: false },
        "production",
      );
      await build(config, { root, preset: "node-server" });

      // The app's stylesheet holds globals.css and what the root layout imports, shared or not.
      const client = path.join(root, ".farm", "client");
      const appCss = await fs.readFile(path.join(client, "farm-client.css"), "utf8");
      expect(appCss).toContain(".global-rule");
      expect(appCss).toContain(".shared-rule");
      expect(appCss).not.toContain(".styled-rule");
      const stylesheets = (html: string) =>
        [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((match) => match[1]!);

      const production = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        const home = stylesheets(await (await fetch(`${production.origin}/`)).text());
        expect(home).toHaveLength(1);
        expect(home[0]).toMatch(/^\/assets\/farm-client-h[0-9a-f]+\.css$/);
        const styled = stylesheets(await (await fetch(`${production.origin}/styled`)).text());
        expect(styled).toHaveLength(2);
        expect(styled[0]).toBe(home[0]);
        const pageCss = await fs.readFile(path.join(client, styled[1]!), "utf8");
        expect(pageCss).toContain(".styled-rule");
        expect(pageCss).not.toContain(".shared-rule");

        const executablePath = await resolveInstalledChromiumExecutable();
        if (!executablePath) return;
        const browser = await chromium.launch({ headless: true, executablePath });
        try {
          // Styled by the HTML alone, before any script runs.
          const noScript = await browser.newPage({ javaScriptEnabled: false });
          await noScript.goto(`${production.origin}/styled`);
          expect(
            await noScript.locator("#styled").evaluate((el) => getComputedStyle(el).color),
          ).toBe("rgb(3, 3, 3)");
          // Percentage height resolves against the layout, both in HTML and after navigation.
          expect(await noScript.locator("#styled").evaluate((el) => el.clientHeight)).toBe(360);

          // A client navigation adds the page's stylesheet once, and the app's not again.
          const page = await browser.newPage();
          const documents: string[] = [];
          page.on("request", (request) => {
            if (request.isNavigationRequest()) documents.push(request.url());
          });
          await page.goto(`${production.origin}/`, { waitUntil: "networkidle" });
          await page.locator("#to-styled").click();
          await expect
            .poll(() =>
              page
                .locator("#styled")
                .evaluate((el) => getComputedStyle(el).color)
                .catch(() => null),
            )
            .toBe("rgb(3, 3, 3)");
          expect(await page.locator("#styled").evaluate((el) => el.clientHeight)).toBe(360);
          expect(documents).toEqual([`${production.origin}/`]);
          const linked = await page.evaluate(() =>
            [...document.querySelectorAll('link[rel="stylesheet"]')].map(
              (link) => new URL((link as HTMLLinkElement).href).pathname,
            ),
          );
          expect(linked).toEqual(styled);
        } finally {
          await browser.close();
        }
      } finally {
        await production.stop();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("hydrates defer() route data from the first document's settled snapshot", async () => {
    // Both document shapes stream through different tails: a root layout that
    // renders <html> itself, and one that leaves the document to Farm.
    for (const layout of [
      "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
      'export default function Layout({ children }) { return <div id="app">{children}</div>; }',
    ]) {
      const root = await createProductionFixture();
      try {
        await fs.writeFile(path.join(root, "src", "app", "layout.tsx"), layout);
        await fs.mkdir(path.join(root, "src", "components"), { recursive: true });
        await fs.writeFile(
          path.join(root, "src", "components", "deferred-page.tsx"),
          `
"use client";
import { Component, Suspense, use, useEffect, useState } from "react";

function Value({ label, value }) {
  return <li data-deferred={label}>{label}:{String(use(value))}</li>;
}

class Failure extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <li data-deferred-failed={this.props.label}>{this.props.label}:failed</li> : this.props.children;
  }
}

export function DeferredPage({ data }) {
  const [hydrated, setHydrated] = useState(false);
  const [count, setCount] = useState(0);
  useEffect(() => setHydrated(true), []);
  return (
    <main data-hydrated={String(hydrated)}>
      <h1>{data.title}</h1>
      <button data-count onClick={() => setCount((value) => value + 1)}>count:{count}</button>
      <ul>
        <Suspense fallback={<li>ready-loading</li>}><Value label="ready" value={data.ready} /></Suspense>
        <Suspense fallback={<li>late-loading</li>}><Value label="late" value={data.nested.late} /></Suspense>
        <Failure label="failed">
          <Suspense fallback={<li>failed-loading</li>}><Value label="failed" value={data.failed} /></Suspense>
        </Failure>
      </ul>
    </main>
  );
}
`.trim(),
        );
        await fs.writeFile(
          path.join(root, "src", "farm.routes.tsx"),
          `
import { createRoute, defer, defineRoutes } from "@farm.js/core";
import { DeferredPage } from "./components/deferred-page";

export const DeferredRoute = createRoute("/deferred", {
  data: {
    async main() {
      return {
        title: "deferred-title",
        ready: defer(Promise.resolve("ready-value")),
        nested: {
          late: defer(new Promise((resolve) => setTimeout(() => resolve("late-value"), 150))),
        },
        failed: defer(Promise.reject(new Error("deferred-private-failure"))),
      };
    },
  },
  component: DeferredPage,
});

export default defineRoutes(() => [DeferredRoute]);
`.trim(),
        );
        const config = await resolveConfig(
          {
            root,
            srcDir: "src",
            images: { provider: "none" },
            telemetry: false,
            generateBuildId: () => "production-deferred-hydration-test",
          },
          "production",
        );
        await build(config, { root, preset: "node-server" });

        await runProductionRequest(
          path.join(root, ".farm", ".output", "server"),
          async (response) => {
            expect(response.status).toBe(200);
            const html = await response.text();
            expect(html).toContain("deferred-title");

            // The props carry references, not the promise's JSON shape ({} or
            // React's {status,value}), and the snapshot settles each of them.
            const props = JSON.parse(
              html.match(
                /window\.__FARM_PROPS__=(.*?);window\.__FARM_INTEGRATION_API_MANIFEST__=/,
              )?.[1] ?? "null",
            );
            expect(props?.data).toEqual({
              title: "deferred-title",
              ready: { $farmDeferred: "d0" },
              nested: { late: { $farmDeferred: "d1" } },
              failed: { $farmDeferred: "d2" },
            });
            const snapshotScript = html.match(
              /<script[^>]*>window\.__FARM_DEFERRED_DATA__=(.*?);<\/script>/,
            );
            expect(snapshotScript).not.toBeNull();
            const settlements = JSON.parse(snapshotScript![1]!) as DeferredSettlements;
            expect(settlements).toEqual({
              d0: { status: "fulfilled", value: "ready-value" },
              d1: { status: "fulfilled", value: "late-value" },
              d2: {
                status: "rejected",
                error: {
                  code: "FARM_DEFERRED_DATA_ERROR",
                  message: "Deferred route data failed to load",
                },
              },
            });
            expect(html).not.toContain("deferred-private-failure");
            // Emitted once the stream has settled, ahead of the client entry.
            expect(html.indexOf("late:")).toBeLessThan(html.indexOf("__FARM_DEFERRED_DATA__"));
            expect(html.indexOf("__FARM_DEFERRED_DATA__")).toBeLessThan(
              html.lastIndexOf('<script type="module"'),
            );

            // What the browser does with them: use() receives settled promises.
            const revived = reviveDeferredData(props, settlements) as any;
            expect(revived.data.ready).toBeInstanceOf(Promise);
            await expect(revived.data.ready).resolves.toBe("ready-value");
            await expect(revived.data.nested.late).resolves.toBe("late-value");
            await expect(revived.data.failed).rejects.toThrow("Deferred route data failed to load");

            const executablePath = await resolveInstalledChromiumExecutable();
            if (!executablePath) return;
            const browser = await chromium.launch({ headless: true, executablePath });
            try {
              const page = await browser.newPage();
              const errors: string[] = [];
              page.on("pageerror", (error) => errors.push(error.message));
              page.on("console", (message) => {
                if (message.type() === "error") errors.push(message.text());
              });
              await page.goto(response.url);
              // Scoped to the page: React's hidden streamed segments hold copies until revealed.
              const main = page.locator('main[data-hydrated="true"]');
              await main.waitFor();
              await main.locator('[data-deferred="late"]').waitFor();
              expect(await main.locator('[data-deferred="ready"]').textContent()).toBe(
                "ready:ready-value",
              );
              expect(await main.locator('[data-deferred="late"]').textContent()).toBe(
                "late:late-value",
              );
              await main.locator('[data-deferred-failed="failed"]').waitFor();
              await main.locator("[data-count]").click();
              expect(await main.locator("[data-count]").textContent()).toBe("count:1");
              // React reports the rejected value it rethrows to the error boundary.
              expect(
                errors.filter((message) => !message.includes("Deferred route data failed to load")),
              ).toEqual([]);
            } finally {
              await browser.close();
            }
          },
          "/deferred",
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    }
  }, 240_000);
});
