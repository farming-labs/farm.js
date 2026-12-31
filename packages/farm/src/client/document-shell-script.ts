/** What a layout's document has beside its nested layouts and the page. */
export const FARM_SHELL_OUTLET = "[data-farm-layout-boundary],#__farm_page__";

/**
 * A copy of what the root layout rendered, for a layout that renders `<html>`. Such a layout has no
 * element of its own to replace on a refresh, and other code adds to its DOM: portals, widgets, class
 * names. The copy tells the server's output from that, so a refresh updates only what the server
 * changed (document-shell.ts).
 */
export interface FarmDocumentShell {
  /** The copy of `#root`, without its islands, its slots, and the first nested layout or the page. */
  tree: Node | null;
  /** The node in the page of each copied node. */
  live: Map<Node, Node>;
  /** Copies a node of the page, down to `outlet`. */
  copy(node: Node, outlet: Element | null): Node;
  /** Copies the page on screen: as it finishes parsing, and after a navigation that replaced it all. */
  capture(): void;
}

declare global {
  interface Window {
    __FARM_SHELL__?: FarmDocumentShell;
  }
}

// Copies into a document without a window, where images don't load and custom elements don't run.
const SOURCE = `(function(d,s){
var i=d.implementation.createHTMLDocument("");
s=window.__FARM_SHELL__={tree:null,live:new Map,
copy:function(n,o){var c=i.importNode(n,false),k;s.live.set(c,n);
if(n!==o&&!(n.matches&&n.matches("f-island,[data-farm-route-slot]")))for(k=n.firstChild;k;k=k.nextSibling)c.appendChild(s.copy(k,o));
return c},
capture:function(){var r=d.getElementById("root"),o=r&&r.querySelector('${FARM_SHELL_OUTLET}');s.live=new Map;s.tree=o?s.copy(r,o):null}};
d.addEventListener("readystatechange",s.capture,{once:true})
})(document)`;

/** Written in the head: it runs as the document finishes parsing, before any deferred script. */
export const FARM_DOCUMENT_SHELL_SCRIPT: string = `<script>${SOURCE.replace(/\n/g, "")}</script>`;
