import { hydrate as preactHydrate, render as preactRender, type ComponentChild } from "preact";
import PreactCompat, {
  ErrorBoundary,
  Fragment,
  Suspense,
  createElement,
  isValidElement,
} from "./runtime";

export { ErrorBoundary, Fragment, Suspense, createElement, isValidElement };

export interface FarmPreactRoot {
  render(element: unknown): void;
  unmount(): void;
}

/**
 * The server waits for content outside every `<Suspense>`. Preact in the browser throws when such
 * content waits, for a lazy component whose code has yet to load for example. With a boundary around
 * the page, hydration keeps the server's markup there until the content is ready.
 */
function waitForContent(element: unknown): ComponentChild {
  return createElement(Suspense, { fallback: null }, element as ComponentChild);
}

function renderInto(container: Element, element: unknown): void {
  preactRender(waitForContent(element), container);
}

function createManagedRoot(container: Element): FarmPreactRoot {
  return {
    render(element) {
      renderInto(container, element);
    },
    unmount() {
      preactRender(null, container);
      container.replaceChildren();
    },
  };
}

export function createRoot(container: Element): FarmPreactRoot {
  // A new root replaces what's in its container, as React's does. Farm creates one over the
  // server's markup when hydrateRoot() throws, which also leaves preact's half-built tree on the
  // container, and render() would diff against both. Unmount that tree, then drop the markup.
  preactRender(null, container);
  container.replaceChildren();
  return createManagedRoot(container);
}

export function hydrateRoot(container: Element, element: unknown): FarmPreactRoot {
  // Preact shows streamed content in the next animation frame. A page whose code is already there
  // hydrates before it, and the frame would then put the server's copy over what it rendered.
  moveStreamedContent(container.ownerDocument, container);
  preactHydrate(waitForContent(element), container);
  return createManagedRoot(container);
}

/**
 * Puts streamed `<Suspense>` content into place in a page Farm parsed outside the document. Preact
 * writes it after the page as `<preact-island data-target="id">`, an element whose own code moves it
 * between the boundary's two comments. That code runs only in the document.
 */
export function revealStreamedContent(root: ParentNode & Node): void {
  moveStreamedContent(root, root);
}

/** Moves the content of the `<preact-island>` elements in `source` whose boundary is in `target`. */
function moveStreamedContent(source: ParentNode, target: Node): void {
  for (const island of source.querySelectorAll("preact-island[data-target]")) {
    const id = island.getAttribute("data-target");
    let start: Comment | undefined;
    let end: Comment | undefined;
    const comments = document.createTreeWalker(target, NodeFilter.SHOW_COMMENT);
    while (!end && comments.nextNode()) {
      const comment = comments.currentNode as Comment;
      if (comment.data === `$s:${id}`) start = comment;
      else if (comment.data === `/$s:${id}`) end = comment;
    }
    if (!start || !end) continue;
    while (start.nextSibling && start.nextSibling !== end) start.nextSibling.remove();
    start.after(...island.childNodes);
    // In the document, the element's own move may already be waiting for its frame. It works on the
    // element and these two comments, so copies stay in the page and it gets the originals.
    start.replaceWith(start.cloneNode());
    end.replaceWith(end.cloneNode());
    document.createElement("div").append(start, end, island);
  }
}

export default PreactCompat;
