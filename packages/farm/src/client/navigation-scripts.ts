/**
 * Scripts a client navigation adds to the page (React's reveal scripts in a streamed navigation, a
 * swapped document's scripts), the nodes it moves in from a parsed response and the ones it leaves
 * out, as source. The production client entry (nitro/universal-build.ts) and the `farm dev` client
 * entry (vite.ts) both include it.
 *
 * With a nonce Content Security Policy (`security.csp.nonce`), the page trusts only the nonce of the
 * response that loaded the document, and each navigation response carries a nonce of its own. The
 * server stamps that nonce on the scripts it trusts and strips it from every other script, so a
 * script from a navigation response runs with the page's nonce only when the response nonced it.
 *
 * Preact streams Suspense content with a script that defines the `preact-island` element, so every
 * streamed page brings one. The source matches that name with a pattern: a client without a renderer
 * includes it too, and must not name one (status-page.test.ts).
 */
export const FARM_NAVIGATION_SCRIPT_SOURCE = `// The nonce the page's Content Security Policy trusts: the one of the response that loaded the
// document, read once, before a navigation adds scripts that carry another response's nonce.
const farmDocumentScriptNonce = (function() {
  if (typeof document === "undefined") return "";
  const script = document.querySelector("script[data-farm-runtime]") || document.querySelector("script[nonce]");
  return (script && script.nonce) || "";
})();

// A runnable copy of a script a navigation inserted as markup. A script its response nonced runs
// with the page's nonce; one it left without a nonce stays without, so the policy still blocks it.
function createFarmNavigationScript(script) {
  const freshScript = document.createElement("script");
  for (const attribute of Array.from(script.attributes)) {
    if (attribute.name !== "nonce") freshScript.setAttribute(attribute.name, attribute.value);
  }
  if (farmDocumentScriptNonce && (script.nonce || script.getAttribute("nonce"))) {
    freshScript.nonce = farmDocumentScriptNonce;
  }
  const source = script.textContent || "";
  // The page keeps the element a streaming script defined for an earlier response, and defining it
  // again throws.
  const element = source.match(/customElements\\.define\\("(p\\w+-island)"/);
  freshScript.textContent = element && customElements.get(element[1]) ? "" : source;
  return freshScript;
}
// Readies nodes parsed outside the page (DOMParser, a <template>) for the page they move into.
// Those parse as a page without scripting, so a <noscript>'s content comes out as elements, whose
// images and frames would load once in the page. They become the text the page's own parser makes
// of that markup.
// React's script ($RR) moves the styles that late content brings into the document's head, whether
// or not an earlier page left the same ones there. Those stay out.
function adoptFarmParsedNodes(root) {
  for (const noscript of Array.from(root.querySelectorAll("noscript"))) {
    noscript.textContent = noscript.innerHTML;
  }
  for (const style of Array.from(root.querySelectorAll('style[data-href][media="not all"]'))) {
    const present = style.dataset.href.split(" ").every(function(name) {
      return document.querySelector('style[data-href~="' + CSS.escape(name) + '"]:not([media])');
    });
    if (present) style.remove();
  }
}
// Whether the renderer wrote a script to put late content into place: $R functions and form replay,
// $df and _$HY, or the script that defines an element for it.
function isFarmRendererScript(script) {
  return /\\$R|FormReplay|\\$df|_\\$HY|customElements\\.define\\("p\\w+-island"/.test(script.textContent || "");
}
// Whether React streamed late content in this element. It is hidden, and of the kind that can hold the
// content: a div, a table for rows, an svg or a math. The id is on the table's body or row.
function isFarmLateContent(node) {
  if (node.nodeType !== 1) return false;
  return node.matches('[id^="S:"]') || (node.matches("table[hidden]") && node.querySelector('[id^="S:"]') !== null);
}
// Drops the layouts a navigation keeps from what is left of its response once the changed part is
// taken out. A layout that renders <html> has no element of its own, so its markup is there beside
// the content the renderer streams after the page. That layout stays on screen as it is: another
// copy would run its scripts and load its frames again. Of the scripts, only data and the
// renderer's own stay. Late content arrives in a hidden element or a template. A template named "B:"
// marks the place of late content in the layout instead: without it, the renderer's script drops
// that content.
function dropFarmKeptLayouts(rest) {
  for (const node of Array.from(rest.childNodes)) {
    const keeps = node.localName === "script"
      ? (node.type && !/^module$|javascript/i.test(node.type)) || isFarmRendererScript(node)
      : isFarmLateContent(node) ||
        (node.nodeType === 1 && node.matches('link, style, template:not([id^="B:"]), div[hidden]'));
    if (!keeps) node.remove();
  }
}
// A redirect() or notFound() after the response started arrives as markup a document recovers with
// (late-navigation-recovery.ts), after the page: the last children of the root. A swap runs no script
// there, so a navigation does the same in the parsed page. Returns the target of a redirect, or
// whether the not-found page took the page's place.
function takeFarmLateNavigation(doc) {
  for (const script of Array.from(doc.querySelectorAll("#root > script, body > script"))) {
    const redirect = (script.textContent || "").match(/^window\\.__FARM_PAGE_LEFT__\\|\\|window\\.location\\.replace\\((".*")\\)$/);
    if (!redirect || (farmDocumentScriptNonce && !(script.nonce || script.getAttribute("nonce")))) continue;
    return JSON.parse(redirect[1]);
  }
  const notFound = doc.getElementById("__farm_late_not_found__");
  const page = notFound && doc.getElementById("__farm_page__");
  if (!page) return false;
  page.replaceChildren(notFound.content);
  if (notFound.nextElementSibling) notFound.nextElementSibling.remove();
  notFound.remove();
  const robots = doc.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex";
  doc.head.appendChild(robots);
  return true;
}
// The elements that \`selector\` finds, also in the server HTML that a client component did not show
// (server-tree-render.ts): the content of a closed dialog is in a template.
function queryFarmLateContent(root, selector) {
  const found = Array.from(root.querySelectorAll(selector));
  for (const template of root.querySelectorAll("template[name]")) {
    found.push(...template.content.querySelectorAll(selector));
  }
  return found;
}
// React numbers the late content of every response from the start, and its script takes the first
// element in the page with that number. Content of an earlier page can still be there: a layout that
// stays waits for its own, and React holds content back for up to 300 ms. So the numbers of each
// response get a prefix of their own, in the parsed page and in the scripts that name them. Returns
// the prefix, for the parts of the response that follow.
let farmLateContentCount = 0;
function nameFarmLateContent(root, prefix = ++farmLateContentCount + ".") {
  for (const node of queryFarmLateContent(root, 'template[id^="B:"], template[id^="P:"], [id^="S:"]')) {
    if (/^.:[0-9a-f]+$/.test(node.id)) node.id = node.id.slice(0, 2) + prefix + node.id.slice(2);
  }
  for (const script of Array.from(root.querySelectorAll("script"))) {
    if (!isFarmRendererScript(script)) continue;
    script.textContent = script.textContent.replace(/\\$R[CRSX]\\("[^"]*"(,"[^"]*")?/g, function(call) {
      return call.replace(/"[BPS]:/g, function(start) { return start + prefix; });
    });
  }
  return prefix;
}
// Ends a navigation whose target loads as a document: where a late redirect() leads, or this page.
function leaveFarmNavigation(target) {
  const error = new Error("Farm navigation requires a document load");
  error.name = "FarmNavigationRedirect";
  error.target = target;
  throw error;
}
function openFarmDocument(target, push) {
  // Opening the URL that the page already has only scrolls when it has a hash.
  if (target === window.location.href && window.location.hash) window.location.reload();
  else if (push) window.location.assign(target);
  else window.location.replace(target);
}
// The nodes of a boundary that React marks with comments, from \`first\` up to its closing comment.
function readFarmBoundaryNodes(first) {
  const nodes = [];
  let depth = 0;
  for (let node = first; node; node = node.nextSibling) {
    if (node.nodeType === 8) {
      const data = node.data;
      if (data === "/$" || data === "/&") {
        if (depth === 0) break;
        depth--;
      } else if (data === "$" || data === "$?" || data === "$~" || data === "$!" || data === "&") {
        depth++;
      }
    }
    nodes.push(node);
  }
  return nodes;
}
// Moves the children of \`content\` into the place of late content. Returns the fallback it had there.
function fillFarmLatePlace(place, content) {
  const start = place.previousSibling;
  const fallback = readFarmBoundaryNodes(place);
  while (content.firstChild) place.parentNode.insertBefore(content.firstChild, place);
  for (const node of fallback) node.remove();
  if (start && start.nodeType === 8) start.data = "$";
  return fallback;
}
// React streams Suspense content after its fallback, in a hidden segment that a reveal script
// ($RC for a boundary, $RS for a segment placeholder) moves into place. This makes the same moves
// in a parsed page, before it goes on screen, and drops the calls it made, so the islands in that
// content are where the swap looks for them (a refresh keeps them). False when content is left that
// only its script can reveal: $RR waits for the stylesheets the content brings.
function revealFarmStreamedContent(root) {
  let complete = true;
  const find = function(id) {
    return queryFarmLateContent(root, '[id="' + id.replace(/"/g, "") + '"]')[0];
  };
  for (const script of Array.from(root.querySelectorAll("script:not([type]), script[type='text/javascript']"))) {
    const source = script.textContent || "";
    if (source.indexOf('$RR("') !== -1) complete = false;
    if (source.indexOf("$RC(") === -1 && source.indexOf("$RS(") === -1) continue;
    let rest = source;
    for (const call of source.matchAll(/\\$R([CS])\\("([^"]+)","([^"]+)"\\);?/g)) {
      const [text, kind, first, second] = call;
      if (kind === "S") {
        const segment = find(first);
        const placeholder = find(second);
        if (!segment || !placeholder) continue;
        while (segment.firstChild) placeholder.parentNode.insertBefore(segment.firstChild, placeholder);
        placeholder.remove();
        segment.remove();
      } else {
        const boundary = find(first);
        const segment = find(second);
        if (!boundary || !segment) continue;
        fillFarmLatePlace(boundary, segment);
        segment.remove();
      }
      rest = rest.replace(text, "");
    }
    script.textContent = rest;
  }
  return complete;
}
`;

