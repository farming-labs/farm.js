import { defineConfig } from "@farm.js/mini/config";
import { createFarmApp, escapeHtml, type MiniRenderer } from "@farm.js/mini/js";
import type { FarmApp, FarmConfig } from "@farm.js/mini";

const config = defineConfig({
  renderer: {
    renderToString: async (post: { name: string }) => "<h1>" + escapeHtml(post.name) + "</h1>",
  },
});
const app = createFarmApp(config);
const page = {
  generateMetadata: ({ name }: { name: string }) => ({ title: name }),
  default: ({ name }: { name: string }) => ({ name }),
};
const result: Response = await app.renderPage(page, { name: "A & B" });
if (!(await result.text()).includes("<h1>A &amp; B</h1>")) throw new Error("Missing post.");

const html: string | Uint8Array = await app.renderDocument(page, { name: "A & B" });
if (html !== (await (await app.renderPage(page, { name: "A & B" })).text())) {
  throw new Error("Unexpected direct JS output.");
}

const english: FarmConfig = { lang: "en" };
const plain: FarmApp = createFarmApp(english);
const metadata = { title: "Index" };
const response = await plain.renderPage({ metadata, default: () => "<b>" });
if (!(await response.text()).includes("&lt;b&gt;")) throw new Error("Expected escaped text.");
if (!import.meta.resolve("@farm.js/mini/writer.blood").endsWith("/native/writer.blood")) {
  throw new Error("Expected the Blood source export.");
}

export function checkTypes(renderer: MiniRenderer<number>) {
  createFarmApp({ renderer }).renderPage({ metadata, default: () => 0 });
  // @ts-expect-error A page with required props needs a matching argument.
  app.renderPage(page);
  // @ts-expect-error Direct output needs the same page props.
  app.renderDocument(page);
  // @ts-expect-error Direct output preserves the renderer's input type.
  app.renderDocument({ metadata, default: () => 123 });
  // @ts-expect-error The name must be a string.
  app.renderPage(page, { name: 42 });
  // @ts-expect-error The renderer requires an object.
  app.renderPage({ metadata, default: () => "text" });
  // @ts-expect-error A structured value needs a renderer.
  plain.renderPage({ metadata, default: () => ({ html: "x" }) });
  // @ts-expect-error The page needs one source of metadata.
  plain.renderPage({ default: () => "" });
  // @ts-expect-error Import the writer entry directly.
  createFarmApp({ experimental: { blood: true } });
}
