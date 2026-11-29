import fs from "node:fs";
import path from "node:path";

interface SnapshotEntry {
  value: unknown;
  /** The source files computing the value read. */
  files: readonly string[];
}

type SnapshotEntries = Map<string, Map<string, SnapshotEntry>>;

/**
 * What one synchronous source analysis (a hydration plan) has read, parsed and resolved. A plan
 * walks every route's import graph, and the routes of a large app share most of it (a component
 * library, its barrels, the layouts, the packages they import), so without a snapshot a plan read,
 * tokenized, parsed and resolved each shared module once per route that reaches it.
 */
let snapshot: SnapshotEntries | undefined;
// What an earlier analysis learned, which the active snapshot reads but does not add to.
let base: SnapshotEntries | undefined;
// Entries of the active snapshot that only hold for the current plan (a file that was missing).
let volatile: Array<[scope: string, key: string]> | undefined;
// The stats of the files the active plan checked for edits, by path: null for a missing file.
let planStats: Map<string, fs.Stats | null> | undefined;

// The source files read while `traceFarmSourceReads` runs, so a result can say what it depends on.
let trace: Set<string> | undefined;
// Lists of files noted whole while `traceFarmSourceReadGroups` runs (see `noteFarmSourceReads`).
let traceGroups: Set<readonly string[]> | undefined;

/**
 * @internal A path as a snapshot key: one spelling per file. On Windows, Vite hands transforms ids
 * with forward slashes while plans build paths with `path.join` (backslashes); both must find the
 * entry the other wrote. `paths` is for tests.
 */
export function farmSourceSnapshotPathKey(
  file: string,
  paths: Pick<typeof path, "resolve"> = path,
): string {
  // Plans ask for the key of the same normalized paths many times over.
  if (paths === path && path.sep === "/" && isNormalizedPosixPath(file)) return file;
  return paths.resolve(file);
}

/**
 * @internal Whether `path.posix.resolve(file)` is `file`: absolute, with no empty, `.` or `..`
 * segment and no trailing slash.
 */
export function isNormalizedPosixPath(file: string): boolean {
  if (file.charCodeAt(0) !== 47) return false;
  if (file.length === 1) return true;
  return (
    !file.endsWith("/") &&
    !file.endsWith("/.") &&
    !file.endsWith("/..") &&
    !file.includes("//") &&
    !file.includes("/./") &&
    !file.includes("/../")
  );
}

/** @internal A file's size and mtime, or `"missing"`: what tells an edit apart between two reads. */
export function getFarmSourceStamp(file: string): string {
  const stat = statFarmSourceFile(file);
  return stat ? `${stat.mtimeMs}:${stat.size}` : "missing";
}

/**
 * @internal `fs.statSync(file)`, or null when it cannot be read. While a plan runs, each file is
 * stat'ed once: the snapshot checks every file it holds for edits, and the package cache checks
 * the same package files again before it reuses their inspections. Nothing edits a package
 * while a synchronous plan runs.
 */
export function statFarmSourceFile(file: string): fs.Stats | null {
  const known = planStats?.get(file);
  if (known !== undefined) return known;
  let stat: fs.Stats | null;
  try {
    stat = fs.statSync(file, { throwIfNoEntry: false }) ?? null;
  } catch {
    stat = null;
  }
  planStats?.set(file, stat);
  return stat;
}

/**
 * @internal A snapshot the dev server keeps between plans. A replan after an edit then reads,
 * parses and resolves only what the edit changed: each entry stays while every file it read keeps
 * the size and mtime it had when the plan that read it finished. Entries keyed by source text
 * (tokens, import lists, ASTs) cannot go stale; the source text an edit replaces is dropped with
 * them, so the snapshot does not grow with every edit.
 */
export class FarmSourceSnapshotStore {
  readonly entries: SnapshotEntries = new Map();
  private readonly stamps = new Map<string, string>();

  /**
   * `tracked: false` keeps entries for a process that edits no sources while it runs, a production
   * build: nothing is stamped, so each plan does not stat every file the snapshot holds.
   */
  constructor(private readonly tracked = true) {}

  /**
   * Drops the entries that read a file changed on disk since the last plan, or one of `edited`
   * (edits the watcher reported, which a coarse mtime can miss). Returns each such file with the
   * source text the snapshot held for it, if any.
   */
  refresh(edited: Iterable<string> = []): Map<string, string | undefined> {
    const changed = new Map<string, string | undefined>();
    for (const file of edited) changed.set(file, undefined);
    for (const [file, stamp] of this.stamps) {
      if (getFarmSourceStamp(file) !== stamp) changed.set(file, undefined);
    }
    if (changed.size === 0) return changed;
    const replaced = new Set<string>();
    for (const [scope, entries] of this.entries) {
      for (const [key, entry] of entries) {
        if (!entry.files.some((file) => changed.has(file))) continue;
        entries.delete(key);
        if (scope !== "source" || typeof entry.value !== "string") continue;
        replaced.add(entry.value);
        if (changed.has(key)) changed.set(key, entry.value);
      }
    }
    for (const entries of this.entries.values()) {
      for (const source of replaced) entries.delete(source);
    }
    for (const file of changed.keys()) this.stamps.delete(file);
    return changed;
  }

