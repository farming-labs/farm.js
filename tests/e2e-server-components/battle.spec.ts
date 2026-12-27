import { expect, test, type Page } from "./fixtures";

// Cases real apps hit that the contract does not name: ids, failing islands, portals,
// keyboard input before hydration, element props, nested client trees, long lists,
// failing actions, CSS modules, optimistic updates and form status.
const mode = process.env.FARM_SERVER_COMPONENTS_MODE === "islands" ? "islands" : "rsc";

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

test("useId gives each field its own id, matching the server's, in every island", async ({
  page,
  request,
}) => {
  const html = await (await request.get("/battle/ids")).text();
  const serverIds = [...html.matchAll(/<input id="([^"]+)"/g)].map((match) => match[1]);
  expect(serverIds).toHaveLength(2);
  expect(new Set(serverIds).size).toBe(2);

  const errors = collectErrors(page);
  await page.goto("/battle/ids");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("First").fill("one");
  await page.getByLabel("Second").fill("two");
  await expect(page.getByTestId("echo-First")).toHaveText("one");
  await expect(page.getByTestId("echo-Second")).toHaveText("two");
  const ids = await page.locator("input").evaluateAll((inputs) => inputs.map((input) => input.id));
  expect(ids).toEqual(serverIds);
  // The id React holds must be the one in the DOM, or later renders and effects point elsewhere.
  await expect(page.getByTestId("id-First")).toHaveText(serverIds[0]!);
  await expect(page.getByTestId("id-Second")).toHaveText(serverIds[1]!);
  expect(errors).toEqual([]);
});

test("an island that throws while hydrating keeps its server HTML and the others still work", async ({
  page,
}) => {
  test.skip(mode !== "islands", "rsc hydrates the page as one root, so the error replaces it");
  const errors = collectErrors(page);
  await page.goto("/battle/crash");
  await page.waitForLoadState("networkidle");
  if (process.env.FARM_SERVER_COMPONENTS_SERVER === "dev") {
    await page.getByRole("alertdialog").getByRole("button", { name: "Dismiss" }).click();
  }
  await page.getByTestId("clicker-before").click();
  await expect(page.getByTestId("clicker-before")).toHaveText("before: 1");
  await page.getByTestId("clicker-after").click();
  await expect(page.getByTestId("clicker-after")).toHaveText("after: 1");
  await expect(page.getByTestId("crash")).toHaveText("crash server html");
  expect(errors.filter((error) => !error.includes("battle: island crashed"))).toEqual([]);
});

test("a page without error.tsx that fails while hydrating shows Farm.js's error message", async ({
  page,
}) => {
  test.skip(mode === "islands", "an island that fails keeps its server HTML");
  await page.goto("/battle/crash");
  await expect(page.getByRole("alert")).toContainText("Something went wrong");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("a portal opens into the body and closes again", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/portal");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Open dialog" }).click();
  const dialog = page.getByRole("dialog", { name: "Battle dialog" });
  await expect(dialog).toContainText("Portal content");
  expect(await dialog.evaluate((node) => node.parentElement === document.body)).toBe(true);
  await page.getByRole("button", { name: "Close dialog" }).click();
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Enter and Space on a button before it hydrates each count once", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/keyboard");
  await page.waitForLoadState("networkidle");
  const button = page.getByTestId("clicker-keys");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveText("keys: 1");
  await page.keyboard.press("Space");
  await expect(button).toHaveText("keys: 2");
  await expect(button).toBeFocused();
  expect(errors).toEqual([]);
});

test("server elements passed in named and array props render and switch", async ({
  page,
  request,
}) => {
  const html = await (await request.get("/battle/slots")).text();
  expect(html).toContain("server header");
  expect(html).toContain("panel a rendered on the server");
  const errors = collectErrors(page);
  await page.goto("/battle/slots");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("server-header")).toHaveText("server header");
  await page.getByRole("button", { name: "Tab 2" }).click();
  await expect(page.getByTestId("tabs-panel")).toHaveText("panel b rendered on the server");
  await page.getByRole("button", { name: "Tab 1" }).click();
  await expect(page.getByTestId("tabs-panel")).toHaveText("panel a rendered on the server");
  expect(errors).toEqual([]);
});

