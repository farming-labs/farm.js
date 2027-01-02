import type { EntryContext } from "../types.js";
import { generateMobileShellNavigation } from "../mobile-client.js";

// The browser entry always loads, so what it imports must be optimized before the first page.
export const CLIENT_ENTRY_CORE_IMPORTS = [
  "@farm.js/core/client",
  "@farm.js/core/deployment",
  "@farm.js/core/internal/client-runtime",
  "@farm.js/core/server-query/client",
  // `Link` is built on islx. A linked `@farm.js/core` is served as source when a server component
  // renders `Link`, so Vite found this import on the first page and reloaded it.
  "@farm.js/core > @farm.js/islx/react",
] as const;

/** What the browser entry of an app with i18n imports as well. */
export const CLIENT_ENTRY_I18N_IMPORTS = [
  "@farm.js/core/i18n",
  "@farm.js/core/i18n/client",
] as const;

export const serverFnTransportErrorClientRuntime = `function createFarmServerFnTransportError(value) {
  const message = value && typeof value === 'object' && typeof value.message === 'string'
    ? value.message
    : 'Server function failed';
  const error = new Error(message);

  if (
    value &&
    typeof value === 'object' &&
    value.name === 'ServerFnFailure' &&
    typeof value.code === 'string' &&
    Number.isInteger(value.status) &&
    value.status >= 400 &&
    value.status <= 599 &&
    Object.prototype.hasOwnProperty.call(value, 'data')
  ) {
    error.name = 'ServerFnFailure';
    error.code = value.code;
    error.status = value.status;
    error.data = value.data;
    Object.defineProperty(error, Symbol.for('farm.server-fn.failure'), {
      value: true,
      enumerable: false,
    });
    return error;
  }

  error.name = 'ServerActionError';
  return error;
}`;

/**
 * Generates the browser entry file.
 *
 * This entry file:
 * - Reads the embedded RSC payload from the HTML (via rsc-html-stream)
 * - Deserializes it to React elements
 * - Sets up client-side navigation (intercepts links, handles popstate)
 * - Registers server action callback if enabled
 * - Hydrates the page
 * - Listens for HMR updates from server components
 */
