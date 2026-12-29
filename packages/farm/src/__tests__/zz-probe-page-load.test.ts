// @vitest-environment node
// Temporary probe: loads the real built app in fresh browsers and keeps the protocol log of a hang.
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "@playwright/test";
import { it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import * as fixture from "./production-prebuilt-ssr-fixture";

const out = process.env.PROBE_OUT!;
const id = process.env.PROBE_ID!;
// Playwright runs in this process, so its connection can be tapped for the exact wire order.
const playwrightRequire = createRequire(createRequire(import.meta.url).resolve("@playwright/test"));
const coreDir = path.dirname(
  createRequire(playwrightRequire.resolve("playwright/package.json")).resolve("playwright-core/package.json"),
);
const { CRConnection } = playwrightRequire(path.join(coreDir, "lib/server/chromium/crConnection.js"));
let wire: string[] = [];
let wireStart = 0;
const brief = (method: string | undefined, params: any) =>
  method && /^(Fetch|Network|Page\.(navigate|frame|lifecycle|load|domContent|createIsolated)|Target\.(attached|detached))/.test(method)
    ? JSON.stringify(params ?? {}, (key, value) =>
        /^(headers|responseHeaders|body|timing|securityDetails|associatedCookies|postData|initiator|clientSecurityState|connectTiming|siteHasCookieInOtherPartition|headersText|policyContainer|targetInfo)$/.test(key) ? undefined : value,
      ).slice(0, 420)
    : "";
const tap = (line: string) => void wire.push(`${(performance.now() - wireStart).toFixed(1)} ${line}`);
const rawSend = CRConnection.prototype._rawSend;
CRConnection.prototype._rawSend = function (sessionId: string, method: string, params: unknown) {
  const id = rawSend.call(this, sessionId, method, params);
  tap(`--> #${id} ${method} ${brief(method, params)}`);
  return id;
};
const onMessage = CRConnection.prototype._onMessage;
CRConnection.prototype._onMessage = function (message: any) {
  tap(message.id ? `<-- #${message.id} ${message.error ? JSON.stringify(message.error) : "ok"}` : `<-- ${message.method} ${brief(message.method, message.params)}`);
  return onMessage.call(this, message);
};
const say = (line: string) => fs.appendFile(path.join(out, `summary.${id}.txt`), `${line}\n`);

async function app(react: 18 | 19) {
  const root = await fixture.createProductionFixture();
  if (react === 18) await fixture.linkReact18(root);
  await fs.writeFile(
    path.join(root, "src/app/content.tsx"),
    `export default function Content() { return <p id="unicode-reveal">stream complete</p>; }`,
  );
  await fs.writeFile(
    path.join(root, "src/app/page.tsx"),
    `import React, { lazy, Suspense } from "react";
export const dynamic = "force-dynamic";
const Content = lazy(() => import("./content"));
export default function Page() { return <main><p>İstanbul 🌱</p><Suspense fallback={<p id="unicode-loading">loading</p>}><Content /></Suspense></main>; }`,
  );
  const config = await resolveConfig(
    { root, srcDir: "src", images: { provider: "none" }, telemetry: false, generateBuildId: () => "probe" },
    "production",
  );
  await build(config, { root, preset: "node-server" });
  return path.join(root, ".farm/.output/server");
}

it("probe", async () => {
  const servers = { 18: await app(18), 19: await app(19) };
  const variants = [
    { react: 19, route: "times" },
    { react: 19, route: "keep" },
    { react: 18, route: "times" },
    { react: 18, route: "keep" },
  ] as const;
  const stats = new Map<string, { ran: number; hung: number; max: number }>();
  const executablePath = (await fixture.resolveInstalledChromiumExecutable())!;
  const end = Date.now() + Number(process.env.PROBE_MS);
  for (let i = 0; Date.now() < end; i++) {
    const variant = variants[i % variants.length]!;
    const name = `react${variant.react}-${variant.route}`;
    const stat = stats.get(name) ?? { ran: 0, hung: 0, max: 0 };
    stats.set(name, stat);
    await fixture.runProductionRequest(servers[variant.react], async (response) => {
      const html = await response.text();
      wire = [];
      wireStart = performance.now();
      const browser = await chromium.launch({ headless: true, executablePath });
      const open = new Map<unknown, string>();
      try {
        if (i === 0) await say(`browser ${browser.version()}`);
        const page = await browser.newPage();
        page.on("request", (request) => open.set(request, request.url()));
        page.on("requestfinished", (request) => open.delete(request));
        page.on("requestfailed", (request) => open.delete(request));
        const headers = Object.fromEntries(response.headers);
        delete headers["content-encoding"];
        delete headers["content-length"];
        const body = { status: response.status, headers, body: html };
        let served = false;
        if (variant.route === "times") {
          await page.route(response.url, (route) => route.fulfill(body), { times: 1 });
        } else if (variant.route === "keep") {
          await page.route(response.url, (route) => {
            if (served) return route.continue();
            served = true;
            return route.fulfill(body);
          });
        }
        const start = performance.now();
        await page.goto(response.url, { timeout: 12_000 });
        if (i === 0) await fs.writeFile(path.join(out, `ok.${id}.log`), wire.join("\n"));
        stat.max = Math.max(stat.max, performance.now() - start);
      } catch (error) {
        stat.hung++;
        tap("GOTO FAILED");
        await say(`HANG ${name} #${i} open=[${[...open.values()].join()}] ${String(error).split("\n")[0]}`);
        await fs.writeFile(path.join(out, `hang.${id}.${i}.${name}.log`), wire.join("\n"));
      } finally {
        await browser.close();
      }
    });
    stat.ran++;
    if (i % 100 === 99) await say(`${i + 1}: ${JSON.stringify(Object.fromEntries(stats))}`);
  }
  await say(`END ${JSON.stringify(Object.fromEntries(stats))}`);
}, 3_000_000);
