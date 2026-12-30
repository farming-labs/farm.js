import { Transform } from "node:stream";
import {
  Fragment as PreactFragment,
  h,
  options as preactOptions,
  type ComponentChild,
  type ComponentType,
  type VNode,
} from "preact";
import { renderToStringAsync } from "preact-render-to-string";
import { renderToPipeableStream as preactRenderToPipeableStream } from "preact-render-to-string/stream-node";
import { renderToReadableStream as preactRenderToReadableStream } from "preact-render-to-string/stream";
import PreactCompat, {
  Fragment,
  Suspense,
  createElement,
  isValidElement,
  type ErrorBoundary as ClientErrorBoundary,
} from "./runtime";

export const name = "preact";
export const capabilities = {
  streaming: { node: true, web: true },
} as const;
export { Fragment, Suspense, createElement, isValidElement };

/**
 * Preact's server renderer hands a throw to the nearest class boundary but
 * cannot render it again, so the boundary's subtree would come out empty and
 * the error would be lost. On the server the boundary passes its children
 * through and the throw fails the render, as React's does, so Farm answers
 * with the route's error page and status. The client keeps the real boundary,
 * and both take the same props.
 */
export function ErrorBoundary(props: ClientErrorBoundary["props"]) {
  return h(PreactFragment, null, props.children);
}

/** Preact hydration does not require an inline bootstrap before the client entry. */
export function generateHydrationScript(): string {
  return "";
}

/**
 * Buffered render. The synchronous renderer throws when a lazy component or another Suspense
 * read suspends; the async one waits for it, and renders a tree that does not suspend in the
 * same single pass, so buffered documents (not-found and error pages) render either.
 */
export async function renderToString(element: unknown): Promise<string> {
  // A component waits for what is below it, so without one around it the first would not wait.
  return await renderToStringAsync(h(PreactFragment, null, element as VNode));
}

/**
 * preact-render-to-string has no nonce option. Its streaming renderer writes
 * the deferred-content wrapper and then its fixed init script (which defines
 * `<preact-island>`) as two separate chunks; Farm gives that script the
 * response's CSP nonce. Rendered markup never arrives as a chunk of its own
 * right after the wrapper, so nothing else can be stamped.
 */
const PREACT_DEFERRED_WRAPPER = "<div hidden>";
const PREACT_INIT_SCRIPT =
  /^<script>\(function\(\)\{class e extends HTMLElement\{[\s\S]*customElements\.define\("preact-island",e\);\}\(\)\)<\/script>$/;

function createInitScriptNonce(nonce: string) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let afterWrapper = false;
  return (chunk: Uint8Array): Uint8Array => {
    const text = decoder.decode(chunk);
    const isInitScript = afterWrapper && PREACT_INIT_SCRIPT.test(text);
    afterWrapper = text === PREACT_DEFERRED_WRAPPER;
    return isInitScript
      ? encoder.encode(`<script nonce="${nonce}">${text.slice("<script>".length)}`)
      : chunk;
  };
}

/** A vnode as Preact renders it: `__` is its parent. */
interface RenderedVNode {
  type: unknown;
  props: Record<string, unknown>;
  __?: RenderedVNode | null;
}

/** Preact's hooks before it renders a vnode, and for an error below a component. */
interface PreactRenderHooks {
  __b?(vnode: RenderedVNode): void;
  __e?(error: unknown, vnode: RenderedVNode, ...rest: unknown[]): void;
}

type ReportError = (error: unknown) => void;

interface StreamState {
  /** Hears about the errors of the stream's late content. */
  report?: ReportError;
  /** Whether content outside every `<Suspense>` waits. */
  waits: boolean;
}

/** The streams that render, by the vnode they render. */
const streams = new WeakMap<object, StreamState>();

function LateContent({ content }: { content: ComponentChild; report: ReportError }) {
  return content;
}

function findStream(vnode: RenderedVNode | null | undefined): StreamState | undefined {
  for (let owner = vnode; owner; owner = owner.__) {
    const stream = streams.get(owner);
    if (stream) return stream;
  }
}

/**
 * Preact drops an error that content throws after its `<Suspense>` waited, so the page would stay
 * on the fallback, and a redirect() or notFound() would never reach Farm. Preact's error hook runs
 * for the components above the one that threw, so late content gets one around it. The hook also
 * gets the promise of content that waits outside every `<Suspense>`.
 */
