"use client";

export interface FarmChunkRecoveryOptions {
  /**
   * How long a page is considered already recovered before another chunk
   * failure may trigger a reload. Defaults to 30 seconds.
   */
  maxAgeMs?: number;
  /**
   * Override the storage key. Mostly useful for tests and embedded runtimes.
   */
  storageKey?: string;
  /**
   * Called right before Farm reloads the page.
   */
  onRecover?: (error: unknown) => void;
  /**
   * Test hooks for browser globals.
   */
  reload?: () => void;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  location?: Pick<Location, "pathname" | "search" | "reload">;
  now?: () => number;
}

const DEFAULT_MAX_AGE_MS = 30_000;
const STORAGE_KEY_PREFIX = "farm:chunk-recovery:";
const CHUNK_ERROR_PATTERNS = [
  /ChunkLoadError/i,
  /Loading chunk [\w-]+ failed/i,
  /Loading CSS chunk [\w-]+ failed/i,
  /CSS_CHUNK_LOAD_FAILED/i,
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /unable to preload CSS/i,
  /module script failed/i,
];

// The lazy router and the client route table load on a hover or a link in view; the navigation
// that needs them falls back to a document navigation when they fail.
const LAZY_NAVIGATION_CHUNK = /\/farm-client-route(?:r|s)-h[0-9a-f]+\.js(?:[?#]|$)/;

export function isChunkLoadError(errorLike: unknown): boolean {
  const values = collectErrorText(errorLike);
  if (values.some((value) => CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(value)))) {
    return true;
  }

  // Only treat same-origin script/style failures as chunk errors. A blocked
  // or missing third-party asset (analytics, embeds) is not fixable by
  // reloading, and reloading for it would loop for as long as it keeps
  // failing.
  const targetUrl = getEventTargetAssetUrl(errorLike);
  return Boolean(
    targetUrl && /\.(?:m?js|css)(?:[?#].*)?$/i.test(targetUrl) && isSameOriginAssetUrl(targetUrl),
  );
}

function isSameOriginAssetUrl(url: string): boolean {
  if (typeof window === "undefined" || !window.location) {
    return false;
  }

  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function installChunkErrorRecovery(options: FarmChunkRecoveryOptions = {}): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const recover = (errorLike: unknown) => {
    // A link falls back to a document navigation without the lazy router or the route table,
    // and reloading would lose the page on a mere hover.
    if (LAZY_NAVIGATION_CHUNK.test(getEventTargetAssetUrl(errorLike) ?? "")) {
      return;
    }
    if (!isChunkLoadError(errorLike)) {
      return;
    }
    if (!markRecovered(options)) {
      return;
    }

    options.onRecover?.(errorLike);
    getReload(options)();
  };

  const onError = (event: Event | ErrorEvent) => {
    // An import can handle its own failure. Reloading on its preload link would discard
    // the page before that fallback runs. An unhandled rejection still reaches us below.
    if (
      event.target instanceof HTMLLinkElement &&
      !/(?:^|\s)stylesheet(?:\s|$)/i.test(event.target.rel)
    ) {
      return;
    }
    recover(getErrorEventPayload(event));
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    recover(event.reason);
  };

  window.addEventListener("error", onError, true);
  window.addEventListener("unhandledrejection", onUnhandledRejection);

  return () => {
    window.removeEventListener("error", onError, true);
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
  };
}

function markRecovered(options: FarmChunkRecoveryOptions): boolean {
  const now = getNow(options);
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const storage = getStorage(options);
  const key = getStorageKey(options);

  if (!storage) {
    return false;
  }

  try {
    const previous = Number(storage.getItem(key));
    if (Number.isFinite(previous) && previous > 0 && now - previous < maxAgeMs) {
      return false;
    }
    storage.setItem(key, String(now));
    return true;
  } catch {
    return false;
  }
}

function getErrorEventPayload(event: Event | ErrorEvent): unknown {
  if ("error" in event && event.error) {
    return event.error;
  }
  if ("message" in event && event.message) {
    return event.message;
  }
  return event;
}

function collectErrorText(value: unknown, seen = new Set<unknown>()): string[] {
  if (value == null || seen.has(value)) {
    return [];
  }
  seen.add(value);

  if (typeof value === "string") {
    return [value];
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }
  if (typeof value !== "object") {
    return [];
  }

  const record = value as Record<string, unknown>;
  const output: string[] = [];

  for (const key of ["name", "message", "code", "type", "request", "src", "href"]) {
    const candidate = record[key];
    if (typeof candidate === "string") {
      output.push(candidate);
    }
  }

  if ("reason" in record) {
    output.push(...collectErrorText(record.reason, seen));
  }
  if ("error" in record) {
    output.push(...collectErrorText(record.error, seen));
  }

  return output;
}

function getEventTargetAssetUrl(value: unknown): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const target = (value as Event).target as
    | (EventTarget & {
        src?: string;
        href?: string;
        tagName?: string;
        type?: string;
        noModule?: boolean;
        rel?: string;
      })
    | null
    | undefined;
  if (!target || typeof target !== "object") {
    return undefined;
  }

  const tagName = typeof target.tagName === "string" ? target.tagName.toLowerCase() : "";
  // Farm's client code loads as module scripts (or `nomodule` legacy builds) and its CSS and
  // chunks as stylesheet and preload links. A classic script on the same origin, such as the
  // `/_vercel/insights/script.js` Vercel Analytics injects, is not a Farm chunk: reloading
  // cannot fix it, and it 404s on every visit off Vercel.
  if (tagName === "script") {
    if (target.type !== "module" && target.noModule !== true) return undefined;
  } else if (tagName === "link") {
    const rel = typeof target.rel === "string" ? target.rel.toLowerCase().split(/\s+/) : [];
    if (!rel.some((value) => ["stylesheet", "modulepreload", "preload"].includes(value))) {
      return undefined;
    }
  } else {
    return undefined;
  }

  return typeof target.src === "string" && target.src
    ? target.src
    : typeof target.href === "string" && target.href
      ? target.href
      : undefined;
}

function getStorage(options: FarmChunkRecoveryOptions) {
  if ("storage" in options) {
    return options.storage;
  }

  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function getStorageKey(options: FarmChunkRecoveryOptions): string {
  if (options.storageKey) {
    return options.storageKey;
  }

  const location = getLocation(options);
  return `${STORAGE_KEY_PREFIX}${location.pathname}${location.search}`;
}

function getLocation(options: FarmChunkRecoveryOptions) {
  return options.location ?? window.location;
}

function getReload(options: FarmChunkRecoveryOptions): () => void {
  if (options.reload) {
    return options.reload;
  }

  const location = getLocation(options);
  return () => location.reload();
}

function getNow(options: FarmChunkRecoveryOptions): number {
  return options.now ? options.now() : Date.now();
}