  /** The source text the last plan read for `file`, if it read it. */
  peekSource(file: string): string | undefined {
    const value = this.entries.get("source")?.get(file)?.value;
    return typeof value === "string" ? value : undefined;
  }

  /** Records the stamp of every file an entry read that has none yet. */
  stamp(): void {
    if (!this.tracked) return;
    for (const entries of this.entries.values()) {
      for (const entry of entries.values()) {
        for (const file of entry.files) {
          if (!this.stamps.has(file)) this.stamps.set(file, getFarmSourceStamp(file));
        }
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.stamps.clear();
  }
}

/**
 * @internal Runs `operation`, which must be synchronous, with the analysis helpers memoizing what
 * they read and resolve until it returns. Nothing can change a file while a synchronous plan
 * runs, so it sees what it would have seen without the snapshot. With `store`, what it learned is
 * kept for the next plan.
 */
export function withFarmSourceSnapshot<T>(operation: () => T, store?: FarmSourceSnapshotStore): T {
  if (snapshot) return operation();
  const entries = store?.entries ?? new Map();
  snapshot = entries;
  volatile = [];
  planStats = new Map();
  try {
    return operation();
  } finally {
    for (const [scope, key] of volatile) entries.get(scope)?.delete(key);
    snapshot = undefined;
    volatile = undefined;
    // The plan writes client references, so the stamps of the files it read are taken afresh.
    planStats = undefined;
    store?.stamp();
  }
}

/**
 * @internal `withFarmSourceSnapshot` on top of what `store` holds: `operation` reuses its entries,
 * and what it learns besides lasts only until it returns, so the store does not grow with each
 * module a build transforms. For a process that edits no source after `store` was filled.
 */
export function withFarmSourceSnapshotOf<T>(store: FarmSourceSnapshotStore, operation: () => T): T {
  if (snapshot) return operation();
  base = store.entries;
  try {
    return withFarmSourceSnapshot(operation);
  } finally {
    base = undefined;
  }
}

/**
 * @internal `compute()`, memoized by `scope` and `key` while a snapshot is active, and computed
 * every time outside one. A memoized answer reports the files its computation read to the active
 * trace again, so a result traced inside a snapshot depends on the same files as outside one. An
 * answer `lasting` rejects (a file that was missing, an import that did not resolve) holds only for
 * the current plan: the next one asks again.
 */
export function memoizeInFarmSourceSnapshot<T>(
  scope: string,
  key: string,
  compute: () => T,
  lasting?: (value: T) => boolean,
): T {
  if (!snapshot) return compute();
  let entries = snapshot.get(scope);
  if (!entries) snapshot.set(scope, (entries = new Map()));
  const memoized = entries.get(key) ?? base?.get(scope)?.get(key);
  if (memoized) {
    if (trace) for (const file of memoized.files) trace.add(file);
    return memoized.value as T;
  }
  const { result, files } = traceFarmSourceReads(compute);
  entries.set(key, { value: result, files });
  if (lasting && !lasting(result)) volatile?.push([scope, key]);
  return result;
}

/** @internal Reports a source file an analysis read to the active trace. */
export function noteFarmSourceRead(file: string): void {
  trace?.add(file);
}

/**
 * @internal Reports every file of `files`, a list nothing changes once it is noted, to the active
 * trace. `traceFarmSourceReadGroups` keeps the list itself: every route module that imports a
 * package notes the same list of the package's files, an icon barrel's thousands of them.
 */
export function noteFarmSourceReads(files: readonly string[]): void {
  if (traceGroups) traceGroups.add(files);
  else if (trace) for (const file of files) trace.add(file);
}

/**
 * @internal Runs `operation` (synchronous) and returns the source files the analysis read while
 * it ran, nested traces included, so a caller can reuse the result while they are unchanged.
 */
export function traceFarmSourceReads<T>(operation: () => T): { result: T; files: string[] } {
  const { result, files } = traceReads(operation, false);
  return { result, files: [...files] };
}

/**
 * @internal `traceFarmSourceReads`, with the lists `noteFarmSourceReads` reported kept whole in
 * `groups` instead of copied into `files`. The files `operation` read are `files` and every file
 * of each group.
 */
export function traceFarmSourceReadGroups<T>(operation: () => T): {
  result: T;
  files: string[];
  groups: Array<readonly string[]>;
} {
  const { result, files, groups } = traceReads(operation, true);
  return { result, files: [...files], groups: [...groups!] };
}

function traceReads<T>(
  operation: () => T,
  grouped: boolean,
): { result: T; files: Set<string>; groups: Set<readonly string[]> | undefined } {
  const outer = trace;
  const outerGroups = traceGroups;
  const files = new Set<string>();
  const groups = grouped ? new Set<readonly string[]>() : undefined;
  trace = files;
  traceGroups = groups;
  try {
    return { result: operation(), files, groups };
  } finally {
    trace = outer;
    traceGroups = outerGroups;
    if (outer) {
      for (const file of files) outer.add(file);
      if (groups) for (const group of groups) noteFarmSourceReads(group);
    }
  }
}
