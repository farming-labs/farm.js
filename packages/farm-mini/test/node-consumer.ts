import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import {
  createApp,
  createHandler,
  defineConfig,
  renderFiles,
  type PageProps,
  type PublicPage,
  type SiteMetadata,
} from "@farm.js/mini/node";

const site = { url: "https://example.org" };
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
const handler = await createHandler({
  metadata: {
    url: new URL("https://example.org"),
    title: { default: "Example docs", template: "%s | Example docs" },
    description: "Guides.",
    openGraph: { siteName: "Example", images: [{ url: "/og.png", width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image" },
    icons: { icon: "/icon.svg" },
    robots: { index: true, "max-image-preview": "large" },
  },
  pages: {
    "/": page,
    "/users/[id]": {
      generateMetadata: ({ params }) => ({ title: params.id }),
      default: ({ params }) => {
        // @ts-expect-error The route key infers id, not slug.
        void params.slug;
        return "Hello " + params.id;
      },
      generateStaticParams: () => [{ id: "ada" }],
    },
    "/dated": { metadata: { ...metadata, lastModified: new Date() }, default: () => "" },
    "/post": {
      generateMetadata: async () => ({
        title: { absolute: "Post" },
        alternates: { canonical: "./", languages: { de: "/de/post" } },
        openGraph: { type: "article", tags: ["news"] },
        jsonLd: { "@type": "Article" },
      }),
      default: () => "",
    },
  },
  notFound: { metadata, default: () => "Not here" },
  redirects: { "/old": "/" },
  robotsTxt: "User-agent: *\n",
  mcp: false,
});
const server = createServer(handler);
if (server.listening) throw new Error("The host owns the socket.");
const worker: { fetch(request: Request): Promise<Response> } = { fetch: handler.fetch };
const user = await worker.fetch(new Request("https://example.org/users/grace"));
if (!(await user.text()).includes("Hello grace")) throw new Error("Expected a dynamic page.");
if ((await worker.fetch(new Request("https://example.org/"))).status !== 200) {
  throw new Error("Expected the page for a Web Request.");
}
await handler.revalidatePath("/", { metadata, default: () => "Updated" });
await handler.revalidatePath("/");

const numbers = await createHandler({
  metadata: site,
  renderer: { renderToString: (n: number) => n.toString() },
  pages: { "/guide": { metadata, default: () => 42 } },
  notFound: { metadata, default: () => 404 },
});
await numbers.revalidatePath("/guide", { metadata, default: () => 43 });

const files: Map<string, Buffer> = await renderFiles({
  metadata: site,
  renderer: { renderToString: (n: number) => n.toString() },
  pages: { "/guide": { metadata, default: () => 42 } },
});
if (!files.get("guide.html")?.includes("42")) throw new Error("Expected a file for the page.");

const pages = new URL("./app/", import.meta.url);
await mkdir(pages);
await writeFile(
  new URL("page.js", pages),
  'export const metadata = { title: "Home" }; export default () => "Welcome";',
);
const directory = await createHandler({ metadata: site, pages });
const home = await directory.fetch(new Request(site.url));
const exported = await renderFiles({ metadata: site, pages: "./app" });
if (
  home.status !== 200 ||
  !exported.get("index.html")?.includes("Welcome") ||
  (await home.text()) !== exported.get("index.html")?.toString()
) {
  throw new Error("Expected a file route to match its static export.");
}

export async function checkTypes() {
  const props: PageProps<"/users/[id]/[[...files]]"> = { params: { id: "grace", files: "a/b" } };
  // @ts-expect-error A typed route only exposes its own params.
  void props.params.missing;
  // @ts-expect-error Live pages must match the renderer's input.
  await live.renderDocument(page);
  // @ts-expect-error A plain handler only accepts text pages.
  await handler.revalidatePath("/", { metadata, default: () => 123 });
  // @ts-expect-error A replacement must match the original renderer.
  await numbers.revalidatePath("/guide", page);
  await createHandler({
    metadata: site,
    renderer: { name: "preact", server: "@farm.js/preact/server" },
    pages: { "/": { metadata, default: () => ({ type: "article" }) } },
  });
  // @ts-expect-error Public pages need a trusted origin.
  await createHandler({ pages: { "/": page } });
  const layout: SiteMetadata = { ...site, title: "Docs" };
  await createHandler({ metadata: layout, pages: { "/": page } });
  await createHandler({
    metadata: site,
    // @ts-expect-error A page's address comes from its path.
    pages: { "/": { metadata: { title: "Guide", url: "https://example.org" }, default: () => "" } },
  });
  await createHandler({
    // @ts-expect-error Each field has the type it has in @farm.js/core.
    metadata: { ...site, openGraph: { sitename: "Example" } },
    pages: { "/": page },
  });
  // @ts-expect-error Structured return values require a renderer.
  await createHandler({ metadata: site, pages: { "/": { metadata, default: () => 42 } } });
  // @ts-expect-error The renderer expects a number.
  await createHandler({
    metadata: site,
    renderer: { renderToString: (n: number) => n.toString() },
    pages: { "/": page },
  });
  await createHandler({
    metadata: site,
    renderer: { renderToString: (n: number) => n.toString() },
    pages: { "/": { metadata, default: () => 42 } },
    // @ts-expect-error The not-found page uses the same renderer.
    notFound: { metadata, default: () => "Not here" },
  });
  await createHandler({
    metadata: site,
    pages: { "/": page },
    // @ts-expect-error Mini answers a missing Markdown page itself.
    notFound: { metadata, default: () => "", markdown: "# Lost" },
  });
  await createHandler({
    metadata: site,
    pages: { "/": page },
    // @ts-expect-error A 404 is never indexed or dated.
    notFound: { metadata: { title: "Lost", robots: { index: true } }, default: () => "" },
  });
  // @ts-expect-error Without a renderer every page returns text.
  await createHandler<number>({ metadata: site, pages: { "/": page } });
  await createHandler({
    metadata: site,
    // @ts-expect-error A date is a Date or an ISO 8601 string.
    pages: { "/": { metadata: { ...metadata, lastModified: 1 }, default: () => "" } },
  });
  // @ts-expect-error A static host needs its own redirects.
  await renderFiles({ metadata: site, pages: { "/": page }, redirects: { "/old": "/" } });
}