test("a client component nested in a client component, and an island in its children, keep separate state", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/battle/nested");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "outer 0" }).click();
  await expect(page.getByRole("button", { name: "outer 1" })).toBeVisible();
  await page.getByRole("button", { name: "inner off" }).click();
  await expect(page.getByRole("button", { name: "inner on" })).toBeVisible();
  await page.getByTestId("clicker-inside").click();
  await expect(page.getByTestId("clicker-inside")).toHaveText("inside: 1");
  await page.getByRole("button", { name: "outer 1" }).click();
  await expect(page.getByRole("button", { name: "outer 2" })).toBeVisible();
  await expect(page.getByTestId("clicker-inside")).toHaveText("inside: 1");
  await expect(page.getByTestId("outer-children")).toContainText(
    "server text inside the outer island",
  );
  expect(errors).toEqual([]);
});

test("lists of islands grow and shrink across client navigations, and back restores them", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/battle/list?n=3");
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => ((window as { __battleDoc?: number }).__battleDoc = 1));
  await page.getByTestId("clicker-row-2").click();
  await expect(page.getByTestId("clicker-row-2")).toHaveText("row-2: 1");
  await page.getByRole("link", { name: "Forty" }).click();
  await expect(page.getByRole("heading", { name: "List of 40" })).toBeVisible();
  await page.getByTestId("clicker-row-39").click();
  await expect(page.getByTestId("clicker-row-39")).toHaveText("row-39: 1");
  await page.getByRole("link", { name: "Five" }).click();
  await expect(page.getByRole("heading", { name: "List of 5" })).toBeVisible();
  await expect(page.getByTestId("clicker-row-5")).toHaveCount(0);
  await page.getByTestId("clicker-row-4").click();
  await expect(page.getByTestId("clicker-row-4")).toHaveText("row-4: 1");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "List of 40" })).toBeVisible();
  await page.getByTestId("clicker-row-10").click();
  await expect(page.getByTestId("clicker-row-10")).toHaveText("row-10: 1");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "List of 3" })).toBeVisible();
  await page.getByTestId("clicker-row-0").click();
  await expect(page.getByTestId("clicker-row-0")).toHaveText("row-0: 1");
  expect(await page.evaluate(() => (window as { __battleDoc?: number }).__battleDoc)).toBe(1);
  expect(errors).toEqual([]);
});

test("rapid navigations land on the last link clicked", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/list?n=3");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "Forty" }).click();
  await page.getByRole("link", { name: "Five" }).click();
  await page.getByRole("link", { name: "Three" }).click();
  await page.getByRole("link", { name: "Five" }).click();
  await expect(page.getByRole("heading", { name: "List of 5" })).toBeVisible();
  await expect(page).toHaveURL(/n=5$/);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "List of 5" })).toBeVisible();
  await expect(page.locator("ol > li")).toHaveCount(5);
  await page.getByTestId("clicker-row-1").click();
  await expect(page.getByTestId("clicker-row-1")).toHaveText("row-1: 1");
  expect(errors.filter((error) => !/abort/i.test(error))).toEqual([]);
});

test("an action that throws rejects the call in the client component", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/action-error");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Run failing action" }).click();
  await expect(page.getByTestId("action-error-result")).toHaveText("rejected");
  await page.getByRole("button", { name: "Run failing action" }).click();
  await expect(page.getByTestId("action-error-result")).toHaveText("rejected");
  expect(errors.filter((error) => !/500|the action failed|server/i.test(error))).toEqual([]);
});

