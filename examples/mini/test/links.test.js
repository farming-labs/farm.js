import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { chromium } from "@playwright/test";

test("the optional reader keeps real links, history and full document fallbacks", async (t) => {
  const server = spawn(process.execPath, ["--import", "tsx", "server/index.js", "--links"], {
    cwd: new URL("../", import.meta.url),
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = once(server, "exit");
  t.after(async () => {
    server.kill("SIGTERM");
    await ended;
  });
  const output = createInterface({ input: server.stdout });
  const [url] = await Promise.race([
    once(output, "line"),
    ended.then(() => {
      throw new Error("Reader stopped before listening.");
    }),
  ]);
  output.close();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/docs\/start$/);
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  assert.equal(await page.locator('a[href="/live"]').count(), 1);
  assert.equal(await page.evaluate(() => Boolean(window.navigation)), true);
  const origin = await page.evaluate(() => performance.timeOrigin);
  const next = page.getByRole("link", { name: "Live render" });
  await next.click();
  await page.getByRole("heading", { name: "Live render" }).waitFor();
  assert.equal(await page.title(), "Live render");
  assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
  await page.goBack();
  await next.waitFor();
  assert.equal(await page.title(), "Create & run a Farm.js app");
  assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
  // Back must cancel an unfinished load without restoring its stale result.
  const held = Promise.withResolvers();
  await page.route("**/live", (route) => held.resolve(route), { times: 1 });
  await next.evaluate((link) => link.click());
  const pending = await held.promise;
  assert.equal(pending.request().resourceType(), "fetch");
  await page.goBack();
  // Let Back finish its own update, which would cover a stale one.
  await page.evaluate(() => window.navigation.transition?.finished);
  const body =
    '<title>Stale</title><meta name="description" content="Stale"><main>Stale</main><a rel="next" href="/live">Stale</a>';
  await pending.fulfill({ status: 200, contentType: "text/html", body });
  // This load ends after the stale one, so a wrong update would show by now.
  await page.evaluate(() => fetch("/reader.js").then((response) => response.text()));
  assert.equal(await next.count(), 1);
  assert.equal(await page.title(), "Create & run a Farm.js app");
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
  await page.route("**/live", (route) =>
    route.request().isNavigationRequest()
      ? route.continue()
      : route.fulfill({ status: 503, body: "unavailable" }),
  );
  await next.click();
  await page.getByRole("heading", { name: "Live render" }).waitFor();
  assert.notEqual(await page.evaluate(() => performance.timeOrigin), origin);
  assert.deepEqual(errors, []);
  await page.close();
  const plain = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
  });
  await plain.goto(url);
  await plain.getByRole("link", { name: "Live render" }).click();
  await plain.getByRole("heading", { name: "Live render" }).waitFor();
  await plain.close();
});
