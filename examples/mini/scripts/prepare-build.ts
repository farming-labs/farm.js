import { cp, rm } from "node:fs/promises";

// A deleted route must not survive as a compiled page on the next build.
const output = new URL("../.farm/build/", import.meta.url);
await rm(output, { recursive: true, force: true });
await cp(new URL("../src/shell.html", import.meta.url), new URL("src/shell.html", output));