function installLateErrorHooks(): void {
  const hooks = preactOptions as unknown as PreactRenderHooks;
  const { __b: beforeRender, __e: catchError } = hooks;
  hooks.__b = (vnode) => {
    beforeRender?.(vnode);
    if (typeof vnode.type !== "function" || vnode.type === LateContent) return;
    let owner = vnode.__;
    while (owner && typeof owner.type !== "function") owner = owner.__;
    // In the first pass, `<Suspense>` renders a fragment around its children.
    if (!owner || owner.type !== Suspense) return;
    const report = findStream(owner)?.report;
    if (!report) return;
    vnode.props = { content: h(vnode.type as ComponentType, vnode.props), report };
    vnode.type = LateContent;
  };
  hooks.__e = (error, vnode, ...rest) => {
    if (typeof (error as PromiseLike<void>)?.then === "function") {
      const stream = findStream(vnode);
      if (stream) stream.waits = true;
    } else if (vnode.type === LateContent) {
      (vnode.props.report as ReportError)(error);
    }
    catchError?.(error, vnode, ...rest);
  };
}

installLateErrorHooks();

function createStreamRoot(report: ReportError | undefined, ...children: ComponentChild[]) {
  const root = h(PreactFragment, null, ...children);
  const state: StreamState = { report, waits: false };
  streams.set(root, state);
  return { root, state };
}

/**
 * Preact's streaming renderer fails when content outside every `<Suspense>` waits. The page has
 * nothing to show before that content, so it renders whole instead. The renderer has tried the
 * shell by the time it returns its stream, so `state.waits` tells right away.
 */
function createWholeStream(element: unknown): ReadableStream<Uint8Array> & {
  allReady: Promise<void>;
} {
  const html = renderToString(element);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode(await html));
      controller.close();
    },
  });
  return Object.assign(stream, { allReady: html.then(() => {}) });
}

export function renderToReadableStream(
  element: unknown,
  options?: { nonce?: string; onError?(error: unknown): void },
): ReadableStream<Uint8Array> {
  const { root, state } = createStreamRoot(options?.onError, element as VNode);
  let stream = preactRenderToReadableStream(root);
  // A failed render rejects allReady as well as erroring the stream, and the
  // stream already carries the error to whoever reads it.
  stream.allReady.catch(() => {});
  if (state.waits) {
    stream = createWholeStream(element);
    stream.allReady.catch(() => {});
  }
  if (!options?.nonce) return stream;
  const stamp = createInitScriptNonce(options.nonce);
  const secured = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(stamp(chunk));
      },
    }),
  );
  return Object.assign(secured, { allReady: stream.allReady });
}

export function renderToPipeableStream(
  element: unknown,
  callbacks: {
    onShellReady(): void;
    onShellError(error: unknown): void;
    onError(error: unknown): void;
    nonce?: string;
  },
) {
  // Preact renders the shell synchronously, but reports a throw from it only
  // after onShellReady. A marker rendered after the element proves the shell
  // finished; without it, the error that follows is a shell error.
  let shellRendered = false;
  const ShellRendered = () => {
    shellRendered = true;
    return null;
  };
  let shellReady = false;
  const { root, state } = createStreamRoot(
    callbacks.onError,
    element as VNode,
    h(ShellRendered, null),
  );
  const stream = preactRenderToPipeableStream(root, {
    onShellReady() {
      if (state.waits || !shellRendered) return;
      shellReady = true;
      callbacks.onShellReady();
    },
    onError(error) {
      if (state.waits) return;
      if (!shellReady) callbacks.onShellError(error);
      callbacks.onError(error);
    },
  });
  if (state.waits) return renderToWholePipe(element, callbacks);
  const nonce = callbacks.nonce;
  if (!nonce) return stream;
  return {
    abort: stream.abort,
    pipe(destination: NodeJS.WritableStream) {
      const stamp = createInitScriptNonce(nonce);
      const secured = new Transform({
        transform(chunk: Uint8Array, _encoding, callback) {
          callback(null, stamp(chunk));
        },
      });
      stream.pipe(secured);
      secured.pipe(destination);
    },
  };
}

/** What `renderToPipeableStream` returns for a page that renders whole (`createWholeStream`). */
function renderToWholePipe(
  element: unknown,
  callbacks: Parameters<typeof renderToPipeableStream>[1],
) {
  const html = renderToString(element);
  let aborted = false;
  html.then(
    () => {
      if (!aborted) callbacks.onShellReady();
    },
    (error) => {
      if (aborted) return;
      callbacks.onShellError(error);
      callbacks.onError(error);
    },
  );
  return {
    abort(reason: unknown = new Error("The server aborted the render without a reason.")) {
      aborted = true;
      callbacks.onError(reason);
    },
    pipe(destination: NodeJS.WritableStream) {
      void html.then((text) => destination.end(text));
    },
  };
}

export default { ...PreactCompat, ErrorBoundary };
