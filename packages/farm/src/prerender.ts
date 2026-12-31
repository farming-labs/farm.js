export interface PrerenderPage {
  /** Trusted markup from the page renderer. Inserted verbatim. */
  bodyHtml: string;
  /** Plain text for the template's title slots. */
  title?: string;
  /** Plain text for the template's description slots. */
  description?: string;
}

/**
 * Prepare a trusted HTML shell once per build. Use text slots only in text
 * nodes or quoted, inert attributes. Put the single bodyHtml slot in the body.
 */
export function createPrerenderTemplate({
  html,
}: {
  html: string;
}): (page: PrerenderPage) => string {
  const parts = html.split(/\{\{farm:([^{}]*)\}\}/g);
  if (parts.some((part) => part.includes("{{farm:"))) {
    throw new Error("Close each prerender slot with two braces, for example {{farm:title}}.");
  }
  const slots: (keyof PrerenderPage)[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const key = parts[i];
    if (key !== "title" && key !== "description" && key !== "bodyHtml") {
      throw new Error(
        `Unknown prerender slot "{{farm:${key}}}". Use "title", "description" or "bodyHtml".`,
      );
    }
    slots.push(key);
  }
  if (slots.filter((key) => key === "bodyHtml").length !== 1) {
    throw new Error("Include exactly one {{farm:bodyHtml}} slot in the prerender template.");
  }

  return ({ bodyHtml, title, description }) => {
    const values = {
      bodyHtml,
      title: escapeText(title),
      description: escapeText(description),
    };
    // Join only the prepared literals and values. A page can itself contain slot syntax.
    let output = parts[0];
    for (let i = 0; i < slots.length; i++) {
      const key = slots[i];
      const value = values[key];
      if (typeof value !== "string") {
        throw new TypeError(`Provide a string for the {{farm:${key}}} prerender slot.`);
      }
      output += value + parts[i * 2 + 2];
    }
    return output;
  };
}

function escapeText(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}
