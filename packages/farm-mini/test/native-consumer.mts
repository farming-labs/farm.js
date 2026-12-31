import { createApp, type FarmApp } from "@farm.js/mini";
import { createApp as rust } from "@farm.js/mini/rust";
import { createApp as blood } from "@farm.js/mini/blood";

if (createApp !== rust) throw new Error("Expected the Rust default.");
for (const create of [createApp, rust, blood]) {
  const app = create() satisfies FarmApp;
  const bytes: Uint8Array = await app.renderDocument({
    metadata: { title: "A & B" },
    default: () => "<h1>",
  });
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
