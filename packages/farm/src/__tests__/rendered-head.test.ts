// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readFarmRenderedHead,
  reconcileFarmDocumentHead,
  trackFarmHeadTags,
} from "../client/document-head";
import { applyFarmMetadataToDocument } from "../client/metadata-reconciler";
import { markFarmRenderedHead } from "../server/full-document";

type RenderedHead = typeof import("../client/rendered-head");
let head: RenderedHead;

const run = vi.fn((script: HTMLScriptElement) => script);
/** A component's tags as Svelte's server writes them, after a comment that names the component. */
const block = (name: string, tags: string) => `<!--${name}-->${tags}<!---->`;
const meta = (name: string) => `<meta name="${name}">`;
const link = (href: string) => `<link rel="stylesheet" href="${href}">`;
const names = () =>
  Array.from(
    document.head.querySelectorAll("[href], [name]"),
    (tag) => tag.getAttribute("href") ?? tag.getAttribute("name"),
  );

/** Svelte takes over the tags of a component: it removes the comment, and later the tags. */
function hydrate(name: string): () => void {
  const comment = Array.from(document.head.childNodes).find(
    (node) => node.nodeType === 8 && (node as Comment).data === name,
  )!;
  const start = comment.nextSibling!;
  let end: ChildNode = start;
  while (end.nextSibling?.nodeType !== 8) end = end.nextSibling!;
  comment.remove();
  return () => {
    for (let node: ChildNode | null = start; node; ) {
      const next: ChildNode | null = node === end ? null : node.nextSibling;
      node.remove();
      node = next;
    }
  };
}

/** Opens a page as the clients do. `leave` is the renderer that lets go of the page on screen. */
async function open(tags: string, leave = () => {}, rendered?: "page" | "html") {
  const markup = markFarmRenderedHead(tags);
  const ready = head.prepareFarmRenderedHead(markup);
  document.head
    .querySelectorAll('link[rel="preload"]')
    .forEach((preload) => preload.dispatchEvent(new Event("load")));
  await ready;
  const next = new DOMParser().parseFromString(
    `<head>${meta("robots")}${markup}</head>`,
    "text/html",
  );
  for (const node of readFarmRenderedHead(next.head)) node.remove();
  reconcileFarmDocumentHead(next);
  leave();
  await head.showFarmRenderedHead(run, rendered);
}

function load(tags: string) {
  document.head.innerHTML = `${meta("robots")}${link("/app.css")}${markFarmRenderedHead(tags)}<script src="/client.js"></script>`;
  trackFarmHeadTags();
}

beforeEach(async () => {
  vi.resetModules();
  head = await import("../client/rendered-head");
  run.mockClear();
});

afterEach(() => {
  document.head.innerHTML = "";
  delete (document.head as { farmTags?: unknown }).farmTags;
});

describe("the head tags that components write", () => {
  it("leave the rest of the head alone when a component leaves", async () => {
    load(block("live", link("/live.css") + meta("description")));
    await open(block("next", meta("keywords")), hydrate("live"));
    expect(names()).toEqual(["/app.css", "keywords", "robots"]);
    await open("");
    expect(names()).toEqual(["/app.css", "robots"]);
  });

  it("are there for the component that takes them over", async () => {
    load(block("server", link("/page.css")));
    await open(block("live", meta("description") + link("/live.css")));
    const leave = hydrate("live");
    expect(names()).toEqual(["/app.css", "description", "/live.css", "robots"]);
    await open("", leave);
    expect(names()).toEqual(["/app.css", "robots"]);
  });

  it("keep a stylesheet that both pages have until its copy has loaded", async () => {
    load(block("layout", link("/both.css")));
    await open(block("layout", link("/both.css")) + block("page", link("/page.css")));
    expect(names().filter((name) => name === "/both.css")).toHaveLength(2);
    for (const sheet of document.head.querySelectorAll("link")) {
      sheet.dispatchEvent(new Event("load"));
    }
    expect(names()).toEqual(["/app.css", "/both.css", "/page.css", "robots"]);
  });

  it("run a script once for the pages in a row that have it", async () => {
    const script = '<script src="/widget.js"></script>';
    load(block("layout", script));
    await open(block("layout", script) + block("page", '<script src="/page.js"></script>'));
    expect(run.mock.calls.map(([{ src }]) => new URL(src).pathname)).toEqual(["/page.js"]);
    await open("");
    await open(block("layout", script));
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("stay with a layout that the renderer keeps", async () => {
    const layout = block("layout", meta("author"));
    load(layout + block("page", link("/page.css") + meta("description")));
    const leaveLayout = hydrate("layout");
    // A page that the server renders brings its tags, one that the browser renders adds its own.
    await open(layout + block("next", link("/next.css")), undefined, "html");
    expect(names()).toEqual(["/app.css", "author", "/next.css", "robots"]);
    await open(layout + block("live", link("/live.css")), undefined, "page");
    expect(names()).toEqual(["/app.css", "author", "robots"]);
    await open("", leaveLayout);
    expect(names()).toEqual(["/app.css", "robots"]);
  });

  it("stay out of the metadata that farm dev applies", () => {
    load(block("live", link("/live.css") + meta("description")));
    applyFarmMetadataToDocument(
      { description: "Next" },
      "/next",
      markFarmRenderedHead(`${block("next", meta("keywords"))}<title>Next</title>`),
    );
    expect(document.title).toBe("Next");
    expect(names().filter((name) => name === "description")).toHaveLength(2);
    expect(names()).toContain("/live.css");
    expect(names()).not.toContain("keywords");
  });

  it("are marked only when there is more than a title", () => {
    expect(markFarmRenderedHead("<title>Page</title>")).toBe("<title>Page</title>");
    expect(markFarmRenderedHead("<!--x--><!----><title>a</title>")).not.toContain("farm-head");
    expect(markFarmRenderedHead(meta("a"))).toBe(`<!--farm-head-->${meta("a")}<!--/farm-head-->`);
  });
});