export function generateClientEntry(ctx: EntryContext): string {
  const debugLog = `// Debug disabled`;
  // Development only: a build has it in the stylesheet the RSC entry links.
  const globalStylesheetImport =
    ctx.development && ctx.globalCssPath
      ? `const farmGlobalStylesheets = import.meta.glob(${JSON.stringify(ctx.globalCssPath)}, {
  eager: true,
  import: 'default',
  query: '?url',
});
export const farmGlobalStylesheet = Object.values(farmGlobalStylesheets)[0];
// An edit keeps the stylesheet's URL and Vite refreshes the <link> itself, so this module need
// not re-run. Without the accept the edit propagates here, the entry, and reloads the page.
if (import.meta.hot) {
  import.meta.hot.accept(${JSON.stringify(`${ctx.globalCssPath}?url`)}, () => {});
}
`
      : "";
  let imports = `${globalStylesheetImport}
import React from 'react';
import { hydrateRoot } from 'react-dom/client';
import { createFromReadableStream } from '@vitejs/plugin-rsc/browser';
import { rscStream } from 'rsc-html-stream/client';
import {
  createFarmDeploymentMismatchError,
  createFarmDeploymentRequestHeaders,
  isFarmDeploymentMismatchResponse,
} from '@farm.js/core/deployment';
import {
  createFarmLateContentWatcher,
  createFarmMetadataHeadReconciler,
  createFarmRouteAnnouncer,
  createFarmScrollMemory,
  hasFarmNavigationDelegates,
  installFarmRscRouter,
  keepFarmPageScroll,
  scrollToFarmHash,
  scrollToFarmPageStart,
  isFarmBlockedNavigationURL,
  isFarmLateContentError,
  loadFarmTraversedPage,
  notifyRouterHistoryChange,
  rememberFarmRenderedUrl,
  runFarmNavigationDelegates,
} from '@farm.js/core/internal/client-runtime';
`;
  // <Link href="/about"> renders /console/about under basePath "/console", as the RSC server
  // rendered it, so the page hydrates with the same href.
  if (!["", "/"].includes(ctx.basePath.trim())) {
    imports += `import { setFarmBasePath } from '@farm.js/core/internal/client-runtime';
setFarmBasePath(${JSON.stringify(ctx.basePath)});
`;
  }
  // trailingSlash: <Link href="/about"> renders /about/, as the RSC server rendered it.
  if (ctx.trailingSlash) {
    imports += `import { setFarmTrailingSlashPreference } from '@farm.js/core/internal/client-runtime';
setFarmTrailingSlashPreference(true);
`;
  }

  const i18n = ctx.i18n?.enabled === true;
  if (i18n) {
    imports += `import { localizeFarmHref, resolveFarmLocalePath } from '@farm.js/core/i18n';
import { _setFarmI18nClientSnapshot } from '@farm.js/core/i18n/client';
import { rememberFarmLinkLocale } from '@farm.js/core/internal/client-runtime';

// A link to another locale loads as a document, as Farm's <Link> does in other apps, so the page
// and the catalog its client components read change together.
function farmIsLocaleChange(url) {
  const snapshot = window.__FARM_I18N__;
  if (!snapshot || snapshot.routing === 'none') return false;
  const target = resolveFarmLocalePath(url.pathname, snapshot);
  return (target.locale || snapshot.defaultLocale) !== snapshot.locale;
}

// A redirect() thrown while a navigation renders goes to its target in the locale the
// target names, else in the page's, as the server localizes the redirects it answers.
function farmLocalizeRedirect(url) {
  const snapshot = window.__FARM_I18N__;
  if (!snapshot || !url.startsWith('/') || url.startsWith('//')) return url;
  const named = resolveFarmLocalePath(new URL(url, 'http://farm.local').pathname, snapshot).locale;
  return localizeFarmHref(url, named ?? snapshot.locale, snapshot);
}
`;
  }

  // farm dev --mobile: every page runs in the shell's WebView, so this entry is the mobile client.
  if (ctx.mobileClient === "inline") {
    imports += generateMobileShellNavigation();
  }

  // The app's client plugins and src/client.ts. Without any, the entry has no plugin runtime.
  const clientPlugins = ctx.clientPlugins?.empty === false ? ctx.clientPlugins : undefined;
  // Their manager also shows farm dev's error overlay, so an app without any has one there for that.
  const errorOverlay = ctx.development && !clientPlugins;
  if (clientPlugins || errorOverlay) {
    imports += `import { createClientPluginManager } from '@farm.js/core/internal/client-runtime';
${clientPlugins?.imports ?? ""}
`;
  }

  if (ctx.actionsEnabled) {
    imports += `import { setServerCallback, encodeReply, createTemporaryReferenceSet } from '@vitejs/plugin-rsc/browser';
import { applyFarmCacheInvalidations } from '@farm.js/core/internal/client-runtime';
import {
  beginFarmServerQueryAction,
  completeFarmServerQueryAction,
  shouldApplyFarmServerQueryActionResult,
} from '@farm.js/core/server-query/client';
`;
  }

  // Module-level ref so the server-action callback can update UI (assigned in BrowserRoot useEffect).
  // Set __viteRscCallServer immediately so it's never undefined when other chunks call it (then replace with real impl).
  let actionSetup = "";
  if (ctx.actionsEnabled) {
    actionSetup = `
${serverFnTransportErrorClientRuntime}

// Refs for payload setter and router navigation. refetch() is defined inside
// main(), so the action callback reaches it through these refs rather than by
// closing over it.
const setPayloadRef = { current: null };
const farmNavigateRef = { current: null };
const farmRefetchRef = { current: null };

// Ensure __viteRscCallServer is a function before any other chunk may call it (avoids "is not a function")
if (typeof globalThis.__viteRscCallServer !== 'function') {
  globalThis.__viteRscCallServer = () => Promise.reject(new Error('Farm.js: server actions not ready'));
}
// Register real callback (replaces placeholder above)
setServerCallback(async (id, args) => {
  debug('Invoking server action:', id);
  const serverQueryInvocation = beginFarmServerQueryAction(id, args);
  const refs = createTemporaryReferenceSet();
  const body = await encodeReply(args, { temporaryReferences: refs });
  const headers = createFarmDeploymentRequestHeaders(farmDeploymentId, {
    'x-farm-action-id': id,
    'Accept': 'text/x-component',
  });
  // Made by useServerQuery, fetchServerQuery or prefetchServerQuery: the answer has no page.
  const onlyReads = serverQueryInvocation.owner !== undefined;
  if (onlyReads) headers.set('x-farm-server-query', '1');
  if (typeof body === 'string') headers.set('Content-Type', 'text/plain; charset=utf-8');
  else if (!(body instanceof FormData)) headers.set('Content-Type', 'application/octet-stream');
  const sentFrom = location.pathname + location.search;
  const res = await fetch(location.href, {
    method: 'POST',
    headers,
    body,
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
  });
  if (isFarmDeploymentMismatchResponse(res, farmDeploymentId)) {
    throw reportDeploymentMismatch(res);
  }
  if (!res.ok) {
    const text = await res.text();
    console.error('[Farm.js] Server action request failed:', res.status, text);
    throw new Error('Server action failed: ' + res.status);
  }
  let p;
  try {
    p = await createFromReadableStream(res.body, { temporaryReferences: refs });
  } catch (e) {
    console.error('[Farm.js] Failed to deserialize action response:', e);
    throw e;
  }
  const hasPage = p && (typeof p.root !== 'undefined' || typeof p.rootContent !== 'undefined');
  if (!hasPage && !p?.returnValue) {
    console.error('[Farm.js] Action response has neither a result nor a page');
    return;
  }
  if (shouldApplyFarmServerQueryActionResult(serverQueryInvocation)) {
    if (onlyReads) {
      // Nothing changed on the page.
    } else if (hasPage && sentFrom === location.pathname + location.search) {
      setPayloadRef.current?.(p);
    } else if (!p.returnValue?.redirect?.url) {
      // The payload is the page the action was sent from, and another one is open now. That one may
      // show what the action changed. Or there is no payload, since that page no longer renders:
      // asked for on its own, it answers with its redirect, not-found page or error page.
      void farmRefetchRef.current?.(location.href);
    }
    applyFarmCacheInvalidations(p.returnValue?.invalidations);
  }
  if (!p.returnValue || !p.returnValue.ok) {
    // A redirect() from the action comes back as data, not as a 3xx, so the
    // router performs the navigation here.
    if (p.returnValue?.redirect?.url) {
      debug('Server action redirected:', p.returnValue.redirect.url);
      const left = await farmNavigateRef.current?.(p.returnValue.redirect.url, 'push');
      // The app blocked it, so this page stays. It may show what the action changed.
      if (left === false && !hasPage) void farmRefetchRef.current?.(location.href);
      return;
    }
    debug('Server action failed:', id);
    throw createFarmServerFnTransportError(p.returnValue?.data);
  }
  return completeFarmServerQueryAction(serverQueryInvocation, p.returnValue.data);
});
`;
  } else {
    actionSetup = `
const setPayloadRef = { current: null };
const farmNavigateRef = { current: null };
`;
  }

  // Code that only an entry with client plugins has. Each fragment is empty without them, so that
  // entry stays as it was.
  const withPlugins = (code: string) => (clientPlugins ? code : "");
  const clientPluginRuntime = clientPlugins
    ? `
// Client plugins run on the manager Farm's other entries use, with this entry's router. A
// navigation runs their hooks from refetch() and resolves once React commits its payload. The
// route announcer in BrowserRoot announces navigations, so the manager doesn't.
let farmRouterReady;
const farmRouterStarted = new Promise((resolve) => {
  farmRouterReady = resolve;
});
const farmRefreshRef = { current: null };
const farmClientRuntime = createClientPluginManager(
  ${clientPlugins.registrations},
  {
    router: {
      // The router exists once the page hydrates; a hook that navigates earlier waits for it.
      async navigate(href, options) {
        await farmRouterStarted;
        await farmNavigateRef.current(href, options?.replace === true ? 'replace' : 'push', options);
      },
      async refresh() {
        await farmRouterStarted;
        await farmRefreshRef.current();
      },
    },
    isDev: import.meta.env?.DEV === true,
    isProd: import.meta.env?.PROD === true,
    deploymentId: farmDeploymentId,
    announceRoutes: false,
  },
);
window.__FARM_CLIENT_RUNTIME__ = farmClientRuntime;
void farmClientRuntime.start();
if (import.meta.hot) {
  import.meta.hot.dispose(() => farmClientRuntime.close('hmr'));
}

// Every payload the root is given, numbered in order, so a navigation knows when React has
// committed its payload or a later one that replaced it.
let farmPayloadCount = 0;
const farmPayloadSequence = new WeakMap();
const farmPendingCommits = [];
function farmCommitPayload(payload, signal) {
  const setPayload = setPayloadRef.current;
  if (!setPayload) return Promise.resolve();
  return new Promise((resolve) => {
    setPayload(payload);
    // A newer navigation superseded this one, so nothing waits for it.
    if (signal.aborted) return resolve();
    signal.addEventListener('abort', () => resolve(), { once: true });
    farmPendingCommits.push({ sequence: farmPayloadSequence.get(payload), resolve });
  });
}
`
    : errorOverlay
      ? `
const farmErrorOverlay = createClientPluginManager([], { isDev: true, announceRoutes: false });
void farmErrorOverlay.start();
if (import.meta.hot) {
  import.meta.hot.dispose(() => farmErrorOverlay.close('hmr'));
}
`
      : "";

  return `${imports}
${ctx.clientCachePersistence?.imports ?? ""}
${actionSetup}
${ctx.clientCachePersistence?.init ?? ""}
// Set in the page's head, before the script that loads this client (see the SSR entry).
const farmDeploymentId = window.__FARM_DEPLOYMENT_ID__;

function reportDeploymentMismatch(response) {
  const error = createFarmDeploymentMismatchError(response, farmDeploymentId);
  globalThis.dispatchEvent?.(new CustomEvent('farm:deployment-mismatch', { detail: error }));
  return error;
}

// Debug logging helper
function debug(...args) {
  ${debugLog}
}
${clientPluginRuntime}
// A server component that fails while a client navigation renders it: a redirect() becomes a
// client navigation to its target, a notFound() shows the not-found page in its place, and anything
// else loads the URL as a document, so the server answers with its status and error.tsx. In a page
// already on screen, a notFound() or a redirect() comes from a Suspense boundary that streamed after
// its shell, and is handled the same way. Anything else there, a client component that throws
// included, shows the page's error.tsx in its place: a document would only fail again, or would
// hide the error by starting the page over.
class FarmNavigationErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, failed: false, payload: props.payload };
  }
  static getDerivedStateFromProps(props, state) {
    return props.payload === state.payload ? null : { error: null, failed: false, payload: props.payload };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidMount() {
    this.componentDidUpdate();
  }
  componentDidUpdate() {
    if (!this.state.error) this.shown = this.props.payload;
  }
  componentDidCatch(error) {
    const digest = error && typeof error.digest === 'string' ? error.digest : '';
    if (digest.startsWith('FARM_REDIRECT;')) {
      const target = ${i18n ? "farmLocalizeRedirect(digest.split(';').slice(2).join(';'))" : "digest.split(';').slice(2).join(';')"};
      // As in a document load, the target keeps the requested fragment unless it names one.
      farmNavigateRef.current?.(target.includes('#') ? target : target + location.hash, 'replace');
      return;
    }
    const { payload, navigated } = this.props;
    const notFound = digest === 'FARM_NOT_FOUND';
    const standIn = farmStandIns.has(payload);
    const opening = navigated && this.shown !== payload;
    if (!notFound && !standIn && (opening${ctx.development ? " || farmEditedRef.current" : ""})) {
      location.reload();
      return;
    }
    // For error monitoring and the error overlay, as an error no boundary caught.
    if (!notFound) globalThis.reportError?.(error);
    if (this.asked === payload) return;
    this.asked = payload;
    const giveUp = () => this.props.payload === payload && this.setState({ failed: true });
    if (standIn) giveUp();
    else farmShowStandInRef.current?.(payload, notFound).catch((reason) => {
      console.error('[Farm.js] The ' + (notFound ? 'not-found' : 'error') + ' page failed to load:', reason);
      giveUp();
    });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return this.state.failed ? React.createElement(FarmPageError, { payload: this.props.payload }) : null;
  }
}
// For a failed page without an error.tsx, or whose error.tsx or not-found page can't render or load.
function FarmPageError({ payload }) {
  const h = React.createElement;
  const page = h('main', { lang: 'en', role: 'alert', style: { padding: '2rem', fontFamily: 'system-ui, sans-serif' } },
    h('h1', null, 'Something went wrong'),
    h('button', { type: 'button', onClick: () => location.reload() }, 'Try again'),
  );
  return payload.ownsDocument ? h('html', null, h('body', null, page)) : page;
}
const farmShowStandInRef = { current: null };
// The error and not-found payloads shown in place of a page: one that fails is not asked for again.
const farmStandIns = new WeakSet();
${
  ctx.development
    ? `// Set once Vite applies an edit here. A component that then fails would leave an empty page: the
// page loads again instead, and the server answers with the error.
const farmEditedRef = { current: false };
`
    : ""
}
// Whether a click on an element gets to React, once the page around its Suspense boundaries has
// hydrated. React leaves its props on each element it hydrates, and does not look into HTML that a
// component wrote as a string. What is outside of the page is not React's.
function isFarmHydrated(element) {
  for (let node = element; node; node = node.parentElement) {
    const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'));
    if (key) return node === element || node[key].dangerouslySetInnerHTML != null;
  }
  return true;
}
// The clicks a visitor made on buttons before the page hydrated, which the document kept
// (createDocumentClickHoldScript). One in slow content waits for that, and holds up no other.
async function replayFarmEarlyClicks() {
  let clicks = window.__FARM_EARLY_CLICKS__?.() ?? [];
  let loadedAt = 0;
  while (clicks.length > 0) {
    if (!loadedAt && document.readyState === 'complete') loadedAt = Date.now();
    // An element that a script added to the page never hydrates, and has listeners of its own.
    const last = loadedAt > 0 && Date.now() - loadedAt > 5000;
    const waiting = [];
    for (const target of clicks) {
      if (!target.isConnected) continue;
      if (!last && !isFarmHydrated(target)) {
        waiting.push(target);
        continue;
      }
      target.click();
      // The next click meets what this one changed, as two clicks of a visitor do.
      await new Promise((resolve) => setTimeout(resolve));
    }
    clicks = waiting;
    if (clicks.length > 0) await new Promise((resolve) => setTimeout(resolve, 16));
  }
}
async function main() {
  // Prevent double execution (e.g. script loaded twice)
  if (globalThis.__FARM_RSC_HYDRATED) return;
  
  debug('Starting client hydration');
  
  // Deserialize the initial RSC payload embedded in HTML
  // rscStream extracts the payload from <script> tags added by SSR
  let initial;
  try {
    initial = await createFromReadableStream(rscStream);
    debug('Initial RSC payload deserialized');
  } catch (e) {
    console.error('[Farm.js] Failed to deserialize RSC payload:', e);
    return;
  }

  // Back or Forward since the page loaded: the address is another page's, which loads instead.
  if (loadFarmTraversedPage()) return;

  // The page the document loaded with is the baseline: it is never announced.
  const announceRoute = createFarmRouteAnnouncer();
  // The head tags the server rendered from the page's metadata, which navigations replace.
  const applyMetadataHead = createFarmMetadataHeadReconciler(initial.metadataHead ?? '');
${
  i18n
    ? `  // The locale the server rendered with, before anything hydrates (window.__FARM_I18N__).
  if (initial.i18n) _setFarmI18nClientSnapshot(initial.i18n);
`
    : ""
}
  let lastHistoryHref = location.href;
  const scrollMemory = createFarmScrollMemory();
  // What useNavigation(), useBlocker(), useRouter() and the other router hooks work with.
  const farmRouter = installFarmRscRouter({ navigate: routerNavigate, refresh }, scrollMemory);
  // Slow content arrives after the page hydrated. React renders it from the payload where a context
  // changed meanwhile.
  const farmLateContent = createFarmLateContentWatcher();
  const farmHydrationOptions = (formState) => ({
    formState,
    onRecoverableError(error) {
      if (isFarmLateContentError(error)) return;
      (globalThis.reportError ?? console.error)(error);
    },
  });
  // What scrolls the window once React shows a navigation's payload.
  const payloadScroll = new WeakMap();
${
  ctx.development
    ? `  let shownPayload = initial;
  // False once an error no boundary caught took the page down: React has nothing left to render.
  let pageMounted = false;
  // Where a page failed after its document loaded. The edit that brings it back can be to a module
  // only the browser runs, so the document loads again.
  let crashedHref = null;
  const pageCrashed = () => !pageMounted || crashedHref === location.href;
`
    : ""
}  // Root component that manages RSC state
  function BrowserRoot() {
    const [payload, set] = React.useState(initial);
    
    // Expose setter for external updates (navigation, actions, HMR)
    React.useEffect(() => {
      setPayloadRef.current = ${
        clientPlugins
          ? `(p) => {
        farmPayloadSequence.set(p, ++farmPayloadCount);
        React.startTransition(() => set(p));
      };
      farmRouterReady();`
          : "(p) => React.startTransition(() => set(p));"
      }${
        ctx.development
          ? `
      pageMounted = true;
      return () => {
        pageMounted = false;
      };`
          : ""
      }
    }, []);

    React.useLayoutEffect(() => farmLateContent.start(), []);
    React.useEffect(() => void replayFarmEarlyClicks(), []);

    // Keep the document head in sync when an RSC navigation swaps only #root: the title, and the
    // tags the server renders from the route's metadata (description, canonical, alternates,
    // robots, Open Graph...), replaced as a page load of the route renders them.
    React.useEffect(() => {
      document.title = typeof payload.metadata?.title === 'string' ? payload.metadata.title : '';
      applyMetadataHead(payload.metadataHead ?? '');${
        ctx.development ? "\n      shownPayload = payload;" : ""
      }
    }, [payload]);
${
  i18n
    ? `
    // A payload from back/forward or a refresh carries its locale (and, in development, edited
    // messages): client components re-read it before the browser paints.
    React.useLayoutEffect(() => {
      if (payload !== initial && payload.i18n) _setFarmI18nClientSnapshot(payload.i18n);
    }, [payload]);
`
    : ""
}
${
  ctx.theme?.enabled
    ? `    // When the page doesn't match its HTML, React renders the document again and drops the attributes
    // the props don't name. Put the theme back before the browser paints.
    React.useLayoutEffect(() => {
      const theme = window.__FARM_THEME__?.snapshot.resolvedTheme;
      const { dataset } = document.documentElement;
      if (theme && !dataset.theme) dataset.theme = theme;
    }, []);
`
    : ""
}    React.useLayoutEffect(() => {
      payloadScroll.get(payload)?.();
      payloadScroll.delete(payload);
      // The navigation is over, unless a newer one still waits for its page.
      if (!pending) farmRouter.finish();
    }, [payload]);

    // Announce a client navigation to screen readers once its page and title are in place.
    React.useEffect(() => {
      if (payload !== initial) announceRoute();
    }, [payload]);
${withPlugins(`
    // A navigation's hooks wait for React to commit its payload, or one set after it.
    React.useEffect(() => {
      const committed = farmPayloadSequence.get(payload) ?? 0;
      while (farmPendingCommits.length > 0 && farmPendingCommits[0].sequence <= committed) {
        farmPendingCommits.shift().resolve();
      }
    }, [payload]);
`)}    
    // Set up client-side navigation
    React.useEffect(() => {
      const nav = async (event) => {
        if (event.isTrusted && farmRouter.reverted()) return;
        const previous = lastHistoryHref;
        // Native fragment clicks and traversal emit popstate. Synthetic events can request a refresh.
        // So does a click on a link to the fragment the URL already has, on the same entry.
        const withinPage = event.isTrusted &&
          previous.split('#', 1)[0] === location.href.split('#', 1)[0] &&
          (previous !== location.href || scrollMemory.isShown());
        const traversed = event.isTrusted && !withinPage;
        const { pathname, search } = new URL(previous);
        let waiting = traversed;
        if (traversed) {
          keepFarmPageScroll(() => waiting);
          const kept = farmRouter.blocksTraversal(pathname + search);
          if (kept && (await kept)) return;
        }
        lastHistoryHref = location.href;
        const saved = scrollMemory.move({ save: !withinPage });
        if (withinPage) return;
        // A synthetic event, such as a query state's, leaves the page where it is.
        const scroll = traversed && (() => {
          waiting = false;
          if (saved) window.scrollTo({ left: saved.x, top: saved.y, behavior: 'instant' });
          scrollMemory.restoreElements();
        });
        if (traversed) farmRouter.begin(pathname + search, 'pop');
        return refetch(location.href, scroll${withPlugins(", { action: 'pop', from: null }")});
      };
      
      // Handle browser back/forward
      window.addEventListener('popstate', nav);
      
      // Intercept link clicks for client-side navigation
      const handleClick = (e) => {
        if (e.defaultPrevented) return;
        const a = e.target.closest?.('a');
        // Only http(s) links: a same-origin blob: URL loads as a document, as Link and Farm.js's
        // other routers leave it, instead of reaching navigate(), which refuses it.
        if (
          a?.href && a.origin === location.origin &&
          (a.protocol === 'http:' || a.protocol === 'https:') && !a.hasAttribute('download')
        ) {
          const linkTarget = a.target || a.ownerDocument.querySelector('base[target]')?.target;
          if (linkTarget && linkTarget.toLowerCase() !== '_self') return;
          // Check for special attributes that should skip SPA navigation
          if (a.hasAttribute('data-native') || a.hasAttribute('data-reload')) {
            return;
          }
          if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
          if (e.button !== 0) return;

          if (a.target) {
            // Explicit targets on absolute URLs used the browser, even on the same origin.
            const href = a.getAttribute('href').trim();
            if (!href || href.startsWith('//') || /^[a-z][a-z\\d+.-]*:/i.test(href)) return;
          }
${
  i18n
    ? `          // Link leaves every current-context click to this listener once the app hydrates, so
          // the requested locale is remembered here before its document loads.
          if (a.hasAttribute('data-farm-link') && farmIsLocaleChange(a)) {
            e.preventDefault();
            rememberFarmLinkLocale(a);
            location.assign(a.href);
            return;
          }
`
    : ""
}
          // The hash getter is empty for a trailing '#', which still scrolls to the top.
          if (a.href.includes('#') && a.pathname === location.pathname && a.search === location.search) {
            if (a.hasAttribute('data-farm-link') && a.hasAttribute('data-replace')) {
              e.preventDefault();
              location.replace(a.href);
            }
            return;
          }

          e.preventDefault();
          // Link replace marks its anchor; a plain anchor pushes.
          navigate(a.href, a.hasAttribute('data-replace') ? 'replace' : 'push', {
            scroll: !a.hasAttribute('data-no-scroll'),
          });
        }
      };
      
      document.addEventListener('click', handleClick);
      
      return () => {
        window.removeEventListener('popstate', nav);
        document.removeEventListener('click', handleClick);
      };
    }, []);
    
    // Never render payload.root (full document) on the client - it creates a second visible block (entire page duplicated below).
    // Only render rootContent (layout+page for #root).
    const content = payload.rootContent;
    if (content == null) {
      if (payload.root != null) console.warn('[Farm.js] payload.rootContent missing; not using payload.root to avoid duplicate block. Keys:', Object.keys(payload));
      return null;
    }
    return React.createElement(
      FarmNavigationErrorBoundary,
      { payload, navigated: payload !== initial },
      content,
    );
  }
  
  // An in-app navigation (a link click, useRouter(), a redirect after a server action). Blockers
  // and then navigation delegates get it first, after the router's own checks, as Farm's other
  // routers offer it: a delegate that takes it (a native shell showing the URL on its own screen)
  // leaves the page and URL as they are. Refreshes and same-page moves are not offered, nor is
  // back/forward to delegates; other origins load as documents. Without anyone to ask, history is
  // written before this returns.
  // Resolves to false when the page stays, because the app blocked the navigation or its URL is unsafe.
  async function navigate(href, action, options) {
    const url = new URL(href, location.href);
    // A javascript: URL would run as script: redirect(searchParams.get('next')) must not do that.
    if (isFarmBlockedNavigationURL(url)) return false;
    if (url.origin !== location.origin${i18n ? " || farmIsLocaleChange(url)" : ""}) {
      // A redirect replaces the page that called it, so Back skips that page.
      if (action === 'replace') location.replace(url.href);
      else location.assign(url.href);
      return;
    }
    const from = location.pathname + location.search;
    const to = url.pathname + url.search;
    if (to !== from) {
      const blocked = farmRouter.blocks({ from, to, action });
      if (blocked && (await blocked)) return false;
      if (
        hasFarmNavigationDelegates() &&
        (await runFarmNavigationDelegates({ url: url.href, from, to, action }))
      ) {
        return;
      }
    }
${withPlugins("    const fromHref = location.href;\n")}    if (action === 'replace') history.replaceState(null, '', url.href);
    else history.pushState(null, '', url.href);
    lastHistoryHref = location.href;
    // usePathname() and the other hooks that read the address.
    notifyRouterHistoryChange();
    scrollMemory.move();
    farmRouter.begin(from, action);
    const scroll = options?.scroll === false ? undefined : scrollToFarmPageStart;
    await refetch(location.href, scroll${withPlugins(", { action, from: fromHref }")});
  }
  // What useRouter() calls. A place on this page needs nothing from the server. Redirects call
  // navigate() itself: the server renders their target, also when it only adds a fragment.
  async function routerNavigate(href, action, options) {
    const url = new URL(href, location.href);
    const [page, fragment] = url.href.split('#', 2);
    if (fragment === undefined || page !== location.href.split('#', 1)[0]) {
      return navigate(href, action, options);
    }
    if (url.href !== location.href) {
      if (action === 'replace') history.replaceState(null, '', url.href);
      else history.pushState(null, '', url.href);
      lastHistoryHref = location.href;
      notifyRouterHistoryChange();
      scrollMemory.move();
    }
    if (options?.scroll !== false) scrollToFarmHash(url.hash);
  }
  function refresh() {
    farmRouter.begin(location.pathname + location.search, 'replace');
    return refetch(location.href${withPlugins(", undefined, { action: 'replace', from: location.href }")});
  }
  farmNavigateRef.current = navigate;
${ctx.actionsEnabled ? "  farmRefetchRef.current = refetch;\n" : ""}${withPlugins("  farmRefreshRef.current = refresh;\n")}
  // A page that failed in the browser, or that called notFound() as it rendered in a client
  // navigation or after its shell streamed (the document is then already a 200): the payload of the
  // error or not-found page for this URL takes its place, as the server renders it for a document.
  farmShowStandInRef.current = async (failedPayload, notFound) => {
    const href = location.href;${
      ctx.development
        ? `
    if (!notFound) crashedHref = href;`
        : ""
    }
    // The page's payload URL, as refetch() requests it${
      ctx.development
        ? ""
        : `, below a segment that names what is asked for: a
    // prerendered page is a file, which answers with the page whatever the request's headers say`
    }.
    const payloadUrl = new URL(href);${
      ctx.development
        ? ""
        : `
    payloadUrl.pathname = payloadUrl.pathname.replace(
      /\\/?$/,
      (slash) => (notFound ? '/__farm_not_found' : '/__farm_error') + slash,
    );`
    }
    payloadUrl.pathname += payloadUrl.pathname.endsWith('/') ? 'index.rsc' : '.rsc';
    const res = await fetch(payloadUrl, {
      headers: createFarmDeploymentRequestHeaders(farmDeploymentId, {
        Accept: 'text/x-component',
        [notFound ? 'X-Farm-Not-Found' : 'X-Farm-Error']: '1',
      }),
    });
    // A newer deployment answers for its own client code: its document recovers the same way.
    if (isFarmDeploymentMismatchResponse(res, farmDeploymentId)) {
      location.reload();
      return;
    }
    // Anything else, such as the page's own payload from a cache, would throw again.
    if (
      res.status !== (notFound ? 404 : 500) ||
      !(res.headers.get('content-type') || '').includes('text/x-component')
    ) {
      throw new Error('the server answered ' + res.status);
    }
    const payload = await createFromReadableStream(res.body);
    // An error.tsx outside every layout can't take the place of a document its root layout owns.
    if (Boolean(payload.ownsDocument) !== Boolean(failedPayload.ownsDocument)) {
      throw new Error('it does not render in the root layout');
    }
    farmStandIns.add(payload);
    // The page it replaces never showed, so what would have scrolled for it scrolls now.
    const scroll = payloadScroll.get(failedPayload);
    if (scroll) payloadScroll.set(payload, scroll);
    // A navigation since then shows its own page.
    if (location.href !== href) return;
    setPayloadRef.current?.(payload);
  };

  // The last request, until React has its payload. A newer one ends it, so a page that answers late
  // never replaces the page opened after it. A page React has goes on streaming until then.
  let pending;

  // Fetch new RSC payload for a URL. scroll, if any, runs once React shows it.
  async function refetch(url, scroll${withPlugins(", navigation")}) {
    debug('Fetching RSC for:', url);
    if (pending?.url === url) {
      // A refresh of the page being opened: it is still that navigation.
      scroll ??= pending.scroll;${withPlugins("\n      navigation ??= pending.navigation;")}
    }
    pending?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    pending = { url, scroll,${withPlugins(" navigation,")} controller };
    ${withPlugins("let session;")}
    try {
${withPlugins(`      // A navigation (not an HMR or server action refresh) runs the client plugins' hooks.
      if (navigation) {
        session = await farmClientRuntime.beginNavigation({
          from: navigation.from,
          to: url,
          action: navigation.action,
        });
        if (signal.aborted) return;
      }
`)}      // Request the page's RSC payload, '<page>.rsc', which a prerendered page serves as a
      // static file. The page URL itself may be static HTML.
      const payloadUrl = new URL(url, location.href);
      payloadUrl.pathname = payloadUrl.pathname.endsWith('/')
        ? payloadUrl.pathname + 'index.rsc'
        : payloadUrl.pathname + '.rsc';
      const res = await fetch(payloadUrl, {
        headers: createFarmDeploymentRequestHeaders(farmDeploymentId, {
          Accept: 'text/x-component',
        }),
        signal,
      });
      if (signal.aborted) return;
      if (isFarmDeploymentMismatchResponse(res, farmDeploymentId)) {
        ${
          clientPlugins
            ? `const error = reportDeploymentMismatch(res);
        if (session) await farmClientRuntime.failNavigation(session, error);`
            : "reportDeploymentMismatch(res);"
        }
        location.assign(url);
        return;
      }
      
      // A 404 with a payload is the not-found page, rendered like any page. Without one (it failed
      // to render), the URL loads as a document and shows the server's 404.
      const notFoundPayload =
        res.status === 404 && (res.headers.get('content-type') || '').includes('text/x-component');
      if (!res.ok && !notFoundPayload) {
        console.error('[Farm.js] RSC fetch failed:', res.status);
${withPlugins(`        if (session) {
          await farmClientRuntime.failNavigation(session, new Error('RSC fetch failed: ' + res.status));
        }
`)}        // Fall back to full page navigation
        location.href = url;
        return;
      }
      
      // A server redirect during navigation is followed transparently by
      // fetch, so the payload is for res.url while the address bar still shows
      // the URL the click pushed. Reconcile it so refresh, share, and back all
      // reflect the page actually rendered (auth gates redirect this way).
      if (res.redirected && res.url) {
        const dest = new URL(res.url);
        if (dest.pathname.endsWith('.rsc')) {
          const page = dest.pathname.slice(0, -'.rsc'.length);
          dest.pathname = page.endsWith('/index') ? page.slice(0, -'index'.length) : page;
        }
        // As in a document load, the target keeps the requested fragment. res.url never has one.
        dest.hash = new URL(url, location.href).hash;
        if (dest.origin === location.origin) {
          const target = dest.pathname + dest.search + dest.hash;
          if (target !== location.pathname + location.search + location.hash) {
            history.replaceState(history.state, '', target);
            lastHistoryHref = location.href;
            notifyRouterHistoryChange();
          }
        }
      }
      const newPayload = await createFromReadableStream(res.body);
      if (signal.aborted) return;
      if (scroll) payloadScroll.set(newPayload, scroll);
      ${
        clientPlugins
          ? `if (session) {
        await farmClientRuntime.markNavigationLoaded(session);
        if (signal.aborted) return;
        pending = undefined;
        // Not awaited: a server action that redirects awaits this navigation, and React commits
        // the payload only once that action is done.
        void farmCommitPayload(newPayload, session.signal)
          .then(() => farmClientRuntime.resolveNavigation(session))
          .then(() => farmClientRuntime.scheduleNavigationRendered(session));
      } else {
        pending = undefined;
        setPayloadRef.current?.(newPayload);
      }`
          : `pending = undefined;
      setPayloadRef.current?.(newPayload);`
      }
      debug('RSC navigation complete');
    } catch (e) {
      if (signal.aborted) return;
      console.error('[Farm.js] RSC navigation failed:', e);
${withPlugins("      if (session) await farmClientRuntime.failNavigation(session, e);\n")}      // Fall back to full page navigation
      location.href = url;
    }
  }
  // A root layout that renders <html> owns the document: hydrate it whole, as Next.js does.
  const rootElForHydrate = initial.ownsDocument ? document : document.getElementById('root');
  if (!rootElForHydrate) {
    console.error('[Farm.js] #root element not found');
    return;
  }
