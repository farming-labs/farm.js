import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { findServedApp } from "./served-app";

// @farm.js/prefetch and @farm.js/scroll-restoration on every renderer, in `farm dev` and the
// production build: each project serves a copy of a renderer example with both plugins registered
// (see serve.mjs). Leaf runs in islands mode, where plugins reach a stand-in router until the real
// one loads.

type ProbeWindow = Window & {
  __probePrefetch: string[];
  __probeDocument?: string;
};

function isProduction() {
  return test.info().project.metadata.server === "production";
}

/** Record every href passed to the router's prefetch, on each router object Farm installs. */
async function recordRouterPrefetches(page: Page) {
  await page.addInitScript(() => {
    const probe = window as unknown as ProbeWindow;
    probe.__probePrefetch = [];
    const recorded = new WeakSet<object>();
    let current: unknown;
    Object.defineProperty(window, "__FARM_SPA_ROUTER__", {
      configurable: true,
      get: () => current,
      set(router) {
        current = router;
        if (!router || typeof router.prefetch !== "function" || recorded.has(router)) return;
        recorded.add(router);
        const prefetch = router.prefetch;
        router.prefetch = function (this: unknown, href: string) {
          probe.__probePrefetch.push(String(href));
          return prefetch.call(this, href);
        };
      },
    });
  });
}

function readPrefetches(page: Page) {
  return page.evaluate(() => (window as unknown as ProbeWindow).__probePrefetch);
}

/** Requests for the target page, which only a prefetch or a navigation makes. */
function recordTargetRequests(page: Page, via?: string) {
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/plugin-probe/target" && url.searchParams.get("via") === (via ?? null)) {
      requests.push(url.pathname + url.search);
    }
  });
  return requests;
}

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

/** Open the long page once the scroll plugin has started: it tags the history entry on screen. */
async function openProbe(page: Page) {
  await page.goto("/plugin-probe");
  await expect
    .poll(() =>
      page.evaluate(
        () => (history.state as Record<string, unknown> | null)?.__farmScrollEntry ?? null,
      ),
    )
    .not.toBeNull();
  // A value on window survives client navigation and is gone after a document load.
  await page.evaluate(() => {
    (window as unknown as ProbeWindow).__probeDocument = "first";
  });
}

function readDocumentMark(page: Page) {
  return page.evaluate(() => (window as unknown as ProbeWindow).__probeDocument);
}

test("hovering a plain link prefetches it through the router, and the click uses it", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await recordRouterPrefetches(page);
  const requests = recordTargetRequests(page);
  await openProbe(page);

  await page.hover("#probe-link");
  await expect.poll(() => readPrefetches(page)).toContain("/plugin-probe/target");
  // The development router's prefetch fetches nothing; the production one fetches the page.
  if (isProduction()) await expect.poll(() => requests.length).toBe(1);
  const prefetched = requests.length;

  await page.click("#probe-link");
  await expect(page.locator("#probe-target")).toBeVisible();
  await expect(page).toHaveURL(/\/plugin-probe\/target$/);
  expect(await readDocumentMark(page)).toBe("first");
  if (isProduction()) expect(requests).toHaveLength(prefetched);
  expect(errors).toEqual([]);
});

test("a viewport link prefetches once it scrolls into view", async ({ page }) => {
  const errors = collectErrors(page);
  await recordRouterPrefetches(page);
  const requests = recordTargetRequests(page, "viewport");
  await openProbe(page);
  // The router's viewport queue may pass the link's absolute URL.
  const viewportHref = expect.stringContaining("/plugin-probe/target?via=viewport");
  expect(await readPrefetches(page)).not.toContainEqual(viewportHref);

  await page.evaluate(() =>
    document.querySelector("#probe-viewport")!.scrollIntoView({ block: "center" }),
  );
  await expect.poll(() => readPrefetches(page)).toContainEqual(viewportHref);
  if (isProduction()) await expect.poll(() => requests.length).toBe(1);
  expect(errors).toEqual([]);
});

