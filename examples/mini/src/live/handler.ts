import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "@farm.js/mini/node";
import * as live from "./page.tsx";
import { config } from "../site.ts";

const app = createApp(config);

export async function serveLive(req: IncomingMessage, res: ServerResponse) {
  try {
    const html = await app.renderDocument(live, { requestId: crypto.randomUUID() });
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Length": html.length,
    });
    res.end(req.method === "HEAD" ? undefined : html);
  } catch (error) {
    console.error(error);
    res.writeHead(500).end();
  }
}
