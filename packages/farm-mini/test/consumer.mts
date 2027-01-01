import {
  createApp,
  defineConfig,
  escapeHtml,
  type FarmApp,
  type FarmConfig,
  type MiniRenderer,
} from "@farm.js/mini";

const config = defineConfig({
  renderer: {
    renderToString: async (post: { name: string }) => "<h1>" + escapeHtml(post.name) + "</h1>",
  },
});
const app = createApp(config);
const page = {
  generateMetadata: ({ name }: { name: string }) => ({ title: name }),
  default: ({ name }: { name: string }) => ({ name }),
};
const result: Response = await app.renderPage(page, { name: "A & B" });
if (!(await result.text()).includes("<h1>A &amp; B</h1>")) throw new Error("Missing post.");

const html: string = await app.renderDocument(page, { name: "A & B" });
if (html !== (await (await app.renderPage(page, { name: "A & B" })).text())) {
  throw new Error("Unexpected direct JS output.");
}

const branded = createApp(
  defineConfig({
    metadata: {
      metadataBase: new URL("https://example.org"),
      title: { default: "Posts", template: "%s | Posts" },
      keywords: ["posts", "notes"],
      icons: [{ url: "/icon.svg", sizes: "any" }],
    },
  }),
);
const post = { metadata: { title: "Hi", openGraph: { images: ["/og.png"] } }, default: () => "" };
const brandedHtml = await branded.renderDocument(post);
if (!brandedHtml.includes('<meta property="og:image" content="https://example.org/og.png">')) {
  throw new Error("Expected the page's own image.");
}

const english: FarmConfig = { lang: "en" };
const wrapped = createApp({ ...config, shell: "<main>{{farm:bodyHtml}}</main>" });
const wrappedHtml: string = await wrapped.renderDocument(page, { name: "A & B" });
if (wrappedHtml !== "<main><h1>A &amp; B</h1></main>") {
  throw new Error("Unexpected shell markup.");
}
const plain: FarmApp = createApp(english);
const metadata = { title: "Index" };
const response = await plain.renderPage({ metadata, default: () => "<b>" });
if (!(await response.text()).includes("&lt;b&gt;")) throw new Error("Expected escaped text.");
if (!import.meta.resolve("@farm.js/mini/writer.blood").endsWith("/native/writer.blood")) {
  throw new Error("Expected the Blood source export.");
}

export function checkTypes(renderer: MiniRenderer<number>) {
  // @ts-expect-error The host must supply HTML as a string.
  createApp({ shell: () => "html" });
  createApp({ renderer }).renderPage({ metadata, default: () => 0 });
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
  createApp({ experimental: { blood: true } });
}
