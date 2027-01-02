import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createApp, defineConfig } from "@farm.js/mini";
import { createApp as createNodeApp, createHandler } from "@farm.js/mini/node";
import { react } from "../../farm-react/dist/index.mjs";
import { preact } from "../../farm-preact/dist/index.mjs";
import { createElement } from "react";
import { renderToString as renderReact } from "react-dom/server";
import { h } from "preact";
import { renderToString as renderPreact } from "preact-render-to-string";

for (const [descriptor, element, render] of [
  [react(), createElement, renderReact],
  [preact(), h, renderPreact],
]) {
  test("render with the installed Farm.js " + descriptor.name + " adapter", async (t) => {
    const config = defineConfig({
      root: fileURLToPath(new URL("../../farm-" + descriptor.name, import.meta.url)),
      renderer: descriptor,
    });
    const app = createApp(config);
    const page = {
      metadata: { title: "Index" },
      default: ({ name }) => element("h1", null, name),
    };
    const props = { name: "A & B" };
    const html = await (await app.renderPage(page, props)).text();
    assert.match(html, /<body><h1>A &amp; B<\/h1><\/body>/);
    assert.equal(await app.renderDocument(page, props), html);
    const template = {
      ...config,
      shell: "<head>{{farm:headHtml}}</head><article>{{farm:bodyHtml}}</article>",
    };
    const shell = createApp(template);
    const name = "A & <B>";
    const body = await shell.renderDocument(page, { name });
    const expected = render(element("h1", null, name));
    assert.equal(body, `<head></head><article>${expected}</article>`);
    const node = createNodeApp(template);
    const bytes = await node.renderDocument(page, { name });
    assert.ok(Buffer.isBuffer(bytes));
    assert.equal(bytes.toString(), body);

    const handler = await createHandler({
      ...config,
      metadata: { url: "https://example.org" },
      pages: {
        "/docs": { metadata: page.metadata, default: () => element("h1", null, name) },
        "/people/[id]": {
          metadata: page.metadata,
          default: ({ params }) => element("h1", null, params.id),
        },
      },
    });
    const server = createServer(handler).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const result = await fetch("http://127.0.0.1:" + server.address().port + "/docs");
    const doc = await result.text();
    assert.ok(doc.includes('<link rel="canonical" href="https://example.org/docs">'));
    assert.ok(doc.includes(`<body>${expected}</body>`));
    const profile = await fetch(new URL("/people/" + encodeURIComponent(name), result.url));
    assert.ok((await profile.text()).includes(`<body>${expected}</body>`));
    await handler.revalidatePath("/docs", {
      metadata: page.metadata,
      default: () => element("h1", null, "New & improved"),
    });
    const refreshed = await fetch(result.url);
    assert.match(await refreshed.text(), /<body><h1>New &amp; improved<\/h1><\/body>/);
  });
}
