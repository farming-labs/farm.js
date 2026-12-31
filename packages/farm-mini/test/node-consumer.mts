import { createServer } from "node:http";
import { createApp, createHandler, defineConfig, type PublicPage } from "@farm.js/mini/node";

const metadataBase = "https://example.org";
const metadata = { title: "Guide" };
const page: PublicPage = { metadata, default: () => "Hello", markdown: "# Guide" };
const app = createApp(defineConfig({ shell: "<main>{{farm:bodyHtml}}</main>" }));
const body: Buffer = await app.renderDocument(page);
if (!Buffer.isBuffer(body) || body.toString() !== "<main>Hello</main>") {
  throw new Error("Expected a Node Buffer containing the page.");
}
const live = createApp({ renderer: { renderToString: (n: number) => "<p>" + n + "</p>" } });
const result: Buffer = await live.renderDocument(
  { metadata, default: ({ n }: { n: number }) => n },
  { n: 7 },
);
if (!result.includes("<p>7</p>")) throw new Error("Expected the custom renderer output.");
const handler = await createHandler({ metadataBase, pages: { "/": page } });
const server = createServer(handler);
if (server.listening) throw new Error("The host owns the socket.");
await handler.revalidatePath("/", { metadata, default: () => "Updated" });
await handler.revalidatePath("/");

const numbers = await createHandler({
  metadataBase,
  renderer: { renderToString: (n: number) => n.toString() },
  pages: { "/guide": { metadata, default: () => 42 } },
});
await numbers.revalidatePath("/guide", { metadata, default: () => 43 });

export async function checkTypes() {
  // @ts-expect-error Live pages must match the renderer's input.
  await live.renderDocument(page);
  // @ts-expect-error A plain handler only accepts text pages.
  await handler.revalidatePath("/", { metadata, default: () => 123 });
  // @ts-expect-error A replacement must match the original renderer.
  await numbers.revalidatePath("/guide", page);
  await createHandler({
    metadataBase,
    renderer: { name: "preact", server: "@farm.js/preact/server" },
    pages: { "/": { metadata, default: () => ({ type: "article" }) } },
  });
  // @ts-expect-error Public pages need a trusted origin.
  await createHandler({ pages: { "/": page } });
  // @ts-expect-error Structured return values require a renderer.
  await createHandler({ metadataBase, pages: { "/": { metadata, default: () => 42 } } });
  // @ts-expect-error The renderer expects a number.
  await createHandler({
    metadataBase,
    renderer: { renderToString: (n: number) => n.toString() },
    pages: { "/": page },
  });
}
