// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";
import { providerApp, until, usePage } from "./streamed-provider-app";

/**
 * A page under a layout with a client provider renders in that layout's React root, so that its
 * client components read the provider's context. Slow content of the page, or of the layout, must
 * not hold up the page that a link opens.
 */
it.each(["development", "production"] as const)(
  "shows a page under a client provider before slow content arrives, in %s",
  async (mode) => {
    const app = await startBrowserApp(providerApp, mode);
    if (!app) return;
    const { tab, origin, documents } = app;
    const { errors, text, click, finish, open, context } = usePage(app);

    const loaded = tab.goto(`${origin}/other`, { waitUntil: "networkidle" });
    await finish("menu");
    await loaded;
    await click("provider", "1");
    await click("menu", "1");
    documents.length = 0;
    await tab.evaluate(() => {
      const header = document.querySelector("header")!;
      const seen = ((window as any).seen = [] as string[]);
      const observer = new MutationObserver(() => seen.push(header.innerText));
      observer.observe(header, { childList: true, subtree: true, characterData: true });
    });

    // The page and its fallback show at once. Each slow part follows, in the provider's context.
    await open("/");
    await text("h1", "home");
    await click("before", "1");
    expect(await tab.locator("p").innerText()).toBe("late loads");
    await finish("late");
    await click("late", "1");
    expect(await tab.locator("p").count()).toBe(0);
    expect(await tab.locator("i").innerText()).toBe("inner loads");
    await click("provider", "2");
    await finish("inner");
    await click("inner", "1");
    for (const name of ["before", "late", "inner"]) expect(await context(name)).toBe("context 2");
    expect(await tab.locator('button[name="before"]').innerText()).toBe("1");

    // The same page for another item starts over, whatever arrives for the one before.
    await open("/item/1");
    await text("p", "loads 1");
    await open("/item/2");
    await text("p", "loads 2");
    await finish("item1");
    await finish("item2");
    await click("item", "1");
    expect(await tab.locator("em").innerText()).toBe("item 2");

    // The rest of a page that was left changes nothing on the next one.
    await open("/");
    await click("before", "1");
    await open("/item/1");
    await finish("late");
    await finish("item1");
    await text("em", "item 1");
    expect(await tab.locator("h1").innerText()).toBe("1");

    // The layout stays with its state. Its slow part never goes back to the fallback.
    await fetch(`${origin}/api/finish?name=menu`);
    await tab.waitForLoadState("networkidle");
    expect(await tab.locator('button[name="menu"]').innerText()).toBe("1");
    expect(await tab.locator('button[name="provider"]').innerText()).toBe("2");
    expect(await tab.evaluate(() => (window as any).seen.join())).not.toContain("menu loads");

    // A page without a client component. The header still loads, and holds up neither of them.
    await open("/text");
    await text("h1", "text");
    await open("/plain/1");
    await text("p", "loads");
    expect(await tab.locator("td").innerText()).toBe("row loads");
    await tab.locator('input[name="note"]').fill("mine");
    await finish("plain1");
    await text("em", "plain 1");
    await text("u", "inner loads");
    await finish("plain inner");
    await text("i", "inner");
    await finish("row");
    await text("td", "row");
    expect(await tab.locator("p, u, template").count()).toBe(0);
    expect(await tab.locator('input[name="note"]').inputValue()).toBe("mine");
    await open("/plain/2");
    await text("p", "loads");
    await finish("plain2");
    await text("em", "plain 2");
    await click("provider", "3");
    expect(await tab.locator("em").innerText()).toBe("plain 2");

    // This one shows when it is whole.
    await open("/parts");
    await expect
      .poll(async () => {
        for (const name of ["menu", "part"]) await fetch(`${origin}/api/finish?name=${name}`);
        return tab.locator("em").innerText();
      }, until)
      .toBe("part");
    await click("parts", "1");
    expect(await tab.locator("p").count()).toBe(0);
    expect(await tab.locator("h1").innerText()).toBe("parts");

    // A page that turns out to be missing, or to have moved. The response says so at its end.
    await open("/missing");
    await click("missing", "1");
    await finish("menu");
    await finish("missing");
    await text("h1", "not found");
    await click("provider", "4");
    expect(documents).toEqual([]);
    await open("/moves");
    await click("moves", "1");
    await finish("menu");
    await finish("moves");
    await expect
      .poll(() => documents.map((url) => new URL(url).pathname), until)
      .toEqual(["/other"]);
    await text("h1", "other");
    expect(errors).toEqual([]);
  },
  120_000,
);
