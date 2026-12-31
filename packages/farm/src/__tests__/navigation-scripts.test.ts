// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { FARM_NAVIGATION_SCRIPT_SOURCE } from "../client/navigation-scripts";

type NavigationScripts = {
  createFarmNavigationScript(script: Element): HTMLScriptElement;
  revealFarmStreamedContent(root: ParentNode): boolean;
  adoptFarmParsedNodes(root: ParentNode): void;
  dropFarmKeptLayouts(rest: ParentNode): void;
  nameFarmLateContent(root: ParentNode, prefix?: string): string;
};

/** Evaluates the source as the client entry does: once, with the document as it is now. */
function load(): NavigationScripts {
  return new Function(
    `${FARM_NAVIGATION_SCRIPT_SOURCE}\nreturn { createFarmNavigationScript, revealFarmStreamedContent, adoptFarmParsedNodes, dropFarmKeptLayouts, nameFarmLateContent };`,
  )();
}

function boot(nonce: string) {
  const script = document.createElement("script");
  script.setAttribute("data-farm-runtime", "/farm-client.js");
  script.nonce = nonce;
  document.head.append(script);
}

function navigationScripts(html: string): Element[] {
  const template = document.createElement("template");
  template.innerHTML = html;
  return Array.from(template.content.querySelectorAll("script"));
}

afterEach(() => {
  document.head.innerHTML = "";
});

describe("navigation scripts", () => {
  it("run a script the navigation response nonced with the page's nonce", () => {
    boot("page-nonce");
    const { createFarmNavigationScript } = load();
    const [reveal] = navigationScripts(
      '<script nonce="response-nonce" data-kind="reveal">$RC("B:0","S:0")</script>',
    );
    const script = createFarmNavigationScript(reveal!);
    expect(script.nonce).toBe("page-nonce");
    expect(script.getAttribute("nonce")).not.toBe("response-nonce");
    expect(script.getAttribute("data-kind")).toBe("reveal");
    expect(script.textContent).toBe('$RC("B:0","S:0")');
  });

  it("keep a script the response left without a nonce without one", () => {
    boot("page-nonce");
    const { createFarmNavigationScript } = load();
    const [injected] = navigationScripts("<script>alert(1)</script>");
    const script = createFarmNavigationScript(injected!);
    expect(script.nonce).toBe("");
    expect(script.getAttribute("nonce")).toBeNull();
  });

  it("define the element of Preact's streamed content once", () => {
    const { createFarmNavigationScript } = load();
    const [define] = navigationScripts(
      '<script>(function(){class e extends HTMLElement{}customElements.define("preact-island",e);}())</script>',
    );
    const source = define!.textContent!;
    expect(createFarmNavigationScript(define!).textContent).toBe(source);

    new Function(source)();
    expect(createFarmNavigationScript(define!).textContent).toBe("");
  });

  it("keep the nonce the page loaded with after a navigation adds scripts with another", () => {
    boot("page-nonce");
    const { createFarmNavigationScript } = load();
    const later = document.createElement("script");
    later.nonce = "response-nonce";
    document.head.prepend(later);
    const [reveal] = navigationScripts('<script nonce="next-nonce">x()</script>');
    expect(createFarmNavigationScript(reveal!).nonce).toBe("page-nonce");
  });

  it("copy scripts as they are without a nonce policy", () => {
    const { createFarmNavigationScript } = load();
    const [module] = navigationScripts('<script type="module" src="/island.js"></script>');
    const script = createFarmNavigationScript(module!);
    expect(script.type).toBe("module");
    expect(script.getAttribute("src")).toBe("/island.js");
    expect(script.nonce).toBe("");
  });
});

describe("streamed content in a parsed page", () => {
  it("moves each revealed segment into place and drops the calls it made", () => {
    const { revealFarmStreamedContent } = load();
    const root = document.createElement("div");
    // A boundary whose content holds a placeholder that a later segment fills, as React streams it.
    root.innerHTML =
      '<section><!--$?--><template id="B:0"></template><p>Loading</p><!--/$--></section>' +
      '<div hidden id="S:0"><f-island><template id="P:1"></template></f-island></div>' +
      '<div hidden id="S:1"><p data-note>note</p></div>' +
      '<script>$RS=function(a,b){};$RS("S:1","P:1")</script>' +
      '<script>$RC=function(a,b){};$RC("B:0","S:0")</script>' +
      '<script>$RX("B:9","","")</script>';
    expect(revealFarmStreamedContent(root)).toBe(true);
    expect(root.querySelector("section")!.innerHTML).toBe(
      '<!--$--><f-island><p data-note="">note</p></f-island><!--/$-->',
    );
    expect(root.querySelector('[id^="S:"], [id^="P:"], [id^="B:"]')).toBeNull();
    const scripts = Array.from(root.querySelectorAll("script"), (script) => script.textContent);
    expect(scripts).toEqual(["$RS=function(a,b){};", "$RC=function(a,b){};", '$RX("B:9","","")']);
  });

  it("leaves a call whose segment has not arrived", () => {
    const { revealFarmStreamedContent } = load();
    const root = document.createElement("div");
    root.innerHTML =
      '<!--$?--><template id="B:0"></template><p>Loading</p><!--/$--><script>$RC("B:0","S:0")</script>';
    revealFarmStreamedContent(root);
    expect(root.querySelector("p")!.textContent).toBe("Loading");
    expect(root.querySelector("script")!.textContent).toBe('$RC("B:0","S:0")');
  });

  it("reports content that waits for its stylesheet", () => {
    const { revealFarmStreamedContent } = load();
    const root = document.createElement("div");
    const reveal = '$RR("B:0","S:0",[["/late.css","default"]])';
    root.innerHTML =
      '<!--$?--><template id="B:0"></template><p>Loading</p><!--/$-->' +
      `<div hidden id="S:0"><p>note</p></div><script>${reveal}</script>`;
    expect(revealFarmStreamedContent(root)).toBe(false);
    expect(root.querySelector("p")!.textContent).toBe("Loading");
    expect(root.querySelector("script")!.textContent).toBe(reveal);
  });
});