/**
 * Adds the stylesheets with a precedence and the async scripts of a page that a navigation opens.
 * React writes them into the document's head (a fragment starts with them), so a swap of the page
 * leaves them out. A page that shows when it is `whole`, with its late content in place, needs the
 * stylesheets of that content too. Returns the page's HTML. The first page that has any loads the
 * code (hoisted-tags.ts). Other renderers hoist nothing, but Svelte writes tags into the head too.
 */
export function createFarmHoistedTagsSource(isReact: boolean): string {
  if (!isReact) return RENDERED_HEAD_SOURCE;
  return `async function addFarmHoistedTags(html, whole) {
  const end = html.indexOf("</head>");
  const head = end === -1 ? html : html.slice(0, end);
  const hoisted = /<(?:link|style)\\b[^>]*\\sdata-precedence=|<script\\b[^>]*\\sasync\\b/i.test(head);
  const late = whole && html.includes('$RR("');
  if (!hoisted && !late) return html;
  const hoistedTags = await import("@farm.js/core/internal/hoisted-tags");
  if (hoisted) await hoistedTags.addFarmHoistedTags(head, createFarmNavigationScript);
  return late ? hoistedTags.settleFarmLateStylesheets(html) : html;
}`;
}

/**
 * The tags that components write into the head (`<svelte:head>`). The first page that has any, but
 * for a title, loads the code that shows and removes them (rendered-head.ts).
 */
const RENDERED_HEAD_SOURCE = `import { readFarmRenderedHead, trackFarmHeadTags } from "@farm.js/core/internal/client-runtime";
trackFarmHeadTags();
let farmRenderedHead = null;
async function addFarmHoistedTags(html) {
  if (farmRenderedHead || html.includes("<!--farm-head-->") || readFarmRenderedHead(document.head).length > 0) {
    farmRenderedHead = await import("@farm.js/core/internal/rendered-head");
    await farmRenderedHead.prepareFarmRenderedHead(html);
  }
  return html;
}
async function showFarmRenderedHead(rendered) {
  await farmRenderedHead?.showFarmRenderedHead(createFarmNavigationScript, rendered);
}`;
