import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const source = path.resolve("examples/server-components/src");

/** Edits a file for the duration of `check`. */
export async function withSource(
  file: string,
  edit: (source: string) => string,
  check: () => Promise<void>,
) {
  const target = path.join(source, file);
  const original = await readFile(target, "utf8");
  await writeFile(target, edit(original));
  // Vite's watcher reports a file once in 50 ms and drops a change that comes sooner.
  const reportsAgain = new Promise((resolve) => setTimeout(resolve, 100));
  try {
    await check();
  } finally {
    await reportsAgain;
    await writeFile(target, original);
  }
}

/** Replaces a part of a file for the duration of `check`. */
export function withEdit(file: string, from: string, to: string, check: () => Promise<void>) {
  const edit = (original: string) => {
    if (!original.includes(from)) throw new Error(`${file} does not contain ${from}`);
    return original.replace(from, to);
  };
  return withSource(file, edit, check);
}