${withPlugins(`  // As in Farm's other entries, client plugins have set up before the page hydrates.
  const hydration = await farmClientRuntime.beginHydration({
    container: initial.ownsDocument ? document.documentElement : rootElForHydrate,
    mode: 'hydrate',
  });
`)}${
    errorOverlay
      ? `  // The overlay has loaded before a component can fail.
  await farmErrorOverlay.start();
`
      : ""
  }  if (!initial.ownsDocument) {
    // Only the page's own element hydrates. What follows #root stays: React streams slow content
    // there, in parts that later ones need, and other scripts add elements of their own.
    while (rootElForHydrate.children.length > 1) rootElForHydrate.lastElementChild.remove();
  }
  debug('Hydrating application');
  // Only the initial document hydrates with the URL the server read. Later RSC navigations
  // render new payloads in the same root, so the hooks read the address bar directly.
  rememberFarmRenderedUrl(initial.url);
  globalThis.__FARM_RSC_HYDRATED = true;
  // The server renders #root inside <html>{[<head>, <body>]}</html>. That two-child fork is part of
  // every useId below it, so the client hydrates #root at the same position (second of two) and
  // its ids match the HTML's. A document the root layout owns is hydrated whole, as rendered.
  const hydrated = initial.ownsDocument
    ? React.createElement(BrowserRoot)
    : [null, React.createElement(BrowserRoot, { key: 'root' })];
  ${
    clientPlugins
      ? `try {
    farmLateContent.follow(
      hydrateRoot(rootElForHydrate, hydrated, farmHydrationOptions(initial.formState)),
    );
    await farmClientRuntime.completeHydration(hydration);
  } catch (error) {
    await farmClientRuntime.failHydration(hydration, error);
    throw error;
  }`
      : `farmLateContent.follow(
    hydrateRoot(rootElForHydrate, hydrated, farmHydrationOptions(initial.formState)),
  );`
  }
  
