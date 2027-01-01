"use client";

import {
  FARM_ISLAND_ACTIVATION_EVENTS,
  FARM_ISLAND_REPLAYABLE_SELECTOR,
  type FarmIslandReplayKind,
  type FarmIslandStrategy,
} from "../island";
import { isFarmDehydrated, whenFarmHydrated } from "./dehydrated-boundary";
import { observeIslandVisibility } from "./island-triggers";

// Only a box can intersect. A page can contain further boxless layout or island markers.
function visibleChildren(parent: Element): Element[] {
  return Array.from(parent.children).flatMap((child) =>
    getComputedStyle(child).display === "contents" ? visibleChildren(child) : child,
  );
}

function visibilityTargets(container: Element): Element[] {
  return container.getClientRects().length > 0 ? [container] : visibleChildren(container);
}

export interface ScheduleFarmIslandHydrationOptions<T> {
  container: Element;
  strategy?: FarmIslandStrategy | null;
  signal?: AbortSignal;
  hydrate: () => T | Promise<T>;
}

interface FarmQueuedClick {
  target?: EventTarget | null;
  /** Absent on entries written before kinds existed, which were all clicks. */
  kind?: FarmIslandReplayKind | null;
}

interface FarmQueuedInteraction {
  target: Element;
  kind: FarmIslandReplayKind;
}

function toReplayKind(value: unknown): FarmIslandReplayKind {
  return value === "submit" ? "submit" : "click";
}

function getPreHydrationClickQueue(): FarmQueuedClick[] | null {
  const windowWithQueue = window as typeof window & {
    __FARM_PREHYDRATION_CLICK_QUEUE__?: FarmQueuedClick[];
  };
  return Array.isArray(windowWithQueue.__FARM_PREHYDRATION_CLICK_QUEUE__)
    ? windowWithQueue.__FARM_PREHYDRATION_CLICK_QUEUE__
    : null;
}

function hasQueuedTarget(container: Element): boolean {
  const queue = getPreHydrationClickQueue();
  return !!queue?.some(
    (item) => item?.target instanceof Element && container.contains(item.target),
  );
}

/** Whether replaying `target` submits a form: a held submit, or a click on a submit button. */
function submitsForm({ target, kind }: FarmQueuedInteraction): boolean {
  if (kind === "submit") return true;
  const control = target as Element & { form?: HTMLFormElement | null; type?: string };
  return !!control.form && control.type === "submit";
}

function takeQueuedTargets(container: Element): FarmQueuedInteraction[] {
  const queue = getPreHydrationClickQueue();
  if (!queue) return [];

  const interactions: FarmQueuedInteraction[] = [];
  for (let index = queue.length - 1; index >= 0; index--) {
    const item = queue[index];
    const target = item?.target;
    if (!(target instanceof Element) || !container.contains(target)) continue;
    queue.splice(index, 1);
    interactions.unshift({ target, kind: toReplayKind(item?.kind) });
  }
  return interactions;
}

function runWhenIdle(callback: () => void): () => void {
  const windowWithIdleCallback = window as typeof window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };

  if (typeof windowWithIdleCallback.requestIdleCallback === "function") {
    const handle = windowWithIdleCallback.requestIdleCallback(callback, { timeout: 2_000 });
    return () => windowWithIdleCallback.cancelIdleCallback?.(handle);
  }

  const handle = window.setTimeout(callback, 1);
  return () => window.clearTimeout(handle);
}

/**
 * The element a click before hydration is held on: a control, or a same-page link, whose handler
 * the island may need (a table of contents marking its heading). Any other link navigates.
 */
export function heldClickTarget(target: Element): Element | null {
  const link = target.closest("a[href]");
  if (link) return link.getAttribute("href")?.startsWith("#") ? link : null;
  return target.closest(FARM_ISLAND_REPLAYABLE_SELECTOR);
}

