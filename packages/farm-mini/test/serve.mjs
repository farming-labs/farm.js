import { once } from "node:events";
import { createServer } from "node:http";
import { createHandler } from "@farm.js/mini/node";

export const metadataBase = "https://public.example";

export async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  return (path, headers, method, body) => {
    const init = { headers, method, body, redirect: "manual" };
    return fetch(origin + path, init);
  };
}

export async function serve(t, pages, { metadata, ...options } = {}) {
  const site = { metadataBase, ...metadata };
  return listen(t, await createHandler({ metadata: site, pages, ...options }));
}
