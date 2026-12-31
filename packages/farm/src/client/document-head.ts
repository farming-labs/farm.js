export const FARM_NAVIGATION_HEAD_SELECTOR = /* @__PURE__ */ [
  "meta[name]",
  "meta[property]",
  "meta[http-equiv]",
  "meta[charset]",
  "meta[itemprop]",
  'link[rel~="author"]',
  'link[rel~="canonical"]',
  'link[rel~="alternate"]',
  // icon, shortcut icon, apple-touch-icon, and `icons.other` such as mask-icon.
  'link[rel*="icon"]',
  'link[rel~="manifest"]',
  'link[rel~="search"]',
  'link[rel~="next"]',
  'link[rel~="prev"]',
  'link[rel~="publisher"]',
  'link[rel~="license"]',
  'link[rel~="help"]',
  'link[rel~="me"]',
  'link[rel~="pingback"]',
  'link[rel~="privacy-policy"]',
  'link[rel~="terms-of-service"]',
  // Page and layout `metadata.jsonLd` (FARM_METADATA_ATTRIBUTE). The site-level
  // agent JSON-LD and app-authored scripts carry no marker and stay in place.
  'script[type="application/ld+json"][data-farm-metadata]',
].join(",");

/** The head, with the tags in it that Farm wrote. Set only where components write tags unmarked. */
interface FarmDocumentHead extends HTMLHeadElement {
  farmTags?: Set<Node>;
}

/**
 * The nodes that components wrote into a head (`<svelte:head>`), which the server puts between two
 * marks. They have a way of their own into the document (rendered-head.ts), but for the title.
 */
export function readFarmRenderedHead(head: ParentNode): ChildNode[] {
  const nodes: ChildNode[] = [];
  let rendered = false;
  for (const node of Array.from(head.childNodes)) {
    const mark = readFarmHeadMark(node);
    if (mark) rendered = mark === "farm-head";
    else if (rendered && node.nodeName.toLowerCase() !== "title") nodes.push(node);
  }
  return nodes;
}

export function readFarmHeadMark(node: Node): string | undefined {
  return node.nodeType === 8 ? /^\/?farm-head$/.exec((node as Comment).data)?.[0] : undefined;
}

/**
 * Remember which tags of the head Farm wrote, as the page loads: a navigation removes only those,
 * and the ones it added. Any other tag is a component's, which removes it itself. Svelte finds the
 * tags to remove by walking from its first one to its last: without the last one it goes on to the
 * end of the head, and takes the app's stylesheets with it. React marks its tags, so it needs no list.
 */
export function trackFarmHeadTags(): void {
  const rendered = new Set(readFarmRenderedHead(document.head));
  (document.head as FarmDocumentHead).farmTags = new Set(
    Array.from(document.head.childNodes).filter((node) => !rendered.has(node)),
  );
}

/** A tag that a navigation adds to the head, and the next one may remove. */
export function ownFarmHeadTag<T extends Node>(node: T): T {
  (document.head as FarmDocumentHead).farmTags?.add(node);
  return node;
}

/**
 * Remove the head tags of the page a navigation leaves. The ones that components on screen render
 * stay: React and Svelte update them, and remove them with the component. React fails to unmount it
 * when they are gone. React marks each with a property of its own; see `trackFarmHeadTags`.
 */
export function removeFarmHeadTags(tags: string | Element[]): void {
  const nodes = typeof tags === "string" ? Array.from(document.head.querySelectorAll(tags)) : tags;
  const { farmTags } = document.head as FarmDocumentHead;
  for (const node of nodes) {
    if (farmTags ? farmTags.delete(node) : !isReactHeadTag(node)) node.remove();
  }
}

function isReactHeadTag(node: Element): boolean {
  return Object.keys(node).some((key) => key.startsWith("__reactMarker$"));
}

/** Name the page a navigation opens. Titles that React's components render come first, as above. */
export function setFarmDocumentTitle(title: string): void {
  if (!Array.from(document.head.querySelectorAll("title")).some(isReactHeadTag)) {
    document.title = title;
    return;
  }
  removeFarmHeadTags("title");
  const element = document.createElement("title");
  element.textContent = title;
  document.head.append(element);
}

export function reconcileFarmDocumentHead(nextDocument: Document): void {
  setFarmDocumentTitle(nextDocument.querySelector("title")?.textContent || "");

  removeFarmHeadTags(FARM_NAVIGATION_HEAD_SELECTOR);
  nextDocument.head
    .querySelectorAll(FARM_NAVIGATION_HEAD_SELECTOR)
    .forEach((node) => document.head.appendChild(ownFarmHeadTag(document.importNode(node, true))));
}

/**
 * Remember the head tags that `reconcileFarmDocumentHead` replaces. The function returned puts them
 * back: a modal has metadata of its own, and the page below it is on screen again when it closes.
 */
export function saveFarmDocumentHead(): () => void {
  const { farmTags } = document.head as FarmDocumentHead;
  const owned = (node: Element) => (farmTags ? farmTags.has(node) : !isReactHeadTag(node));
  const title = Array.from(document.head.querySelectorAll("title")).find(
    (node) => !isReactHeadTag(node),
  )?.textContent;
  const tags = Array.from(document.head.querySelectorAll(FARM_NAVIGATION_HEAD_SELECTOR)).filter(
    owned,
  );
  return () => {
    setFarmDocumentTitle(title || "");
    removeFarmHeadTags(FARM_NAVIGATION_HEAD_SELECTOR);
    for (const node of tags) document.head.appendChild(ownFarmHeadTag(node));
  };
}

/**
 * Keep the head tags a server rendered from route metadata in step with client navigation when
 * React renders the page's own elements (the RSC router), so React's nodes in `<head>` stay where
 * React put them. Only the nodes Farm inserted are replaced: on creation, the ones of
 * `initialMarkup` (the markup the server injected for the page the document loaded with), then
 * the ones each call inserts. The tag set is the one `reconcileFarmDocumentHead` swaps; the title
 * is left to the router.
 */
export function createFarmMetadataHeadReconciler(initialMarkup: string): (markup: string) => void {
  const candidates = Array.from(
    document.head.querySelectorAll(FARM_NAVIGATION_HEAD_SELECTOR),
  ).reverse();
  const claimed = new Set<Element>();
  for (const node of parseFarmHeadMarkup(initialMarkup)) {
    // The server injects its markup at the end of <head>, so search from the end.
    const match = candidates.find(
      (candidate) => !claimed.has(candidate) && candidate.isEqualNode(node),
    );
    if (match) claimed.add(match);
  }
  let current = initialMarkup;
  let owned = Array.from(claimed);
  return (markup) => {
    if (markup === current) return;
    current = markup;
    for (const node of owned) node.remove();
    owned = parseFarmHeadMarkup(markup).map((node) =>
      document.head.appendChild(document.importNode(node, true)),
    );
  };
}

function parseFarmHeadMarkup(markup: string): Element[] {
  if (!markup) return [];
  const template = document.createElement("template");
  template.innerHTML = markup;
  return Array.from(template.content.querySelectorAll(FARM_NAVIGATION_HEAD_SELECTOR));
}
