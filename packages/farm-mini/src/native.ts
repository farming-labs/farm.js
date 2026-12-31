import { createRequire } from "node:module";
import { MiniError, type WriteDocument } from "./app.js";

type NativeWriter = WriteDocument<Uint8Array<ArrayBuffer>>;

export function loadWriter(name: "rust" | "blood"): NativeWriter {
  const host = process.platform + "-" + process.arch;
  let render: NativeWriter;
  try {
    const addon = createRequire(import.meta.url)(`./${name}-${host}.node`);
    if (typeof addon.render !== "function") throw new TypeError("Missing native render function.");
    render = addon.render;
  } catch (cause) {
    throw new MiniError(
      "WRITER_UNAVAILABLE",
      `Cannot load the ${name} writer on ${host}. Run \`pnpm --filter @farm.js/mini build:${name}\` on this host or import \`@farm.js/mini/js\`.`,
      { cause },
    );
  }
  return (lang, title, description, head, body, trusted) => {
    const bytes = render(lang, title, description, head, body, trusted);
    if (!(bytes instanceof Uint8Array) || !bytes.length || !(bytes.buffer instanceof ArrayBuffer)) {
      throw new MiniError(
        "INVALID_OUTPUT",
        `Rebuild the ${name} writer to return UTF-8 document bytes.`,
      );
    }
    return bytes;
  };
}
