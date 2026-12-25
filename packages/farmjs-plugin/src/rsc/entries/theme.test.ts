import { resolveFarmThemeConfig } from "@farm.js/core/theme";
import React from "react";
import { describe, expect, it } from "vitest";
import type { EntryContext } from "../types.js";
import { generateClientEntry } from "./client.js";
import { generateRscEntry } from "./rsc.js";
import { generateSsrEntry } from "./ssr.js";
import { generateThemeDocumentStream } from "./theme.js";

function context(overrides: Partial<EntryContext> = {}): EntryContext {
  return {
    srcDir: "src",
    outDir: "dist",
    basePath: "/",
    actionsEnabled: false,
    serverActions: { allowedOrigins: [], bodySizeLimit: 1000 },
    deploymentId: "theme",
    debug: false,
    ...overrides,
  } as EntryContext;
}

const theme = resolveFarmThemeConfig({ default: "dark" });
const generators = { generateRscEntry, generateSsrEntry, generateClientEntry };

/** The generated stream that sets the theme's attribute. */
function createAttributeStream(): TransformStream<Uint8Array, Uint8Array> {
  return new Function(
    `${generateThemeDocumentStream()}\nreturn setHtmlAttributesStream(' data-theme="dark"');`,
  )();
}

async function setAttribute(chunks: string[]): Promise<string> {
  const encoder = new TextEncoder();
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(source.pipeThrough(createAttributeStream())).text();
}

describe("theme in the RSC entries", () => {
  it("adds nothing to an app without a theme", () => {
    for (const [name, generate] of Object.entries(generators)) {
      const off = generate(context({ theme: resolveFarmThemeConfig(undefined) }));
      expect(off, name).toBe(generate(context()));
      expect(off, name).not.toMatch(/farmTheme|FARM_THEME/i);
    }
  });

  it("sets the attribute on <html> wherever the chunks split", async () => {
    const html =
      '<!DOCTYPE html><!-- é > --> <html lang="é" class="a&gt;b"><head></head><body>é</body></html>';
    const themed = html.replace('b"><head>', 'b" data-theme="dark"><head>');
    for (let index = 0; index <= html.length; index++) {
      expect(await setAttribute([html.slice(0, index), html.slice(index)])).toBe(themed);
    }
    expect(await setAttribute([...html])).toBe(themed);
  });

  it("replaces a data-theme the app wrote, and leaves the rest of the page alone", async () => {
    expect(
      await setAttribute(['<!DOCTYPE html><html data-theme="light"><body data-theme="x"><html>']),
    ).toBe('<!DOCTYPE html><html data-theme="dark"><body data-theme="x"><html>');
  });

  it("doesn't hold back a page without <html>", async () => {
    for (const page of ["no document", "<!-- a --><p>1</p>", "<htmlx>", "<!DOCTYPE html>", "<"]) {
      expect(await setAttribute([page])).toBe(page);
      expect(await setAttribute([...page])).toBe(page);
    }
    const stream = createAttributeStream();
    const writer = stream.writable.getWriter();
    void writer.write(new TextEncoder().encode("<!DOCTYPE html><!-- a --><p>1</p>"));
    // Answers before the page has ended.
    const { value } = await stream.readable.getReader().read();
    expect(new TextDecoder().decode(value)).toBe("<!DOCTYPE html><!-- a --><p>1</p>");
  });

  it("lets the script change the theme before React hydrates <html>, in development", async () => {
    const render = (development: boolean) => {
      const source = generateRscEntry(context({ theme, development }));
      const start = source.indexOf("function FarmDocument(");
      if (start < 0) return undefined;
      const end = source.indexOf("\n}\n", source.indexOf("function withFarmDocumentProps(")) + 3;
      return new Function("React", `${source.slice(start, end)}\nreturn FarmDocument;`)(React) as (
        props: unknown,
      ) => React.ReactElement<any>;
    };
    // Production React doesn't compare attributes, so its entry has nothing to set.
    expect(render(false)).toBeUndefined();

    const FarmDocument = render(true)!;
    const Layout = () => React.createElement("html", { lang: "en" });
    const document = FarmDocument({ Layout, layoutProps: {} });
    expect(document.props).toEqual({ lang: "en", suppressHydrationWarning: true });
    // A layout file that imports CSS exports a wrapper around the layout.
    const wrapped = FarmDocument({
      Layout: () =>
        React.createElement(
          React.Fragment,
          null,
          React.createElement("link"),
          React.createElement(Layout),
        ),
      layoutProps: {},
    });
    const inner = wrapped.props.children[1];
    expect(inner.type(inner.props).props.suppressHydrationWarning).toBe(true);
  });
});