function replayClick(target: Element): void {
  const clickable = target as Element & { click?: () => void };
  if (typeof clickable.click === "function") {
    clickable.click();
    return;
  }
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

/**
 * Reproduce a held submit. requestSubmit() dispatches a real submit event, so a
 * framework handler bound during hydration sees it and validation still runs.
 * form.submit() would bypass both, so it is deliberately not used as a
 * fallback; dispatching the event directly is closer to the original action.
 */
function replaySubmit(target: Element): void {
  const form = target as Element & { requestSubmit?: () => void };
  if (typeof form.requestSubmit === "function") {
    form.requestSubmit();
    return;
  }
  target.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function replayInteraction(interaction: FarmQueuedInteraction): void {
  if (interaction.kind === "submit") {
    replaySubmit(interaction.target);
    return;
  }
  replayClick(interaction.target);
}

/**
 * Reproduce one entry of the pre-hydration queue as the kind of interaction it
 * was. Every path that drains the queue has to use this: a held submit
 * replayed as a click does nothing, because click() on a form is a no-op.
 */
export function replayFarmQueuedInteraction(target: Element, kind: unknown): void {
  replayInteraction({ target, kind: toReplayKind(kind) });
}

/** Kept equal to islx's FORM_REF_PREFIX, which names a server form's action field; a test compares them. */
export const FARM_ISLANDS_FORM_REF_PREFIX = "$F_REF_";

/**
 * Whether submitting `form` posts a server action, as islx reads it (`readPostedAction`): a field
 * named with its reference prefix, on the form or on the button that submits it.
 */
function postsServerAction(form: HTMLFormElement, submitter: HTMLElement | null): boolean {
  const named = (element: Element | null) =>
    !!element?.getAttribute("name")?.startsWith(FARM_ISLANDS_FORM_REF_PREFIX);
  return named(submitter) || Array.from(form.elements).some(named);
}

/**
 * Holds clicks and submits on islands that have not hydrated in the pre-hydration queue, as the
 * boot script does, until the returned function runs. Islands mode's entry holds them while islx
 * loads (RFC 0010): the boot stops holding once the entry runs, and each island's scheduler starts
 * it and replays them when it reaches it. `island` is the islands' element name.
 *
 * With `load`, it also holds the submit of a server component's form, which islx posts without a
 * page load (`enhanceForms`): `load` loads islx, and releases this hold, then the form is submitted
 * again. After a failed load it posts natively.
 */
export function holdFarmIslandInteractions(
  island: string,
  load?: () => Promise<unknown>,
): () => void {
  const scope = window as typeof window & { __FARM_PREHYDRATION_CLICK_QUEUE__?: FarmQueuedClick[] };
  const queue = (scope.__FARM_PREHYDRATION_CLICK_QUEUE__ ??= []);
  const pending = (node: Element) =>
    !!node.closest(island) && !node.closest('[data-farm-island-hydrated="true"]');
  const hold = (event: Event, target: Element, kind: FarmIslandReplayKind) => {
    const interaction = { target, kind };
    // Every click is replayed; a form is submitted once (as the scheduler's own hold).
    if (!submitsForm(interaction) || !queue.some((item) => item?.target === target)) {
      queue.push(interaction);
      document.dispatchEvent(
        new CustomEvent("farm:island-interaction", { detail: { target, kind } }),
      );
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onClick = (event: Event) => {
    const click = event as MouseEvent;
    if (click.defaultPrevented || click.button !== 0) return;
    if (click.metaKey || click.altKey || click.ctrlKey || click.shiftKey) return;
    const target = click.target instanceof Element ? heldClickTarget(click.target) : null;
    if (target && pending(target)) hold(event, target, "click");
  };
  const onSubmit = (event: Event) => {
    const form = event.target;
    if (event.defaultPrevented || !(form instanceof Element) || form.nodeName !== "FORM") return;
    if (pending(form)) hold(event, form, "submit");
  };
  // No island owns a server component's form, so no trigger loads islx for it. Bubble phase, as
  // islx listens, so a handler that prevents the default first still wins. A form is submitted
  // once: a repeat while islx loads is held, not submitted again.
  const heldForms = new Set<HTMLFormElement>();
  const onServerFormSubmit = (event: Event) => {
    const form = event.target;
    if (!load || event.defaultPrevented || !(form instanceof HTMLFormElement)) return;
    const submitter = (event as SubmitEvent).submitter ?? null;
    if (!postsServerAction(form, submitter)) return;
    event.preventDefault();
    if (heldForms.has(form)) return;
    heldForms.add(form);
    const submit = () => {
      heldForms.delete(form);
      if (!form.isConnected) return;
      const button = submitter as HTMLButtonElement | null;
      form.requestSubmit(button?.isConnected && button.form === form ? button : undefined);
    };
    load().then(submit, (error: unknown) => {
      console.error(
        "[Farm.js] The client runtime failed to load, so the form posts without it.",
        error,
      );
      submit();
    });
  };
  document.addEventListener("click", onClick, true);
  document.addEventListener("submit", onSubmit, true);
  document.addEventListener("submit", onServerFormSubmit, false);
  return () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("submit", onSubmit, true);
    document.removeEventListener("submit", onServerFormSubmit, false);
  };
}

/**
 * Whether a click on `element` gets to React, in a React root. React leaves its props on each element
 * that it hydrates, and does not look into HTML that a component wrote as a string.
 */
function isReactLive(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const key = Object.keys(node).find((name) => name.startsWith("__reactProps$"));
    if (!key) continue;
    const props = (node as unknown as Record<string, { dangerouslySetInnerHTML?: unknown }>)[key];
    return node === element || props?.dangerouslySetInnerHTML != null;
  }
  return true;
}

/**
 * Holds the clicks on content that streams into a React root that is live, until React has hydrated
 * it, and makes them again then. `isLate` tells that an element is in such content. Returns a function
 * that holds no others.
 */
export function holdFarmLateClicks(isLate: (element: Element) => boolean): () => void {
  const held: Array<{ target: Element; until: number }> = [];
  // One at a time: the next click meets what this one changed, as two clicks of a visitor do.
  const replay = () => {
    const due = held.findIndex(
      ({ target, until }) => !target.isConnected || isReactLive(target) || Date.now() > until,
    );
    if (due !== -1) {
      const [{ target }] = held.splice(due, 1) as [(typeof held)[0]];
      if (target.isConnected) replayClick(target);
    }
    if (held.length > 0) setTimeout(replay, due === -1 ? 16 : 0);
  };
  const onClick = (event: Event) => {
    const click = event as MouseEvent;
    if (click.defaultPrevented || click.button !== 0) return;
    if (click.metaKey || click.altKey || click.ctrlKey || click.shiftKey) return;
    const target = click.target instanceof Element ? heldClickTarget(click.target) : null;
    if (!target || !isLate(target) || isReactLive(target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // Content whose code never loads stays as it is: this stops asking.
    held.push({ target, until: Date.now() + 30_000 });
    if (held.length === 1) setTimeout(replay);
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

/** What React writes at a Suspense boundary whose content arrived, until it shows that content. */
const QUEUED_BOUNDARY = "$~";

/**
 * Resolves once React shows all Suspense content that arrived. It waits for up to 0.3 s after what
 * it showed last, to show more at once. Until then the content is in a hidden element at the end of
 * the document, where islx, which reads a page's tree from the page's element, doesn't find it.
 */
export function farmContentShown(): Promise<void> {
  const waits = () => {
    const comments = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
    while (comments.nextNode()) {
      const comment = comments.currentNode as Comment;
      // A page can have a comment like it. React's has the place of the content next to it.
      const place = comment.nextSibling as Element | null;
      if (comment.data === QUEUED_BOUNDARY && place?.id?.startsWith("B:")) return true;
    }
    return false;
  };
  if (!waits()) return Promise.resolve();
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (waits()) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(document, { childList: true, characterData: true, subtree: true });
  });
}

/**
 * Calls `due` once an island under `scope` reaches its trigger, by the rules the boot script and
 * the scheduler follow, without holding or replaying anything. Islands mode's entry loads islx then
 * (RFC 0010), and islx's schedulers take over: a held interaction is in the queue they read, and a
 * trigger that fired fires again for them. A form counts as the boot counts it, as islx is what
 * posts it without a page load. Returns null when an island is due already (it hydrates at load,
 * holds an interaction, or is not observable) or a Suspense boundary waits for the browser, else a
 * function that stops watching.
 */
export function watchFarmIslandTriggers(
  scope: Document | Element,
  island: string,
  due: () => void,
): (() => void) | null {
  const document = scope.nodeType === 9 ? (scope as Document) : (scope as Element).ownerDocument;
  // A document still parsing adds islands later, which islx's stream watcher finds.
  if (document.readyState === "loading") return null;
  const comments = document.createTreeWalker(scope, NodeFilter.SHOW_COMMENT);
  while (comments.nextNode()) {
    const data = (comments.currentNode as Comment).data;
    if (data === "$?" || data === "$!") return null;
  }
  const islands = Array.from(scope.querySelectorAll(island));
  if (scope.nodeType === 1 && (scope as Element).matches(island)) islands.unshift(scope as Element);
  // An island inside another hydrates with it, as islx decides.
  const outermost = islands.filter((element) => {
    const outer = element.parentElement?.closest(island);
    return !outer || !scope.contains(outer);
  });
  const visible: Element[][] = [];
  const isDue = (element: Element) => {
    const strategy = element.getAttribute("strategy");
    if (hasQueuedTarget(element)) return true;
    if (strategy === "interaction" || strategy === "idle") return false;
    if (strategy !== "visible" || typeof IntersectionObserver !== "function") return true;
    const targets = visibilityTargets(element);
    if (targets.length === 0) return true;
    visible.push(targets);
    return false;
  };
  if (outermost.some(isDue)) return null;

  const cleanups: Array<() => void> = [];
  const stop = () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  };
  const fire = () => {
    stop();
    due();
  };
  if (outermost.some((element) => element.getAttribute("strategy") === "idle")) {
    cleanups.push(runWhenIdle(fire));
  }
  for (const targets of visible) {
    cleanups.push(observeIslandVisibility(document, targets, fire));
  }

  const pending = (target: EventTarget | null | undefined) =>
    target instanceof Element &&
    scope.contains(target) &&
    !!target.closest(island) &&
    !target.closest('[data-farm-island-hydrated="true"]');
  // A press or focus starts an island, not on a link that navigates (the scheduler's
  // observeActivation); clicks and submits reach here as the hold's announcements.
  const activate = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element) || !scope.contains(target)) return;
    const link = target.closest("a[href]");
    if (link && !link.getAttribute("href")?.startsWith("#")) return;
    if (pending(target) || target.closest("form")) fire();
  };
  const announced = (event: Event) => {
    if (pending((event as CustomEvent<{ target?: EventTarget | null }>).detail?.target)) fire();
  };
  const listen = (type: string, handler: (event: Event) => void, capture: boolean) => {
    document.addEventListener(type, handler, capture);
    cleanups.push(() => document.removeEventListener(type, handler, capture));
  };
  listen("pointerdown", activate, true);
  listen("focusin", activate, true);
  listen("farm:island-interaction", announced, false);
  return stop;
}