test("a CSS module in a client component styles its server HTML before hydration", async ({
  page,
}) => {
  await page.route(/\.m?js(\?|$)/, (route) => route.abort());
  await page.goto("/battle/css");
  const toggle = page.getByTestId("styled-toggle");
  await expect(toggle).toHaveCSS("color", "rgb(1, 2, 3)");
  await expect(toggle).toHaveCSS("border-left-width", "7px");
  await page.unroute(/\.m?js(\?|$)/);
  await page.goto("/battle/css");
  await page.waitForLoadState("networkidle");
  await toggle.click();
  await expect(toggle).toHaveText("styled on");
  await expect(toggle).toHaveCSS("color", "rgb(1, 2, 3)");
});

test("useOptimistic shows the update at once and settles on the action's result", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/battle/optimistic");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Like" }).click();
  await expect(page.getByTestId("likes")).toHaveText("1 pending");
  await expect(page.getByTestId("likes")).toHaveText("1");
  await page.getByRole("button", { name: "Like" }).click();
  await expect(page.getByTestId("likes")).toHaveText("2");
  expect(errors).toEqual([]);
});

test("useFormStatus in a client button shows a server form's pending state", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/form-status");
  await page.waitForLoadState("networkidle");
  const note = `note-${Date.now()}`;
  await page.getByLabel("Note").fill(note);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Saving" })).toBeDisabled();
  await expect(page.getByTestId("saved")).toHaveText(`saved: ${note}`);
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(errors).toEqual([]);
});

test("a client provider in a page gives context to client components in its server children", async ({
  page,
  request,
}) => {
  expect(await (await request.get("/battle/page-context")).text()).toContain("Theme: light");
  const errors = collectErrors(page);
  await page.goto("/battle/page-context");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("theme-label")).toHaveText("Theme: light");
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await expect(page.getByTestId("theme-label")).toHaveText("Theme: dark");
  expect(errors).toEqual([]);
});

test("memo, forwardRef and class client components hydrate and keep working", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/shapes");
  await page.waitForLoadState("networkidle");
  await page.getByTestId("memo").click();
  await expect(page.getByTestId("memo")).toHaveText("memo: 1");
  await page.getByPlaceholder("type here").fill("typed");
  await expect(page.getByTestId("ref-echo")).toHaveText("typed");
  await page.getByTestId("class").click();
  await expect(page.getByTestId("class")).toHaveText("class: 6");
  expect(errors).toEqual([]);
});

test("a lazy component inside a client component renders on the server and hydrates", async ({
  page,
  request,
}) => {
  expect(await (await request.get("/battle/shapes")).text()).toContain("lazy: 0");
  const errors = collectErrors(page);
  await page.goto("/battle/shapes");
  await page.waitForLoadState("networkidle");
  await page.getByTestId("lazy").click();
  await expect(page.getByTestId("lazy")).toHaveText("lazy: 1");
  expect(errors).toEqual([]);
});

test("client components that render nothing, a fragment or a string hydrate", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/shapes");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("appears")).toHaveText("hydrated");
  await page.getByTestId("fragment").click();
  await expect(page.getByTestId("fragment-text")).toHaveText("fragment 1");
  await expect(page.getByTestId("string-root")).toHaveText("just text");
  expect(errors).toEqual([]);
});

test("a prop holding </script> and line separators reaches the client unchanged and runs nothing", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/battle/shapes");
  await page.waitForLoadState("networkidle");
  const tricky = page.getByTestId("tricky");
  await expect(tricky).toHaveAttribute("data-hydrated", "true");
  expect(await tricky.textContent()).toBe(
    "</script><script>window.__battlePwned = 1</script>     <!-- end",
  );
  expect(await page.evaluate(() => (window as { __battlePwned?: number }).__battlePwned)).toBe(
    undefined,
  );
  expect(errors).toEqual([]);
});

