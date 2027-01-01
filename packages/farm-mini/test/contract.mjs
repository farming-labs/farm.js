import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { h } from "preact";
import { useState as usePreactState } from "preact/hooks";
import { renderToStringAsync } from "preact-render-to-string";
import { defineConfig, escapeHtml } from "@farm.js/mini";

const before =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">';
const after = "</body></html>";
const text = `雪 <&>"' 🌱`;
const escaped = "雪 &lt;&amp;&gt;&quot;&#39; 🌱";
const title = "<title>" + escaped + "</title>";
const metadata = { title: text };
const page = (body) => ({ metadata, default: () => body });

export function checkPages(createApp) {
  const plain = createApp();

  test("host shell preserves literals and escapes repeated metadata and plain text", async () => {
    const shell =
      '<!doctype html><html lang="{{farm:lang}}"><head><title>{{farm:title}}</title>' +
      '<meta content="{{farm:description}}">{{farm:headHtml}}</head><body>雪' +
      "<main>{{farm:bodyHtml}}</main>{{farm:title}}{{farm:description}}</body></html>";
    const app = createApp({ lang: text, shell });
    const encoded = "雪 &#60;&#38;&#62;&#34;&#39; 🌱";
    const input = { metadata: { title: text, description: text }, default: () => text };
    const expected =
      `<!doctype html><html lang="${encoded}"><head><title>${encoded}</title>` +
      `<meta content="${encoded}"></head><body>雪<main>${escaped}</main>${encoded}${encoded}</body></html>`;
    assert.equal(Buffer.from(await app.renderDocument(input)).toString(), expected);
    const response = await app.renderPage(input);
    assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(await response.text(), expected);
  });

  test("a live page gets a tag for each metadata field, over the site's", async () => {
    const shell = "<title>{{farm:title}}</title>{{farm:headHtml}}<main>{{farm:bodyHtml}}</main>";
    const write = async (app, metadata) =>
      Buffer.from(await app.renderDocument({ metadata, default: () => "" })).toString();
    const image = "https://cdn.example/og.png?a=1&b=2";
    const tags =
      '<meta name="description" content="Hi"><meta property="og:title" content="A &amp; B">' +
      '<meta property="og:description" content="Hi"><meta property="og:type" content="website">' +
      '<meta property="og:image" content="https://cdn.example/og.png?a=1&amp;b=2">';
    const plain = createApp({ shell });
    const own = { title: "A & B", description: "Hi" };
    assert.equal(
      await write(plain, { ...own, openGraph: { images: image } }),
      `<title>A &#38; B</title>${tags}<main></main>`,
    );
    assert.equal(
      await write(plain, { title: "A", robots: "noindex" }),
      '<title>A</title><meta name="robots" content="noindex"><main></main>',
    );

    const metadata = {
      metadataBase: new URL("https://example.org"),
      title: { default: "Docs", template: "%s & Docs" },
      description: "Hi",
      openGraph: { images: image },
      icons: "/icon.svg",
    };
    const site = createApp({ shell, metadata });
    const icon = '<link rel="icon" href="https://example.org/icon.svg">';
    const graph = tags.replace('<meta property="og:type"', icon + "$&");
    assert.equal(
      await write(site, { title: "$& <A>" }),
      "<title>$&#38; &#60;A&#62; &#38; Docs</title>" +
        graph.replace("A &amp; B", () => "$&amp; &lt;A&gt; &amp; Docs") +
        "<main></main>",
    );
    assert.equal(
      await write(site, {}),
      `<title>Docs</title>${graph.replace("A &amp; B", "Docs")}<main></main>`,
    );
    assert.match(
      await write(createApp({ metadata }), { title: { absolute: "A" }, keywords: ["b", "c"] }),
      /<title>A<\/title><meta name="description" content="Hi">.+ name="keywords" content="b, c"/,
    );

    await assert.rejects(write(plain, { title: "A", icons: "/icon.svg" }), {
      code: "INVALID_INPUT",
      message: "Set `metadata.icons` to a full URL or set `metadata.metadataBase`.",
    });
    const bare = "{{farm:title}}{{farm:bodyHtml}}";
    assert.throws(() => createApp({ shell: bare, metadata }), { message: /headHtml/ });
    await assert.rejects(write(createApp({ shell: bare }), { title: "A", robots: "noindex" }), {
      code: "INVALID_INPUT",
      message: /headHtml/,
    });
    assert.throws(() => createApp({ metadata: { opengraph: {} } }), {
      code: "INVALID_OPTIONS",
      message: "Correct or remove unknown fields: `metadata.opengraph`.",
    });
  });

  test("host shell inserts each renderer result once without reparsing slot text", async () => {
    const token = "{{farm:bodyHtml}}$&{{farm:title}}";
    let calls = 0;
    const app = createApp({
      shell: "{{farm:headHtml}}<main>{{farm:bodyHtml}}</main>{{farm:description}}{{farm:title}}",
      renderer: {
        renderToString: () => assert.fail("Use the head-aware renderer."),
        async renderToStringWithHead(body) {
          calls++;
          return { head: "<!--" + token + "-->", html: "<b>" + body + "</b>" };
        },
      },
    });
    const inputs = ["", token, "雪".repeat(64000)];
    const outputs = await Promise.all(
      inputs.map((value) =>
        app.renderDocument({
          generateMetadata: async () => ({ title: "{{farm:headHtml}}", description: "" }),
          default: () => value,
        }),
      ),
    );
    assert.equal(calls, inputs.length);
    for (const [i, value] of inputs.entries()) {
      assert.equal(
        Buffer.from(outputs[i]).toString(),
        "<!--" + token + "--><main><b>" + value + "</b></main>{{farm:headHtml}}",
      );
    }
  });

  test("host shell rejects invalid slots at startup and keeps values private to each app", async () => {
    const body = "{{farm:bodyHtml}}";
    const head = "{{farm:headHtml}}";
    for (const shell of [
      null,
      1,
      {},
      "",
      head,
      body + body,
      head + head + body,
      body + head,
      "{{farm:missing}}" + body,
      body + "{{farm:title",
      body + "\0",
      body + "\ud800",
    ]) {
      assert.throws(() => createApp({ shell }), { code: "INVALID_OPTIONS", message: /shell/ });
    }
    const renderer = {
      renderToString: String,
      renderToStringWithHead: () => ({ head: "", html: "" }),
    };
    assert.throws(() => createApp({ shell: body, renderer }), { code: "INVALID_OPTIONS" });
    const config = { shell: "a" + body };
    const a = createApp(config);
    config.shell = body + "b";
    const b = createApp(config);
    assert.equal(Buffer.from(await a.renderDocument(page(""))).toString(), "a");
    assert.equal(Buffer.from(await b.renderDocument(page("x"))).toString(), "xb");
    const required = createApp({ shell: "{{farm:description}}" + body });
    await assert.rejects(required.renderDocument(page("x")), {
      code: "INVALID_INPUT",
      message: /description/,
    });
    const empty = createApp({ shell: body });
    assert.equal((await empty.renderDocument(page(""))).length, 0);
    const tags = createApp({
      shell: "{{farm:lang}}{{farm:title}}" + body,
      lang: "{{farm:bodyHtml}}",
    });
    assert.equal(
      Buffer.from(await tags.renderDocument(page("x"))).toString(),
      "{{farm:bodyHtml}}雪 &#60;&#38;&#62;&#34;&#39; 🌱x",
    );
    await assert.rejects(a.renderDocument(page("\ud800")), { code: "INVALID_INPUT" });
  });

  test("writing a document never constructs a Web response", async (t) => {
    // Node 22 exposes Response through an accessor, so mock the constructor itself.
    const original = Object.getOwnPropertyDescriptor(globalThis, "Response");
    const response = t.mock.fn(globalThis.Response);
    t.after(() => Object.defineProperty(globalThis, "Response", original));
    Object.defineProperty(globalThis, "Response", { configurable: true, value: response });
    const result = await plain.renderDocument(page("a & b"));
    assert.equal(Buffer.from(result).toString(), before + title + "</head><body>a &amp; b" + after);
    assert.equal(response.mock.callCount(), 0);
    await plain.renderPage(page("a & b"));
    assert.equal(response.mock.callCount(), 1);
  });

  test("direct output has the same bytes as a response, including escaping and renderer markup", async () => {
    const input = { metadata: { title: text, description: text }, default: () => text };
    const custom = createApp({
      renderer: {
        renderToString: escapeHtml,
        renderToStringWithHead: (value) => ({
          html: "<b>" + escapeHtml(value) + "</b>",
          head: '<meta name="author" content="A">',
        }),
      },
    });
    for (const app of [plain, custom]) {
      const bytes = Buffer.from(await app.renderDocument(input));
      assert.deepEqual(bytes, Buffer.from(await (await app.renderPage(input)).bytes()));
      assert(bytes.toString().includes(title));
      assert(!bytes.toString().includes(text));
    }
  });

  test("direct output validates input, preserves errors and never caches a page", async () => {
    const error = new Error("render failed");
    const props = { value: text };
    let calls = 0;
    const post = {
      generateMetadata(input) {
        assert.equal(input, props);
        return { title: input.value };
      },
      async default(input) {
        assert.equal(input, props);
        if (++calls === 1) throw error;
        return String(calls);
      },
    };
    await assert.rejects(plain.renderDocument(post, props), (e) => e === error);
    for (const i of [2, 3]) {
      const result = await plain.renderDocument(post, props);
      assert.equal(Buffer.from(result).toString(), before + title + "</head><body>" + i + after);
    }
    for (const bad of ["x\0", "\ud800"]) {
      await assert.rejects(plain.renderDocument(page(bad)), { code: "INVALID_INPUT" });
      const invalid = createApp({ renderer: { renderToString: () => bad } });
      await assert.rejects(invalid.renderDocument(page(text)), { code: "INVALID_OUTPUT" });
    }
  });

  test("plain text and metadata cannot add markup or attributes", async () => {
    const app = createApp(defineConfig({ lang: 'en" onload="bad' }));
    const response = await app.renderPage({
      metadata: { title: text, description: text },
      default: async () => text,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(
      await response.text(),
      before.replace('lang="en"', 'lang="en&quot; onload=&quot;bad"') +
        title +
        '<meta name="description" content="' +
        escaped +
        '"></head><body>' +
        escaped +
        after,
    );
    const empty = await plain.renderPage({ metadata: { title: "" }, default: () => "" });
    assert.equal(await empty.text(), before + "<title></title></head><body>" + after);
  });

  test("a page and its generated metadata receive the same props once", async () => {
    const props = { params: { slug: text } };
    const calls = [];
    const app = createApp({
      renderer: {
        renderToString() {
          throw new Error("Rendered twice.");
        },
        async renderToStringWithHead(value) {
          calls.push("renderer");
          assert.equal(value, props.params);
          return {
            html: "<h1>" + escapeHtml(value.slug) + "</h1>",
            head: '<link rel="stylesheet" href="/site.css">',
          };
        },
      },
    });
    const response = await app.renderPage(
      {
        async generateMetadata(input) {
          calls.push("metadata");
          assert.equal(input, props);
          return { title: input.params.slug };
        },
        async default(input) {
          calls.push("page");
          assert.equal(input, props);
          return input.params;
        },
      },
      props,
    );
    assert.equal(
      await response.text(),
      before +
        title +
        '<link rel="stylesheet" href="/site.css"></head><body><h1>' +
        escaped +
        "</h1>" +
        after,
    );
    assert.deepEqual(calls, ["metadata", "page", "renderer"]);
  });

  for (const [name, element, renderToString, useValue, heading] of [
    ["React", createElement, renderToStaticMarkup, useState, "A &amp; &lt;B&gt;"],
    ["Preact", h, renderToStringAsync, usePreactState, "A &amp; &lt;B>"],
  ]) {
    test(name + " owns page component execution and hooks", async () => {
      function Post({ heading }) {
        const [value] = useValue(heading);
        return element("article", null, element("h1", null, value));
      }
      const app = createApp(defineConfig({ renderer: { createElement: element, renderToString } }));
      const response = await app.renderPage({ metadata, default: Post }, { heading: "A & <B>" });
      assert.equal(
        await response.text(),
        before + title + "</head><body><article><h1>" + heading + "</h1></article>" + after,
      );
    });
  }

  test("invalid config and page metadata fail before the component runs", async () => {
    for (const renderer of [
      null,
      undefined,
      {},
      { renderToString: true },
      { renderToString() {}, renderToStringWithHead: 42 },
      { renderToString() {}, createElement: "button" },
      { name: 3, server: "invalid" },
      { name: "custom", server: "" },
      { name: "custom", server: "invalid", appSetup: "setup" },
    ]) {
      assert.throws(() => createApp({ renderer }), /renderer/);
    }
    assert.throws(
      () => createApp({ renderer: { name: "missing", server: "./no-server.cjs" } }),
      (error) => error.code === "INVALID_OPTIONS" && error.cause.code === "MODULE_NOT_FOUND",
    );
    for (const config of [
      null,
      "blood",
      { blood: true },
      { experimental: {} },
      { lang: null },
      { lang: "en\0" },
    ]) {
      assert.throws(() => createApp(config), { code: "INVALID_OPTIONS" });
    }
    const fail = () => assert.fail("Invalid input reached the page.");
    for (const input of [
      null,
      { metadata },
      { default: fail },
      { default: fail, metadata, generateMetadata: () => metadata },
      { default: fail, generateMetadata: true },
      { default: fail, generateMetadata: () => null },
      { default: fail, metadata: { title: 1 } },
      { default: fail, metadata: { title: "\ud800" } },
      { default: fail, metadata: { title: "", description: 0 } },
    ]) {
      await assert.rejects(plain.renderPage(input), { code: "INVALID_INPUT" });
    }
    await assert.rejects(plain.renderPage({ default: fail, metadata }, null), {
      code: "INVALID_INPUT",
    });
    for (const body of [null, { html: "<b>" }, "x\0y", "\udc00"]) {
      await assert.rejects(plain.renderPage(page(body)), /body/);
    }
  });

  test("malformed renderer results reject", async () => {
    for (const renderer of [
      { renderToString: () => null },
      { renderToString: () => "bad\0html" },
      { renderToString: () => "", renderToStringWithHead: () => null },
      { renderToString: () => "", renderToStringWithHead: () => ({ html: "body", head: 3 }) },
      { renderToString: () => "", renderToStringWithHead: () => ({ html: null, head: "" }) },
      { renderToString: () => "", renderToStringWithHead: () => ({ html: "\ud800", head: "" }) },
    ]) {
      await assert.rejects(createApp({ renderer }).renderPage(page(1)), {
        code: "INVALID_OUTPUT",
        message: /renderer/,
      });
    }
  });

  test("page and renderer errors propagate and later requests still render", async () => {
    const cause = new Error("Page failed.");
    const fail = () => {
      throw cause;
    };
    const app = createApp({
      renderer: {
        async renderToString(value) {
          if (value === 0) throw cause;
          return "<p>" + value + "</p>";
        },
      },
    });
    for (const input of [
      page(0),
      { metadata, default: fail },
      { generateMetadata: fail, default: fail },
    ]) {
      await assert.rejects(app.renderPage(input), (error) => error === cause);
    }
    const next = await app.renderPage(page(1));
    assert.equal(await next.text(), before + title + "</head><body><p>1</p>" + after);
  });
}
