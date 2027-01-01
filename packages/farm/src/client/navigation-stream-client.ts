import { FARM_LATE_PAGE_DIGEST } from "../navigation/late-navigation-recovery";
import { FARM_SHELL_MARK } from "../navigation/segment-navigation";

/**
 * The browser's reader for a streamed navigation (islands mode, `F-Stream: flush`), as source. The
 * production client entry (nitro/universal-build.ts) and the `farm dev` client entry (vite.ts) both
 * include it, so the two split a navigation into its shell and flushes the same way.
 */
export const FARM_NAVIGATION_STREAM_READER_SOURCE = `// Reads a streamed navigation (F-Stream) up to the end of React's shell. \`next\` then resolves
// with each later flush as it ends, and null at the end; a document without a marker is all shell.
// The marker carries the random token the server sent in the F-Flush header, so page content
// cannot forge a boundary; a response without a valid token is all shell.
async function readFarmNavigationStream(body, flushToken) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const marker = typeof flushToken === "string" && /^[0-9a-f]{32}$/.test(flushToken)
    ? "<!--farm-flush:" + flushToken + "-->"
    : "";
  let text = "";
  let done = false;
  const next = async function() {
    for (;;) {
      const at = marker ? text.indexOf(marker) : -1;
      if (at !== -1) {
        const flush = text.slice(0, at);
        text = text.slice(at + marker.length);
        return flush;
      }
      if (done) {
        const flush = text;
        text = "";
        return flush ? flush : null;
      }
      const result = await reader.read();
      if (result.done) {
        done = true;
        text += decoder.decode();
      } else {
        text += decoder.decode(result.value, { stream: true });
      }
    }
  };
  const shell = await next();
  if (done && !text) return { shell: shell || "" };
  return {
    shell: shell,
    next: next,
    cancel: function() { reader.cancel().catch(function() {}); },
  };
}

// The signal of a navigation's request. The next page aborts the navigation, but a stream that
// follows its page (followFarmNavigationStream) lets go of it, and ends on its own.
function linkFarmNavigationRequest(signal) {
  const controller = new AbortController();
  const abort = function() { controller.abort(signal.reason); };
  if (signal && signal.aborted) abort();
  else if (signal) signal.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    release: function() { if (signal) signal.removeEventListener("abort", abort); },
  };
}`;

/** Lets a navigation show a page that a prefetch still reads, as source beside the reader. */
export const FARM_SHARED_NAVIGATION_STREAM_SOURCE = `// A page that more than one caller reads: each \`open()\` starts at the first flush after the
// shell. Nothing cancels the response, since the prefetch keeps the page.
function shareFarmNavigationStream(stream) {
  const flushes = [];
  const read = function(index) {
    return flushes[index] ||= index ? read(index - 1).then(stream.next) : stream.next();
  };
  return function open() {
    let index = 0;
    return {
      html: stream.shell,
      next: function() { return read(index++); },
      cancel: function() {},
      release: function() {},
    };
  };
}

// The whole page, as a response without markers has it.
async function readWholeFarmNavigation(stream) {
  let html = stream.html;
  for (let flush = await stream.next(); flush !== null; flush = await stream.next()) html += flush;
  return html;
}`;

/**
 * Adds the flushes after a streamed navigation's shell, as source, included by both client entries
 * in islands mode. With `isolatedHydration`, the islands in that content hydrate as they appear, and
 * the ones it takes the place of (a fallback's) are released.
 */
