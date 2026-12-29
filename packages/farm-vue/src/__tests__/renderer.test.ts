// @vitest-environment node

import { Writable } from "node:stream";
import {
  testDescriptor,
  testNativeTree,
  testServer,
  testServerQuery,
} from "@farm.js/renderer-tests";
import { createFarmNativeTreeResponse } from "@farm.js/core/internal/production-runtime";
import { defineComponent, h, type FunctionalComponent } from "vue";
import { describe, expect, it } from "vitest";
import type { ServerQuery } from "@farm.js/core/server-query";
import { useServerQuery } from "../bindings";
import { vue } from "../index";
import * as serverRuntime from "../server";
import {
  createElement,
  generateHydrationScript,
  markFunctionComponent,
  renderToPipeableStream,
  renderToReadableStream,
  renderToString,
} from "../server";

testDescriptor({
  name: "vue",
  createDescriptor: vue,
  expected: {
    vite: "@farm.js/vue/vite",
    server: "@farm.js/vue/server",
    client: "@farm.js/vue/client",
    componentExtensions: [".vue"],
    buildConcurrency: "serial",
    capabilities: {
      streaming: { node: true, web: true },
      functionComponents: true,
    },
  },
});

testServer(serverRuntime);
testNativeTree(serverRuntime, async (html) => {
  // As a mobile app's server answers a native-tier screen: the page's HTML read into a tree.
  const response = await createFarmNativeTreeResponse({
    request: new Request("https://app.example/trails", {
      headers: { accept: "application/vnd.farm.native+json" },
    }),
    renderPage: () =>
      new Response(
        `<!DOCTYPE html><html><head><title>Trails</title></head><body><div id="__farm_page__">${html}</div></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
    loadStylesheet: () => "",
  });
  return response.json();
});

testServerQuery({
  name: "vue",
  renderQuery(query) {
    const Account = defineComponent({
      setup() {
        const account = useServerQuery(
          query as unknown as ServerQuery<undefined, { email: string }>,
          undefined,
        );
        return () => h("p", `account=${account.data.value?.email ?? "loading"}`);
      },
    });
    return renderToString(createElement(Account, null));
  },
});

describe("Vue renderer", () => {
  it("streams FARMJS elements through Vue's Node adapter", async () => {
    const html = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          callback();
        },
      });
      destination.once("finish", () => resolve(Buffer.concat(chunks).toString("utf8")));
      destination.once("error", reject);

      const stream = renderToPipeableStream(createElement("p", null, "Streamed from Vue"), {
        onShellReady() {
          stream.pipe(destination);
        },
        onShellError: reject,
        onError: reject,
      });
    });

    expect(html).toContain("<p>Streamed from Vue</p>");
  });

  it("streams FARMJS elements through Vue's Web adapter", async () => {
    const stream = renderToReadableStream(createElement("p", null, "Vue Web stream"));

    await expect(new Response(stream).text()).resolves.toContain("<p>Vue Web stream</p>");
  });
  it("passes FARMJS children through Vue's default slot", async () => {
    const Layout = defineComponent({
      setup:
        (_, { slots }) =>
        () =>
          h("section", { class: "layout" }, slots.default?.()),
    });

    const html = await renderToString(
      createElement(Layout, {
        children: createElement("p", null, "Nested route"),
      }),
    );

    expect(html).toContain('<section class="layout"><p>Nested route</p></section>');
  });

  it("passes the elements of a layout's route slots as named slots", async () => {
    const Layout = defineComponent({
      setup:
        (_, { attrs, slots }) =>
        () =>
          h("main", { "data-attrs": Object.keys(attrs).join() }, [
            h("aside", slots.team?.()),
            slots.default?.(),
          ]),
    });

    const html = await renderToString(
      createElement(Layout, {
        params: {},
        team: createElement("div", { "data-farm-route-slot": "team" }, "Team page"),
        children: createElement("p", null, "Nested route"),
      }),
    );

    expect(html).toContain('<aside><div data-farm-route-slot="team">Team page</div></aside>');
    expect(html).toContain("<p>Nested route</p>");
    // Otherwise Vue writes team="[object Object]" on the layout's root element.
    expect(html).toContain('data-attrs="params"');
  });

  it("materializes plain function components before handing them to Vue", async () => {
    const Layout = markFunctionComponent(({ children }: { children?: unknown }) =>
      createElement("section", { class: "function-layout" }, children),
    );

    const html = await renderToString(
      createElement(Layout, { children: createElement("p", null, "Function route") }),
    );

    expect(html).toContain('<section class="function-layout"><p>Function route</p></section>');
  });

  it("reports async function components instead of rendering a promise", async () => {
    const AsyncComponent = markFunctionComponent(async () =>
      createElement("p", null, "not supported"),
    );

    await expect(renderToString(createElement(AsyncComponent, null))).rejects.toThrow(
      "does not support async function components",
    );
  });

  it("renders native Vue functional components with their slots and attrs", async () => {
    const Emphasis: FunctionalComponent = (_props, ctx) =>
      h("em", ctx.attrs, ctx.slots.default?.());

    const html = await renderToString(
      createElement(
        Emphasis,
        { className: "native", "data-kind": "functional" },
        createElement("span", null, "slotted"),
      ),
    );

    expect(html).toContain('<em data-kind="functional" class="native"><span>slotted</span></em>');
  });

  it("reports a render error as a shell error", async () => {
    const Boom = defineComponent({
      setup: () => () => {
        throw new Error("vue shell boom");
      },
    });

    const outcome = await new Promise<string>((resolve) => {
      const stream = renderToPipeableStream(createElement(Boom, null), {
        onShellReady() {
          resolve("shell-ready");
        },
        onShellError() {
          resolve("shell-error");
        },
        onError() {
          resolve("error");
        },
      });
      void stream;
    });

    expect(outcome).toBe("shell-error");
  });

  it("settles the piped destination when the render errors instead of hanging", async () => {
    const Boom = defineComponent({
      setup: () => () => {
        throw new Error("vue stream boom");
      },
    });

    // Mirror core's buffered pipeable consumer: pipe on shell-ready, and let the
    // Writable's finish/error be the only way the promise settles. A regression
    // (error not forwarded to the destination) would hang until the test times out.
    const outcome = await new Promise<string>((resolve, reject) => {
      const destination = new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      });
      let started = false;
      destination.once("finish", () => resolve("finish"));
      destination.once("error", () => resolve("destination-error"));

      const stream = renderToPipeableStream(createElement(Boom, null), {
        onShellReady() {
          started = true;
          stream.pipe(destination);
        },
        onShellError(error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        },
        onError() {
          if (!started) reject(new Error("errored before shell"));
        },
      });
    }).catch((error: Error) => `shell-error:${error.message}`);

    // Either classification is acceptable; the point is that it settles.
    expect(outcome).toMatch(/^(destination-error|shell-error:)/);
  }, 5000);

  it("does not require a renderer-specific hydration bootstrap", () => {
    expect(generateHydrationScript()).toBe("");
  });

  it("emits numeric scale without a px unit, matching React's unitless set", async () => {
    const html = await renderToString(
      createElement("div", { style: { scale: 1.5, opacity: 0.5, width: 100, zIndex: 3 } }),
    );

    expect(html).toMatch(/scale:\s*1\.5(?!px)/);
    expect(html).not.toMatch(/scale:\s*1\.5px/);
    expect(html).toMatch(/opacity:\s*0?\.5(?!px)/);
    expect(html).toMatch(/z-index:\s*3(?!px)/);
    expect(html).toMatch(/width:\s*100px/);
  });

  it("keeps translate and rotate unit-bearing, matching React's unitless set", async () => {
    const html = await renderToString(
      createElement("div", { style: { translate: 10, rotate: 45 } }),
    );

    expect(html).toMatch(/translate:\s*10px/);
    expect(html).toMatch(/rotate:\s*45px/);
  });
});
