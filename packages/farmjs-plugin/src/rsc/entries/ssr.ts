import type { EntryContext } from "../types.js";
import { generateThemeDocumentStream } from "./theme.js";

/**
 * Generates the SSR environment entry file.
 *
 * This entry file:
 * - Receives the RSC stream from the RSC environment
 * - Tees (duplicates) the stream - one copy for SSR, one for client hydration
 * - Deserializes the RSC stream back to React elements
 * - Renders those elements to HTML using React DOM's SSR
 * - Injects the RSC payload into the HTML so the client can hydrate
 */
export function generateSsrEntry(ctx: EntryContext): string {
  const debugLog = `// Debug disabled`;
  // Only a global stylesheet the build found: a guessed path 404s in apps that import their CSS.
  const globalsCssPath = ctx.globalCssPath ?? "";
  // `<` is escaped because the ID is an app's own string and this goes into an inline script.
  const deploymentId = JSON.stringify(ctx.deploymentId)?.replace(/</g, "\\u003c");
  const deploymentIdTag = `<script>window.__FARM_DEPLOYMENT_ID__=${deploymentId}</script>`;

  const theme = ctx.theme?.enabled === true;
  const loggedServerError = ctx.development ? " || isLoggedServerError(error)" : "";

  return `
import React from 'react';
import { createFromReadableStream } from '@vitejs/plugin-rsc/ssr';
import { injectRSCPayload } from 'rsc-html-stream/server';
import { ${ctx.workers ? "renderToReadableStream" : "renderToPipeableStream"} } from 'react-dom/server';

function debug(...args) {
  ${debugLog}
}

// notFound() and redirect() reach SSR as errors carrying their digest, as the browser entry reads
// them. The request handler answers them with a 404 or a redirect: they are not render errors.
function isFarmNavigationError(error) {
  const digest = error && typeof error.digest === 'string' ? error.digest : '';
  return digest === 'FARM_NOT_FOUND' || digest.startsWith('FARM_REDIRECT;');
}
${
  ctx.development
    ? `
// In development, React names the environment a server component's error comes from. The RSC render
// logged that error already; this copy's stack has the wrong lines.
function isLoggedServerError(error) {
  return Boolean(error) && typeof error.environmentName === 'string';
}
`
    : ""
}
const DEV_GLOBAL_CSS_HREF = ${JSON.stringify(globalsCssPath)};
const CLIENT_CSS_HREF = "__FARM_CLIENT_CSS_HREF__";
const PLACEHOLDER_CSS_HREF = "__FARM_CLIENT_CSS_HREF__";
const resolvedCssHref =
  typeof CLIENT_CSS_HREF === "string" &&
  CLIENT_CSS_HREF.indexOf(PLACEHOLDER_CSS_HREF) < 0
    ? CLIENT_CSS_HREF
    : DEV_GLOBAL_CSS_HREF;

function escapeHtmlAttribute(value) {
  return String(value).replace(/[&"]/g, (char) => (char === '&' ? '&amp;' : '&quot;'));
}

const cssLinkTag = resolvedCssHref
  ? '<link rel="stylesheet" href="' + escapeHtmlAttribute(resolvedCssHref) + '" as="style" data-precedence="default">'
  : '';

// The client reads its deployment ID from the page, as Farm.js's other clients do. Written into the
// client bundle, it would rename the entry, and every file that imports it, on each deploy.
const deploymentIdTag = ${JSON.stringify(deploymentIdTag)};

// Work on bytes: chunk boundaries need not align with UTF-8 code points.
function injectBeforeStream(markerText, tagOrResolve) {
  const encoder = new TextEncoder();
  const marker = encoder.encode(markerText);
  // A function is read when the marker passes, after the shell rendered.
  let tag = typeof tagOrResolve === 'function' ? undefined : tagOrResolve;
  let insertion = tag === undefined ? undefined : encoder.encode(tag);
  const resolveTag = () => {
    if (tag === undefined) {
      tag = tagOrResolve();
      insertion = encoder.encode(tag);
    }
    return tag;
  };
  let buffer = new Uint8Array(0);
  let injected = false;
  // The closing marker sits at the end of the document, so every chunk of the page is searched:
  // Node's native Buffer.indexOf, with a byte loop only where there is no Buffer (Workers).
  const findMarker =
    typeof Buffer === 'function' && typeof Buffer.from === 'function'
      ? (haystack) => Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength).indexOf(marker)
      : (haystack) => {
          outer: for (let i = 0; i <= haystack.length - marker.length; i++) {
            for (let j = 0; j < marker.length; j++) {
              if (haystack[i + j] !== marker[j]) continue outer;
            }
            return i;
          }
          return -1;
        };

  const concatBytes = (...parts) => {
    const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      joined.set(part, offset);
      offset += part.length;
    }
    return joined;
  };
  // How many bytes at the end begin the marker without completing it.
  const markerPrefixLength = (bytes) => {
    for (let length = Math.min(marker.length - 1, bytes.length); length > 0; length--) {
      const start = bytes.length - length;
      let i = 0;
      while (i < length && bytes[start + i] === marker[i]) i++;
      if (i === length) return length;
    }
    return 0;
  };

  return new TransformStream({
    transform(chunk, controller) {
      const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
      if (injected || (typeof tagOrResolve !== 'function' && !tag)) {
        controller.enqueue(bytes);
        return;
      }

      const pending = buffer.length ? concatBytes(buffer, bytes) : bytes;
      const index = findMarker(pending);
      if (index >= 0) {
        // One chunk: each one the response enqueues is a write of its own on the socket.
        controller.enqueue(
          resolveTag()
            ? concatBytes(pending.subarray(0, index), insertion, pending.subarray(index))
            : pending,
        );
        buffer = new Uint8Array(0);
        injected = true;
        return;
      }

      // Hold back only bytes that may begin the marker, and send the rest as it came.
      const held = markerPrefixLength(pending);
      if (held < pending.length) {
        controller.enqueue(held ? pending.subarray(0, pending.length - held) : pending);
      }
      buffer = pending.slice(pending.length - held);
    },
    flush(controller) {
      if (buffer.length) controller.enqueue(buffer);
    },
  });
}

function injectIntoHeadStream(tag) {
  return injectBeforeStream('</head>', tag);
}
${
  ctx.development
    ? ""
    : `
// React links a client component's stylesheets when a render reads its module. On first use the
// module is still loading when its row arrives, so React read it between renders and dropped the
// links: the first page a server rendered with it, or a build prerendered, came without its styles.
// Each row waits for its modules instead.
const readyClientModules = new Set();
function loadClientModules(ids) {
  return Promise.all(
    ids.map(async (id) => {
      const module = globalThis.__vite_rsc_client_require__(id);
      try {
        module.value = await module;
        // What React marks a module it has loaded with.
        module.status = 'fulfilled';
        readyClientModules.add(id);
      } catch {
        // React reports it when it reads the row.
      }
    }),
  );
}
function withClientModules(stream, clientModules) {
  const reader = stream.getReader();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      // The render names a module before it sends the row that uses it.
      const loading = clientModules.splice(0).filter((id) => !readyClientModules.has(id));
      if (loading.length > 0) await loadClientModules(loading);
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
`
}
${theme ? `${generateThemeDocumentStream()}\n` : ""}/** Collect Node stream (from renderToPipeableStream) into a single string. Supports Suspense. */
function pipeableStreamToString(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    stream.on('error', reject);
  });
}

/**
 * Renders an RSC stream to HTML
 * Called by the RSC environment's handler
 * @param { { payload, rscStream } | ReadableStream } firstArg - Either { payload, rscStream } for initial load (stream tree so loading.tsx shows first) or legacy rscStream only
 */
export async function renderHTML(firstArg, options = {}) {
  debug('Starting SSR render');
  
  const hasPayload = firstArg && typeof firstArg === 'object' && firstArg.payload != null && firstArg.rscStream != null;
  const rscStream = hasPayload ? firstArg.rscStream : firstArg;
  const [s1, s2] = rscStream.tee();
  
  // Always deserialize the RSC stream before SSR. Rendering the raw payload directly
  // calls client references on the server (for example, a "use client" Counter).
  const payload = await createFromReadableStream(${
    ctx.development
      ? "s1"
      : "hasPayload && firstArg.clientModules ? withClientModules(s1, firstArg.clientModules) : s1"
  });
  const rootElement = payload.root;
  // The route's resolved metadata as head tags (core's renderMetadataHead), then the stylesheet and
  // the deployment ID, which is set there before any script that loads the client.
  const headTags =
    ${theme ? "(options.theme?.head ?? '') +\n    " : ""}(typeof payload.metadataHead === 'string' ? payload.metadataHead : '') + cssLinkTag + deploymentIdTag;
  
  function Root() {
    return rootElement;
  }
  
  // Get the bootstrap script that loads the client bundle (for hydration).
  // In dev: Farm sets globalThis.__FARM_VITE_RSC_LOAD_BOOTSTRAP__ or import.meta.viteRsc.
  // In production: __FARM_BOOTSTRAP_SCRIPT__ is replaced at build time by nitro-build from the manifest.
  const PROD_BOOTSTRAP = "__FARM_BOOTSTRAP_SCRIPT__";
  let bootstrap = '';
  try {
    if (typeof globalThis.__FARM_VITE_RSC_LOAD_BOOTSTRAP__ === 'function') {
      bootstrap = await globalThis.__FARM_VITE_RSC_LOAD_BOOTSTRAP__();
    } else if (typeof import.meta.viteRsc?.loadBootstrapScriptContent === 'function') {
      bootstrap = await import.meta.viteRsc.loadBootstrapScriptContent('index');
    }
  } catch (e) {
    debug('Could not load bootstrap script:', e);
  }
  if (!bootstrap && PROD_BOOTSTRAP !== "__FARM_BOOTSTRAP_SCRIPT__") bootstrap = PROD_BOOTSTRAP;
  
${
  ctx.workers
    ? `  // Workers have no Node streams, so render to a web stream. Suspense still streams: fallback
  // (loading.tsx) first, then resolved content. The promise rejects when the shell can't render,
  // so the request handler can render error.tsx through RSC and SSR.
  const htmlStream = await renderToReadableStream(React.createElement(Root), {
    ...(bootstrap && { bootstrapScriptContent: bootstrap }),
    formState: options.formState,
    onError(error) {
      if (isFarmNavigationError(error)${loggedServerError}) return;
      console.error('[RSC] SSR render error:', error);
    },
  });
`
    : `  // Use renderToPipeableStream so Suspense streams: fallback (loading.tsx) first, then resolved content.
  const { PassThrough, Readable } = await import('stream');
  // A client that leaves right after the response asked for more destroys this stream with data in
  // it. Node 22 still emits that data, and Readable.toWeb throws where nothing can catch it, which
  // ends the process. A paused stream emits nothing more.
  const passThrough = new PassThrough({
    destroy(error, callback) {
      this.pause();
      callback(error);
    },
  });
  // Do not commit an empty response when the shell cannot render. Reject back
  // to the request handler so it can render error.tsx through RSC and SSR.
  await new Promise((resolve, reject) => {
    const { pipe } = renderToPipeableStream(React.createElement(Root), {
      ...(bootstrap && { bootstrapScriptContent: bootstrap }),
      formState: options.formState,
      onShellReady() { pipe(passThrough); resolve(); },
      onShellError: reject,
      onError(error) {
        // React aborts the render when the client disconnects and the response
        // destroys this stream. That abort is not a render error.
        if (passThrough.destroyed || isFarmNavigationError(error)${loggedServerError}) return;
        console.error('[RSC] SSR render error:', error);
      },
    });
  });
`
}
  const CLIENT_ENTRY_HREF = "__FARM_CLIENT_ENTRY_HREF__";
  const PLACEHOLDER_STR = "__FARM_CLIENT_ENTRY_HREF__";
  const injectClientScriptInStream = typeof CLIENT_ENTRY_HREF === "string" && CLIENT_ENTRY_HREF.length > 0 && CLIENT_ENTRY_HREF.indexOf(PLACEHOLDER_STR) < 0;
  const clientScriptTag = injectClientScriptInStream ? '<script type="module" src="' + CLIENT_ENTRY_HREF + '"></script>' : '';

  if (hasPayload) {
    // Stream HTML to the client while preserving the RSC payload for hydration.
    debug('Streaming HTML (loading fallback then content)');
    const streamingClientScriptInjector = injectBeforeStream('</body></html>', clientScriptTag);
${
  ctx.workers
    ? "    const webStream = htmlStream;"
    : `    const webStream = typeof Readable.toWeb === 'function'
      ? Readable.toWeb(passThrough)
      : new ReadableStream({
          start(controller) {
            passThrough.on('data', (c) => controller.enqueue(c instanceof Buffer ? c : new TextEncoder().encode(String(c))));
            passThrough.on('end', () => controller.close());
            passThrough.on('error', (e) => controller.error(e));
          }
        });`
}
    // In development, the stylesheets the shell's client components import (CSS modules come from
    // JavaScript in the browser, so without links their HTML is unstyled until scripts run).
    const devStyles = globalThis.__FARM_RSC_DEV_CLIENT_STYLES__;
    let out = webStream.pipeThrough(
      injectIntoHeadStream(typeof devStyles === 'function' ? () => headTags + devStyles() : headTags),
    );
${theme ? "    if (options.theme) out = out.pipeThrough(setHtmlAttributesStream(options.theme.attributes));\n" : ""}    out = out.pipeThrough(injectRSCPayload(s2));
    out = out.pipeThrough(streamingClientScriptInjector);
    return out;
  }

  // Legacy path: buffer full HTML then send (no loading streaming)
  debug('Rendering to HTML stream (then buffering)');
  const fullHtmlRaw = ${ctx.workers ? "await new Response(htmlStream).text()" : "await pipeableStreamToString(passThrough)"};
  let fullHtml = fullHtmlRaw;
  const bufferedDevStyles = globalThis.__FARM_RSC_DEV_CLIENT_STYLES__;
  const bufferedHeadTags = headTags + (typeof bufferedDevStyles === 'function' ? bufferedDevStyles() : '');
  if (bufferedHeadTags && fullHtml.includes("</head>")) {
    fullHtml = fullHtml.replace("</head>", () => bufferedHeadTags + "</head>");
  }
  ${
    ctx.actionsEnabled
      ? `// Ensure __viteRscCallServer is set before any module runs (fixes "is not a function" when form submits)
  if (fullHtml.includes("<body")) {
    fullHtml = fullHtml.replace(/<body[^>]*>/, function(m) {
      return m + "<script>(function(){if(typeof globalThis.__viteRscCallServer!=='function'){globalThis.__viteRscCallServer=function(){return Promise.reject(new Error('Farm.js: server actions not ready'));}}})();</script>";
    });
  }
  `
      : ""
  }
  debug('Injecting RSC payload into HTML');
  const streamFromHtml = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(fullHtml));
      controller.close();
    }
  });
  const injectClientScriptStream = injectBeforeStream('</body></html>', clientScriptTag);

  let out = streamFromHtml.pipeThrough(injectRSCPayload(s2));
  out = out.pipeThrough(injectClientScriptStream);
  return out;
}

// Enable HMR
if (import.meta.hot) {
  import.meta.hot.accept();
}
`;
}
