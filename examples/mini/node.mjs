import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { createApp, createHandler } from "@farm.js/mini/node";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import config from "./farm.config.mjs";
import * as start from "./src/app/docs/start/page.mjs";
import * as live from "./src/app/live/page.mjs";

export const docs = await createHandler({
  ...config,
  metadataBase: "https://example.org",
  pages: { "/docs/start": start },
});
const app = createApp({ shell: config.shell, renderer: { createElement, renderToString } });

export const server = createServer(async (req, res) => {
  if (req.url?.split("?")[0] !== "/live" || (req.method !== "GET" && req.method !== "HEAD")) {
    return docs(req, res);
  }
  try {
    const html = await app.renderDocument(live, { requestId: crypto.randomUUID() });
    res
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Content-Length": html.length,
      })
      .end(req.method === "HEAD" ? undefined : html);
  } catch (error) {
    console.error(error);
    res.writeHead(500).end();
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(0, "127.0.0.1", () => {
    console.log("http://127.0.0.1:" + server.address().port + "/docs/start");
  });
  const close = () => server.close();
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}
