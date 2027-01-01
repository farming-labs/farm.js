// Serves the same site in whichever runtime starts this file, and prints its address.
import { createServer } from "node:http";
import { createHandler } from "../dist/node.js";
import { options } from "./runtime-site.mjs";

const docs = await createHandler(options);
const hostname = "127.0.0.1";
const ready = (port) => console.log(`http://${hostname}:${port}`);

if (process.argv.includes("fetch")) {
  if (globalThis.Bun) ready(Bun.serve({ hostname, port: 0, fetch: docs.fetch }).port);
  else Deno.serve({ hostname, port: 0, onListen: ({ port }) => ready(port) }, docs.fetch);
} else {
  const server = createServer(docs).listen(0, hostname, () => ready(server.address().port));
}
