import type { Shell, WriteDocument } from "./app.js";
import { escapeText } from "./text.js";

const writeDefault: WriteDocument<string> = (lang, title, description, head, body, trusted) => {
  const meta =
    description === null ? "" : `<meta name="description" content="${escapeText(description)}">`;
  return `<!doctype html><html lang="${escapeText(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeText(title)}</title>${meta}${head}</head><body>${trusted ? body : escapeText(body)}</body></html>`;
};

export function loadJsWriter(shell?: Shell): WriteDocument<string> {
  if (!shell) return writeDefault;
  const { literals, slots } = shell;
  return (_lang, title, description, head, body, trusted) => {
    const values = {
      title,
      description: description ?? "",
      headHtml: head,
      bodyHtml: trusted ? body : escapeText(body),
    };
    let result = literals[0]!;
    for (let i = 0; i < slots.length; i++) {
      result += values[slots[i]!] + literals[i + 1]!;
    }
    return result;
  };
}
