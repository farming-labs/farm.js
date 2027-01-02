import assert from "node:assert/strict";
import { test } from "vitest";
import { createFarmCspNonceRewriter } from "../security";
import { createPreviousCspNonceRewriter } from "./controls/csp-nonce-rewriter";

const nonce = "abcdefghijklmnop";
const rows = Array.from(
  { length: 5_000 },
  (_, index) =>
    `<tr class="row" id="r${index}"><td class="px-4 py-2"><a href="/items/${index}">Item ${index}</a>` +
    `</td><td>Some text &amp; more</td></tr>`,
).join("");
const page =
  `<!doctype html><html><head><script nonce="${nonce}">start()</script></head><body><table>${rows}` +
  `</table><script nonce="${nonce}">${"x=1;".repeat(20_000)}</script><script nonce="old">no()</script>` +
  `</body></html>`;
const chunks = page.match(/[^]{1,16384}/g)!;

function filter(create: typeof createFarmCspNonceRewriter): string {
  const rewriter = create(nonce);
  return chunks.map((chunk) => rewriter.write(chunk)).join("") + rewriter.write("", true);
}

const filtered = filter(createFarmCspNonceRewriter);
assert.equal(filtered, filter(createPreviousCspNonceRewriter));
assert.equal(filtered, page.replace(' nonce="old"', ""));

let _sink: string;
test("nonce filter for a page with 5,000 table rows", async ({ bench }) => {
  await bench.compare(
    bench("steps over tags in place", () => {
      _sink = filter(createFarmCspNonceRewriter);
    }),
    bench("previous filter", () => {
      _sink = filter(createPreviousCspNonceRewriter);
    }),
  );
});
