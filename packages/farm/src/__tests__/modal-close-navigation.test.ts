// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { keepBrowserApps, startBrowserApp } from "./browser-app";

/** A modal (an intercepted route) has an address and metadata of its own, over the page below it. */
const page = (name: string) => `export const dynamic = "force-dynamic";
export const metadata = { title: "${name} title", description: "${name} description" };
export default function Page() { return <main style={{ height: 3000 }}><h1>${name}</h1></main>; }`;

const FILES = {
  "src/app/layout.tsx": `export default function RootLayout({ children, modal }) {
  return (
    <html lang="en">
      <body>
        <nav style={{ position: "fixed" }}>
          <a href="/feed">feed</a> <a href="/photo">photo</a> <a href="/other">other</a>
        </nav>
        <aside id="modal">{modal}</aside>
        {children}
      </body>
    </html>
  );
}`,
  "src/app/feed/page.tsx": page("feed"),
  "src/app/other/page.tsx": page("other"),
  "src/app/photo/page.tsx": page("photo"),
  "src/app/next/page.tsx": page("next"),
  "src/app/@modal/(.)next/page.tsx": `"use client";
import { Link } from "@farm.js/core/client";
export default function Next() {
  return <section style={{ position: "fixed", top: 40 }}><Link id="other" href="/other">Other</Link></section>;
}`,
  "src/app/@modal/default.tsx": "export default function None() { return null; }",
  "src/app/@modal/(.)photo/page.tsx": `"use client";
import { Link, useRouter } from "@farm.js/core/client";
export default function Photo() {
  const router = useRouter();
  return (
    <section style={{ position: "fixed", top: 40 }}>
      <p>the photo</p>
      <button id="back" onClick={() => router.back()}>Back</button>
      <button id="replace" onClick={() => router.replace("/feed")}>Close</button>
      <Link id="link" href="/feed">Feed</Link>
      <Link id="next" href="/next">Next</Link>
      <Link id="other" href="/other">Other</Link>
    </section>
  );
}`,
};

describe.each([
  ["farm dev", "development", undefined],
  ["farm dev, islands mode", "development", true],
  ["a production build", "production", undefined],
  ["a production build, islands mode", "production", true],
] as const)("closing a modal (%s)", (_, mode, serverComponents) => {
  keepBrowserApps();
  let app: Awaited<ReturnType<typeof startBrowserApp>>;
  beforeAll(async () => {
    app = await startBrowserApp(FILES, mode, serverComponents);
  }, 120_000);

  /** Opens the photo over the feed, scrolled down. `added` is the number of history entries since. */
  async function openPhoto() {
    const { tab, origin, documents } = app!;
    const shows = async (expected: {
      path: string;
      page: string;
      modal: boolean;
      head: string;
    }) => {
      await expect
        .poll(
          () =>
            tab.evaluate(() => ({
              path: location.pathname,
              page: document.querySelector("h1")!.textContent,
              modal: Boolean(document.querySelector("#modal section")),
              title: document.title,
              description: document.querySelector<HTMLMetaElement>('meta[name="description"]')
                ?.content,
              canonical: new URL(
                document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ??
                  "about:blank",
              ).pathname,
            })),
          { timeout: 10_000 },
        )
        .toEqual({
          path: expected.path,
          page: expected.page,
          modal: expected.modal,
          title: `${expected.head} title`,
          description: `${expected.head} description`,
          canonical: `/${expected.head}`,
        });
      expect(documents).toEqual([]);
    };
    const feed = { path: "/feed", page: "feed", modal: false, head: "feed" };
    const photo = { path: "/photo", page: "feed", modal: true, head: "photo" };
    await tab.goto(`${origin}/feed`, { waitUntil: "networkidle" });
    documents.length = 0;
    const entry = () => tab.evaluate(() => (window as any).navigation.currentEntry.index as number);
    const scroll = () => tab.evaluate(() => window.scrollY);
    const before = await entry();
    await tab.evaluate(() => window.scrollTo(0, 500));
    await tab.locator('nav a[href="/photo"]').click();
    await shows(photo);
    // The page below stays where it is.
    expect(await scroll()).toBe(500);
    return {
      tab,
      shows,
      feed,
      photo,
      scroll,
      added: async () => (await entry()) - before,
    };
  }

  it("with Back, and opening it again with Forward", async () => {
    if (!app) return;
    const { tab, shows, feed, photo } = await openPhoto();
    await tab.locator("#back").click();
    await shows(feed);
    await tab.goForward();
    await shows(photo);
    await tab.goBack();
    await shows(feed);
  });

  it("with router.replace()", async () => {
    if (!app) return;
    const { tab, shows, feed, added, scroll } = await openPhoto();
    await tab.locator("#replace").click();
    await shows(feed);
    expect(await added()).toBe(1);
    expect(await scroll()).toBe(500);
  });

  it("with a link to the page below", async () => {
    if (!app) return;
    const { tab, shows, feed, photo, added, scroll } = await openPhoto();
    await tab.locator("#link").click();
    await shows(feed);
    expect(await added()).toBe(2);
    expect(await scroll()).toBe(500);
    await tab.goBack();
    await shows(photo);
  });

  it("with a link to another page", async () => {
    if (!app) return;
    const { tab, shows, feed, photo, scroll } = await openPhoto();
    await tab.locator("#other").click();
    await shows({ path: "/other", page: "other", modal: false, head: "other" });
    await expect.poll(scroll).toBe(0);

    // Back opens it again over the page it was opened from.
    await tab.goBack();
    await shows(photo);
    await expect.poll(scroll).toBe(500);
    await tab.goBack();
    await shows(feed);
  });

  it("with a link to another page, and Back that shows the modal before the next frame", async () => {
    if (!app) return;
    const { tab, shows, photo, scroll } = await openPhoto();
    await tab.locator("#other").click();
    await shows({ path: "/other", page: "other", modal: false, head: "other" });
    await expect.poll(scroll).toBe(0);

    // Every frame waits until the modal shows, as on a busy computer.
    await tab.evaluate(() => {
      const frames = new Map<number, FrameRequestCallback>();
      const { requestAnimationFrame, cancelAnimationFrame } = window;
      let id = 0;
      window.requestAnimationFrame = (run) => (frames.set(--id, run), id);
      window.cancelAnimationFrame = (frame) => void frames.delete(frame);
      (window as any).runFrames = () => {
        Object.assign(window, { requestAnimationFrame, cancelAnimationFrame });
        for (const run of frames.values()) run(performance.now());
      };
    });
    await tab.goBack();
    await shows(photo);
    await expect.poll(scroll).toBe(500);
    await tab.evaluate(() => (window as any).runFrames());
    expect(await scroll()).toBe(500);
  });

  it("that another modal opened from", async () => {
    if (!app) return;
    const { tab, shows, feed, photo } = await openPhoto();
    const next = { ...photo, path: "/next", head: "next" };
    await tab.locator("#next").click();
    await shows(next);
    await tab.locator("#other").click();
    await shows({ path: "/other", page: "other", modal: false, head: "other" });
    await tab.goBack();
    await shows(next);
    await tab.goBack();
    await shows(photo);
    await tab.goBack();
    await shows(feed);
  });
});
