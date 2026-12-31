import { createHash, hash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DefaultSerializer, deserialize } from "node:v8";
import { readFarmBuildCacheMode } from "./cache-mode";

export interface PrerenderDataReader {
  /** Read a declared input during compilation. Binary data belongs to the caller. */
  readFile(file: string): Buffer;
  readFile(file: string, encoding: "utf8"): string;
}

export interface PrerenderDataOptions<T> {
  /** A trusted local directory outside the output, dedicated to this compiler. */
  cacheDir: string;
  /** Version the compiler and all non-file inputs, such as the locale. */
  key: string;
  /** List every input, including the compiler source, in a stable order. */
  inputs: () => readonly string[];
  /** A deterministic compiler returning plain, V8-serializable data. */
  build: (reader: PrerenderDataReader) => T | Promise<T>;
}

// Bound the extra live data even when the input list includes large downloads.
const MAX_RETAINED_BYTES = 8 * 1024 * 1024;
type InputFiles = Map<string, Buffer | undefined>;

function fingerprint(key: string, inputs: readonly string[], retain?: InputFiles): Buffer {
  if (!inputs.length)
    throw new Error("List the source files in `inputs` before caching prerender data.");
  const files = inputs.map((name) => resolve(name));
  const digest = createHash("sha256").update(
    JSON.stringify([1, process.version, process.platform, process.arch, key, files]),
  );
  // Fixed-width digests keep file boundaries significant even when the concatenated bytes match.
  let available = MAX_RETAINED_BYTES;
  for (const file of files) {
    const bytes = readFileSync(file);
    digest.update(hash("sha256", bytes, "buffer"));
    if (retain) {
      const keep = bytes.length <= available;
      retain.set(file, keep ? bytes : undefined);
      if (keep) available -= bytes.length;
    }
  }
  return digest.digest();
}

async function compile<T>(build: PrerenderDataOptions<T>["build"], files: InputFiles): Promise<T> {
  function readFile(file: string): Buffer;
  function readFile(file: string, encoding: "utf8"): string;
  function readFile(file: string, encoding?: "utf8"): string | Buffer {
    if (!files.size) throw new Error("Use `readFile` only during the prerender build callback.");
    const path = resolve(file);
    if (!files.has(path)) throw new Error(`Add "${file}" to \`inputs\` before reading it.`);
    const bytes = files.get(path);
    if (!bytes) return readFileSync(path, encoding);
    return encoding ? bytes.toString(encoding) : Buffer.from(bytes);
  }
  try {
    return await build({ readFile });
  } finally {
    files.clear();
  }
}

function checksum(stamp: Buffer, data: Buffer): Buffer {
  return createHash("sha256").update(stamp).update(data).digest();
}

function readEntry(file: string, stamp: Buffer): Buffer | undefined {
  let entry: Buffer;
  try {
    entry = readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const data = entry.subarray(stamp.length);
  if (!entry.subarray(0, stamp.length).equals(checksum(stamp, data))) return undefined;
  return data;
}

/** Reuse deterministic build inputs across clean builds. The bundler still writes the full site. */
export async function cachePrerenderData<T>({
  cacheDir,
  key,
  inputs,
  build,
}: PrerenderDataOptions<T>): Promise<T> {
  if (readFarmBuildCacheMode() === "off") return build({ readFile: readFileSync });
  if (!key) throw new Error("Set `key` to a compiler version before caching prerender data.");
  const file = join(cacheDir, "prerender-data.bin");
  const files: InputFiles = new Map();
  const stamp = fingerprint(key, inputs(), files);
  const cached = readEntry(file, stamp);
  if (cached) return deserialize(cached);

  const result = await compile(build, files);
  if (!stamp.equals(fingerprint(key, inputs()))) {
    throw new Error("Prerender inputs changed during compilation. Run the build again.");
  }
  // Reserve the checksum header so saving a large site needs no second payload-sized buffer.
  const writer = new DefaultSerializer();
  writer.writeRawBytes(Buffer.alloc(stamp.length));
  writer.writeHeader();
  writer.writeValue(result);
  const entry = writer.releaseBuffer();
  checksum(stamp, entry.subarray(stamp.length)).copy(entry);
  mkdirSync(cacheDir, { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, entry, { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return result;
}
