import { expect, test, type Page } from "./fixtures";
import { press } from "./navigation-helpers";

// A plugin's `client` hooks run in the browser entry, as in Farm's other entries. The contract
// app has a plugin that records them in rsc mode, and in islands mode with
// FARM_SERVER_COMPONENTS_CLIENT_PLUGINS=1 (examples/server-components/farm.config.ts).
const mode = process.env.FARM_SERVER_COMPONENTS_MODE === "islands" ? "islands" : "rsc";
const dev = process.env.FARM_SERVER_COMPONENTS_SERVER === "dev";

test.skip(
  mode !== "rsc" && process.env.FARM_SERVER_COMPONENTS_CLIENT_PLUGINS !== "1",
  "the islands build has a client plugin only with FARM_SERVER_COMPONENTS_CLIENT_PLUGINS=1",
);

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

function events(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      (window as { __FARM_CLIENT_PLUGIN_EVENTS__?: string[] }).__FARM_CLIENT_PLUGIN_EVENTS__ ?? [],
  );
}

/**
 * Waits until the `/nav` layout answers clicks. `hydration:after` follows React's `hydrateRoot`
 * call, and in rsc mode the page commits once its client components have loaded: a link clicked
 * before that loads a document.
 */
async function interactive(page: Page) {
  const counter = page.getByRole("button", { name: /^Layout clicks/ });
  await expect(async () => {
    await press(counter);
    await expect(counter).not.toHaveText("Layout clicks: 0", { timeout: 250 });
  }).toPass();
}

const started = [
  `setup:contract:${dev ? "dev" : "prod"}`,
  "hydration:before:hydrate",
  "hydration:after",
];

if (mode === "islands") {
  test("an island keeps clicks made before the plugin entry runs", async ({ page }) => {
    const errors = collectErrors(page);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      (url) =>
        /^\/farm-client-h[0-9a-f]+\.js$/.test(url.pathname) || url.pathname === "/@farm/client.js",
      async (route) => {
        await held;
        await route.continue();
      },
    );
    const counter = page.getByTestId("interaction");
    try {
      await page.goto("/timing/later", { waitUntil: "commit" });
      await counter.click();
      await counter.press("Enter");
      expect(await events(page)).toEqual([]);
      await expect(counter).toHaveText("Interaction: 0");
    } finally {
      release();
    }
    await expect(counter).toHaveText("Interaction: 2");
    await expect.poll(() => events(page)).toEqual(started);
    await counter.click();
    await expect(counter).toHaveText("Interaction: 3");
    expect(errors).toEqual([]);
  });
}

if (mode === "islands" && !dev) {
  const renderer = /\/chunks\/(react|islands-runtime)-h[0-9a-f]+\.js$/;
  function trackRendererRequests(page: Page) {
    const requested: string[] = [];
    page.on("request", (req) => {
      const chunk = renderer.exec(new URL(req.url()).pathname);
      if (chunk) requested.push(chunk[1]!);
    });
    return requested;
  }

  const preloads = (html: string) =>
    [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)]
      .flatMap(([, href]) => renderer.exec(href!)?.[1] ?? [])
      .sort();

  test("a plugin starts without the renderer on a plain page and can navigate to a counter", async ({
    page,
    request,
  }) => {
    const errors = collectErrors(page);
    const requested = trackRendererRequests(page);
    for (const path of ["/static/a", "/meta"]) {
      const response = await request.get(path);
      expect(response.ok(), path).toBe(true);
      expect(preloads(await response.text()), path).toEqual([]);
    }
    // Hold the destination before any link can prefetch it.
    let showPage!: () => void;
    const waitingForPage = new Promise<void>((resolve) => (showPage = resolve));
    await page.route(
      (url) => url.pathname === "/",
      async (route) => {
        await waitingForPage;
        await route.continue();
      },
    );
    // The counter must be visible before the renderer arrives and keep a click.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(renderer, async (route) => {
      await held;
      await route.continue();
    });
    try {
      await page.goto("/meta");
      // A plain page runs setup without any hydration hooks.
      const setup = ["setup:contract:prod"];
      await expect.poll(() => events(page)).toEqual(setup);
      expect(requested).toEqual([]);
      await page.getByRole("link", { name: "Static", exact: true }).click();
      const onStatic = [...setup, ...navigation("push", "/static/a", "Static a")];
      await expect.poll(() => events(page)).toEqual(onStatic);
      expect(requested).toEqual([]);

      await page.getByRole("link", { name: "Home", exact: true }).click();
      await expect.poll(() => requested.slice().sort()).toEqual(["islands-runtime", "react"]);
      await expect(page.getByRole("heading", { name: "Static a" })).toBeVisible();
      showPage();
      await expect
        .poll(() => events(page))
        .toEqual([...onStatic, ...navigation("push", "/", "Home")]);
      await expect.poll(() => requested.slice().sort()).toEqual(["islands-runtime", "react"]);
      await page.getByRole("button", { name: "Count: 5" }).click();
      await expect(page.getByRole("button", { name: "Count: 5" })).toBeVisible();
    } finally {
      showPage();
      release();
    }
    await expect(page.getByRole("button", { name: "Count: 6" })).toBeVisible();
    expect(requested.sort()).toEqual(["islands-runtime", "react"]);
    await expect(page.locator("script[data-farm-renderer]")).toHaveCount(0);
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Static a" })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
    expect(preloads(await page.content())).toEqual(["islands-runtime", "react"]);
    expect(requested.sort()).toEqual(["islands-runtime", "react"]);
    expect(errors).toEqual([]);
  });

  test("a navigation to a server form preloads the renderer even without an island", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    const requested = trackRendererRequests(page);
    await page.goto("/static/a");
    await expect.poll(() => events(page)).toEqual(["setup:contract:prod"]);
    expect(requested).toEqual([]);
    await page.getByRole("link", { name: "Action", exact: true }).click();
    await expect(page.getByRole("button", { name: "Add" })).toBeVisible();
    await expect.poll(() => requested.slice().sort()).toEqual(["islands-runtime", "react"]);
    await expect(page.locator("f-island")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("a document with client work preloads the renderer before the first click", async ({
    page,
    request,
  }) => {
    const errors = collectErrors(page);
    const expected = ["islands-runtime", "react"];
    for (const path of ["/nav/a", "/timing/later", "/window", "/context", "/action", "/stream"]) {
      const response = await request.get(path);
      expect(response.ok(), path).toBe(true);
      expect(preloads(await response.text()), path).toEqual(expected);
    }
    const requested = trackRendererRequests(page);
    const response = await page.goto("/");
    expect(preloads(await response!.text())).toEqual(expected);
    await expect.poll(() => events(page)).toEqual(started);
    expect(requested.sort()).toEqual(expected);
    await page.getByRole("button", { name: "Count: 5" }).click();
    await expect(page.getByRole("button", { name: "Count: 6" })).toBeVisible();
    expect(requested.sort()).toEqual(expected);
    expect(errors).toEqual([]);
  });
}

/** The hooks one navigation runs, in order; `resolved` sees the committed page. */
function navigation(action: string, pathname: string, heading: string): string[] {
  return [
    `navigation:before:${action}:${pathname}`,
    `navigation:loaded:${pathname}`,
    `navigation:resolved:${pathname}:${heading}`,
    `navigation:rendered:${pathname}`,
  ];
}

test("client plugins set up before hydration and see each client navigation", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/nav/a");
  await expect.poll(() => events(page)).toEqual(started);
  await interactive(page);
  await page.evaluate(() => Object.assign(window, { __contractDocument: true }));

  await page.getByRole("link", { name: "Page B" }).click();
  await expect(page.getByRole("heading", { name: "Nav page B" })).toBeVisible();
  await expect
    .poll(() => events(page))
    .toEqual([...started, ...navigation("push", "/nav/b", "Nav page B")]);

  await page.goBack();
  await expect(page.getByRole("heading", { name: "Nav page A" })).toBeVisible();
  await expect
    .poll(() => events(page))
    .toEqual([
      ...started,
      ...navigation("push", "/nav/b", "Nav page B"),
      ...navigation("pop", "/nav/a", "Nav page A"),
    ]);

  // Every move stayed a client navigation: the document is the one the page loaded with.
  expect(await page.evaluate(() => "__contractDocument" in window)).toBe(true);
  expect(errors).toEqual([]);
});