test("a meta tag a client component renders is hoisted into the head and follows its state, as React 19 hoists it", async ({
  page,
}) => {
  // The server sends it in the head, before any JavaScript runs.
  const html = await (await page.request.get("/battle/shapes")).text();
  const head = html.slice(0, html.indexOf("</head>"));
  expect(head).toContain('<meta name="battle-island" content="count 0"/>');
  expect(html.indexOf('name="battle-island"')).toBe(html.lastIndexOf('name="battle-island"'));
  const errors = collectErrors(page);
  await page.goto("/battle/shapes");
  await page.waitForLoadState("networkidle");
  const meta = page.locator('head meta[name="battle-island"]');
  await expect(meta).toHaveAttribute("content", "count 0");
  await page.getByTestId("meta").click();
  await expect(meta).toHaveAttribute("content", "count 1");
  expect(await page.locator('body meta[name="battle-island"]').count()).toBe(0);
  expect(errors).toEqual([]);
});

test("useSyncExternalStore shows the server snapshot in HTML and the client's after hydration", async ({
  page,
  request,
}) => {
  expect(await (await request.get("/battle/shapes")).text()).toMatch(
    /<p data-testid="store">server<\/p>/,
  );
  const errors = collectErrors(page);
  await page.goto("/battle/shapes");
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("store")).toHaveText("client");
  expect(errors).toEqual([]);
});

test("an action called in a transition shows pending, then its result", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/shapes");
  await page.waitForLoadState("networkidle");
  await page.getByTestId("transition").click();
  await expect(page.getByTestId("transition-state")).toHaveText("pending");
  await expect(page.getByTestId("transition-state")).toHaveText("done call 1");
  await page.getByTestId("transition").click();
  await expect(page.getByTestId("transition-state")).toHaveText("done call 2");
  expect(errors).toEqual([]);
});

test("a client component that renders a list item hydrates inside the list", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/battle/structure");
  await page.waitForLoadState("networkidle");
  await page.getByTestId("item-first").click();
  await expect(page.getByTestId("item-first")).toHaveText("first done");
  await expect(page.locator("[data-testid=list] li")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("a client component's list item is a direct child of the server's list, as React Server Components render it", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/battle/structure");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("[data-testid=list] > li")).toHaveCount(1);
  await page.getByTestId("item-first").click();
  await expect(page.getByTestId("item-first")).toHaveText("first done");
  expect(errors).toEqual([]);
});

test("client components render table rows, select options and svg shapes where the server placed them", async ({
  page,
  request,
}) => {
  // The HTML parser keeps each element where the server wrote it: no marker inside the table,
  // the select or the svg for it to move or drop.
  const html = await (await request.get("/battle/structure")).text();
  const table = /<table data-testid="table">([\s\S]*?)<\/table>/.exec(html)![1]!;
  const select = /<select[^>]*data-testid="select"[^>]*>([\s\S]*?)<\/select>/.exec(html)![1]!;
  const svg = /<svg[^>]*data-testid="svg"[^>]*>([\s\S]*?)<\/svg>/.exec(html)![1]!;
  for (const inner of [table, select, svg]) expect(inner).not.toMatch(/<f-[a-z]/);

  const errors = collectErrors(page);
  await page.goto("/battle/structure");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("[data-testid=table] > tbody > tr")).toHaveCount(2);
  await page.getByTestId("row-beta").click();
  await page.getByTestId("row-beta").click();
  await expect(page.getByTestId("row-beta")).toHaveText("beta 2");
  await expect(page.getByTestId("row-alpha")).toHaveText("alpha 0");

  await expect(page.locator("[data-testid=select] > option")).toHaveCount(2);
  await page.getByTestId("select").selectOption("mint");
  await expect(page.getByTestId("select")).toHaveValue("mint");

  const shape = page.locator("[data-testid=svg] > circle");
  await expect(shape).toHaveCount(1);
  expect(await shape.evaluate((node) => node.namespaceURI)).toBe("http://www.w3.org/2000/svg");
  await shape.click();
  await expect(shape).toHaveAttribute("r", "8");
  expect(errors).toEqual([]);
});