export function createFarmNavigationStreamSource(isolatedHydration: boolean): string {
  return `// The places in the page that wait for late content of a response (nameFarmLateContent). One inside
// content that is itself still waiting does not count.
function findFarmLateContentPlaces(prefix) {
  return Array.from(document.querySelectorAll('template[id^="B:' + prefix + '"]')).filter(function(place) {
    return !place.closest('[id^="S:"]');
  });
}

// Adds the flushes after a streamed navigation's shell: React's staged Suspense content and the
// scripts that reveal it.${
    isolatedHydration
      ? " The islands React reveals hydrate as they appear, and the ones it\n// removes (a replaced fallback) are released."
      : ""
  }
// The stream of an earlier page goes on while a layout that stayed waits for content of it: the
// response of the next page leaves that layout out, or comes with content of its own for it.
// \`arrived\` runs when content goes into its place, which can be what the URL names.
async function followFarmNavigationStream(stream, root, isCurrent, activate, arrived) {
  // A layout that stays can get content of this page once another one shows.
  const renderedUrl = window.__FARM_RENDERED_URL__;
${
  isolatedHydration
    ? `  // An island with content that is still to come shows already, and hydrates when it is there.
  const releaseInteractions = holdFarmIslandInteractions("f-island");
`
    : ""
}  stream.release();
  stream.followed = true;
  let html = stream.html;
  let streaming = true;
  let open = true;
  let queued = false;
  const findPlaces = function() {
    return findFarmLateContentPlaces(stream.lateContent).map(function(place) {
      return { place: place, area: place.parentElement };
    });
  };
  let places = findPlaces();${isolatedHydration ? "\n  const removed = new Set();" : ""}
  const run = function() {
    queued = false;
    if (!open) return;
    const current = isCurrent();
    const waited = places;
    places = findPlaces();
    if (current && arrived && waited.some(function(item) { return !item.place.isConnected; })) arrived();
    if (
      (!current && places.length === 0) ||
      (!streaming && !root.querySelector('[id^="S:' + stream.lateContent + '"]'))
    ) {
      open = false;
      observer.disconnect();${isolatedHydration ? "\n      releaseInteractions();" : ""}
      if (streaming) stream.cancel();
    }${
      isolatedHydration
        ? `
    for (const node of removed) if (!node.isConnected) disposeFarmIsolatedClientBoundaries(node);
    removed.clear();
    for (const area of current ? [root] : waited.map(function(item) { return item.area; })) {
      if (!area.isConnected) continue;
      hydrateFarmIsolatedClientBoundaries(area).catch(function(error) {
        console.error("[Farm.js] Hydrating streamed islands failed:", error);
      });
    }`
        : ""
    }
  };
  const observer = new MutationObserver(function(${isolatedHydration ? "records" : ""}) {${
    isolatedHydration
      ? "\n    for (const record of records) for (const node of record.removedNodes) removed.add(node);"
      : ""
  }
    if (queued) return;
    queued = true;
    queueMicrotask(run);
  });
  observer.observe(root, { childList: true, subtree: true });
  try {
    for (let flush = await stream.next(); flush !== null; flush = await stream.next()) {
      if (!open) return;
      html += flush;
      const parsed = new DOMParser()
        .parseFromString('<div id="root">' + flush, "text/html")
        .getElementById("root");
      nameFarmLateContent(parsed, stream.lateContent);
      adoptFarmParsedNodes(parsed);
      const fragment = document.createDocumentFragment();
      for (const node of Array.from(parsed.childNodes)) fragment.appendChild(node);
      activate(fragment);
      for (const island of fragment.querySelectorAll("f-island")) island.__farmRenderedUrl ??= renderedUrl;
      // The scripts of a late redirect() or notFound() leave a page alone that a link opened over
      // theirs (late-navigation-recovery.ts). These belong to the page this stream opened.
      const left = window.__FARM_PAGE_LEFT__;
      window.__FARM_PAGE_LEFT__ = !isCurrent();
      root.appendChild(fragment);
      window.__FARM_PAGE_LEFT__ = left;
    }
    // A cancelled stream ends early: keep its partial document out of the cache.
    if (!open) return;
    if (stream.store) stream.store(html);
  } catch (error) {
    if (!open) return;
    console.error("[Farm.js] A streamed navigation failed:", error);
  }
  streaming = false;
  // Content that never came renders in the browser, as React has it on a first load.
  for (const place of findFarmLateContentPlaces(stream.lateContent)) {
    const start = place.previousSibling;
    if (start && start.data === "$?") start.data = "$!";
  }
  if (!queued) run();
}`;
}

/**
 * Adds the rest of a streamed navigation to a page that React renders in the root of its layouts, as
 * source, included by both client entries of an app with a layout that hydrates. Each flush goes into
 * the parsed page, where the trees find what they wait for (`FarmServerTreeRest`). A page without a
 * tree is HTML in that root, and gets its content from the parsed page. With `isolatedHydration`, the
 * islands in that content hydrate, and the ones it takes the place of are released.
 */
