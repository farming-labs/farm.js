// @vitest-environment node

import { Writable } from "node:stream";
import { testDescriptor, testNativeTree, testServer } from "@farm.js/renderer-tests";
import { createFarmNativeTreeResponse } from "@farm.js/core/internal/production-runtime";
import { lazy } from "preact/compat";
import { describe, expect, it } from "vitest";
import { preact } from "../index";
import * as serverRuntime from "../server";
import {
  ErrorBoundary,
  Suspense,
  createElement,
  generateHydrationScript,
  renderToPipeableStream,
  renderToReadableStream,
} from "../server";

testDescriptor({
  name: "preact",
  createDescriptor: preact,
  expected: {
    vite: "@farm.js/preact/vite",
    server: "@farm.js/preact/server",
    client: "@farm.js/preact/client",
    jsxImportSource: "preact",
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

describe("Preact renderer", () => {
  it("streams FARMJS elements through Preact's Node renderer", async () => {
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

      const stream = renderToPipeableStream(createElement("p", null, "Streamed from Preact"), {
        onShellReady() {
          stream.pipe(destination);
        },
        onShellError: reject,
        onError: reject,
      });
    });

    expect(html).toContain("<p>Streamed from Preact</p>");
  });

  it("streams FARMJS elements through the Web Streams renderer", async () => {
    const stream = renderToReadableStream(
      createElement("p", null, "Streamed through a readable stream"),
    );

    await expect(new Response(stream).text()).resolves.toContain(
      "<p>Streamed through a readable stream</p>",
    );
  });

  it("puts Farm's CSP nonce on the streaming init script only", async () => {
    const suspended = () => {
      const Late = lazy(async () => ({
        default: () => createElement("p", null, "late content"),
      }));
      return createElement(
        "main",
        null,
        createElement("div", {
          dangerouslySetInnerHTML: { __html: '<script nonce="guess">injected()</script>' },
        }),
        createElement(
          Suspense,
          { fallback: createElement("p", null, "waiting") },
          createElement(Late, null),
        ),
      );
    };
    const scriptTags = (html: string) => html.match(/<script\b[^>]*>/g) ?? [];
    const expectSecured = (html: string) => {
      expect(html).toContain("late content");
      expect(html).toContain('<script nonce="abc123">(function(){class e extends HTMLElement');
      expect(scriptTags(html).filter((tag) => tag.includes('nonce="abc123"'))).toHaveLength(1);
      expect(html).toContain('<script nonce="guess">injected()</script>');
    };

    expectSecured(
      await new Response(renderToReadableStream(suspended(), { nonce: "abc123" })).text(),
    );
    expectSecured(
      await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const destination = new Writable({
          write(chunk, _encoding, callback) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            callback();
          },
        });
        destination.once("finish", () => resolve(Buffer.concat(chunks).toString("utf8")));
        const stream = renderToPipeableStream(suspended(), {
          nonce: "abc123",
          onShellReady() {
            stream.pipe(destination);
          },
          onShellError: reject,
          onError: reject,
        });
      }),
    );
    const unsecured = await new Response(renderToReadableStream(suspended())).text();
    expect(unsecured).toContain("<script>(function(){class e extends HTMLElement");
  });

  it("reports an error in late content, and finishes the rest of the page", async () => {
    const failure = new Error("late failure");
    // Content that waits once, then renders or throws.
    const late = (delay: number, finish: () => unknown) => {
      let ready = false;
      let wait: Promise<void> | undefined;
      return () => {
        if (ready) return finish();
        wait ??= new Promise((resolve) => setTimeout(resolve, delay)).then(() => {
          ready = true;
        });
        throw wait;
      };
    };
    const fail = () => {
      throw failure;
    };
    const waiting = (name: string, content: unknown) =>
      createElement(
        Suspense,
        { fallback: createElement("i", null, `waiting for ${name}`) },
        content as never,
      );
    const Page = () => {
      const Direct = late(5, fail);
      const Nested = late(10, () => createElement("p", null, createElement(fail as never, null)));
      const Fine = late(20, () => createElement("b", null, "late content"));
      return createElement(
        "main",
        null,
        waiting("direct", createElement(Direct as never, null)),
        waiting("nested", createElement("div", null, createElement(Nested as never, null))),
        waiting("fine", createElement(Fine as never, null)),
      );
    };
    const expectFinished = (html: string, errors: unknown[]) => {
      expect(errors).toEqual([failure, failure]);
      expect(html).toContain("waiting for direct");
      expect(html).toContain("<b>late content</b>");
      // Only the content that rendered arrives.
      expect(html.match(/<preact-island /g)).toHaveLength(1);
      expect(html.endsWith("</div>")).toBe(true);
    };

    const errors: unknown[] = [];
    const onError = (error: unknown) => void errors.push(error);
    const html = await new Response(
      renderToReadableStream(createElement(Page, null), { onError }),
    ).text();
    expectFinished(html, errors);

    errors.length = 0;
    const piped = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          callback();
        },
      });
      destination.once("finish", () => resolve(Buffer.concat(chunks).toString("utf8")));
      const stream = renderToPipeableStream(createElement(Page, null), {
        onShellReady() {
          stream.pipe(destination);
        },
        onShellError: reject,
        onError,
      });
    });
    expectFinished(piped, errors);
  });

  it("fails the shell when a page throws under the route error boundary", async () => {
    // Farm wraps a route with an error.tsx this way and renders the error page
    // itself, with its status, once the shell fails.
    const Page = () => {
      throw new Error("page failed");
    };
    const Layout = (props: { children?: unknown }) => createElement("body", null, props.children);
    const Fallback = () => createElement("p", null, "fallback");
    const route = createElement(
      ErrorBoundary,
      { Fallback },
      createElement(
        "div",
        { "data-farm-layout-boundary": "true" },
        createElement(Layout, null, createElement(Page, null)),
      ),
    );

    const outcome = await new Promise<string>((resolve) => {
      renderToPipeableStream(route, {
        onShellReady: () => resolve("shell ready"),
        onShellError: (error) => resolve(`shell error: ${(error as Error).message}`),
        onError() {},
      });
    });

    expect(outcome).toBe("shell error: page failed");
  });

  it("waits for a suspended lazy component in a buffered render", async () => {
    // Farm renders the not-found and error documents with renderToString, layouts included. A
    // layout holding a lazy component made Preact's synchronous renderer throw.
    const Nav = lazy(
      () =>
        new Promise<{ default: () => unknown }>((resolve) =>
          setTimeout(() => resolve({ default: () => createElement("nav", null, "lazy nav") }), 5),
        ),
    );
    const html = await serverRuntime.renderToString(
      createElement(
        "body",
        null,
        createElement(
          Suspense,
          { fallback: createElement("p", null, "waiting") },
          createElement(Nav, null),
        ),
        createElement("main", null, "not found"),
      ),
    );

    expect(html).toContain("<nav>lazy nav</nav>");
    expect(html).toContain("<main>not found</main>");
    expect(html).not.toContain("waiting");
  });

  describe("content that waits outside every Suspense", () => {
    const pipe = (element: unknown) =>
      new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const destination = new Writable({
          write(chunk, _encoding, callback) {
            chunks.push(Buffer.from(chunk));
            callback();
          },
        });
        destination.once("finish", () => resolve(Buffer.concat(chunks).toString("utf8")));
        const stream = renderToPipeableStream(element, {
          onShellReady: () => stream.pipe(destination),
          onShellError: reject,
          onError: () => {},
        });
      });
    const read = (element: unknown) => new Response(renderToReadableStream(element)).text();
    /** Waits once, then renders what `finish` returns. */
    const waiting = (finish: () => unknown) => {
      let ready = false;
      const load = new Promise<void>((resolve) => setTimeout(resolve, 5)).then(() => {
        ready = true;
      });
      const Waiting = () => {
        if (!ready) throw load;
        return finish();
      };
      return createElement(Waiting as never, null);
    };
    const withoutComments = (html: string) => html.replace(/<!--.*?-->/g, "");

    it.each([
      ["a Node stream", pipe],
      ["a web stream", read],
    ])("is in the page of %s, with the rest", async (_, render) => {
      // At the root, in an element, and next to a <Suspense> that waits as well.
      expect(withoutComments(await render(waiting(() => "data")))).toBe("data");
      const page = createElement("main", null, [
        waiting(() => createElement("p", null, "data")),
        createElement(
          Suspense,
          { fallback: "loading" },
          waiting(() => createElement("b", null, "late")),
        ),
      ]);
      expect(withoutComments(await render(page))).toBe("<main><p>data</p><b>late</b></main>");
    });

    it.each([
      ["a Node stream", pipe],
      ["a web stream", read],
    ])("fails the page of %s when it throws", async (_, render) => {
      const failure = new Error("no data");
      const page = waiting(() => {
        throw failure;
      });
      await expect(render(createElement("main", null, page))).rejects.toBe(failure);
    });
  });

  it("does not require a renderer-specific hydration bootstrap", () => {
    expect(generateHydrationScript()).toBe("");
  });
});