describe("the names of late content", () => {
  const parse = (html: string) =>
    new DOMParser().parseFromString(`<body>${html}`, "text/html").body;

  it("differ between responses, in the page and in the scripts that name them", () => {
    const { nameFarmLateContent } = load();
    const html =
      '<!--$?--><template id="B:0"></template><i>waits</i><!--/$-->' +
      '<div hidden id="S:0"><template id="P:1"></template></div><div hidden id="S:1">late</div>' +
      '<script>$RS=function(a,b){};$RS("S:1","P:1")</script><script>$RC("B:0","S:0")</script>';
    const [first, second] = [parse(html), parse(html)];
    expect([nameFarmLateContent(first), nameFarmLateContent(second)]).toEqual(["1.", "2."]);
    const named = (root: Element) => ({
      ids: Array.from(root.querySelectorAll("[id]"), (node) => node.id),
      scripts: Array.from(root.querySelectorAll("script"), (script) => script.textContent),
    });
    expect(named(second)).toEqual({
      ids: ["B:2.0", "S:2.0", "P:2.1", "S:2.1"],
      scripts: ['$RS=function(a,b){};$RS("S:2.1","P:2.1")', '$RC("B:2.0","S:2.0")'],
    });

    // A later part of a response takes the names of the part before it.
    const rest = parse(
      '<table hidden><tbody id="S:a"></tbody></table>' +
        '<script>$RR("B:a","S:a",[["/late.css","high"]]);$RX("B:b","digest")</script>',
    );
    nameFarmLateContent(rest, "1.");
    expect(named(rest)).toEqual({
      ids: ["S:1.a"],
      scripts: ['$RR("B:1.a","S:1.a",[["/late.css","high"]]);$RX("B:1.b","digest")'],
    });
  });

  it("leave the page's own ids and scripts alone", () => {
    const { nameFarmLateContent } = load();
    const html =
      '<h2 id="S:pecial">Offers</h2><p id="B:0">text</p>' +
      '<script>open("B:0","S:0")</script><script type="application/json">{"a":"S:0"}</script>';
    const root = parse(html);
    nameFarmLateContent(root);
    expect(root.innerHTML).toBe(html);
  });
});

describe("nodes a navigation moves in from a parsed page", () => {
  it("keep a noscript's content as text, so its images and frames do not load", () => {
    const { adoptFarmParsedNodes } = load();
    // DOMParser parses as a page without scripting: the noscript's content comes out as elements.
    const parsed = new DOMParser()
      .parseFromString(
        '<div id="root"><noscript><img src="/pixel" alt=""><iframe src="/frame"></iframe></noscript><p>Page</p></div>',
        "text/html",
      )
      .getElementById("root")!;
    expect(parsed.querySelector("noscript img")).not.toBeNull();
    adoptFarmParsedNodes(parsed);
    const root = document.createElement("div");
    root.replaceChildren(...parsed.childNodes);
    const noscript = root.querySelector("noscript")!;
    expect(noscript.children).toHaveLength(0);
    expect(noscript.textContent).toBe('<img src="/pixel" alt=""><iframe src="/frame"></iframe>');
    expect(root.querySelector("p")!.textContent).toBe("Page");
  });

  it("leave out a kept layout, but not what the renderer streamed beside it", () => {
    const { dropFarmKeptLayouts } = load();
    const streamed = [
      '<script type="f/props" id="p1">{}</script>',
      '<div hidden="" id="S:0"><p>late</p></div>',
      '<table hidden=""><tbody><tr id="S:1"><td>late</td></tr></tbody></table>',
      '<svg aria-hidden="true" style="display:none" id="S:2"><path d="M0 0"></path></svg>',
      "<script>requestAnimationFrame(function(){$RT=performance.now()});</script>",
      '<script>$RC("B:0","S:0")</script>',
      "<script>addEventListener('submit',function(){this.$$reactFormReplay})</script>",
      '<template id="0-1"><p>late</p></template>',
      '<script>_$HY.r["0-1"]=1;$df("0-1")</script>',
      '<div hidden=""><script>customElements.define("preact-island",e)</script></div>',
    ].join("");
    const root = document.createElement("div");
    root.innerHTML =
      "<script>analytics()</script><header>Shop <script>menu()</script></header> text " +
      '<iframe src="/chat"></iframe><script src="/widget.js"></script>' +
      '<table hidden=""></table><svg style="display:none"><symbol id="icon"></symbol></svg>' +
      '<!--$?--><template id="B:0"></template><i>loading</i><!--/$-->' +
      `<script type="module">widget()</script>${streamed}<!-- end -->`;
    dropFarmKeptLayouts(root);
    expect(root.innerHTML).toBe(streamed);
  });
});
