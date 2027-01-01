import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { renderFiles } from "@farm.js/mini/node";
import { site } from "./site.mjs";

const output = join(import.meta.dirname, ".farm", "site");
await rm(output, { recursive: true, force: true });
for (const [name, body] of await renderFiles(site)) {
  const file = join(output, name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, body);
}
console.log(output);
