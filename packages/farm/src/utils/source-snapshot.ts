import fs from "node:fs";
import path from "node:path";

interface SnapshotEntry {
  value: unknown;
  /** The source files computing the value read directly. */
  files: readonly string[];
  /** Immutable file lists reported via `noteFarmSourceReads` while computing the value. */
  groups?: ReadonlyArray<readonly string[]>;
}

type SnapshotEntries = Map<string, Map<string, SnapshotEntry>>;

/**
 * What one synchronous source analysis (a hydration plan) has read, parsed and resolved. A plan
 * walks every route's import graph, and the routes of a large app share most of it (a component
 * library, its barrels, the layouts, the packages they import), so without a snapshot a plan read,
 * tokenized, parsed and resolved each shared module once per route that reaches it.
 */
let snapshot: SnapshotEntries | undefined;
// Entries an overlay can read from an earlier analysis.
let base: SnapshotEntries | undefined;
// Entries of the active snapshot that only hold for the current plan (a file that was missing).
let volatile: Array<[scope: string, key: string]> | undefined;
// Whether the active snapshot tracks file edits (dev server) vs stays immutable for a build.
let snapshotTracked = true;

const EMPTY_FILES: readonly string[] = [];

// The source files read while `traceFarmSourceReads` runs, so a result can say what it depends on.
let traceActive = false;
let trace: Set<string> | undefined;
// Lists of files noted whole while `traceFarmSourceReadGroups` runs (see `noteFarmSourceReads`).
let traceGrouped = false;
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
  const len = file.length;
  if (len === 0 || file.charCodeAt(0) !== 47) return false;
  if (len === 1) return true;
  if (file.charCodeAt(len - 1) === 47) return false;
  let idx = 0;
  while (idx !== -1) {
    const next = idx + 1;
    const c1 = file.charCodeAt(next);
    if (c1 === 47) return false;
    if (c1 === 46) {
      if (next + 1 === len) return false;
      const c2 = file.charCodeAt(next + 1);
      if (c2 === 47) return false;
      if (c2 === 46 && (next + 2 === len || file.charCodeAt(next + 2) === 47)) {
        return false;
      }
    }
    idx = file.indexOf("/", next);
  }
  return true;
}

