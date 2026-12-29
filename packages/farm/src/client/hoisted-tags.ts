const STYLESHEETS = 'link[rel="stylesheet"], style[data-href]';
const PLACED = "link[data-precedence], style[data-precedence]";

/**
 * React writes the stylesheets that a page gives a `precedence`, and its async scripts, into the
 * document's head, where a navigation that swaps the page leaves them behind. Adds the ones that
 * `head`, the start of the response, has and this document lacks. They stay, as the ones do that
 * React adds in the browser. Resolves when the stylesheets have loaded, so the page shows styled.
 *
 * @internal
 */
export async function addFarmHoistedTags(
  head: string,
  createScript: (script: HTMLScriptElement) => HTMLScriptElement,
): Promise<void> {
  const loading: Promise<unknown>[] = [];
  const next = new DOMParser().parseFromString(head, "text/html").head;
  for (const element of Array.from(next.children)) {
    if (element.matches("script[async][src]:not([data-farm-runtime])")) {
      const { src } = element as HTMLScriptElement;
      if (Array.from(document.scripts).some((script) => script.src === src)) continue;
      document.head.append(createScript(element as HTMLScriptElement));
    } else if (element.matches(PLACED) && element.matches(STYLESHEETS) && !findPresent(element)) {
      const sheet = document.importNode(element, true) as HTMLLinkElement | HTMLStyleElement;
      if (sheet.localName === "link" && (!sheet.media || matchMedia(sheet.media).matches)) {
        // One that fails to load must not keep the page from showing.
        loading.push(new Promise((resolve) => (sheet.onload = sheet.onerror = resolve)));
      }
      place(sheet, element);
    }
  }
  await Promise.all(loading);
}

/**
 * Content that streamed after the page waits for its own stylesheets: React's script names the links
 * (`$RR`), and the styles come beside the content. Adds them, and returns the page with that content
 * ready to show, as content without a stylesheet is (`$RC`). For a page that shows when it is whole.
 *
 * @internal
 */
export async function settleFarmLateStylesheets(html: string): Promise<string> {
  let tags = "";
  const settled = html.replace(
    /\$RR\(("[^"]+","[^"]+"),(\[(?:\[[^\]]*\],?)*\])\)/g,
    (_, content: string, sheets: string) => {
      for (const [href, precedence, ...attributes] of JSON.parse(sheets) as string[][]) {
        // One without a precedence came earlier in the response.
        if (precedence === undefined) continue;
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.setAttribute("href", href!);
        link.setAttribute("data-precedence", precedence);
        for (let index = 0; index < attributes.length; index += 2) {
          link.setAttribute(attributes[index]!, attributes[index + 1]!);
        }
        tags += link.outerHTML;
      }
      return `$RC(${content})`;
    },
  );
  const page = settled.replace(
    /<style((?: nonce="[^"]*")?) media="not all"( data-precedence=[^>]*>[^]*?<\/style>)/g,
    (_, nonce: string, rest: string) => {
      tags += `<style${nonce}${rest}`;
      return "";
    },
  );
  await addFarmHoistedTags(tags, (script) => script);
  return page;
}

/** The stylesheet of this document that has the rules of `sheet`. */
function findPresent(sheet: Element): Element | undefined {
  // The server writes the styles of one precedence as one element, which names each of them.
  const names = readStyleNames(sheet);
  return Array.from(document.querySelectorAll(STYLESHEETS)).find((present) =>
    sheet.localName === "link"
      ? (present as HTMLLinkElement).href === (sheet as HTMLLinkElement).href
      : names.every((name) => readStyleNames(present).includes(name)),
  );
}

function readStyleNames(sheet: Element): string[] {
  return (sheet.getAttribute("data-href") ?? "").split(" ");
}

/**
 * After the last stylesheet of its precedence, else after the last one that has any, as React does.
 * The first one goes before the stylesheet that follows it in the response, else last.
 */
function place(sheet: Element, source: Element): void {
  const placed = Array.from(document.querySelectorAll(PLACED));
  const precedence = sheet.getAttribute("data-precedence");
  const previous =
    placed.filter((other) => other.getAttribute("data-precedence") === precedence).pop() ??
    placed.pop();
  if (previous) return previous.after(sheet);
  for (let next = source.nextElementSibling; next; next = next.nextElementSibling) {
    const present = next.matches(STYLESHEETS) && findPresent(next);
    if (present) return present.before(sheet);
  }
  document.head.append(sheet);
}
