/**
 * Document tails for a redirect() or notFound(), or in development an error,
 * thrown after a streamed response already sent its 200 shell. The status can no longer change, so
 * the document recovers in the browser, as Next.js does: a redirect replaces
 * the location, and notFound() swaps the page for the not-found UI, marks
 * the document noindex so crawlers do not index the missing page, and tells
 * client startup not to hydrate the page that threw.
 *
 * Islands mode starts the client while the response still streams, so a link can open another page
 * before the tail arrives. It belongs to the page the visitor left, and does nothing then.
 */

import { stampFarmCspNonce } from "../security";

const PAGE_CONTAINER_ID = "__farm_page__";
const TEMPLATE_ID = "__farm_late_not_found__";
/** Set when the document shows another page than the one it was sent with (rendered-url.ts). */
const PAGE_LEFT = "window.__FARM_PAGE_LEFT__";
/**
 * Shows the not-found or error page where a React root is live already: a page whose layouts hydrate
 * while it streams (createFarmDocumentRest in client/navigation-stream-client.ts).
 */
const SHOW_LATE_PAGE = "window.__FARM_SHOW_LATE_PAGE__";

/**
 * The digest of late content that React must not report when it does not hydrate it
 * (`onRecoverableError`): another page answers its error (this file), or the client renders it from its
 * tree (createFarmDocumentRest in client/navigation-stream-client.ts).
 */
export const FARM_LATE_PAGE_DIGEST = "FARM_LATE_PAGE";

function serializeForInlineScript(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Only http(s) targets may become a client-side redirect: `location.replace`
 * would run a `javascript:` URL. Parsed the way browsers parse it, so tab,
 * newline and case tricks normalize first.
 */
export function isLateRedirectTarget(url: string): boolean {
  try {
    const protocol = new URL(url, "https://farm.invalid").protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** Empty when the target is not an http(s) URL; the page then stays as rendered. */
export function createLateRedirectRecovery(url: string, nonce?: string): string {
  if (!isLateRedirectTarget(url)) return "";
  return stampFarmCspNonce(
    // A client navigation reads the target from this source (navigation-scripts.ts).
    `<script>${PAGE_LEFT}||window.location.replace(${serializeForInlineScript(url)})</script>`,
    nonce,
  );
}

/** `content` is the rendered not-found markup (the app's not-found page or the built-in one). */
export function createLateNotFoundRecovery(content: string, nonce?: string): string {
  return replaceLatePage(
    content,
    `var m=document.createElement("meta");m.name="robots";m.content="noindex";` +
      `document.head.appendChild(m);`,
    nonce,
  );
}

/**
 * `farm dev` streams a page below its `loading.tsx`, which production doesn't: `content` is the
 * rendered error page of one that failed after the loading state was sent.
 */
export function createLateErrorRecovery(content: string, nonce?: string): string {
  return replaceLatePage(content, "", nonce);
}

function replaceLatePage(content: string, script: string, nonce?: string): string {
  // Only the recovery script is Farm's: `content` keeps whatever nonces the
  // response filter allows, so an injected script in it never gets one.
  return (
    `<template id="${TEMPLATE_ID}">${content}</template>` +
    stampFarmCspNonce(
      `<script>(function(){var t=document.getElementById("${TEMPLATE_ID}");` +
        `var p=document.getElementById("${PAGE_CONTAINER_ID}");` +
        `if(t)t.remove();if(${PAGE_LEFT})return;` +
        `if(t&&p){var c=t.content.cloneNode(true);` +
        `${SHOW_LATE_PAGE}?${SHOW_LATE_PAGE}(c):p.replaceChildren(c);}` +
        // Client startup reads this and never hydrates the page that threw.
        `document.documentElement.dataset.farmLateNotFound="true";` +
        `${script}})();</script>`,
      nonce,
    )
  );
}
