import path from "node:path";

/**
 * What the production build in progress read and wrote, for the whole-build cache: the modules
 * its bundles loaded, the generated files it rewrote in the app, the directories its output went
 * to, and whether it prerendered pages. Only `build()` starts one. Bundles cannot tell which of two
 * overlapping builds in one process they belong to, so each is recorded in every active record and
 * a record that overlapped another is marked so no manifest trusts it.
 */
export interface FarmBuildRecord {
  readonly startedAtMs: number;
  readonly modules: Set<string>;
  readonly generatedFiles: Set<string>;
  readonly outputDirs: Set<string>;
  prerendered: boolean;
  overlapped: boolean;
}

const activeRecords = new Set<FarmBuildRecord>();

export function startFarmBuildRecord(): FarmBuildRecord {
  const record: FarmBuildRecord = {
    startedAtMs: Date.now(),
    modules: new Set(),
    generatedFiles: new Set(),
    outputDirs: new Set(),
    prerendered: false,
    overlapped: activeRecords.size > 0,
  };
  for (const other of activeRecords) other.overlapped = true;
  activeRecords.add(record);
  return record;
}

export function stopFarmBuildRecord(record: FarmBuildRecord): void {
  activeRecords.delete(record);
}

/** A module id that names a file: absolute, not virtual, without its query. */
function moduleFile(id: string): string | null {
  if (id.startsWith("\0")) return null;
  const file = id.replace(/[?#].*$/, "");
  return path.isAbsolute(file) ? path.resolve(file) : null;
}

/**
 * Records every module a bundle loaded, including ones tree shaking left out of its output.
 * Added to each bundle the production build runs; it does nothing outside a recorded build.
 */
export function farmBuildRecordPlugin() {
  return {
    name: "farm:build-record",
    buildEnd(this: { getModuleIds(): Iterable<string> }) {
      if (activeRecords.size === 0) return;
      for (const id of this.getModuleIds()) {
        const file = moduleFile(id);
        if (!file) continue;
        for (const record of activeRecords) record.modules.add(file);
      }
    },
  };
}

/** A generated declaration or client file the build rewrote inside the app. */
export function recordFarmBuildGeneratedFile(file: string): void {
  for (const record of activeRecords) record.generatedFiles.add(path.resolve(file));
}

/** A directory the build wrote its deployable output to. */
export function recordFarmBuildOutputDir(dir: string): void {
  for (const record of activeRecords) record.outputDirs.add(path.resolve(dir));
}

/** The build rendered pages to HTML, whose content can depend on data no file holds. */
export function recordFarmBuildPrerender(): void {
  for (const record of activeRecords) record.prerendered = true;
}
