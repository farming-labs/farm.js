// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addFarmHoistedTags } from "../client/hoisted-tags";
import { createFarmHoistedTagsSource } from "../client/navigation-scripts";

const copy = (script: HTMLScriptElement) => {
  const fresh = document.createElement("script");
  fresh.setAttribute("src", script.getAttribute("src")!);
  return fresh;
};
/** Adds the tags and lets every stylesheet that loads arrive. */
async function add(head: string) {
  const added = addFarmHoistedTags(head, copy);
  document.querySelectorAll("link").forEach((link) => link.dispatchEvent(new Event("load")));
  await added;
}
const names = () =>
  Array.from(
    document.head.children,
    (tag) => tag.getAttribute("href") ?? tag.getAttribute("data-href") ?? tag.getAttribute("src"),
  );
const link = (href: string, precedence = "default") =>
  `<link rel="stylesheet" href="${href}" data-precedence="${precedence}"/>`;
const style = (href: string, precedence = "default") =>
  `<style data-precedence="${precedence}" data-href="${href}">a{}</style>`;

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({ matches: media === "screen" }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
});

describe("the tags React hoists out of a page", () => {
  it("are added once", async () => {
    const head = `<title>Page</title>${link("/a.css")}${style("b c")}<script async src="/w.js"></script>`;
    await add(head);
    await add(head);
    // The styles of one precedence are one element, and the browser adds them one by one.
    await add(style("c"));
    expect(names()).toEqual(["/a.css", "b c", "/w.js"]);
    await add(style("c d"));
    expect(names()).toEqual(["/a.css", "b c", "c d", "/w.js"]);
  });

  it("leave out other tags of the head", async () => {
    await add(
      '<meta name="a"><link rel="stylesheet" href="/app.css"><link rel="icon" href="/i.png">' +
        '<script src="/sync.js"></script><script type="module" async src="/boot.js" data-farm-runtime="/c.js"></script>',
    );
    expect(names()).toEqual([]);
  });

  it("go after the last stylesheet of their precedence, else after the last one with any", async () => {
    await add(link("/base.css", "base") + link("/theme.css", "theme"));
    await add(style("reset", "base") + link("/print.css", "late"));
    expect(names()).toEqual(["/base.css", "reset", "/theme.css", "/print.css"]);
  });

  it("keep their side of the app's stylesheet", async () => {
    document.head.innerHTML = '<link rel="stylesheet" href="/app.css"><meta name="a">';
    await add(`${link("/a.css")}<link rel="stylesheet" href="/app.css">`);
    expect(names()).toEqual(["/a.css", "/app.css", null]);
    document.head.innerHTML = '<link rel="stylesheet" href="/app.css"><meta name="a">';
    await add(`<link rel="stylesheet" href="/app.css">${link("/a.css")}`);
    expect(names()).toEqual(["/app.css", null, "/a.css"]);
  });

  it("hold the page until the stylesheets have loaded or failed", async () => {
    let done = false;
    const other = link("/tv.css").replace("/>", ' media="tv"/>');
    const added = addFarmHoistedTags(link("/a.css") + link("/b.css") + other, copy).then(
      () => (done = true),
    );
    document.querySelector('[href="/a.css"]')!.dispatchEvent(new Event("load"));
    await new Promise((resolve) => setTimeout(resolve));
    expect(done).toBe(false);
    document.querySelector('[href="/b.css"]')!.dispatchEvent(new Event("error"));
    await added;
    expect(done).toBe(true);
  });
});

describe("the client's check for hoisted tags", () => {
  const load = (isReact: boolean) => {
    const add = vi.fn();
    const source = createFarmHoistedTagsSource(isReact).replace(
      /import\("@farm\.js\/core\/internal\/hoisted-tags"\)/,
      "{ addFarmHoistedTags: add }",
    );
    return {
      add,
      check: new Function(
        "add",
        "createFarmNavigationScript",
        `${source}\nreturn addFarmHoistedTags;`,
      )(add, copy) as (html: string) => Promise<void>,
    };
  };

  it("loads the code for a head or a fragment that has any", async () => {
    const { add, check } = load(true);
    for (const tag of [link("/a.css"), style("a"), '<script src="/w.js" async=""></script>']) {
      await check(`<head>${tag}</head><body><main></main></body>`);
      expect(add).toHaveBeenLastCalledWith(`<head>${tag}`, copy);
      await check(`${tag}<main></main>`);
      expect(add).toHaveBeenLastCalledWith(`${tag}<main></main>`, copy);
    }
  });

  it("does not for a page without, for late content, or for another renderer", async () => {
    const { add, check } = load(true);
    await check(
      '<head><link rel="stylesheet" href="/app.css"><script src="/a.js"></script></head>',
    );
    await check(`<head><title>a</title></head><body>${style("late")}</body>`);
    expect(add).not.toHaveBeenCalled();
    const other = load(false);
    await other.check(`<head>${link("/a.css")}</head>`);
    expect(other.add).not.toHaveBeenCalled();
  });
});
