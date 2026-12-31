import { createFarmApp, type FarmApp } from "@farm.js/mini";
import { createFarmApp as rust } from "@farm.js/mini/rust";
import { createFarmApp as blood } from "@farm.js/mini/blood";

if (createFarmApp !== rust) throw new Error("Expected the Rust default.");
for (const create of [createFarmApp, rust, blood]) {
  const app: FarmApp = create();
  const bytes = await app.renderDocument({ metadata: { title: "A & B" }, default: () => "<h1>" });
  if (!(bytes instanceof Uint8Array) || !new TextDecoder().decode(bytes).includes("&lt;h1&gt;")) {
    throw new Error("Expected direct UTF-8 output.");
  }
  const response = await app.renderPage({ metadata: { title: "A & B" }, default: () => "<h1>" });
  if (
    !(await response.text()).endsWith(
      "<title>A &amp; B</title></head><body>&lt;h1&gt;</body></html>",
    )
  ) {
    throw new Error("Invalid native HTML.");
  }
}
