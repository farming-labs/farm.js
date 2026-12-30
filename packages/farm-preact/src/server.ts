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
export function renderToString(element: unknown): string | Promise<string> {
  return renderToStringAsync(element as VNode);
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

/** Who hears about the errors of a stream's late content, by the vnode the stream renders. */
const lateErrorReporters = new WeakMap<object, ReportError>();

function LateContent({ content }: { content: ComponentChild; report: ReportError }) {
  return content;
}

/**
 * Preact drops an error that content throws after its `<Suspense>` waited, so the page would stay
 * on the fallback, and a redirect() or notFound() would never reach Farm. Preact's error hook runs
 * for the components above the one that threw, so late content gets one around it.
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
    let report: ReportError | undefined;
    while (owner && !(report = lateErrorReporters.get(owner))) owner = owner.__;
    if (!report) return;
    vnode.props = { content: h(vnode.type as ComponentType, vnode.props), report };
    vnode.type = LateContent;
  };
  hooks.__e = (error, vnode, ...rest) => {
    if (vnode.type === LateContent && typeof (error as PromiseLike<void>)?.then !== "function") {
      (vnode.props.report as ReportError)(error);
    }
    catchError?.(error, vnode, ...rest);
  };
}

installLateErrorHooks();

function createStreamRoot(onError: ReportError | undefined, ...children: ComponentChild[]): VNode {
  const root = h(PreactFragment, null, ...children);
  if (onError) lateErrorReporters.set(root, onError);
  return root;
}

export function renderToReadableStream(
  element: unknown,
  options?: { nonce?: string; onError?(error: unknown): void },
): ReadableStream<Uint8Array> {
  const stream = preactRenderToReadableStream(createStreamRoot(options?.onError, element as VNode));
  // A failed render rejects allReady as well as erroring the stream, and the
  // stream already carries the error to whoever reads it.
  stream.allReady.catch(() => {});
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
  const stream = preactRenderToPipeableStream(
    createStreamRoot(callbacks.onError, element as VNode, h(ShellRendered, null)),
    {
      onShellReady() {
        if (!shellRendered) return;
        shellReady = true;
        callbacks.onShellReady();
      },
      onError(error) {
        if (!shellReady) callbacks.onShellError(error);
        callbacks.onError(error);
      },
    },
  );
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

export default { ...PreactCompat, ErrorBoundary };
