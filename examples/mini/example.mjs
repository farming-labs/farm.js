import { createFarmApp } from "@farm.js/mini";
import config from "./farm.config.mjs";
import * as start from "./src/app/docs/start/page.mjs";

const app = createFarmApp(config);

export function GET(request) {
  if (new URL(request.url).pathname === "/docs/start") {
    return app.renderPage(start);
  }
  return new Response("Page not found", { status: 404 });
}

const response = await GET(new Request("https://example.org/docs/start"));
console.log(await response.text());
