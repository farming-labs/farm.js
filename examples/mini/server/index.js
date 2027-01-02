import { createRequire } from "node:module";

const empty = new Uint8Array();

async function buffer(response) {
  if (
    !(response instanceof Response) ||
    response.bodyUsed ||
    response.body?.locked ||
    !response.status
  ) {
    throw new TypeError("Pass a fresh Response with an HTTP status.");
  }
  const fields = [...response.headers];
  if (!response.headers.has("cache-control")) fields.push(["cache-control", "private, no-store"]);
  if (!response.headers.has("x-content-type-options"))
    fields.push(["x-content-type-options", "nosniff"]);
  return [response.status, fields, Buffer.from(await response.arrayBuffer())];
}

// Only fixed, public responses may bypass the application.
export async function serve({
  files = new Map(),
  paths,
  render,
  port = 0,
  onError = console.error,
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError("Pass an integer port between 0 and 65535.");
  }
  if (typeof onError !== "function" || (render !== undefined && typeof render !== "function")) {
    throw new TypeError("Pass functions for render and onError.");
  }
  if (paths !== undefined && (!render || !Array.isArray(paths))) {
    throw new TypeError("Pass an array of live paths and a render function together.");
  }
  let native;
  try {
    native = createRequire(import.meta.url)("../.farm/server.node");
  } catch (cause) {
    throw new Error(
      "Build the Rust listener with `pnpm --filter farm-mini-example build:server`.",
      { cause },
    );
  }
  const pages = [];
  for (const [path, response] of files) pages.push([path, ...(await buffer(response))]);
  const host = native.listen(port, pages, render ? paths : [], dispatch);
  const hostname = "127.0.0.1";
  const url = "http://" + hostname + ":" + host.port;
  return {
    hostname,
    port: host.port,
    url: new URL(url),
    closed: host.closed,
    stop() {
      host.stop();
      return host.closed;
    },
  };

  async function dispatch(ticket, target, head, headers) {
    try {
      const request = new Request(url + target, { method: head ? "HEAD" : "GET", headers });
      const result = await render(request);
      if (result === null) return native.respond(ticket, 404, empty);
      if (result instanceof Response) {
        const [status, fields, body] = await buffer(result);
        return native.respond(ticket, status, body, fields);
      }
      const bytes = typeof result === "string" ? Buffer.from(result) : result;
      if (!(bytes instanceof Uint8Array)) {
        throw new TypeError("Return a document, a Response or null for a missing page.");
      }
      native.respond(ticket, 200, bytes);
    } catch (error) {
      native.respond(ticket, 500, empty);
      onError(error);
    }
  }
}

if (process.argv[1] === import.meta.filename) {
  const { readFile } = await import("node:fs/promises");
  const { createApp } = await import("@farm.js/mini/rust");
  const { site } = await import("../src/site.ts");
  const config = { renderer: site.renderer, metadata: { url: site.metadata.url } };
  const live = await import("../src/app/live/page.tsx");
  const start = await import("../src/app/docs/start/page.tsx");
  const files = new Map();
  const links = process.argv.includes("--links");
  // Keep the optional reader and its navigation out of the page modules.
  function withReader(next) {
    if (!links) return createApp(config);
    return createApp({
      renderer: {
        ...config.renderer,
        renderToString(value) {
          return (
            config.renderer.renderToString(value) +
            next +
            '<script type="module" src="/reader.js"></script>'
          );
        },
      },
    });
  }
  const fixed = withReader('<a rel="next" href="/live">Live render</a>');
  const app = withReader('<a rel="next" href="/docs/start">Start a blog</a>');
  if (links) {
    for (const name of ["links.js", "reader.js"]) {
      files.set(
        "/" + name,
        new Response(await readFile(new URL(name, import.meta.url)), {
          headers: { "Content-Type": "text/javascript; charset=utf-8" },
        }),
      );
    }
  }
  files.set(
    "/docs/start",
    new Response(await fixed.renderDocument(start), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }),
  );
  const server = await serve({
    files,
    paths: ["/live"],
    render() {
      return app.renderDocument(live);
    },
  });
  const stop = () => server.stop();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.log(new URL(links ? "/docs/start" : "/live", server.url).href);
  try {
    await server.closed;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
