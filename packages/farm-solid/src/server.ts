import { sharedConfig } from "solid-js";
import {
  generateHydrationScript,
  renderToStream as renderSolidToStream,
  renderToStringAsync,
} from "solid-js/web";
import SolidCompat, {
  Fragment,
  Suspense,
  createElement,
  isValidElement,
  materializeSolidDocument,
  materializeSolidElement,
  type ErrorBoundary as ClientErrorBoundary,
} from "./runtime";

export const name = "solid";
export const capabilities = {
  streaming: { node: true, web: true },
} as const;
export { Fragment, Suspense, createElement, isValidElement };
export { generateHydrationScript };

/**
 * Solid's server renderer renders a boundary's fallback for a throw inside it, so the response
 * would be a 200 error page, and a redirect() or notFound() would never reach Farm. On the
 * server the boundary passes its children through and the throw fails the render, as React's
 * and Preact's do, so Farm answers with the route's error page and status, as in production. The
 * client keeps the real boundary, and both take the same props.
 */
export function ErrorBoundary(props: Parameters<typeof ClientErrorBoundary>[0]) {
  return materializeSolidElement(props.children);
}

interface FarmSolidRenderOptions {
  /** The response's CSP nonce, which Solid puts on its hydration scripts. */
  nonce?: string;
  onError?(error: unknown): void;
}

interface SolidStreamContext {
  registerFragment(key: string): (value?: string, error?: unknown) => boolean;
}

const isFarmNavigation = (error: unknown) =>
  /^FARM_(?:NOT_FOUND|REDIRECT)\b/.test(String((error as { digest?: unknown } | null)?.digest));

/**
 * Solid tells only the browser about an error in late content. Farm logs it, and recovers from a
 * redirect() or notFound() in the document, so the browser gets no error for those.
 */
function reportLateErrors(onError: ((error: unknown) => void) | undefined): void {
  const context = sharedConfig.context as unknown as SolidStreamContext | undefined;
  if (!onError || !context?.registerFragment) return;
  const { registerFragment } = context;
  context.registerFragment = function (key) {
    const complete = registerFragment.call(this, key);
    let reported = false;
    return (value, error) => {
      if (error === undefined) return complete(value);
      if (!reported) onError(error);
      reported = true;
      if (!isFarmNavigation(error)) return complete(value, error);
      complete(value);
      // Before the shell is sent, Solid throws an error that is not taken care of again. It then
      // lands in the resource the content waited for, which sends it to the browser.
      return true;
    };
  };
}

/**
 * Farm adds its own content after the `<html>` and `<body>` tags of a layout, and takes the first
 * `>` for their end. Solid writes one in an attribute as it is, such as in the class name
 * `[&>main]:p-4`, so it becomes an entity here, as the other renderers write it.
 */
function escapeDocumentTags(html: string): string {
  let escaped = html;
  for (const tag of [
    /<html\b(?:[^"'>]|"[^"]*"|'[^']*')*>/i,
    /<body\b(?:[^"'>]|"[^"]*"|'[^']*')*>/i,
  ]) {
    escaped = escaped.replace(tag, (open) => open.slice(0, -1).replace(/>/g, "&gt;") + ">");
  }
  return escaped;
}

export async function renderToString(
  element: unknown,
  options?: FarmSolidRenderOptions,
): Promise<string> {
  return escapeDocumentTags(
    await renderToStringAsync(
      () => materializeSolidDocument(element),
      options?.nonce ? { nonce: options.nonce } : undefined,
    ),
  );
}

function createSolidStream(
  element: unknown,
  onError: (error: unknown) => void,
  onLateError: ((error: unknown) => void) | undefined,
  nonce: string | undefined,
) {
  const options = { onError, ...(nonce ? { nonce } : {}) } as Parameters<
    typeof renderSolidToStream
  >[1] & {
    onError(error: unknown): void;
  };
  const stream = renderSolidToStream(() => {
    reportLateErrors(onLateError);
    return materializeSolidDocument(element);
  }, options);
  return {
    pipe(destination: { write(chunk: string): void; end(): void }) {
      // The first chunk is the whole shell. The late content after it has no document tags.
      let shell = true;
      const writable = {
        write(chunk: string) {
          destination.write(shell ? escapeDocumentTags(chunk) : chunk);
          shell = false;
        },
        end() {
          destination.end();
        },
      };
      stream.pipe(writable);
    },
  };
}

export function renderToReadableStream(
  element: unknown,
  renderOptions?: FarmSolidRenderOptions,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const stream = createSolidStream(
        element,
        (error) => {
          if (closed) return;
          closed = true;
          controller.error(error);
        },
        renderOptions?.onError,
        renderOptions?.nonce,
      );

      const writable = {
        write(chunk: string) {
          if (!closed) controller.enqueue(encoder.encode(chunk));
        },
        end() {
          if (closed) return;
          closed = true;
          controller.close();
        },
      };
      stream.pipe(writable);
    },
  });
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
  let shellReady = false;
  let failed = false;
  const stream = createSolidStream(
    element,
    (error) => {
      failed = true;
      if (!shellReady) callbacks.onShellError(error);
      callbacks.onError(error);
    },
    callbacks.onError,
    callbacks.nonce,
  );

  queueMicrotask(() => {
    if (failed) return;
    shellReady = true;
    callbacks.onShellReady();
  });

  return {
    pipe(destination: NodeJS.WritableStream) {
      stream.pipe(destination as { write(chunk: string): void; end(): void });
    },
  };
}

export default SolidCompat;