test("Back restores the scroll position after the page renders", async ({ page }) => {
  const errors = collectErrors(page);
  await openProbe(page);
  const entry = await page.evaluate(
    () => (history.state as Record<string, string>).__farmScrollEntry,
  );

  await page.evaluate(() => window.scrollTo(0, 1200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1200);
  // Click from the page: Playwright's click would scroll the link into view first.
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#probe-link")!.click());
  await expect(page.locator("#probe-target")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  const saved = await page.evaluate(
    (key) => sessionStorage.getItem(key),
    `farm-scroll-restore:${entry}`,
  );
  expect(JSON.parse(saved ?? "null")).toEqual({ x: 0, y: 1200 });

  await page.goBack();
  await expect(page.locator("#probe-title")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1200);
  expect(await readDocumentMark(page)).toBe("first");
  expect(
    await page.evaluate(() => (history.state as Record<string, string>).__farmScrollEntry),
  ).toBe(entry);
  expect(errors).toEqual([]);
});

type TransitionWindow = Window & {
  __probeTransitions: { callbackCalled: boolean }[];
  __FARM_SPA_ROUTER__?: { refresh: () => Promise<void> };
};

/** Wrap document.startViewTransition to record every transition and whether the browser called its update callback. */
async function recordViewTransitions(page: Page) {
  await page.addInitScript(() => {
    const probe = window as unknown as TransitionWindow;
    probe.__probeTransitions = [];
    const start = document.startViewTransition?.bind(document);
    if (!start) return;
    document.startViewTransition = (callback: () => Promise<void>) => {
      const record = { callbackCalled: false };
      probe.__probeTransitions.push(record);
      return start(() => {
        record.callbackCalled = true;
        return callback();
      });
    };
  });
}

function readTransitions(page: Page) {
  return page.evaluate(() => (window as unknown as TransitionWindow).__probeTransitions ?? []);
}

async function clickProbeLink(page: Page, selector: string) {
  await page.evaluate((id) => document.querySelector<HTMLAnchorElement>(id)!.click(), selector);
}

/** Match the target's fetch in either shape: the document itself (dev islands mode) or the page-data endpoint (production). */
function isTargetFetch(url: URL) {
  return (
    url.pathname === "/plugin-probe/target" ||
    (url.pathname === "/__farm/page-data" &&
      url.searchParams.get("path") === "/plugin-probe/target")
  );
}

/** Delay the target's fetch so the navigation spends time loading. */
async function delayTargetFetch(page: Page, ms: number) {
  await page.route(isTargetFetch, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.continue();
  });
}

test("a slow fetch does not start the transition until the data loads", async ({ page }) => {
  const errors = collectErrors(page);
  await recordViewTransitions(page);
  await openProbe(page);

  // Delay the target fetch: with the transition starting in navigation.loaded,
  // no transition may start while the data is still in flight.
  await delayTargetFetch(page, 1200);

  await clickProbeLink(page, "#probe-link");
  await page.waitForTimeout(500);
  expect(await readTransitions(page)).toHaveLength(0);

  await expect(page.locator("#probe-target")).toBeVisible();
  await expect(page).toHaveURL(/\/plugin-probe\/target$/);
  const transitions = await readTransitions(page);
  expect(transitions).toHaveLength(1);
  expect(transitions[0]!.callbackCalled).toBe(true);
  expect(await readDocumentMark(page)).toBe("first");
  expect(errors).toEqual([]);
});

test("a prefetched link animates exactly once on the click", async ({ page }) => {
  const errors = collectErrors(page);
  await recordRouterPrefetches(page);
  await recordViewTransitions(page);
  await openProbe(page);

  await page.hover("#probe-link");
  await expect.poll(() => readPrefetches(page)).toContain("/plugin-probe/target");

  await page.click("#probe-link");
  await expect(page.locator("#probe-target")).toBeVisible();
  const transitions = await readTransitions(page);
  expect(transitions).toHaveLength(1);
  expect(transitions[0]!.callbackCalled).toBe(true);
  expect(await readDocumentMark(page)).toBe("first");
  expect(errors).toEqual([]);
});

test("Back with scroll restoration animates and restores the scroll position", async ({ page }) => {
  const errors = collectErrors(page);
  await recordViewTransitions(page);
  await openProbe(page);

  await page.evaluate(() => window.scrollTo(0, 1200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1200);
  await clickProbeLink(page, "#probe-link");
  await expect(page.locator("#probe-target")).toBeVisible();
  expect(await readTransitions(page)).toHaveLength(1);

  await page.goBack();
  await expect(page.locator("#probe-title")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1200);
  const transitions = await readTransitions(page);
  expect(transitions).toHaveLength(2);
  expect(transitions[1]!.callbackCalled).toBe(true);
  expect(await readDocumentMark(page)).toBe("first");
  expect(errors).toEqual([]);
});

test("a hash link clicked mid-navigation cancels it without hanging the transition", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await recordViewTransitions(page);
  await openProbe(page);

  await delayTargetFetch(page, 1200);

  await clickProbeLink(page, "#probe-link");
  await page.waitForTimeout(300);
  // The fetch is still in flight, so no transition has started yet.
  expect(await readTransitions(page)).toHaveLength(0);
  await clickProbeLink(page, "#probe-hash-link");
  await page.waitForTimeout(1500);
  // The cancelled navigation never animated, and the page is still the probe page.
  expect(await readTransitions(page)).toHaveLength(0);
  await expect(page).toHaveURL(/\/plugin-probe#probe-title$/);

  // The next navigation still animates: nothing was left pending.
  await page.unroute(isTargetFetch);
  await clickProbeLink(page, "#probe-link");
  await expect(page.locator("#probe-target")).toBeVisible();
  const transitions = await readTransitions(page);
  expect(transitions).toHaveLength(1);
  expect(transitions[0]!.callbackCalled).toBe(true);
  expect(errors).toEqual([]);
});

test("core's viewTransition option and the plugin start exactly one transition", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await recordViewTransitions(page);
  await openProbe(page);

  await clickProbeLink(page, "#probe-vt-link");
  await expect(page.locator("#probe-target")).toBeVisible();
  await expect(page).toHaveURL(/\/plugin-probe\/target$/);
  const transitions = await readTransitions(page);
  expect(transitions).toHaveLength(1);
  expect(transitions[0]!.callbackCalled).toBe(true);
  expect(await readDocumentMark(page)).toBe("first");
  expect(errors).toEqual([]);
});

test("a refresh does not animate", async ({ page }) => {
  const errors = collectErrors(page);
  await recordViewTransitions(page);
  await openProbe(page);

  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as TransitionWindow).__FARM_SPA_ROUTER__?.refresh,
      ),
    )
    .toBe("function");
  await page.evaluate(() => (window as unknown as TransitionWindow).__FARM_SPA_ROUTER__!.refresh());
  // The refresh re-fetches and re-renders the same page; wait for it to settle.
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500);
  expect(await readTransitions(page)).toHaveLength(0);
  await expect(page.locator("#probe-title")).toBeVisible();
  expect(await readDocumentMark(page)).toBe("first");
  expect(errors).toEqual([]);
});