let holdsDehydrated = false;
let replaysDehydrated = false;

/**
 * A root that hydrated can hold parts that have not (`<Suspense>` around a `lazy()` component), on
 * screen as server HTML. Holds their clicks and submits until they do, as the scheduler does for a
 * root. The press before a click already asks React to hydrate the part it is in.
 */
function holdDehydratedInteractions(): void {
  if (holdsDehydrated) return;
  holdsDehydrated = true;
  const submits = new Set<Element>();
  const hold = (event: Event, target: Element, kind: FarmIslandReplayKind) => {
    if (replaysDehydrated || event.defaultPrevented || !isFarmDehydrated(target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const interaction = { target, kind };
    // A form is submitted once, as the scheduler does.
    if (submitsForm(interaction)) {
      if (submits.has(target)) return;
      submits.add(target);
    }
    whenFarmHydrated(target, () => {
      submits.delete(target);
      // One that never hydrated acts as it would without the client.
      replaysDehydrated = true;
      try {
        replayInteraction(interaction);
      } finally {
        replaysDehydrated = false;
      }
    });
  };
  document.addEventListener(
    "click",
    (event) => {
      const { button, metaKey, altKey, ctrlKey, shiftKey } = event;
      if (button !== 0 || metaKey || altKey || ctrlKey || shiftKey) return;
      const target = event.target instanceof Element ? heldClickTarget(event.target) : null;
      if (target) hold(event, target, "click");
    },
    true,
  );
  document.addEventListener(
    "submit",
    (event) => {
      if (event.target instanceof Element) hold(event, event.target, "submit");
    },
    true,
  );
}

function finishIslandHydration(
  container: Element,
  held: readonly FarmQueuedInteraction[] = [],
): void {
  // What the pre-hydration script or the boot script queued, then what this scheduler held, in
  // the order they happened. Each is its own event, so every click is replayed.
  const interactions = [...takeQueuedTargets(container), ...held].filter(
    (interaction) => interaction.target.isConnected,
  );

  if (!container.isConnected) return;
  container.setAttribute("data-farm-island-hydrated", "true");
  holdDehydratedInteractions();

  for (const interaction of interactions) {
    window.setTimeout(() => {
      if (
        container.getAttribute("data-farm-island-hydrated") === "true" &&
        container.isConnected &&
        interaction.target.isConnected &&
        container.contains(interaction.target)
      ) {
        replayInteraction(interaction);
      }
    }, 0);
  }
}

/**
 * Defer importing and hydrating a server-rendered client boundary until its
 * configured trigger. The returned promise resolves with the hydration result.
 */
export function scheduleFarmIslandHydration<T>({
  container,
  strategy,
  signal,
  hydrate,
}: ScheduleFarmIslandHydrationOptions<T>): Promise<T | undefined> {
  const resolvedStrategy = strategy ?? "load";
  if (signal?.aborted) return Promise.resolve(undefined);

  return new Promise<T | undefined>((resolve, reject) => {
    let started = false;
    let cancelled = false;
    // What this scheduler held itself. An interaction the pre-hydration or boot script held is in
    // their queue, which finishIslandHydration reads.
    const held: FarmQueuedInteraction[] = [];
    // One-shot triggers, dropped the moment hydration starts: an
    // IntersectionObserver or an idle callback has no reason to fire twice.
    const triggerCleanups = new Set<() => void>();
    // Interaction capture, from scheduling until hydration finishes, whatever the strategy: the
    // server HTML is on screen and clickable all that time. A pointerdown or a focusin starts
    // hydration, and in a real browser the click the user is actually making arrives a moment
    // later, still before the chunk has loaded. Tearing these down at start() would drop that
    // click on the floor with nothing left to hold or replay it.
    const captureCleanups = new Set<() => void>();
    let removeAbortListener: (() => void) | null = null;

    const cleanupTriggers = () => {
      for (const dispose of triggerCleanups) dispose();
      triggerCleanups.clear();
    };
    const cleanupCaptures = () => {
      for (const dispose of captureCleanups) dispose();
      captureCleanups.clear();
    };
    const cleanup = () => {
      cleanupTriggers();
      cleanupCaptures();
      removeAbortListener?.();
      removeAbortListener = null;
    };

    const start = () => {
      if (started || cancelled) return;
      started = true;
      cleanupTriggers();
      Promise.resolve()
        // Removed in the same task it was scheduled in, as a navigation does: never hydrated.
        .then(() => (cancelled || signal?.aborted ? undefined : hydrate()))
        .then(
          (value) => {
            cleanup();
            if (cancelled || signal?.aborted) return;
            finishIslandHydration(container, held.splice(0));
            resolve(value);
          },
          (error) => {
            cleanup();
            reject(error);
          },
        );
    };

    if (signal) {
      const abort = () => {
        cancelled = true;
        cleanup();
        takeQueuedTargets(container);
        resolve(undefined);
      };
      signal.addEventListener("abort", abort, { once: true });
      removeAbortListener = () => signal.removeEventListener("abort", abort);
    }

    const hold = (event: Event, target: Element, kind: FarmIslandReplayKind) => {
      const interaction = { target, kind };
      // Every click is replayed, so two on a counter count two. A form is submitted once: a
      // repeat is held so it never posts natively ahead of the replay, and not held again.
      if (!submitsForm(interaction) || !held.some((item) => item.target === target)) {
        held.push(interaction);
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      start();
    };

    const queueActivatingClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? heldClickTarget(event.target) : null;
      if (
        !target ||
        !container.contains(target) ||
        event.button !== 0 ||
        event.metaKey ||
        event.altKey ||
        event.ctrlKey ||
        event.shiftKey
      ) {
        return;
      }
      hold(event, target, "click");
    };

    // A form whose only control is a text field has no button to click, so
    // pressing Enter used to leave the island unhydrated forever.
    const queueActivatingSubmit = (event: Event) => {
      const form = event.target;
      if (!(form instanceof Element) || form.nodeName !== "FORM") return;
      if (!container.contains(form) || event.defaultPrevented) return;
      hold(event, form, "submit");
    };

    // Observed, not held. These start hydration early so a controlled input has
    // its handlers attached before the value diverges, while letting the native
    // interaction through: swallowing a keystroke or a toggle would be worse
    // than hydrating late. A link that navigates is left alone, as its click
    // is (heldClickTarget): pressing or focusing it would only load the code of
    // the page it leaves, and race the navigation for the network.
    const observeActivation = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !container.contains(target)) return;
      const link = target.closest("a[href]");
      if (link && !link.getAttribute("href")?.startsWith("#")) return;
      start();
    };

    const activateFromInteraction = (event: Event) => {
      const detail = (
        event as CustomEvent<{ target?: EventTarget | null; kind?: FarmIslandReplayKind | null }>
      ).detail;
      const target = detail?.target;
      if (!(target instanceof Element) || !container.contains(target)) return;

      // A held interaction is in the queue the announcing script wrote; a null kind means it only
      // observed the interaction and let it through. Either way there is nothing to record here.
      start();
    };

    const listen = (type: string, handler: (event: Event) => void, capture: boolean) => {
      document.addEventListener(type, handler, capture);
      captureCleanups.add(() => document.removeEventListener(type, handler, capture));
    };

    // Keyed by the shared activation set, so adding an event there without
    // handling it here fails to compile rather than silently listening to
    // nothing on this side of the handoff.
    const activationHandlers: Record<
      (typeof FARM_ISLAND_ACTIVATION_EVENTS)[number],
      (event: Event) => void
    > = {
      click: queueActivatingClick as (event: Event) => void,
      submit: queueActivatingSubmit,
      pointerdown: observeActivation,
      focusin: observeActivation,
    };

    for (const type of FARM_ISLAND_ACTIVATION_EVENTS) {
      listen(type, activationHandlers[type], true);
    }
    listen("farm:island-interaction", activateFromInteraction, false);

    // Then what starts it: at once, or its idle callback or visibility, as its strategy says, or a
    // held interaction. An interaction island waits for its activation above.
    if (resolvedStrategy === "load" || hasQueuedTarget(container)) {
      start();
      return;
    }

    if (resolvedStrategy === "idle") {
      triggerCleanups.add(runWhenIdle(start));
      return;
    }

    if (resolvedStrategy === "visible") {
      if (typeof IntersectionObserver !== "function") {
        start();
        return;
      }

      const targets = visibilityTargets(container);
      if (targets.length === 0) {
        start();
        return;
      }

      triggerCleanups.add(observeIslandVisibility(container.ownerDocument, targets, start));
      return;
    }
  });
}