export function createFarmRootPageStreamSource(isolatedHydration: boolean): string {
  const hydrate = (scope: string) =>
    isolatedHydration
      ? `
  hydrateFarmIsolatedClientBoundaries(${scope}).catch(function(error) {
    console.error("[Farm.js] Hydrating streamed islands failed:", error);
  });`
      : "";
  return `// What the trees of a page wait for, while the rest of it arrives. \`id\` is the name of the
// response's late content (nameFarmLateContent), and \`shown\` runs when some of it shows.
function createFarmPageRest(id, shown) {
  const readers = [];
  return { id: id, readers: readers, shown: shown, follow: function(read) { readers.push(read); } };
}

// A page that its layouts hold as HTML, while the rest of it arrives: \`rest.source\` is the parsed page,
// which gets everything first. One that mounts later, or again, starts with all that has arrived.
function FarmArrivingPage({ rest, as, ...props }) {
  const [html] = React.useState(() => rest.source.innerHTML);
  React.useLayoutEffect(() => {
    // By its own name: a layout can keep the page before this one for an animation.
    const page = document.querySelector('[data-farm-arriving="' + rest.id + '"]');
    if (rest.source.innerHTML !== html) {
      page.innerHTML = rest.source.innerHTML;${hydrate("page")}
    }
    rest.container = page;
    return () => { if (rest.container === page) rest.container = null; };
  }, []);
  return React.createElement(as, {
    ...props,
    "data-farm-arriving": rest.id,
    dangerouslySetInnerHTML: { __html: html },
  });
}

// Resolves where the shell of a document ends, which the server marks (FARM_SHELL_MARK): the layouts and
// the page are there, with fallbacks in the places of slow content. A document without the mark is whole.
function farmShellParsed() {
  const marks = function(parent) {
    for (let node = parent?.lastChild; node; node = node.previousSibling) {
      if (node.nodeType === 8 && node.data === "${FARM_SHELL_MARK.slice(4, -3)}") return true;
    }
    return false;
  };
  const arrived = function() { return marks(document.getElementById("root")) || marks(document.body); };
  if (document.readyState !== "loading" || arrived()) return Promise.resolve();
  return new Promise(function(resolve) {
    const observer = new MutationObserver(function() { if (arrived()) done(); });
    const done = function() {
      observer.disconnect();
      resolve();
    };
    observer.observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", done, { once: true });
  });
}

// The same for the page that the document loads with, whose root hydrates while the rest of it arrives.
// Late content comes in an element of its own, which is all there once something follows it. A tree then
// renders the content, as after a link: React does not hydrate it with a context that changed since the
// server rendered it. When its code is not there yet, React's scripts show its HTML, which hydrates.
function createFarmDocumentRest() {
  const late = new WeakSet();
  const rest = createFarmPageRest("", function() {});
  rest.document = true;
  rest.arrived = function(element) {
    const content = element.closest('[id^="S:"]');
    return !content || content.nextSibling !== null || document.readyState !== "loading";
  };
  rest.shows = function(element) {
    const content = element.closest('[id^="S:"]');
    const place = content && document.getElementById("B:" + content.id.slice(2));
    const start = place && place.previousSibling;
    if (!start || (start.data !== "$?" && start.data !== "$~")) return;
    // How React marks content that the client renders. This digest keeps it from being an error.
    const mark = document.createElement("template");
    mark.dataset.dgst = "${FARM_LATE_PAGE_DIGEST}";
    place.replaceWith(mark);
    // React's script for it has run, and holds it for up to 300 ms. Else the script comes next, and
    // removes content without a place.
    if (start.data === "$~") content.remove();
    start.data = "$!";
    // Once the tree has the content.
    if (start._reactRetry) setTimeout(start._reactRetry);
  };
  let ended = false;
  // Also what arrived while the tree's code loaded, before it followed.
  rest.follow = function(read) {
    rest.readers.push(read);
    read(ended);
  };
  const note = function() {
    for (const content of document.querySelectorAll('[id^="S:"]')) {
      for (const element of content.children) late.add(element);
    }
  };
  note();
  // Runs before the script that moves content: a parser lets observers run before each script.
  const observer = new MutationObserver(function() {
    note();
    for (const read of rest.readers) read(false);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const release = holdFarmLateClicks(function(element) {
    for (let node = element; node; node = node.parentElement) if (late.has(node)) return true;
    return false;
  });
  rest.whole = farmDocumentParsed().then(function() {
    observer.disconnect();
    ended = true;
    for (const read of rest.readers) read(true);
    // React shows what came last within a second, and hydrates it then.
    setTimeout(release, 5000);
  });
  return rest;
}

// That page, when its layouts hold it as HTML. React's scripts find the places of late content while it
// is on screen. One that a layout hid meanwhile asks for the page again.
function FarmDocumentPage({ rest, as, ...props }) {
  React.useLayoutEffect(() => {
    const shown = rest.container;
    const page = rest.container = document.getElementById(props.id);
    if (!shown) return;
    void rest.whole.then(() => {
      const waits = Array.from(page.querySelectorAll('template[id^="B:"]')).some((place) =>
        place.previousSibling?.data === "$?" && !document.getElementById("S:" + place.id.slice(2)));
      if (waits && page.isConnected) window.__FARM_SPA_ROUTER__.refresh();
    });
  }, []);
  return React.createElement(as, props);
}

// Puts content that arrived for a page from a link into its places on screen. \`places\` has the start of each in
// the parsed page.
function showFarmLateContent(rest, places) {
  let shows = false;
  for (const [id, start] of places) {
    if (!rest.source.contains(start) || rest.source.querySelector('[id="' + id + '"]')) continue;
    const place = rest.container.querySelector('[id="' + id + '"]');
    if (!place) continue;
    const content = document.createElement("div");
    for (const node of readFarmBoundaryNodes(start.nextSibling)) content.append(document.importNode(node, true));
    ${isolatedHydration ? "for (const node of fillFarmLatePlace(place, content)) disposeFarmIsolatedClientBoundaries(node);" : "fillFarmLatePlace(place, content);"}
    shows = true;
  }
  if (!shows) return;${hydrate("rest.container")}
  rest.shown();
}

// Reads the rest of a page into \`page\`, the parsed shell. \`leave\` opens the target of a late redirect(),
// and \`showPage\` shows the page's element with the not-found page of a late notFound(). A page that
// another one replaced is read on while \`waits\`: a layout that stayed can wait for content of it.
async function followFarmRootPage(stream, page, rest, isCurrent, waits, leave, showPage) {
  stream.release();
  stream.followed = true;
  const read = function(ended) { for (const reader of rest.readers) reader(ended); };
  let html = stream.html;
  try {
    for (let flush = await stream.next(); flush !== null; flush = await stream.next()) {
      if (!isCurrent() && !waits(rest)) {
        stream.cancel();
        return;
      }
      html += flush;
      const doc = new DOMParser().parseFromString(
        '<div id="root"><div id="__farm_page__"></div>' + await addFarmHoistedTags(flush, true),
        "text/html",
      );
      const late = takeFarmLateNavigation(doc);
      const added = doc.getElementById("root");
      const marker = added.firstChild;
      if (late) {
        stream.cancel();
        if (!isCurrent()) return;
        if (typeof late === "string") leave(late);
        else showPage(marker);
        return;
      }
      marker.remove();
      nameFarmLateContent(added, stream.lateContent);
      page.append(...added.childNodes);
      const places = Array.from(
        rest.source ? rest.source.querySelectorAll('template[id^="B:"]') : [],
        function(place) { return [place.id, place.previousSibling]; },
      );
      revealFarmStreamedContent(page);
      // A page that is not on screen yet, or again, starts with all that has arrived by then.
      if (rest.container) showFarmLateContent(rest, places);
      read(false);
    }
    read(true);
    if (stream.store) stream.store(html);
  } catch (error) {
    read(true);
    console.error("[Farm.js] A streamed navigation failed:", error);
  }
}`;
}

