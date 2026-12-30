import { FARM_METADATA_ATTRIBUTE, renderMetadataHead, resolveMetadataTitle } from "../metadata";
import type { Metadata } from "../types";
import {
  FARM_NAVIGATION_HEAD_SELECTOR,
  ownFarmHeadTag,
  readFarmRenderedHead,
  removeFarmHeadTags,
  setFarmDocumentTitle,
} from "./document-head";

export type NavigationMetadata = (Metadata & Record<string, any>) | undefined;

/** Marks head elements this reconciler inserted, so they can be replaced. */
const MANAGED_ATTRIBUTE = FARM_METADATA_ATTRIBUTE;

/**
 * Head tags the metadata system owns outright. These are swept on every
 * navigation whether or not they carry the managed marker, because the tags
 * rendered by the server for the first page have no marker and must not
 * survive into the next page's head.
 */
const OWNED_SELECTORS = [
  'meta[name="description"]',
  'meta[name="keywords"]',
  'meta[name="author"]',
  'meta[name="google-site-verification"]',
  'meta[name="msvalidate.01"]',
  'meta[name="yandex-verification"]',
  'meta[name="creator"]',
  'meta[name="publisher"]',
  'meta[name="robots"]',
  'meta[name="googlebot"]',
  'link[rel="author"]',
  'link[rel="canonical"]',
  'link[rel="alternate"]',
  'meta[property^="og:"]',
  'meta[property^="article:"]',
  'meta[name^="twitter:"]',
  // Meta tags named by the app carry the marker, since no fixed name matches them.
  `meta[${MANAGED_ATTRIBUTE}]`,
].join(", ");

/**
 * Icons and the web-app manifest have document-level defaults that exist
 * outside page metadata (the default favicon, a discovered manifest route), so
 * an absent value means "keep what the document has", not "remove it". They
 * are only swept when the next page defines its own.
 */
// icon, shortcut icon, apple-touch-icon, and `icons.other` such as mask-icon.
const ICON_SELECTOR = 'link[rel*="icon"]';
const MANIFEST_SELECTOR = 'link[rel="manifest"]';

const PAGE_JSON_LD_SELECTOR = `script[type="application/ld+json"][${MANAGED_ATTRIBUTE}]`;

/**
 * Make the document head for a client-side navigation match what a full-page
 * load of the target route renders: same title resolution and the same managed
 * tag set, produced by the same `renderMetadataHead` the server uses.
 *
 * Only page and layout JSON-LD (`metadata.jsonLd`) is swapped, matched by its
 * marker. The agent JSON-LD script is site identity rather than page metadata,
 * and ld+json scripts the application authored itself carry no marker, so
 * both stay untouched.
 *
 * `renderedHead` holds the tags that the page and its layouts render themselves, which a page load
 * shows too: a `<title>` when the metadata has none, and the rest after the metadata's.
 */
export function applyFarmMetadataToDocument(
  metadata: NavigationMetadata,
  pathname: string,
  renderedHead = "",
): void {
  const own = document.createElement("template");
  own.innerHTML = renderedHead;
  for (const node of readFarmRenderedHead(own.content)) node.remove();
  const rendered = renderMetadataHead(metadata, { pathname });
  // A document load names a page without a title after the framework, but leaves the title out of a
  // document that the app's own layout renders. Production navigation copies either one.
  const hasDocumentLayout = document.documentElement.hasAttribute("data-farm-document-layouts");
  setFarmDocumentTitle(
    resolveMetadataTitle(metadata?.title) ||
      own.content.querySelector("title")?.textContent ||
      (hasDocumentLayout ? "" : rendered.title),
  );
  const template = document.createElement("template");
  template.innerHTML = rendered.tags;
  const viewport = document.createElement("template");
  viewport.innerHTML = rendered.viewport;

  // OWNED_SELECTORS takes the previous page's viewport tags too: Farm marks the ones it renders.
  removeFarmHeadTags(OWNED_SELECTORS);
  // Back where a page load renders them, after <meta charset>, except where the app's own document
  // writes that tag itself.
  const charset = document.head.querySelector("meta[charset]");
  for (const element of Array.from(viewport.content.children).reverse()) {
    const name = element.getAttribute("name");
    if (name && document.head.querySelector(`meta[name="${name}"]:not([${MANAGED_ATTRIBUTE}])`)) {
      continue;
    }
    document.head.insertBefore(
      ownFarmHeadTag(element),
      charset ? charset.nextSibling : document.head.firstChild,
    );
  }
  removeFarmHeadTags(renderedTags);
  removeFarmHeadTags(PAGE_JSON_LD_SELECTOR);
  if (metadata?.icons) removeFarmHeadTags(ICON_SELECTOR);
  if (metadata?.manifest) removeFarmHeadTags(MANIFEST_SELECTOR);

  for (const element of Array.from(template.content.children)) {
    element.setAttribute(MANAGED_ATTRIBUTE, "");
    document.head.appendChild(ownFarmHeadTag(element));
  }

  const present = new Set(Array.from(document.head.children, readTag));
  renderedTags = Array.from(own.content.querySelectorAll(FARM_NAVIGATION_HEAD_SELECTOR)).filter(
    (element) => !present.has(readTag(element)),
  );
  document.head.append(...renderedTags.map(ownFarmHeadTag));
}

/** The tags the page on screen rendered itself, which leave with it. */
let renderedTags: Element[] = [];

function readTag(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.removeAttribute(MANAGED_ATTRIBUTE);
  return copy.outerHTML;
}
