// Forces each order of "script request paused" and "Fetch.disable" over raw CDP.
import http from "node:http"; import { createRequire } from "node:module";
const require = createRequire(process.cwd() + "/package.json");
const { chromium } = require("@playwright/test");
const html = `<!doctype html><html><head><link rel="modulepreload" href="/a.js"></head><body><p>hi</p><script type="module" src="/a.js"></script></body></html>`;
let got = []; const server = http.createServer((q, s) => { got.push(q.url); s.setHeader("content-type", q.url === "/" ? "text/html" : "text/javascript"); s.end(q.url === "/" ? html : "window.ran = true"); });
await new Promise((r) => server.listen(0, "127.0.0.1", r)); const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || chromium.executablePath() }); console.log(browser.version());
const b64 = Buffer.from(html).toString("base64");
async function run(name, onScript, afterFulfill = () => {}) {
  const context = await browser.newContext(); const page = await context.newPage(); const cdp = await context.newCDPSession(page); got = []; const seen = [];
  await cdp.send("Network.enable"); await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  cdp.on("Fetch.requestPaused", async (e) => { const p = new URL(e.request.url).pathname; seen.push("paused " + p);
    if (p === "/") { cdp.send("Fetch.fulfillRequest", { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/html" }], body: b64 }).catch(() => {}); await afterFulfill(cdp); }
    else await onScript(cdp, e, seen); });
  const t = Date.now(); let r; try { await page.goto(url, { timeout: 4000 }); r = `loaded ${Date.now() - t}ms`; } catch { r = "HANG"; }
  console.log(name.padEnd(48), r, "|", seen.join(", "), "| server got", got.join()); await context.close();
}
const cont = (c, e) => c.send("Fetch.continueRequest", { requestId: e.requestId }).catch((x) => String(x.message).slice(0, 90));
const off = (c) => Promise.all([c.send("Network.setCacheDisabled", { cacheDisabled: false }), c.send("Fetch.disable")]);
await run("continue", async (c, e) => cont(c, e));
await run("disable while paused, never continue", async (c) => off(c));
await run("disable, then continue", async (c, e, s) => { off(c); s.push("continue: " + JSON.stringify(await cont(c, e))); });
await run("continue, then disable", async (c, e) => { cont(c, e); await off(c); });
await run("disable right after fulfill", async (c, e) => cont(c, e), (c) => off(c));
for (const ms of [0, 1, 2, 3, 5, 8]) { let h = 0; const log = console.log; const outs = []; console.log = (...a) => outs.push(a.join(" ")); for (let i = 0; i < 25; i++) await run("x", async () => {}, async (c) => { await new Promise((r) => setTimeout(r, ms)); await off(c); }); console.log = log; h = outs.filter((o) => o.includes("HANG")); console.log(`disable ${ms}ms after fulfill, script never continued: ${h.length} of 25 hang`, h[0] ?? ""); }
await browser.close(); server.close();
