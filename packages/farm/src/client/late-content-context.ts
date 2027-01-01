import { farmContentShown } from "./island-runtime";

/**
 * React hydrates slow Suspense content with the contexts of that moment. Its HTML has the values the
 * server rendered with: where one changed meanwhile, such as a theme that an effect reads from
 * storage, the attributes would keep the old value. React means to render such content itself, but
 * loses track of it. This marks the content for that as React shows it.
 */

const LATE_CONTENT_DIGEST = "FARM_LATE_CONTENT";

const CONTEXT_PROVIDER = 10;
const SUSPENSE = 13;

/** The fields of React's own tree that this reads. React has no API for the providers around a node. */
interface Fiber {
  tag: number;
  alternate: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
  memoizedProps: { value?: unknown } | null;
  memoizedState: { dehydrated?: Comment | null } | null;
}

/** The start of a Suspense boundary, on which React leaves what hydrates its content. */
type BoundaryStart = Comment & { _reactRetry?: () => void };

export interface FarmLateContentWatcher {
  /** `root`: what `hydrateRoot()` returned. Without the fields this reads, nothing is marked. */
  follow(root: unknown): void;
  /** Runs once React committed the page, before its effects change anything. */
  start(): void;
}

/** @internal Whether React reports that it rendered content which the watcher marked. */
export function isFarmLateContentError(error: unknown): boolean {
  return (error as { digest?: unknown } | null)?.digest === LATE_CONTENT_DIGEST;
}

/** @internal Gives the slow content of a document the contexts that changed before it arrived. */
export function createFarmLateContentWatcher(): FarmLateContentWatcher {
  let root: { _internalRoot?: { current?: Fiber } } | undefined;
  /** What each context provider hydrated with. */
  const initial = new WeakMap<Fiber, unknown>();
  /** The boundaries that wait for their content below a provider whose value changed. */
  const changed = new Set<Node>();
  const look = (first: Fiber | null | undefined, started: boolean, inChanged = false): void => {
    for (let fiber = first; fiber; fiber = fiber.sibling) {
      const waiting = fiber.tag === SUSPENSE && fiber.memoizedState?.dehydrated;
      if (waiting) {
        if (inChanged) changed.add(waiting);
        continue;
      }
      let isChanged = inChanged;
      if (fiber.tag === CONTEXT_PROVIDER) {
        const value = fiber.memoizedProps?.value;
        const known = fiber.alternate && initial.has(fiber.alternate) ? fiber.alternate : fiber;
        // One that hydrated later can have changed since: nothing is the value it has for that.
        if (!initial.has(known)) initial.set(known, started ? known : value);
        isChanged ||= !Object.is(initial.get(known), value);
      }
      look(fiber.child, started, isChanged);
    }
  };
  const lookAtRoot = (started: boolean) => {
    changed.clear();
    look(root?._internalRoot?.current, started);
  };
  // React changes the comment at the start of content that it shows, and hydrates it in a later task.
  const markShown = (records: MutationRecord[]) => {
    const shown = records
      .map(({ target }) => target as BoundaryStart)
      .filter((node) => node.nodeType === 8 && node.data === "$");
    if (shown.length > 0) lookAtRoot(true);
    for (const start of shown) {
      if (!changed.has(start)) continue;
      const mark = document.createElement("template");
      mark.dataset.dgst = LATE_CONTENT_DIGEST;
      start.after(mark);
      start.data = "$!";
      start._reactRetry?.();
    }
  };
  return {
    follow(hydrated) {
      root = hydrated as typeof root;
    },
    start() {
      lookAtRoot(false);
      const observer = new MutationObserver(markShown);
      observer.observe(document, { characterData: true, subtree: true });
      const parsed = new Promise<void>((resolve) => {
        if (document.readyState !== "loading") resolve();
        else document.addEventListener("DOMContentLoaded", () => resolve(), { once: true });
      });
      void parsed.then(farmContentShown).then(() => observer.disconnect());
    },
  };
}
