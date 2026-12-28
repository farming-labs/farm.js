import type { EntryContext } from "../types.js";

/**
 * The `theme` config in the RSC entry, on core's runtime: `getTheme()` and `useTheme()` read the
 * request's preference while the page renders, and each document gets the same attribute, style and
 * script as in core's servers.
 */
export function generateThemeRuntime(theme: NonNullable<EntryContext["theme"]>): string {
  return `import {
  _setDefaultFarmThemeConfig,
  createFarmThemeDocumentParts,
  getTheme as getFarmTheme,
} from '@farm.js/core/internal/production-runtime';
const farmThemeConfig = ${JSON.stringify(theme)};
_setDefaultFarmThemeConfig(farmThemeConfig);

/**
 * What a document of \`request\` needs for the theme. The script holds the preference the server
 * rendered with, which the browser hydrates with before it applies the visitor's own.
 */
function getFarmThemeDocument(request) {
  return createFarmThemeDocumentParts(farmThemeConfig, undefined, getFarmTheme(request));
}
`;
}

/** Puts the theme's attribute on the `<html>` the SSR entry streams, as core does on a document. */
export function generateThemeDocumentStream(): string {
  return `
// Sets the theme's attributes on the document's <html>, in place of a data-theme the app wrote.
function setHtmlAttributesStream(attributes) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let pending = new Uint8Array(0);
  let done = false;
  return new TransformStream({
    transform(chunk, controller) {
      if (done) return controller.enqueue(chunk);
      const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
      const joined = new Uint8Array(pending.length + bytes.length);
      joined.set(pending);
      joined.set(bytes, pending.length);
      const text = decoder.decode(joined);
      // Only a doctype and comments come before <html>.
      const start = /^(?:\\s|<!--(?:(?!-->)[^])*-->|<![a-z][^>]*>)*/i.exec(text)[0];
      const rest = text.slice(start.length);
      // React escapes a '>' inside an attribute.
      const tag = /^<html(?:\\s[^>]*)?>/i.exec(rest);
      if (tag) {
        const kept = tag[0].slice(0, -1).replace(/\\sdata-theme=(?:"[^"]*"|'[^']*'|[^\\s>]+)/i, '');
        controller.enqueue(encoder.encode(start + kept + attributes + '>'));
        const end = encoder.encode(start + tag[0]).length;
        if (end < joined.length) controller.enqueue(joined.subarray(end));
        done = true;
      } else if (/^(?:<(?:!.*|h|ht|htm|html(?:\\s[^>]*)?)?)?$/is.test(rest)) {
        // The tag may still be on its way.
        pending = joined;
      } else {
        // There is no <html> to set.
        controller.enqueue(joined);
        done = true;
      }
    },
    flush(controller) {
      if (!done && pending.length) controller.enqueue(pending);
    },
  });
}
`;
}
