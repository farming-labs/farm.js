import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ClientModuleHydrationPlan } from "./client-component";
import { FARM_VERSION } from "../version";

/** A path's identity when it was stamped: absolute path, size, mtimeMs, ctimeMs. */
type PathStamp = [path: string, size: number, mtimeMs: number, ctimeMs: number];

interface StoredRoutePlanEntry {
  planKey: string;
  plan: ClientModuleHydrationPlan;
  /** Indexes into the stored path table for every source file read by this plan. */
  files: number[];
  /** Indexes into the stored path table for every parent directory of those files. */
  directories: number[];
}

interface StoredRoutePlanCache {
  schema: number;
  farm: string;
  envHash: string;
  paths: PathStamp[];
  entries: Record<string, StoredRoutePlanEntry>;
}

export interface RestoredRouteHydrationPlan {
  plan: ClientModuleHydrationPlan;
  files: Set<string>;
  /** Verified `mtimeMs:size` (or `"missing"`) stamps for every file in `files`. */
  fileStamps: Map<string, string>;
  planKey: string;
}

/** Bump whenever hydration plan semantics or this file's shape change. */
const SCHEMA_VERSION = 3;

const ENV_PROJECT_FILES = [
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
  "farm.config.ts",
  "farm.config.mts",
  "farm.config.mjs",
  "farm.config.js",
  "farm.config.cjs",
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];

const ENV_NODE_MODULES_SENTINELS = [
  path.join("node_modules", ".modules.yaml"),
  path.join("node_modules", ".package-lock.json"),
  path.join("node_modules", ".pnpm", "lock.yaml"),
];

/** @internal Where builds and the dev server keep route hydration plans between runs. */
export function resolveRouteHydrationPlanCacheFile(root: string, distDir: string): string {
  return path.resolve(root, distDir, "cache", "route-hydration-plans.json");
}

const CHANGED_DURING_PLAN_MARGIN_MS = 2_000;

function stampPath(target: string, kind: "file" | "directory"): PathStamp | undefined {
  try {
    const stat = fs.statSync(target, { throwIfNoEntry: false });
    if (!stat) return [target, -1, -1, -1];
    if (kind === "file" ? !stat.isFile() : !stat.isDirectory()) return undefined;
    return [target, stat.size, stat.mtimeMs, stat.ctimeMs];
  } catch {
    return undefined;
  }
}

