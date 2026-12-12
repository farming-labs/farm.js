import assert from "node:assert/strict";
import { test } from "node:test";
import { collectDocs, renderAgentsMd } from "./docs.mjs";

test("every docs page lands under .farm-docs with its title", () => {
  const docs = collectDocs();
  const paths = docs.map((doc) => doc.path);
  assert.ok(paths.includes(".farm-docs/index.md"));
  assert.ok(paths.includes(".farm-docs/routing.md"));
  assert.ok(paths.includes(".farm-docs/renderers/vue.md"));
  assert.equal(new Set(paths).size, paths.length, "no two pages share a path");
  assert.equal(docs.find((doc) => doc.path === ".farm-docs/middleware.md")?.title, "Middleware");
});

test("AGENTS.md indexes every page and keeps the project's own instructions", () => {
  const docs = [
    { path: ".farm-docs/routing.md", title: "Routing", content: "" },
    { path: ".farm-docs/middleware.md", title: "Middleware", content: "" },
  ];
  const fresh = renderAgentsMd(docs);
  assert.match(
    fresh,
    /- `\.farm-docs\/routing\.md`: Routing\n- `\.farm-docs\/middleware\.md`: Middleware/,
  );

  const merged = renderAgentsMd(docs, "# Project rules\n\nUse pnpm.\n");
  assert.ok(merged.startsWith("# Project rules\n\nUse pnpm.\n\n<!-- BEGIN:farmjs-agent-rules -->"));
  assert.equal(renderAgentsMd(docs, merged), merged, "rendering again replaces the block in place");
});
