import assert from "node:assert/strict";
import { test } from "vitest";

// The production handler embeds the native-tier stylesheets as a JSON string
// (universal-build.ts, FARM_NATIVE_STYLESHEETS). Before, every request parsed it;
// now the first native-tier request parses it and later lookups reuse the map.
function createEmbeddedStylesheets(bytes: number): string {
  const rule = ".card-0 { display: flex; padding: 12px 16px; color: var(--ink); }\n";
  let css = "";
  for (let index = 0; css.length < bytes; index++) {
    css += rule.replace("card-0", `card-${index}`);
  }
  return JSON.stringify({ "/assets/farm-client.css": css });
}

const href = "/assets/farm-client.css";
let _sink: string | undefined;

for (const kilobytes of [50, 300]) {
  const embedded = createEmbeddedStylesheets(kilobytes * 1024);
  let cached: Record<string, string> | undefined;
  const getCached = () => (cached ??= JSON.parse(embedded) as Record<string, string>);
  assert.equal(getCached()[href], (JSON.parse(embedded) as Record<string, string>)[href]);

  test(`native-tier stylesheets per request (${kilobytes} KB CSS)`, async ({ bench }) => {
    await bench.compare(
      bench("parsed once, cached lookup", () => {
        _sink = getCached()[href];
      }),
      bench("previous parse per request", () => {
        _sink = (JSON.parse(embedded) as Record<string, string>)[href];
      }),
    );
  });
}