/**
 * The routers' half of the boot script's early request (islands-boot.ts, `FarmEarlyNavigation`),
 * as source, included by both client entries in islands mode beside the stream reader.
 */
export const FARM_EARLY_NAVIGATION_SOURCE = `// The request the boot script sent for a link pressed or clicked before the router ran
// (islands-boot.ts).
// The next navigation request takes its response when it is the same request, and aborts it
// otherwise. The held island values may differ: a response for fewer of them carries more values,
// which fits any page. As with a prefetched page, a response sent over 30 seconds ago is not used.
function takeFarmEarlyNavigation(url, headers, signal) {
  const early = window.__FARM_EARLY_NAVIGATION__;
  if (!early) return null;
  window.__FARM_EARLY_NAVIGATION__ = undefined;
  const target = new URL(url, window.location.href);
  const requested = new URL(early.url, window.location.href);
  target.hash = "";
  requested.hash = "";
  let same = target.href === requested.href && Date.now() - early.at <= 30000 && !(signal && signal.aborted);
  const names = new Set(Object.keys(early.headers));
  headers.forEach(function(value, name) { names.add(name); });
  names.forEach(function(name) {
    const sent = Object.prototype.hasOwnProperty.call(early.headers, name) ? early.headers[name] : null;
    // A whole page answers a request for a streamed one, as a response without flush markers is
    // all shell. The boot asks for it whole from under a layout that hydrates as one root.
    if (name === "f-values" || (name === "f-stream" && sent === null)) return;
    if (sent !== headers.get(name)) same = false;
  });
  if (!same) {
    early.controller.abort();
    return null;
  }
  if (signal) signal.addEventListener("abort", function() { early.controller.abort(); }, { once: true });
  return early.response;
}`;
