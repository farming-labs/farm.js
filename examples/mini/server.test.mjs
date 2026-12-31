import { expect, test } from "bun:test";
import { createApp } from "@farm.js/mini";
import { serve } from "./server.mjs";

test("only declared public pages are reused, with fresh live requests and explicit errors", async () => {
  const app = createApp();
  const page = {
    metadata: { title: "A & B" },
    default: ({ value }) => value,
  };
  const html = await app.renderDocument(page, { value: "<static>" });
  expect(html).toBeInstanceOf(Uint8Array);
  const expected = new TextDecoder("utf-8", { fatal: true }).decode(html);
  const errors = [];
  let visits = 0;
  const server = serve({
    files: new Map([["/guide", new Response(html, { headers: { "Content-Type": "text/html" } })]]),
    async render(request) {
      switch (new URL(request.url).pathname) {
        case "/fail":
          throw new Error("Private details");
        case "/moved":
          return new Response(null, { status: 307, headers: { Location: "/guide" } });
        case "/live":
          return app.renderDocument(page, { value: "<visit " + ++visits + ">" });
        default:
          return null;
      }
    },
    onError: (error) => errors.push(error),
  });
  const { port } = server;
  const get = (path, method = "GET") => fetch(new URL(path, server.url), { method });
  try {
    expect(server.hostname).toBe("127.0.0.1");
    expect(await (await get("/guide")).text()).toBe(expected);
    expect(await (await get("/guide?ref=1")).text()).toBe(expected);
    const head = await get("/guide", "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength(html)));
    expect(await head.text()).toBe("");
    for (const path of ["/guide", "/live"]) {
      const response = await get(path, "POST");
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, HEAD");
    }
    expect((await get("/unknown")).status).toBe(404);
    expect((await get("/guide/extra")).status).toBe(404);
    const moved = await fetch(new URL("/moved", server.url), { redirect: "manual" });
    expect(moved.status).toBe(307);
    expect(moved.headers.get("location")).toBe("/guide");
    const first = await get("/live");
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(first.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await first.text()).toContain("&lt;visit 1&gt;");
    const failed = await get("/fail");
    expect(failed.status).toBe(500);
    expect(await failed.text()).toBe("Internal Server Error");
    expect(errors[0].message).toBe("Private details");
    expect(await (await get("/live")).text()).toContain("&lt;visit 2&gt;");
    expect(() => serve({ port: server.port })).toThrow();
  } finally {
    await server.stop(true);
  }
  const replacement = serve({ port });
  try {
    expect(replacement.port).toBe(port);
    expect((await get("/guide")).status).toBe(404);
  } finally {
    await replacement.stop(true);
  }
});

test("reject route patterns and unusable responses before listening", () => {
  for (const path of ["/docs/*", "/:slug", "/../test", "/%2f", "//", "/foo?bar"]) {
    expect(() => serve({ files: new Map([[path, new Response("body")]]) })).toThrow(/path/);
  }
  expect(() => serve({ files: new Map([["/x", null]]) })).toThrow(/Response/);
});
