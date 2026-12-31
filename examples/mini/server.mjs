const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

// Only public, fixed paths may bypass the application. Bun treats bare responses as all-method routes.
export function serve({ files = new Map(), render, port = 0, onError = console.error } = {}) {
  const routes = Object.create(null);
  for (const [path, response] of files) {
    if (
      typeof path !== "string" ||
      !/^\/(?:[\w-]+(?:\.[\w-]+)*(?:\/[\w-]+(?:\.[\w-]+)*)*)?$/.test(path)
    ) {
      throw new TypeError("Use a literal public path such as /docs/start.");
    }
    if (!(response instanceof Response) || response.bodyUsed) {
      throw new TypeError("Pass a fresh Response for each public path.");
    }
    routes[path] = { GET: response };
  }

  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    routes,
    async fetch(request) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      const result = render ? await render(request) : null;
      if (result === null) return new Response("Not Found", { status: 404 });
      if (result instanceof Response) return result;
      if (typeof result !== "string" && !(result instanceof Uint8Array)) {
        throw new TypeError("Return a document, a Response or null for a missing page.");
      }
      return new Response(result, { headers });
    },
    error(error) {
      onError(error);
      return new Response("Internal Server Error", { status: 500 });
    },
  });
}

if (import.meta.main) {
  const { createFarmApp } = await import("@farm.js/mini/js");
  const { default: config } = await import("./farm.config.mjs");
  const start = await import("./src/app/docs/start/page.mjs");
  const files = new Map();
  const links = process.argv.includes("--links");
  const renderer = {
    renderToString(value) {
      const next = value.live
        ? '<a rel="next" href="/docs/start">Start a blog</a>'
        : '<a rel="next" href="/live">Run locally</a>';
      return (
        config.renderer.renderToString(value) +
        next +
        '<script type="module" src="/reader.mjs"></script>'
      );
    },
  };
  const app = createFarmApp(links ? { ...config, renderer } : config);
  const live = links
    ? {
        metadata: { title: "Run locally", description: "Start the development server." },
        default: () => ({ title: "Run locally", steps: ["pnpm install", "pnpm dev"], live: true }),
      }
    : start;
  if (links) {
    for (const name of ["links.mjs", "reader.mjs"]) {
      const script = await Bun.file(new URL(name, import.meta.url)).text();
      files.set(
        "/" + name,
        new Response(script, {
          headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" },
        }),
      );
    }
  }
  const guide = await app.renderDocument(start);
  files.set("/docs/start", new Response(guide, { headers }));
  const server = serve({
    files,
    render(request) {
      if (new URL(request.url).pathname !== "/live") return null;
      return app.renderDocument(live);
    },
  });
  console.log(new URL("/docs/start", server.url).href);
  const stop = () => server.stop();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