test("reduced motion disables the transition", async ({ page }) => {
  const errors = collectErrors(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await recordViewTransitions(page);
  await openProbe(page);

  await clickProbeLink(page, "#probe-link");
  await expect(page.locator("#probe-target")).toBeVisible();
  expect(await readTransitions(page)).toHaveLength(0);
  expect(await readDocumentMark(page)).toBe("first");
  expect(errors).toEqual([]);
});

test("a click made as soon as a navigation shows a page waits for it to hydrate", async ({
  page,
}) => {
  const renderer = test.info().project.name.split("-")[0];
  test.skip(renderer === "leaf", "Its page hydrates as islands");
  const errors = collectErrors(page);
  await openProbe(page);

  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const button = document.querySelector<HTMLButtonElement>(".server-demo button");
      if (!button) return;
      observer.disconnect();
      button.click();
    });
    observer.observe(document, { childList: true, subtree: true });
    const link = document.querySelector<HTMLAnchorElement>("#probe-link")!;
    link.href = "/";
    link.click();
  });

  await expect(page.locator(".server-demo")).toContainText("server invocation");
  expect(await readDocumentMark(page)).toBe("first");
  expect(errors).toEqual([]);
});

test("a page that crashes while it hydrates comes back once it is fixed", async ({ page }) => {
  const renderer = test.info().project.name.split("-")[0];
  test.skip(isProduction() || renderer === "leaf", "Edits while farm dev hydrates the whole page");
  const extension = renderer === "vue" || renderer === "svelte" ? renderer : "tsx";
  const file = path.join(
    await findServedApp(),
    `src/features/greeting/greeting-panel.${extension}`,
  );
  const original = await readFile(file, "utf8");
  const setup = /^.*\bcallServer\b/m;
  const crash = 'if (typeof window !== "undefined") throw new Error("browser only");\n';
  const crashing = original.replace(setup, (line) => crash + line);

  const overlay = page.getByRole("alertdialog", { name: "Application failed in the browser" });
  try {
    await expect(async () => {
      // Again on each try: Vite can read the file while it is being written, and keep that.
      await writeFile(file, crashing);
      await page.goto("/");
      await expect(overlay).toBeVisible({ timeout: 2_000 });
    }).toPass();
    // The overlay reads the source from the server, so the fix waits for it.
    const source = overlay.locator(".farm-default-error__source-line--active");
    await expect(source).toContainText("browser only");
  } finally {
    await writeFile(file, original);
  }

  await expect(overlay).toHaveCount(0);
  await page.locator(".server-demo button").click();
  await expect(page.locator(".server-demo button")).toHaveText(/from the FARMJS server/);
});

