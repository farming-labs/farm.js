// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";

/**
 * Opening the URL a page already has only scrolls when that URL has a hash. A navigation that needs
 * a document load after its history entry was written left the page before it on screen.
 */
const layout = (name: string) => `export default function ${name}({ children }) {
  return (
    <html>
      <body>
        <h2>${name}</h2>
        <a href="/admin#section">admin</a>
        {children}
      </body>
    </html>
  );
}`;
const section = (space: number) =>
  `<div style={{ height: ${space} }} /><h3 id="section">section</h3><div style={{ height: 3000 }} />`;

const FILES = {
  "src/refresh.tsx": `"use client";
import { useRouter } from "@farm.js/core/navigation";
export function Refresh() {
  const router = useRouter();
  return <button onClick={() => router.refresh()}>refresh</button>;
}`,
  "src/app/layout.tsx": `export default function Root({ children }) { return children; }`,
  "src/app/api/session/route.ts": `export function POST() {
  globalThis.signedOut = false;
  return new Response(null, { status: 204 });
}
export function DELETE() {
  globalThis.signedOut = true;
  return new Response(null, { status: 204 });
}`,
  "src/app/site/layout.tsx": layout("Site"),
  "src/app/site/page.tsx": `export default function Page() { return <main><h1>home</h1>${section(1000)}</main>; }`,
  "src/app/site/login/page.tsx": `export default function Page() { return <h1>login</h1>; }`,
  "src/app/site/account/page.tsx": `import { redirect } from "@farm.js/core/navigation";
import { Refresh } from "../../../refresh";
export const dynamic = "force-dynamic";
export default function Page() {
  if (globalThis.signedOut) redirect("/site/login");
  return <main><h1>account</h1><Refresh />${section(1000)}</main>;
}`,
  "src/app/admin/layout.tsx": layout("Admin"),
  "src/app/admin/page.tsx": `export default function Page() { return <main><h1>admin</h1>${section(2000)}</main>; }`,
};

const MODES = [
  ["development", "the default mode", undefined],
  ["development", "server components", true],
  ["production", "the default mode", undefined],
  ["production", "server components", true],
] as const;

it.each(MODES)(
  "loads the document a navigation to a URL with a hash needs, in %s with %s",
  async (mode, _, serverComponents) => {
    const app = await startBrowserApp(FILES, mode, serverComponents);
    if (!app) return;
    const { tab, origin } = app;
    const shown = async () => ({
      headings: await tab.locator("h1, h2").allTextContents(),
      url: tab.url().slice(origin.length),
    });
    /** Where the section is in the window: 0 when the page is scrolled to it. */
    const sectionTop = () =>
      tab.evaluate(() =>
        Math.round(document.querySelector("#section")!.getBoundingClientRect().top),
      );

    // Another layout renders the document of this page. The link is not at the top of the window.
    await tab.goto(`${origin}/site`, { waitUntil: "networkidle" });
    await tab.evaluate(() => window.scrollTo(0, 500));
    await tab.evaluate(() => document.querySelector("a")!.click());
    await expect
      .poll(shown, { timeout: 15_000 })
      .toEqual({ headings: ["Admin", "admin"], url: "/admin#section" });
    await expect.poll(sectionTop, { timeout: 15_000 }).toBe(0);
    await tab.goBack();
    await expect
      .poll(shown, { timeout: 15_000 })
      .toEqual({ headings: ["Site", "home"], url: "/site" });

    // The server redirects a refresh once the session has ended.
    await tab.request.post(`${origin}/api/session`);
    await tab.goto(`${origin}/site/account#section`, { waitUntil: "networkidle" });
    await tab.request.delete(`${origin}/api/session`);
    await tab.locator("button").click();
    await expect
      .poll(async () => (await shown()).headings, { timeout: 15_000 })
      .toEqual(["Site", "login"]);
    expect(new URL(tab.url()).pathname).toBe("/site/login");
  },
  300_000,
);

const LOCALE_FILES = {
  "src/messages/en.json": `{ "greeting": "Hello" }`,
  "src/messages/de.json": `{ "greeting": "Hallo" }`,
  "src/greeting.tsx": `"use client";
import { useRouter } from "@farm.js/core/navigation";
import { useTranslations } from "@farm.js/core/i18n/client";
export function Greeting() {
  const router = useRouter();
  const t = useTranslations();
  return <button onClick={() => router.refresh()}>{t("greeting")}</button>;
}`,
  "src/app/page.tsx": `import { getLocale } from "@farm.js/core/i18n/server";
import { Greeting } from "../greeting";
export const dynamic = "force-dynamic";
export default function Page() {
  return <main><h1>{getLocale()}</h1><Greeting /><h3 id="section">section</h3></main>;
}`,
};

it.each(MODES)(
  "refreshes a page whose language changed in another tab, in %s with %s",
  async (mode, _, serverComponents) => {
    const app = await startBrowserApp(LOCALE_FILES, mode, serverComponents, {
      i18n: { locales: ["en", "de"], defaultLocale: "en", routing: "none" },
    });
    if (!app) return;
    const { tab, origin } = app;
    const errors: string[] = [];
    tab.on("console", (message) => {
      if (message.type() === "error" && message.text().includes("[Farm.js]"))
        errors.push(message.text());
    });
    const shown = () =>
      tab.evaluate(() => [
        document.documentElement.lang,
        document.querySelector("h1")!.textContent,
        document.querySelector("button")!.textContent,
        location.pathname + location.hash,
      ]);
    for (const url of ["/", "/#section"]) {
      await tab.context().addCookies([{ name: "farm_locale", value: "en", url: origin }]);
      await tab.goto("about:blank");
      await tab.goto(origin + url, { waitUntil: "networkidle" });
      expect(await shown()).toEqual(["en", "en", "Hello", url]);
      await tab.context().addCookies([{ name: "farm_locale", value: "de", url: origin }]);
      await tab.locator("button").click();
      await expect
        .poll(() => shown().catch(() => null), { timeout: 15_000 })
        .toEqual(["de", "de", "Hallo", url]);
    }
    expect(errors).toEqual([]);
  },
  300_000,
);
