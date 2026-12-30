import { readFarmHeadMark, readFarmRenderedHead } from "./document-head";

/**
 * The tags that components write into the document's head themselves (`<svelte:head>`). The server
 * puts them between two marks. The renderer owns the tags of the components it runs in the browser:
 * it takes those of the server's HTML over as it hydrates, and removes them with the component.
 * Nobody owns the other ones, so navigations add and remove those.
 */
const STYLESHEET = 'link[rel~="stylesheet"][href]';

/** What the server wrote for the page on screen, including what the renderer has taken over. */
let shown: ChildNode[] | undefined;
let incoming: ChildNode[] = [];
let preloads: Element[] = [];
const added = new WeakSet<Node>();

/**
 * Reads the head tags of the page that `html` has, and resolves when its stylesheets have loaded,
 * so the page shows styled.
 *
 * @internal
 */
export async function prepareFarmRenderedHead(html: string): Promise<void> {
  const template = document.createElement("template");
  template.innerHTML = /<!--farm-head-->[^]*?<!--\/farm-head-->/.exec(html)?.[0] ?? "";
  for (const noscript of Array.from(template.content.querySelectorAll("noscript"))) {
    // Without scripting its content parses as elements, which would load in the page.
    noscript.textContent = noscript.innerHTML;
  }
  incoming = readFarmRenderedHead(template.content);
  for (const preload of preloads) preload.remove();
  const present = new Set(
    Array.from(document.querySelectorAll<HTMLLinkElement>(STYLESHEET), ({ href }) => href),
  );
  preloads = [];
  const loading = Array.from(template.content.querySelectorAll<HTMLLinkElement>(STYLESHEET))
    .filter(({ href, media }) => !present.has(href) && (!media || matchMedia(media).matches))
    .map((sheet) => {
      const preload = document.importNode(sheet);
      preload.rel = "preload";
      preload.as = "style";
      preloads.push(preload);
      // One that fails to load must not keep the page from showing.
      return new Promise((resolve) => {
        preload.onload = preload.onerror = resolve;
        document.head.append(preload);
      });
    });
  await Promise.all(loading);
}

/**
 * Shows the head tags of the page that `prepareFarmRenderedHead` read, in place of those of the page
 * on screen. Call it once the renderer has let go of that page, and before it hydrates the next one,
 * which takes over the tags of its components.
 *
 * With `rendered`, the renderer kept its root instead: its layouts stay, with their tags. A `"page"`
 * that it renders too brings its own tags, a page that stays the server's `"html"` does not.
 *
 * @internal
 */
export async function showFarmRenderedHead(
  createScript: (script: HTMLScriptElement) => HTMLScriptElement,
  rendered?: "page" | "html",
): Promise<void> {
  if (rendered) await Promise.resolve(); // The renderer updates the head after its state changed.
  const old = (shown ?? readFarmRenderedHead(document.head)).filter((node) => node.isConnected);
  const next = incoming;
  incoming = [];
  if (rendered) {
    const wanted = rendered === "page" ? [] : next.filter((node) => node.nodeType === 1);
    const tags = new Set(wanted.map(readTag));
    const present = new Set(Array.from(document.head.children, readTag));
    const missing = wanted.filter((node) => !present.has(readTag(node)));
    // Find them all first: the comment before them tells, and leaves with them.
    const left = new Set(old.filter((node) => isServerOnly(node) && !tags.has(readTag(node))));
    for (const node of left) node.remove();
    const copies = insert(missing, createScript);
    for (const node of copies) added.add(node);
    shown = old.filter((node) => !left.has(node)).concat(copies);
  } else {
    const present = new Map(old.map((node) => [readTag(node), node]));
    shown = insert(next, (script) =>
      // A script that both pages have ran already.
      present.has(readTag(script)) ? script : createScript(script),
    );
    const replaced = new Set<ChildNode>(old);
    const covered: ChildNode[] = [];
    for (const node of shown) {
      const same = present.get(readTag(node));
      if (!same || !(node as Element).matches?.(STYLESHEET)) continue;
      // The page stays styled while the copy loads, which it does from the cache.
      replaced.delete(same);
      covered.push(same);
      (node as HTMLElement).onload = (node as HTMLElement).onerror = () => same.remove();
    }
    for (const node of replaced) node.remove();
    shown.push(...covered);
  }
  for (const preload of preloads) preload.remove();
  preloads = [];
}

function insert(
  nodes: ChildNode[],
  createScript: (script: HTMLScriptElement) => HTMLScriptElement,
): ChildNode[] {
  const end = Array.from(document.head.childNodes).filter(readFarmHeadMark)[1] ?? null;
  return nodes.map((node) => {
    const copy = document.importNode(node, true);
    return document.head.insertBefore(
      copy.nodeName === "SCRIPT" ? createScript(copy as HTMLScriptElement) : copy,
      end,
    );
  });
}

/**
 * Svelte writes a comment with the component's name before the tags of each component, and removes
 * it as it takes them over.
 */
function isServerOnly(node: ChildNode): boolean {
  if (added.has(node)) return true;
  let previous: Node | null = node;
  while (previous && previous.nodeType !== 8) previous = previous.previousSibling;
  return /^[\da-z]+$/.test((previous as Comment | null)?.data ?? "");
}

/** An element without its nonce, which differs between responses. */
function readTag(node: Node): string {
  if (node.nodeType !== 1) return "";
  const copy = node.cloneNode(true) as Element;
  copy.removeAttribute("nonce");
  return copy.outerHTML;
}