function stampAnyPath(target: string): string {
  try {
    const stat = fs.statSync(target, { throwIfNoEntry: false });
    if (!stat) return "missing";
    return `${stat.isDirectory() ? "d" : "f"}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch {
    return "missing";
  }
}

/**
 * The packages a `node_modules` directory holds, by name, and where each linked one points. The
 * directory's own modification time is not a fingerprint: the first dev server run creates Vite's
 * `node_modules/.vite`, which would discard everything that run persisted. A package name never
 * starts with a dot, so tool caches (`.vite`, `.cache`) are left out; installs that keep the names
 * rewrite the lockfiles and package manager sentinels hashed beside this. A link's target is part
 * of the stamp because `bun link` repoints one without touching either.
 */
function stampInstalledPackages(dir: string): string {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return "missing";
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@") && entry.isDirectory()) {
      names.push(`${entry.name}/{${stampInstalledPackages(path.join(dir, entry.name))}}`);
    } else if (entry.isSymbolicLink()) {
      names.push(`${entry.name}@${readLinkTarget(path.join(dir, entry.name))}`);
    } else {
      names.push(entry.name);
    }
  }
  return names.sort().join(",");
}

function readLinkTarget(link: string): string {
  try {
    return fs.readlinkSync(link);
  } catch {
    return "";
  }
}

/**
 * Compute a fast fingerprint covering project config, resolver settings, lockfiles, and
 * `node_modules` sentinels up to the workspace root so any dependency or config change
 * invalidates persisted route hydration plans.
 */
export function computeRouteHydrationPlanEnvHash(projectRoot: string, contextKey: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(`schema:${SCHEMA_VERSION}\nfarm:${FARM_VERSION}\nctx:${contextKey}\n`);

  const rootsToCheck: string[] = [];
  let dir = path.resolve(projectRoot);
  for (let depth = 0; depth < 6; depth++) {
    rootsToCheck.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    // Stop walking once we pass a workspace/monorepo root marker.
    if (
      depth > 0 &&
      (fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) ||
        fs.existsSync(path.join(dir, ".git")))
    ) {
      break;
    }
    dir = parent;
  }

  for (const rootDir of rootsToCheck) {
    for (const rel of ENV_PROJECT_FILES) {
      const full = path.join(rootDir, rel);
      hash.update(`${full}=${stampAnyPath(full)}\n`);
    }
    const modules = path.join(rootDir, "node_modules");
    hash.update(`${modules}=${stampInstalledPackages(modules)}\n`);
    for (const rel of ENV_NODE_MODULES_SENTINELS) {
      const full = path.join(rootDir, rel);
      hash.update(`${full}=${stampAnyPath(full)}\n`);
    }
  }

  return hash.digest("hex");
}

function cloneHydrationPlan(plan: ClientModuleHydrationPlan): ClientModuleHydrationPlan {
  return {
    ...plan,
    isolatedBoundaries: plan.isolatedBoundaries.map((boundary) => ({ ...boundary })),
    ...(plan.staticPackageBoundaries
      ? { staticPackageBoundaries: [...plan.staticPackageBoundaries] }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPathStamp(value: unknown): value is PathStamp {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    typeof value[0] === "string" &&
    path.isAbsolute(value[0]) &&
    value.slice(1).every((part) => typeof part === "number" && Number.isFinite(part))
  );
}

function isIndexList(value: unknown, count: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((index) => Number.isSafeInteger(index) && index >= 0 && index < count)
  );
}

function isStoredEntry(value: unknown, pathCount: number): value is StoredRoutePlanEntry {
  if (!isRecord(value) || typeof value.planKey !== "string" || !isRecord(value.plan)) {
    return false;
  }
  const plan = value.plan;
  return (
    typeof plan.isClientComponent === "boolean" &&
    typeof plan.shouldHydrate === "boolean" &&
    typeof plan.mode === "string" &&
    Array.isArray(plan.isolatedBoundaries) &&
    isIndexList(value.files, pathCount) &&
    isIndexList(value.directories, pathCount)
  );
}

/**
 * Persistent disk cache for `RouteManager` hydration plans. Each entry records every source file
 * (including resolved real paths of linked workspace packages) and parent directory it read, and
 * is reused on a subsequent `farm dev` or `farm build` startup only when the global resolver
 * environment hash and every recorded file and directory stamp still match.
 */
export class RouteHydrationPlanDiskCache {
  private envHash = "";
  private storedPaths: PathStamp[] = [];
  private storedEntries = new Map<string, StoredRoutePlanEntry>();
  private readonly unchangedPaths = new Map<number, boolean>();
  private readonly verifiedFileStamps = new Map<string, PathStamp>();
  private dirty = false;

  constructor(private readonly file: string) {}

  load(envHash: string): void {
    this.envHash = envHash;
    this.storedPaths = [];
    this.storedEntries.clear();
    this.unchangedPaths.clear();
    this.verifiedFileStamps.clear();
    this.dirty = false;

    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      this.dirty = true;
      return;
    }

    if (
      !isRecord(raw) ||
      raw.schema !== SCHEMA_VERSION ||
      raw.farm !== FARM_VERSION ||
      raw.envHash !== envHash ||
      !Array.isArray(raw.paths) ||
      !raw.paths.every(isPathStamp) ||
      !isRecord(raw.entries)
    ) {
      this.dirty = true;
      return;
    }

    this.storedPaths = raw.paths;
    for (const [key, entry] of Object.entries(raw.entries)) {
      if (isStoredEntry(entry, this.storedPaths.length)) {
        this.storedEntries.set(key, entry);
      } else {
        this.dirty = true;
      }
    }
  }

  /**
   * Look up a persisted plan for `key` and `planKey`, verifying every file and parent directory
   * stamp. Shared files and directories are stat'd at most once per load.
   */
  restore(key: string, planKey: string): RestoredRouteHydrationPlan | undefined {
    const entry = this.storedEntries.get(key);
    if (!entry) {
      this.dirty = true;
      return undefined;
    }
    if (entry.planKey !== planKey) {
      this.dirty = true;
      return undefined;
    }

    const files = new Set<string>();
    const fileStamps = new Map<string, string>();
    for (const index of entry.files) {
      if (!this.isPathUnchanged(index, "file")) {
        this.dirty = true;
        return undefined;
      }
      const stamp = this.storedPaths[index]!;
      files.add(stamp[0]);
      fileStamps.set(stamp[0], stamp[1] === -1 ? "missing" : `${stamp[2]}:${stamp[1]}`);
      this.verifiedFileStamps.set(stamp[0], stamp);
    }
    for (const index of entry.directories) {
      if (!this.isPathUnchanged(index, "directory")) {
        this.dirty = true;
        return undefined;
      }
    }

    return {
      plan: cloneHydrationPlan(entry.plan),
      files,
      fileStamps,
      planKey: entry.planKey,
    };
  }

  markDirty(): void {
    this.dirty = true;
  }

  /**
   * Persist the current set of computed/restored plans atomically if anything changed or if the
   * stored file had stale keys that are no longer part of the app.
   */
  persistSync(
    ownerPlans: ReadonlyMap<
      string,
      {
        plan: ClientModuleHydrationPlan;
        files: ReadonlySet<string>;
        planKey?: string;
        plannedAt?: number;
      }
    >,
    options?: {
      /**
       * Resolved paths written deterministically by Farm.js itself during this plan (e.g.
       * `.farm/client-references/...`). They are still stamped so later deletions or edits
       * invalidate the entry, but their fresh mtime is not treated as a racing user edit.
       */
      exemptRecentFiles?: ReadonlySet<string>;
    },
  ): void {
    if (!this.envHash) return;
    if (!this.dirty && ownerPlans.size === this.storedEntries.size) {
      let allSameKeys = true;
      for (const key of ownerPlans.keys()) {
        if (!this.storedEntries.has(key)) {
          allSameKeys = false;
          break;
        }
      }
      if (allSameKeys) return;
    }

    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
    } catch {
      return;
    }

    const paths: PathStamp[] = [];
    // Keyed by the path itself, one map per kind: routes share most of their files, so each path
    // is looked up once per route that read it, tens of thousands of times in a large app. A
    // `${kind}:${path}` key would build and hash a new string on every lookup.
    const fileIndexes = new Map<string, number>();
    const directoryIndexes = new Map<string, number>();
    const fileStampCache = new Map<string, PathStamp | undefined>();
    const directoryStampCache = new Map<string, PathStamp | undefined>();
    const exemptRecentFiles = options?.exemptRecentFiles;

    const getStamp = (target: string, kind: "file" | "directory"): PathStamp | undefined => {
      const stampCache = kind === "file" ? fileStampCache : directoryStampCache;
      let stamp = stampCache.get(target);
      if (stamp === undefined && !stampCache.has(target)) {
        stamp = stampPath(target, kind);
        stampCache.set(target, stamp);
      }
      return stamp;
    };

    const internStamp = (stamp: PathStamp, kind: "file" | "directory"): number => {
      const pathIndexes = kind === "file" ? fileIndexes : directoryIndexes;
      let index = pathIndexes.get(stamp[0]);
      if (index === undefined) {
        index = paths.push(stamp) - 1;
        pathIndexes.set(stamp[0], index);
      }
      return index;
    };

    const entries: Record<string, StoredRoutePlanEntry> = {};
    for (const [key, entry] of ownerPlans) {
      if (!entry.planKey) continue;
      // Do not persist plans that reported an error; recompute them so diagnostics stay fresh.
      if (entry.plan.islandsError) continue;

      const fileStamps: PathStamp[] = [];
      const dirSet = new Set<string>();
      let valid = true;
      for (const file of entry.files) {
        const stamp = getStamp(file, "file");
        if (!stamp) {
          valid = false;
          break;
        }
        // Stamps are taken now, after planning. A file saved since the plan began reading may
        // have been read before the save, so its new stamp would vouch for a plan of the old
        // contents: leave the plan out, and the next run plans it again. A save sets the
        // modification time to the time of the save; the margin covers filesystems that round it
        // down to the second or two. Files Farm.js itself just generated during this plan, or
        // files whose current stamp still matches the one already verified from the previous
        // persisted cache, did not race the plan.
        if (
          entry.plannedAt !== undefined &&
          stamp[1] !== -1 &&
          stamp[2] >= entry.plannedAt - CHANGED_DURING_PLAN_MARGIN_MS &&
          !exemptRecentFiles?.has(file)
        ) {
          const verified = this.verifiedFileStamps.get(file);
          const matchesVerified =
            verified !== undefined &&
            verified[1] === stamp[1] &&
            verified[2] === stamp[2] &&
            verified[3] === stamp[3];
          if (!matchesVerified) {
            valid = false;
            break;
          }
        }
        fileStamps.push(stamp);
        // A missing optional file (e.g. `jsconfig.json`) is tracked directly by its `[-1,-1,-1]`
        // sentinel, so creating it invalidates the entry without pinning unrelated sibling files
        // in `projectRoot`.
        if (stamp[1] !== -1) {
          dirSet.add(path.dirname(file));
        }
      }
      if (!valid) continue;

      const dirStamps: PathStamp[] = [];
      for (const dir of dirSet) {
        const stamp = getStamp(dir, "directory");
        if (!stamp) {
          valid = false;
          break;
        }
        dirStamps.push(stamp);
      }
      if (!valid) continue;

      // Commit path table entries only after the entry is accepted so skipped entries never
      // leave orphaned path stamps in the persisted JSON.
      entries[key] = {
        planKey: entry.planKey,
        plan: cloneHydrationPlan(entry.plan),
        files: fileStamps.map((stamp) => internStamp(stamp, "file")),
        directories: dirStamps.map((stamp) => internStamp(stamp, "directory")),
      };
    }

    const payload: StoredRoutePlanCache = {
      schema: SCHEMA_VERSION,
      farm: FARM_VERSION,
      envHash: this.envHash,
      paths,
      entries,
    };

    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(payload));
      fs.renameSync(temporary, this.file);
      this.dirty = false;
    } catch {
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
  }

  private isPathUnchanged(index: number, kind: "file" | "directory"): boolean {
    const cached = this.unchangedPaths.get(index);
    if (cached !== undefined) return cached;
    const expected = this.storedPaths[index]!;
    const current = stampPath(expected[0], kind);
    const unchanged =
      current !== undefined &&
      current[1] === expected[1] &&
      current[2] === expected[2] &&
      current[3] === expected[3];
    this.unchangedPaths.set(index, unchanged);
    return unchanged;
  }
}