test("an edit to a component that only the server renders shows in the open page", async ({
  page,
}) => {
  const renderer = test.info().project.name.split("-")[0];
  test.skip(isProduction() || (renderer !== "vue" && renderer !== "svelte"), "farm dev edits");
  const file = path.join(await findServedApp(), `src/app/styled-page/Card.${renderer}`);
  const original = await readFile(file, "utf8");

  await page.goto("/styled-page");
  const card = page.locator("#styled-card");
  await expect(card).toHaveText("Card");
  try {
    await writeFile(file, original.replace(">Card<", ">Edited card<"));
    await expect(card).toHaveText("Edited card");
  } finally {
    await writeFile(file, original);
  }
  await expect(card).toHaveText("Card");
});

test("an edit to a component that another page runs shows on a page the server renders", async ({
  page,
}) => {
  const renderer = test.info().project.name.split("-")[0];
  test.skip(isProduction() || renderer === "leaf", "farm dev edits");
  const extension = renderer === "vue" || renderer === "svelte" ? renderer : "tsx";
  const file = path.join(await findServedApp(), `src/app/shared-page/Card.${extension}`);
  const original = await readFile(file, "utf8");
  const card = page.locator("#shared-card");
  const count = page.locator("#shared-count");

  // The browser runs the component from here on.
  await page.goto("/shared-page/live");
  await count.click();
  await expect(count).toHaveText("1");
  try {
    await page.goto("/shared-page");
    await expect(card).toHaveText("Card");
    await writeFile(file, original.replace(">Card<", ">Edited card<"));
    await expect(card).toHaveText("Edited card");

    // The page that runs it takes the update in place and keeps its state.
    await page.goto("/shared-page/live");
    await count.click();
    await expect(count).toHaveText("1");
    await writeFile(file, original);
    await expect(card).toHaveText("Card");
    await expect(count).toHaveText("1");
  } finally {
    await writeFile(file, original);
  }
});
