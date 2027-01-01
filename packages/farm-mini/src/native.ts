import { createRequire } from "node:module";
import type { Shell, WriteDocument } from "./app.js";
import { MiniError } from "./text.js";

type NativeWriter = WriteDocument<Uint8Array<ArrayBuffer>>;

function bindShell(
  shell: Shell,
  render: (
    title: string,
    description: string,
    literals: Uint8Array,
    layout: Uint32Array,
    head: string,
    body: string,
    trusted: boolean,
  ) => Uint8Array<ArrayBuffer>,
): NativeWriter {
  // Each pair gives the UTF-8 offset after a literal and the field to insert there.
  const fields = { title: 0, description: 1, headHtml: 2, bodyHtml: 3 };
  const literals = Buffer.from(shell.literals.join(""));
  const layout = new Uint32Array(shell.slots.length * 2);
  let offset = 0;
  for (const [i, slot] of shell.slots.entries()) {
    offset += Buffer.byteLength(shell.literals[i]!);
    layout[2 * i] = offset;
    layout[2 * i + 1] = fields[slot];
  }
  return (_lang, title, description, head, body, trusted) =>
    render(title, description ?? "", literals, layout, head, body, trusted);
}

export function loadWriter(name: "rust" | "blood", shell?: Shell): NativeWriter {
  const host = process.platform + "-" + process.arch;
  let render: NativeWriter;
  try {
    const addon = createRequire(import.meta.url)(`./${name}-${host}.node`);
    const method = shell ? addon.renderShell : addon.render;
    if (typeof method !== "function") throw new TypeError("Missing native render function.");
    render = shell ? bindShell(shell, method) : method;
  } catch (cause) {
    throw new MiniError(
      "WRITER_UNAVAILABLE",
      `Cannot load the ${name} writer on ${host}. Run \`pnpm --filter @farm.js/mini build:${name}\` on this host or import \`@farm.js/mini\`.`,
      { cause },
    );
  }
  return (lang, title, description, head, body, trusted) => {
    const bytes = render(lang, title, description, head, body, trusted);
    if (
      !(bytes instanceof Uint8Array) ||
      !(bytes.buffer instanceof ArrayBuffer) ||
      (!bytes.length &&
        (!shell ||
          shell.literals.some(Boolean) ||
          shell.slots.some(
            (slot) => ({ title, description, headHtml: head, bodyHtml: body })[slot],
          )))
    ) {
      throw new MiniError(
        "INVALID_OUTPUT",
        `Rebuild the ${name} writer to return UTF-8 document bytes.`,
      );
    }
    return bytes;
  };
}