/** @internal A file's size and mtime, or `"missing"`: what tells an edit apart between two reads. */
export function getFarmSourceStamp(file: string): string {
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return stat ? `${stat.mtimeMs}:${stat.size}` : "missing";
  } catch {
    return "missing";
  }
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
  constructor(readonly tracked = true) {}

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
    const groupChanged = new Map<readonly string[], boolean>();
    const hasChangedGroup = (groups: ReadonlyArray<readonly string[]> | undefined): boolean => {
      if (!groups) return false;
      for (let i = 0; i < groups.length; i++) {
        const group = groups[i]!;
        let hit = groupChanged.get(group);
        if (hit === undefined) {
          hit = false;
          for (let j = 0; j < group.length; j++) {
            if (changed.has(group[j]!)) {
              hit = true;
              break;
            }
          }
          groupChanged.set(group, hit);
        }
        if (hit) return true;
      }
      return false;
    };
    for (const [scope, entries] of this.entries) {
      for (const [key, entry] of entries) {
        if (!entry.files.some((file) => changed.has(file)) && !hasChangedGroup(entry.groups)) {
          continue;
        }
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
    const value = this.entries.get("source")?.get(farmSourceSnapshotPathKey(file))?.value;
    return typeof value === "string" ? value : undefined;
  }

  /** Records the stamp of every file an entry read that has none yet. */
  stamp(): void {
    if (!this.tracked) return;
    const stampedGroups = new Set<readonly string[]>();
    for (const entries of this.entries.values()) {
      for (const entry of entries.values()) {
        for (let i = 0; i < entry.files.length; i++) {
          const file = entry.files[i]!;
          if (!this.stamps.has(file)) this.stamps.set(file, getFarmSourceStamp(file));
        }
        if (entry.groups) {
          for (let i = 0; i < entry.groups.length; i++) {
            const group = entry.groups[i]!;
            if (stampedGroups.has(group)) continue;
            stampedGroups.add(group);
            for (let j = 0; j < group.length; j++) {
              const file = group[j]!;
              if (!this.stamps.has(file)) this.stamps.set(file, getFarmSourceStamp(file));
            }
          }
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
 * What an immutable build's transforms share once one of them learns it: answers keyed by a
 * package, a path or an export rather than by the importer, each a short string or a small
 * object. Every module that imports a package asks them again with the same key: the package's
 * manifest, directory and real path, which file an extensionless path names, and whether the
 * package's entry exports a name from a `"use client"` module. The app's import aliases, each
 * route module's root inference, the file each relative import names and each package client
 * reference the build wrote are asked again by every plan, and hold for the whole build
 * (`isFarmBuildSourceSnapshot`).
 */
const BUILD_TRANSFORM_SHARED_SCOPES = [
  "package-manifest",
  "package-directory",
  "package-lookup",
  "realpath",
  "source-candidate",
  "export-kind",
  "project-aliases",
  "route-owner-inference",
  "resolve-relative",
  "client-reference-file",
] as const;

/**
 * @internal Runs `operation`, which must be synchronous, with the analysis helpers memoizing what
 * they read and resolve until it returns. Nothing can change a file while a synchronous plan
 * runs, so it sees what it would have seen without the snapshot. With `store`, what it learned is
 * kept for the next plan.
 */
export function withFarmSourceSnapshot<T>(operation: () => T, store?: FarmSourceSnapshotStore): T {
  if (snapshot) return operation();
  const entries: SnapshotEntries = store && !base ? store.entries : new Map();
  if (base && store && !store.tracked) {
    // A package may first appear in a transform. Share what every later transform asks again,
    // without retaining each importer's resolution, source or parse tree. Volatile misses leave
    // these maps on return.
    for (const scope of BUILD_TRANSFORM_SHARED_SCOPES) {
      let shared = base.get(scope);
      if (!shared) {
        shared = new Map();
        base.set(scope, shared);
      }
      entries.set(scope, shared);
    }
  }
  snapshot = entries;
  volatile = [];
  snapshotTracked = store ? store.tracked : true;
  try {
    return operation();
  } finally {
    for (const [scope, key] of volatile) entries.get(scope)?.delete(key);
    snapshot = undefined;
    volatile = undefined;
    snapshotTracked = true;
    if (!base) store?.stamp();
  }
}

/** @internal Whether a source snapshot is currently active on this call stack. */
export function hasActiveFarmSourceSnapshot(): boolean {
  return snapshot !== undefined;
}

/**
 * @internal Whether the active snapshot is an immutable build's: no source changes until the build
 * ends, so an answer the dev server checks again in each plan (its files' stamps) lasts for the
 * build. A `lasting` predicate for such answers.
 */
export function isFarmBuildSourceSnapshot(): boolean {
  return snapshot !== undefined && !snapshotTracked;
}

/**
 * @internal `withFarmSourceSnapshot` on top of what `store` holds: `operation` reuses its entries,
 * and keeps only successful package manifests across transforms in an immutable build.
 */
export function withFarmSourceSnapshotOf<T>(store: FarmSourceSnapshotStore, operation: () => T): T {
  if (snapshot) return operation();
  base = store.entries;
  try {
    return withFarmSourceSnapshot(operation, store);
  } finally {
    base = undefined;
  }
}

/**
 * @internal Runs `operation` (synchronous) on what `store` holds, outside any active snapshot or
 * trace: it reuses the store's entries and keeps nothing it learns besides. For a check of source
 * text no plan reads again, such as an edited file's text before the edit, whose parses would
 * otherwise stay in the store for good.
 */
export function withFarmSourceSnapshotAside<T>(
  store: FarmSourceSnapshotStore | undefined,
  operation: () => T,
): T {
  const saved = {
    snapshot,
    base,
    volatile,
    snapshotTracked,
    traceActive,
    trace,
    traceGrouped,
    traceGroups,
  };
  snapshot = volatile = trace = traceGroups = undefined;
  base = store?.entries;
  snapshotTracked = true;
  traceActive = traceGrouped = false;
  try {
    return withFarmSourceSnapshot(operation);
  } finally {
    ({ snapshot, base, volatile, snapshotTracked, traceActive, trace, traceGrouped, traceGroups } =
      saved);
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
  shouldCache?: (value: T) => boolean,
): T {
  const currentSnapshot = snapshot;
  if (!currentSnapshot) return compute();
  let entries = currentSnapshot.get(scope);
  let memoized = entries?.get(key);
  if (memoized === undefined && base !== undefined) {
    memoized = base.get(scope)?.get(key);
  }
  if (memoized !== undefined) {
    if (traceActive) {
      if (memoized.files.length > 0) noteFarmSourceReads(memoized.files);
      if (memoized.groups) {
        for (let i = 0; i < memoized.groups.length; i++) {
          noteFarmSourceReads(memoized.groups[i]!);
        }
      }
    }
    return memoized.value as T;
  }
  const { result, files, groups } = traceReads(compute, true);
  if (!shouldCache || shouldCache(result)) {
    if (!entries) {
      entries = new Map();
      currentSnapshot.set(scope, entries);
    }
    const recordedFiles = files ? [...files] : EMPTY_FILES;
    const recordedGroups = groups && groups.size > 0 ? [...groups] : undefined;
    entries.set(
      key,
      recordedGroups
        ? { value: result, files: recordedFiles, groups: recordedGroups }
        : { value: result, files: recordedFiles },
    );
    if (lasting && !lasting(result)) volatile?.push([scope, key]);
  }
  return result;
}

/**
 * @internal Whether `directory` has a `node_modules` entry, checked once per plan. A package lookup
 * walks up from each importer's directory, and most directories on the way (every route's folder)
 * have none, so one check answers every package and every importer below it.
 */
export function hasFarmNodeModulesDirectory(directory: string): boolean {
  return memoizeInFarmSourceSnapshot(
    "node-modules-directory",
    farmSourceSnapshotPathKey(directory),
    () => fs.existsSync(path.join(directory, "node_modules")),
    () => false,
  );
}

function isBuildPackageManifest(value: unknown): boolean {
  return !snapshotTracked && value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @internal Only a successful read in the current immutable build establishes presence. */
export function hasFarmPackageManifest(file: string): boolean {
  const manifests = !snapshotTracked && snapshot && snapshot.get("package-manifest");
  const entry = manifests && manifests.get(farmSourceSnapshotPathKey(file));
  return (entry && isBuildPackageManifest(entry.value)) || fs.existsSync(file);
}

/**
 * @internal Read and parse a package.json once per immutable build or dev plan. Callers share
 * the object and must not change it. Returns null when the file is missing or not JSON.
 */
export function readFarmPackageManifest(file: string): Record<string, any> | null {
  const key = farmSourceSnapshotPathKey(file);
  return memoizeInFarmSourceSnapshot<Record<string, any> | null>(
    "package-manifest",
    key,
    () => {
      try {
        const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!snapshotTracked) noteFarmSourceRead(key);
        return manifest;
      } catch {
        return null;
      }
    },
    isBuildPackageManifest,
  );
}

/**
 * A directory's listing as this process last read it, kept with the directory's stamp. Adding,
 * removing or renaming an entry changes the directory's mtime, so while the stamp holds a stat
 * answers in place of a new listing: the dev server's scans (routes, route types, middleware,
 * server packages) each walk the whole app at startup and again after edits, and a build walks
 * its inputs as it starts, plans and ends.
 */
const stampedDirectoryListings = new Map<string, { stamp: string; entries: fs.Dirent[] }>();

/**
 * How long after its last change a directory's stamp is trusted: a filesystem that keeps coarse
 * mtimes (a second, or two on FAT) gives an entry added within the same tick the stamp the listing
 * had. Git calls such an entry racily clean, and reads it again the same way.
 */
const RACY_DIRECTORY_MS = 2000;

/**
 * @internal `fs.readdirSync(dir, { withFileTypes: true })`, or null when it fails, reused while the
 * directory's stamp holds (`stat`, when the caller has it). Callers share the array and must not
 * mutate it.
 */
export function readFarmStampedDirectoryEntries(dir: string, known?: fs.Stats): fs.Dirent[] | null {
  const key = farmSourceSnapshotPathKey(dir);
  let stat = known;
  if (!stat) {
    try {
      stat = fs.statSync(dir, { throwIfNoEntry: false });
    } catch {
      stat = undefined;
    }
  }
  const stamp = stat?.isDirectory()
    ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`
    : undefined;
  const cached = stampedDirectoryListings.get(key);
  if (cached && cached.stamp === stamp) return cached.entries;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    stampedDirectoryListings.delete(key);
    return null;
  }
  // The stamp is taken before the listing, so a change while it is read changes the stamp too.
  if (stamp && Date.now() - stat!.mtimeMs > RACY_DIRECTORY_MS) {
    stampedDirectoryListings.set(key, { stamp, entries });
  } else {
    stampedDirectoryListings.delete(key);
  }
  return entries;
}

/**
 * @internal A directory's entries (`fs.readdirSync(dir, { withFileTypes: true })`), memoized
 * while a snapshot is active. Production build snapshots (`tracked: false`) keep non-null
 * listings across discovery, type generation, and bundle scans. A listing is also reused while
 * its directory's stamp holds (`readFarmStampedDirectoryEntries`): across a dev server's plans
 * and scans, and from the walk a build makes of its inputs as it starts. Callers share the array
 * and must not mutate it.
 */
export function readFarmDirectoryEntries(dir: string): readonly fs.Dirent[] | null {
  if (!snapshot) return readFarmStampedDirectoryEntries(dir);
  return memoizeInFarmSourceSnapshot(
    "directory-entries",
    farmSourceSnapshotPathKey(dir),
    () => readFarmStampedDirectoryEntries(dir),
    (entries) => entries !== null && !snapshotTracked,
  );
}

/**
 * @internal Reads `file` as UTF-8, reusing an active snapshot's `"source"` entry if already read
 * (and caching it for the snapshot otherwise). Returns `null` when the file is missing or
 * unreadable.
 */
export function readFarmSnapshotSource(file: string): string | null {
  if (!file) return null;
  const key = farmSourceSnapshotPathKey(file);
  return memoizeInFarmSourceSnapshot(
    "source",
    key,
    () => {
      try {
        const content = fs.readFileSync(file, "utf8");
        noteFarmSourceRead(key);
        return content;
      } catch {
        return null;
      }
    },
    (content) => content !== null,
  );
}

/** @internal Reports a source file an analysis read to the active trace. */
export function noteFarmSourceRead(file: string): void {
  if (!traceActive) return;
  if (!trace) trace = new Set();
  trace.add(file);
}

/**
 * @internal Reports every file of `files`, a list nothing changes once it is noted, to the active
 * trace. `traceFarmSourceReadGroups` keeps the list itself: every route module that imports a
 * package notes the same list of the package's files, an icon barrel's thousands of them.
 */
export function noteFarmSourceReads(files: readonly string[]): void {
  if (!traceActive || files.length === 0) return;
  if (traceGrouped) {
    if (!traceGroups) traceGroups = new Set();
    traceGroups.add(files);
  } else {
    if (!trace) trace = new Set();
    for (let i = 0; i < files.length; i++) trace.add(files[i]!);
  }
}

/**
 * @internal Runs `operation` (synchronous) and returns the source files the analysis read while
 * it ran, nested traces included, so a caller can reuse the result while they are unchanged.
 */
export function traceFarmSourceReads<T>(operation: () => T): { result: T; files: string[] } {
  const { result, files } = traceReads(operation, false);
  return { result, files: files ? [...files] : [] };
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
  return {
    result,
    files: files ? [...files] : [],
    groups: groups ? [...groups] : [],
  };
}

function traceReads<T>(
  operation: () => T,
  grouped: boolean,
): { result: T; files: Set<string> | undefined; groups: Set<readonly string[]> | undefined } {
  const outerActive = traceActive;
  const outer = trace;
  const outerGrouped = traceGrouped;
  const outerGroups = traceGroups;
  traceActive = true;
  trace = undefined;
  traceGrouped = grouped;
  traceGroups = undefined;
  let files: Set<string> | undefined;
  let groups: Set<readonly string[]> | undefined;
  try {
    const result = operation();
    files = trace;
    groups = traceGroups;
    return { result, files, groups };
  } finally {
    traceActive = outerActive;
    trace = outer;
    traceGrouped = outerGrouped;
    traceGroups = outerGroups;
    if (outerActive) {
      if (files) {
        if (!trace) trace = new Set();
        for (const file of files) trace.add(file);
      }
      if (groups) {
        for (const group of groups) noteFarmSourceReads(group);
      }
    }
  }
}