test("a component that crashes reaches the plugin's error hook", async ({ page }) => {
  await page.goto("/battle/crash");
  const failures = async () => (await events(page)).filter((event) => event.startsWith("error:"));
  await expect.poll(failures).toEqual(["error:battle: island crashed on hydration"]);
  if (dev) await expect(page.getByRole("alertdialog")).toContainText("battle: island crashed");
});

test("a plugin navigates with the router its hooks get", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/nav/a");
  await expect.poll(() => events(page)).toEqual(started);
  await page.evaluate(() => Object.assign(window, { __contractDocument: true }));

  await page.evaluate(() =>
    (
      window as { __FARM_CLIENT_PLUGIN_ROUTER__?: { navigate(href: string): Promise<void> } }
    ).__FARM_CLIENT_PLUGIN_ROUTER__!.navigate("/nav/b"),
  );
  await expect(page).toHaveURL(/\/nav\/b$/);
  await expect(page.getByRole("heading", { name: "Nav page B" })).toBeVisible();
  await expect
    .poll(() => events(page))
    .toEqual([...started, ...navigation("push", "/nav/b", "Nav page B")]);
  expect(await page.evaluate(() => "__contractDocument" in window)).toBe(true);
  expect(errors).toEqual([]);
});

test("a navigation that fails reaches the plugin's error hook before the page loads as a document", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/nav/a");
  await expect.poll(() => events(page)).toEqual(started);
  // Keep what the hooks recorded across the document load the failure falls back to.
  await page.evaluate(() => {
    addEventListener("pagehide", () =>
      sessionStorage.setItem(
        "contract-events",
        JSON.stringify(
          (window as { __FARM_CLIENT_PLUGIN_EVENTS__?: string[] }).__FARM_CLIENT_PLUGIN_EVENTS__,
        ),
      ),
    );
  });
  // The navigation's own request: rsc fetches the page's payload, islands mode its HTML.
  await page.route(
    (url) => url.pathname === "/nav/b.rsc" || url.pathname === "/nav/b",
    (route) =>
      route.request().resourceType() === "document"
        ? route.continue()
        : route.fulfill({ status: 500, body: "down" }),
  );

  await interactive(page);
  await page.getByRole("link", { name: "Page B" }).click();
  await expect(page.getByRole("heading", { name: "Nav page B" })).toBeVisible();
  const recorded = await page.evaluate(() => sessionStorage.getItem("contract-events"));
  expect(JSON.parse(recorded ?? "[]")).toEqual([
    ...started,
    "navigation:before:push:/nav/b",
    "navigation:error:/nav/b",
  ]);
  // The new document starts the plugins again.
  await expect.poll(() => events(page)).toEqual(started);
  // The failed payload request is the one error the page reports.
  expect(errors.filter((error) => !error.includes("500"))).toEqual([]);
});
