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

function renderInto(container: Element, element: unknown): void {
  preactRender(element as ComponentChild, container);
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
  preactHydrate(element as ComponentChild, container);
  return createManagedRoot(container);
}

/**
 * Puts streamed `<Suspense>` content into place in a page Farm parsed outside the document. Preact
 * writes it after the page as `<preact-island data-target="id">`, an element whose own code moves it
 * between the boundary's two comments. That code runs only in the document.
 */
export function revealStreamedContent(root: ParentNode & Node): void {
  for (const island of root.querySelectorAll("preact-island[data-target]")) {
    const id = island.getAttribute("data-target");
    let start: Comment | undefined;
    let end: Comment | undefined;
    const comments = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    while (!end && comments.nextNode()) {
      const comment = comments.currentNode as Comment;
      if (comment.data === `$s:${id}`) start = comment;
      else if (comment.data === `/$s:${id}`) end = comment;
    }
    if (!start || !end) continue;
    while (start.nextSibling && start.nextSibling !== end) start.nextSibling.remove();
    start.after(...island.childNodes);
    island.remove();
  }
}

export default PreactCompat;
