import type { Shell, WriteDocument } from "./app.js";
import { loadJsWriter } from "./js-writer.js";
import { escapeText, text } from "./text.js";

const encoder = new TextEncoder();
type NodeWriter = WriteDocument<Buffer<ArrayBuffer>>;

// Reserve the shell around the article so the encoder writes into the final document.
export function utf8(value: string, before = 0, after = 0): Buffer<ArrayBuffer> {
  if (value.length < 256 || value.length > 64 * 1024) {
    const bytes = Buffer.alloc(before + Buffer.byteLength(value) + after);
    bytes.write(value, before);
    return bytes;
  }

  const capacity = value.length + 256;
  const bytes = Buffer.alloc(before + capacity + after);
  const { read, written } = encoder.encodeInto(value, bytes.subarray(before, before + capacity));
  if (read === value.length) return bytes.subarray(0, before + written + after);

  // encodeInto stops before a complete code point, so only the suffix needs sizing.
  const tail = value.slice(read);
  const result = Buffer.alloc(before + written + Buffer.byteLength(tail) + after);
  bytes.copy(result, before, before, before + written);
  result.write(tail, before + written);
  return result;
}

function validateHtml(html: string, document: Buffer) {
  // Scan the source only if the bytes could hide a NUL or an unpaired surrogate, which encodes
  // as EF BF BD. Most pages skip it. Valid text with an EF byte, such as U+FFFD, passes.
  if (document.includes(0) || document.includes(0xef)) {
    text(html, "renderer.html", "INVALID_OUTPUT");
  }
}

export function loadNodeWriter(shell?: Shell) {
  if (!shell) {
    const render = loadJsWriter();
    const write: NodeWriter = (...fields) => utf8(render(...fields));
    return { write, validateHtml };
  }

  const { slots } = shell;
  const literals = shell.literals.map((part) => Buffer.from(part));
  const bodySlot = slots.indexOf("bodyHtml");
  const prefix = literals.slice(0, bodySlot + 1).reduce((total, part) => total + part.length, 0);
  const suffix = literals.slice(bodySlot + 1).reduce((total, part) => total + part.length, 0);

  const write: NodeWriter = (_lang, title, description, head, body, trusted) => {
    const fields = { title, description: description ?? "", headHtml: head, bodyHtml: "" };
    let before = prefix;
    let after = suffix;
    for (let i = 0; i < bodySlot; i++) before += Buffer.byteLength(fields[slots[i]!]);
    for (let i = bodySlot + 1; i < slots.length; i++) after += Buffer.byteLength(fields[slots[i]!]);

    const bytes = utf8(trusted ? body : escapeText(body), before, after);
    let offset = 0;
    for (let i = 0; i < slots.length; i++) {
      const literal = literals[i]!;
      bytes.set(literal, offset);
      offset += literal.length;
      if (i === bodySlot) offset = bytes.length - after;
      else offset += bytes.write(fields[slots[i]!], offset);
    }
    bytes.set(literals[slots.length]!, offset);
    return bytes;
  };
  return { write, validateHtml };
}
