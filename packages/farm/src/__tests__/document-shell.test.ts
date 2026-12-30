// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { updateFarmDocumentShell } from "../client/document-shell";
import { FARM_DOCUMENT_SHELL_SCRIPT } from "../client/document-shell-script";
import { takeFarmDocumentShell } from "../server/full-document";

const PAGE = '<div id="__farm_page__">page</div>';
const root = () => document.getElementById("root")!;
const hooks = { reveal: vi.fn(), adopt: vi.fn(), activate: vi.fn(), dispose: vi.fn() };

/** Loads a document whose root layout renders `body`, up to the end of its parsing. */
function load(body: string) {
  document.body.innerHTML = `<div id="root">${body}</div>`;
  const source = /^<script>([^]*)<\/script>$/.exec(FARM_DOCUMENT_SHELL_SCRIPT)![1]!;
  new Function(source)();
  document.dispatchEvent(new Event("readystatechange"));
}

function refresh(body: string, extra = {}) {
  const next = new DOMParser().parseFromString(`<div id="root">${body}</div>`, "text/html");
  const nextRoot = next.getElementById("root")!;
  const changed = updateFarmDocumentShell(nextRoot, { ...hooks, ...extra });
  return { changed, nextRoot };
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
  delete window.__FARM_SHELL__;
});

describe("a refresh of a root layout that renders <html>", () => {
  it("changes nothing when the server rendered the same", () => {
    load(`<header>a<!-- -->b</header>${PAGE}`);
    root().querySelector("header")!.append("widget");
    const before = root().innerHTML;
    expect(refresh(`<header>a<!-- -->b</header>${PAGE}`).changed).toBe(false);
    expect(root().innerHTML).toBe(before);
  });

  it("updates texts and attributes in place, time after time", () => {
    load(`<header class="bar" data-count="1" hidden>1 item</header>${PAGE}`);
    const header = root().querySelector("header")!;
    header.classList.add("scrolled");
    for (const count of [2, 3]) {
      refresh(
        `<header class="bar n${count}" data-count="${count}" title="t">${count} items</header>${PAGE}`,
      );
      expect(root().querySelector("header")).toBe(header);
      expect(header.outerHTML).toBe(
        `<header class="${count === 2 ? "scrolled bar n2" : "scrolled bar n3"}" data-count="${count}" title="t">${count} items</header>`,
      );
    }
    refresh(`<header>none</header>${PAGE}`);
    expect(header.outerHTML).toBe('<header class="scrolled">none</header>');
  });

  it("adds and removes what the server did, and keeps the rest", () => {
    const list = (items: string[]) =>
      `<ul>${items.map((item) => `<li id="${item}">${item}</li>`).join("")}</ul>`;
    load(`<p>first</p>${list(["a", "b", "c"])}${PAGE}<footer>end</footer>`);
    const kept = document.getElementById("c")!;
    const page = document.getElementById("__farm_page__")!;
    kept.append("!");
    page.innerHTML = "live page";
    refresh(`<nav>new</nav><p>first</p>${list(["b", "c", "d"])}${PAGE}`);
    expect(document.getElementById("c")).toBe(kept);
    expect(document.getElementById("__farm_page__")).toBe(page);
    expect(root().innerHTML).toBe(
      '<nav>new</nav><p>first</p><ul><li id="b">b</li><li id="c">c!</li><li id="d">d</li></ul>' +
        '<div id="__farm_page__">live page</div>',
    );
    expect(hooks.activate).toHaveBeenCalled();
  });

  it("moves the page on screen into an element that takes the place of another", () => {
    load(`<main>${PAGE}</main>`);
    const page = document.getElementById("__farm_page__")!;
    page.textContent = "live page";
    const { nextRoot } = refresh(`<section>${PAGE}</section>`);
    expect(root().innerHTML).toBe('<section><div id="__farm_page__">live page</div></section>');
    expect(root().querySelector("section")!.firstChild).toBe(page);
    // The client takes the new page from the response.
    expect(nextRoot.querySelector("#__farm_page__")!.textContent).toBe("page");
    refresh(`<section class="x">${PAGE}</section>`);
    expect(page.parentElement!.className).toBe("x");
  });

  it("leaves alone what a script of the layout filled", () => {
    const script = '<script>document.getElementById("year").textContent = "2026"</script>';
    load(`<span id="year"></span><b>1</b>${script}${PAGE}`);
    // The script ran while the document parsed, before the copy.
    window.__FARM_SHELL__!.capture();
    document.getElementById("year")!.textContent = "2026";
    window.__FARM_SHELL__!.capture();
    refresh(`<span id="year"></span><b>2</b>${script}${PAGE}`);
    expect(document.getElementById("year")!.textContent).toBe("2026");
    expect(root().querySelector("b")!.textContent).toBe("2");
  });

  it("gives an island its new props, and leaves one with the same props alone", () => {
    const island = (id: string, count: number) =>
      `<f-island src="/cart.tsx" export="Cart" props="${id}"><button>${count}</button></f-island>` +
      `<script type="f/props" for="${id}">{"count":${count}}</script>`;
    load(`<b>1</b>${island("a", 1)}${island("b", 5)}${PAGE}`);
    const [cart, other] = Array.from(root().querySelectorAll("f-island"));
    cart!.innerHTML = "<button>live</button>";
    // As the islands runtime: the live element goes where the next one is.
    const carryOver = vi.fn((current: ParentNode, next: ParentNode) => {
      next.querySelectorAll("f-island")[0]!.replaceWith(current.querySelectorAll("f-island")[0]!);
    });
    refresh(`<b>2</b>${island("c", 2)}${island("d", 5)}${PAGE}`, { carryOver });
    expect(carryOver).toHaveBeenCalledTimes(1);
    expect(Array.from(root().querySelectorAll("f-island"))).toEqual([cart, other]);
    expect(cart!.textContent).toBe("live");
    refresh(`<b>2</b>${island("c", 2)}${island("d", 5)}${PAGE}`, { carryOver });
    expect(carryOver).toHaveBeenCalledTimes(1);
  });

  it("copes with a page that removed or replaced what the server rendered", () => {
    load(`<p id="a">1</p><p id="b">1</p><i>x</i>${PAGE}`);
    document.getElementById("a")!.remove();
    document.getElementById("b")!.replaceWith(document.createElement("hr"));
    refresh(`<p id="a">2</p><q>new</q><i>y</i>${PAGE}`);
    expect(root().innerHTML).toBe(`<hr><q>new</q><i>y</i>${PAGE}`);
  });

  it("stays out of a page below an island", () => {
    load(`<f-island src="/providers.tsx" props="a">${PAGE}</f-island>`);
    expect(refresh(`<f-island src="/providers.tsx" props="a">${PAGE}</f-island>`).changed).toBe(
      false,
    );
  });
});

describe("takeFarmDocumentShell", () => {
  const boundary = '<div data-farm-layout-boundary="true" style="display:contents">';

  it("returns the document around the outlet", () => {
    expect(
      takeFarmDocumentShell(
        `${boundary}<html><body><b>$&</b><out><p>page</p></out><out-slot-0><div>slot</div></out-slot-0></body></html></div>`,
        "out",
        ["out-slot-0"],
      ),
    ).toBe('<html><body><b>$&</b><div id="__farm_page__"></div><div>slot</div></body></html>');
  });

  it("returns nothing for layouts that render no document", () => {
    expect(takeFarmDocumentShell(`${boundary}<out>page</out></div>`, "out")).toBeUndefined();
  });
});