${
  ctx.development
    ? `  // Handle HMR for server components
  // When server code changes, re-fetch and re-render
  if (import.meta.hot) {
    const renderAgain = () => {
      if (pageCrashed()) return location.reload();
      debug('HMR update received, refetching...');
      // The server module compiles again, so an error it was reported with is over.
      document.querySelectorAll('vite-error-overlay').forEach((overlay) => overlay.close());
      refetch(location.href);
    };
    // While error.tsx or not-found.tsx stands in for the page, the edit that brings it back can be
    // to a client component this document never loaded, which Vite doesn't report. So any edit to
    // a module the server runs renders it again.
    import.meta.hot.on('rsc:update', () => {
      if (!shownPayload.standsIn) renderAgain();
    });
    import.meta.hot.on('farm:rsc-edit', () => {
      if (shownPayload.standsIn || pageCrashed()) renderAgain();
    });
    // The edit that brings a crashed page back can be to a module only the browser runs.
    import.meta.hot.on('vite:afterUpdate', () => {
      if (pageCrashed()) location.reload();
    });
    import.meta.hot.on('vite:beforeUpdate', () => {
      farmEditedRef.current = true;
    });
  }
`
    : ""
}}

// Start the application
main().catch((e) => {
  console.error('[Farm.js] Client initialization failed:', e);
});
`;
}
