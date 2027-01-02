import { createServer } from "node:http";
import { createHandler } from "@farm.js/mini/node";
import { serveLive } from "./src/live/handler.ts";
import { site } from "./src/site.ts";

export const docs = await createHandler({ ...site, redirects: { "/docs/begin": "/docs/start" } });

export const server = createServer((req, res) => {
  if (req.url?.split("?")[0] === "/live" && (req.method === "GET" || req.method === "HEAD")) {
    return serveLive(req, res);
  }
  return docs(req, res);
});

if (process.argv[1] === import.meta.filename) {
  server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      console.log(`http://127.0.0.1:${address.port}/docs/start`);
    }
  });
  const close = () => server.close();
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}
