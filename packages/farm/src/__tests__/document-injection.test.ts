// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderViewportHead } from "../metadata";
import {
  ensureFarmDocumentHead,
  ensureFarmDocumentMeta,
  ensureFarmDocumentRoot,
  extractFarmFullDocument,
  HOISTED_HEAD_ELEMENT,
  markFarmDocumentLayouts,
} from "../server/full-document";
import { getFarmLayoutKey } from "../navigation/segment-navigation";

const universalBuildSource = fs.readFileSync(
  path.join(process.cwd(), "src", "nitro", "universal-build.ts"),
  "utf-8",
);

// The production handler is emitted from a template literal, so the snippet is
// extracted from the source and un-escaped (\\ -> \, \` -> `, \$ -> $) before
// being executed the way the emitted bundle runs it: the shared full-document
// composer, then the buffered response's footer injection.
function extractEmittedFullDocumentInjection(): string {
  const composeStart = universalBuildSource.indexOf(
    "const composeFarmFullDocument = function(markup, listed) {",
  );
  const composeEnd = universalBuildSource.indexOf("\n        };\n", composeStart);
  const injectStart = universalBuildSource.indexOf(
    "fullHtml = composeFarmFullDocument(extractFarmFullDocument(html) || html)",
  );
  const injectEnd = universalBuildSource.indexOf("\n            );\n", injectStart);
  expect(composeStart).toBeGreaterThan(-1);
  expect(composeEnd).toBeGreaterThan(composeStart);
  expect(injectStart).toBeGreaterThan(composeEnd);
  expect(injectEnd).toBeGreaterThan(injectStart);
  const emitted =
    universalBuildSource.slice(composeStart, composeEnd + "\n        };".length) +
    "\n" +
    universalBuildSource.slice(injectStart, injectEnd + "\n            );".length);
  return emitted.replace(/\\([\\`$])/g, "$1");
}

function serializeFarmInlineValue(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function renderFarmClientBootstrapScript(
  _canonicalPath?: string,
  selectedRouteSlots?: unknown[],
  pageProps?: Record<string, unknown>,
): string {
  return (
    '<script id="__farm_route_slots_data__" type="application/json">' +
    serializeFarmInlineValue(selectedRouteSlots || []) +
    "</script><script>window.__FARM_PROPS__=" +
    serializeFarmInlineValue(pageProps || {}) +
    ";</script>"
  );
}

function renderFarmClientEntryScript(): string {
  return '<script type="module" src="/__farm_client_js_src__"></script>';
}

const MODULE_PRELOAD_TAGS =
  '\n  <link rel="modulepreload" href="/chunks/react-h1.js" fetchpriority="low">';

/** Islands mode's boot entry, which a document that hydrates nothing at load starts with. */
const BOOT_SCRIPT =
  '<script type="module" src="/__farm_client_boot_src__" data-farm-runtime="/__farm_client_js_src__"></script>';

const STYLESHEET_TAG = '<link rel="stylesheet" href="/__farm_client_css_href__">';

function createInjector(
  viewportTags = renderViewportHead(undefined),
  bootsClient = false,
  stylesheetTag = STYLESHEET_TAG,
) {
  const inject = new Function(
    "html",
    "title",
    "metaTags",
    "rendererHead",
    "rendererHasTitle",
    "renderedMetadata",
    "pageProps",
    "routeSlotPayload",
    "clientPageProps",
    "renderFarmClientBootstrapScript",
    "renderFarmRendererHydrationScript",
    "ensureFarmDocumentMeta",
    "viewportTags",
    "renderFarmClientEntryScript",
    "renderFarmClientModulePreloads",
    "route",
    "extractFarmFullDocument",
    "ensureFarmDocumentHead",
    "ensureFarmDocumentRoot",
    "addFarmFallbackIcon",
    "hasFavicon",
    // Set before the composer runs, as the handler does once the whole page has rendered.
    // A document request, not a client navigation's, for a page that hydrates no root.
    `let fullHtml;\nlet farmBootsClient = ${bootsClient};\nconst farmNavigationRequest = false;\nconst farmHydratesRoot = false;\nconst farmDeferRenderer = false;\nconst farmDocumentLayouts = "";\nconst routePathname = "/";\nconst farmRouteClientModules = route.clientModule;\n` +
      // Props without defer() values: prepared as they are, with no snapshot to write.
      "const farmDeferredData = { data: { page: clientPageProps, slots: routeSlotPayload }, records: [] };\n" +
      'const renderFarmDeferredDataScript = () => "";\n' +
      // The pre-hydration hold has its own production test.
      'const renderFarmPreHydrationHoldScript = () => "";\n' +
      // The copy of the root layout for a refresh has its own production test.
      'const shouldHydrateLayout = false;\nconst FARM_DOCUMENT_SHELL_SCRIPT = "";\nconst stampFarmCspNonce = (html) => html;\n' +
      // The client stylesheet's link, or nothing for an app without CSS.
      `const renderFarmClientStylesheet = () => ${JSON.stringify(stylesheetTag)};\n` +
      "const farmEntryScript = farmBootsClient ? " +
      JSON.stringify(BOOT_SCRIPT) +
      " : renderFarmClientEntryScript();\n" +
      extractEmittedFullDocumentInjection() +
      "\nreturn fullHtml;",
  );
  return ((...args: unknown[]) =>
    inject(
      ...args,
      ensureFarmDocumentMeta,
      viewportTags,
      renderFarmClientEntryScript,
      () => MODULE_PRELOAD_TAGS,
      { clientModule: undefined },
      extractFarmFullDocument,
      ensureFarmDocumentHead,
      ensureFarmDocumentRoot,
      (markup: string) => markup,
      true,
    )) as (
    html: string,
    title: string,
    metaTags: string,
    rendererHead: string,
    rendererHasTitle: boolean,
    renderedMetadata: { hasExplicitTitle: boolean },
    pageProps: Record<string, unknown>,
    routeSlotPayload: unknown[],
    clientPageProps: Record<string, unknown>,
    bootstrap: typeof renderFarmClientBootstrapScript,
    hydration: () => string,
  ) => string;
}

describe("generated full-document injection", () => {
  it("starts a document that hydrates nothing at load with the boot entry and no preloads", () => {
    const html = "<html><head><title>App</title></head><body><main>page</main></body></html>";
    const args = [
      html,
      "Farm.js App",
      "",
      "",
      false,
      { hasExplicitTitle: false },
      { __farmCanonicalPath: "/post" },
      [],
      {},
      renderFarmClientBootstrapScript,
      () => "",
    ] as const;

    const eager = createInjector()(...args);
    expect(eager).toContain(MODULE_PRELOAD_TAGS);
    expect(eager).toContain(renderFarmClientEntryScript());
    expect(eager).not.toContain("__farm_client_boot_src__");

    const booting = createInjector(undefined, true)(...args);
    expect(booting).not.toContain("modulepreload");
    expect(booting).toContain(BOOT_SCRIPT);
    expect(booting.match(/<script type="module"/g)).toHaveLength(1);
  });

  it("keeps $-sequences in page props literal when injecting the bootstrap script", () => {
    const inject = createInjector();

    const clientPageProps = { note: "totals: $$ then $& then $' then $`" };
    const fullHtml = inject(
      "<html><head><title>App</title></head><body><main>page</main></body></html>",
      "Farm.js App",
      "",
      "",
      false,
      { hasExplicitTitle: false },
      { __farmCanonicalPath: "/notes" },
      [],
      clientPageProps,
      renderFarmClientBootstrapScript,
      () => "",
    );

    // A string replacement would expand $& into </body> and $' into the rest of
    // the document, corrupting window.__FARM_PROPS__ and duplicating markup.
    expect(fullHtml).toContain(serializeFarmInlineValue(clientPageProps));
    expect(fullHtml.match(/<\/body>/gi)).toHaveLength(1);
    expect(fullHtml.match(/<\/html>/gi)).toHaveLength(1);
  });

  it("injects renderer-emitted head markup literally into the document head", () => {
    const inject = createInjector();

    // Svelte-style head payload with hydration markers and hostile
    // $-sequences; a string replacement would expand them into markup.
    const rendererHead = "<!--farm-head--><title>Docs $& $' page</title>";
    const fullHtml = inject(
      '<html><head><meta charset="utf-8"></head><body><main>page</main></body></html>',
      "Farm.js App",
      "",
      rendererHead,
      true,
      { hasExplicitTitle: false },
      { __farmCanonicalPath: "/docs" },
      [],
      {},
      renderFarmClientBootstrapScript,
      () => "",
    );

    const headEnd = fullHtml.indexOf("</head>");
    expect(fullHtml.indexOf(rendererHead)).toBeGreaterThan(-1);
    expect(fullHtml.indexOf(rendererHead)).toBeLessThan(headEnd);
    expect(fullHtml.split(rendererHead)).toHaveLength(2);
  });

  it("lets explicit metadata replace layout and renderer titles", () => {
    const inject = createInjector();
    const fullHtml = inject(
      '<html><head><title data-source="layout">Layout</title></head><body></body></html>',
      "Product details",
      "",
      "<title>Renderer title</title><meta name=renderer>",
      true,
      { hasExplicitTitle: true },
      {},
      [],
      {},
      renderFarmClientBootstrapScript,
      () => "",
    );

    expect(fullHtml.match(/<title[\s>]/gi)).toHaveLength(1);
    expect(fullHtml).toContain("<title>Product details</title>");
    expect(fullHtml).not.toContain("Layout</title>");
    expect(fullHtml).not.toContain("Renderer title</title>");
    expect(fullHtml).toContain("<meta name=renderer>");
  });

  it("lets a renderer title replace a compatibility-layout title", () => {
    const inject = createInjector();
    const fullHtml = inject(
      "<html><head><title>Layout title</title></head><body></body></html>",
      "Farm.js App",
      "",
      "<title>Renderer title</title>",
      true,
      { hasExplicitTitle: false },
      {},
      [],
      {},
      renderFarmClientBootstrapScript,
      () => "",
    );

    expect(fullHtml.match(/<title[\s>]/gi)).toHaveLength(1);
    expect(fullHtml).toContain("<title>Renderer title</title>");
    expect(fullHtml).not.toContain("Layout title</title>");
  });

  it("never passes dynamic markup as a string replacement in the generated document pipeline", () => {
    // String replacements interpret $&, $', $` and $$ in the replacement text,
    // so every dynamically built replacement must go through a function.
    const stringReplacementWithDynamicMarkup =
      /\.replace\(\s*\/[^\n]*\/i,\s*(?:'[^']*'\s*\+\s*)?(?:renderFarmClientBootstrapScript|renderFarmRendererHydrationScript)\(/g;
    expect(universalBuildSource.match(stringReplacementWithDynamicMarkup)).toBeNull();
    expect(universalBuildSource).not.toContain("'<head$1>' + runtimeMarkup");
    expect(universalBuildSource).not.toContain(
      `"<body" + bodyMatch[1] + ">" + rootMarkup + "</body>",`,
    );
    expect(universalBuildSource).toContain(
      `() => '<html lang="en"' + farmThemeDocument.attributes + '>'`,
    );
  });

  it("opens a layout's document head with the charset and the route's viewport", () => {
    const viewport = renderViewportHead({ maximumScale: 1, themeColor: "#fff" });
    const fullHtml = createInjector(viewport)(
      "<html><head><title>App</title></head><body><main>page</main></body></html>",
      "Farm.js App",
      "",
      "",
      false,
      { hasExplicitTitle: false },
      {},
      [],
      {},
      renderFarmClientBootstrapScript,
      () => "",
    );

    const head = fullHtml.slice(fullHtml.indexOf("<head>"), fullHtml.indexOf("</head>"));
    expect(head.startsWith('<head><meta charset="utf-8">')).toBe(true);
    expect(head).toContain(
      '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" data-farm-metadata>',
    );
    expect(head).toContain('<meta name="theme-color" content="#fff" data-farm-metadata>');
    // The client entry's module preloads follow the stylesheet in the layout's own head.
    expect(head).toContain(STYLESHEET_TAG + MODULE_PRELOAD_TAGS);
  });

  it("links no stylesheet in a layout's document when the app has no CSS", () => {
    const fullHtml = createInjector(undefined, false, "")(
      "<html><head><title>App</title></head><body><main>page</main></body></html>",
      "Farm.js App",
      "",
      "",
      false,
      { hasExplicitTitle: false },
      {},
      [],
      {},
      renderFarmClientBootstrapScript,
      () => "",
    );

    const head = fullHtml.slice(fullHtml.indexOf("<head>"), fullHtml.indexOf("</head>"));
    expect(head).not.toContain('rel="stylesheet"');
    expect(head).toContain(MODULE_PRELOAD_TAGS);
  });

  it("keeps the charset and viewport a layout's document writes itself", () => {
    const fullHtml = createInjector()(
      '<html><head><meta charSet="utf-8"/><meta name="viewport" content="width=500"/></head>' +
        "<body><main>page</main></body></html>",
      "Farm.js App",
      "",
      "",
      false,
      { hasExplicitTitle: false },
      {},
      [],
      {},
      renderFarmClientBootstrapScript,
      () => "",
    );

    expect(fullHtml.match(/<meta\b[^>]*charset/gi)).toHaveLength(1);
    expect(fullHtml.match(/name="viewport"/g)).toHaveLength(1);
    expect(fullHtml).toContain('content="width=500"');
  });
});

describe("the layouts a document names", () => {
  const start = universalBuildSource.indexOf("function peelFarmDocumentPrefix(");
  const end = universalBuildSource.indexOf("\nfunction restoreFarmHoistedHead(", start);
  const nameFarmDocumentLayouts = new Function(
    `${universalBuildSource
      .slice(start, end)
      .replace("${HOISTED_HEAD_ELEMENT.source}", HOISTED_HEAD_ELEMENT.source)
      .replace(/\\([\\`$])/g, "$1")}\nreturn nameFarmDocumentLayouts;`,
  )() as (markup: string, keyOf: typeof getFarmLayoutKey, params: object) => string;
  const documentIn = (...patterns: string[]) =>
    patterns
      .map(
        (pattern) =>
          `<div data-farm-layout-boundary="true" data-farm-layout-pattern="${pattern}" style="display:contents">`,
      )
      .join("") + '<html lang="en"><body>page</body></html>';

  it("leaves out the root layout, which wraps every page", () => {
    expect(nameFarmDocumentLayouts(documentIn("/"), getFarmLayoutKey, {})).toBe("");
    expect(nameFarmDocumentLayouts(documentIn("/", "/(site)"), getFarmLayoutKey, {})).toBe(
      ` data-farm-document-layouts='["/","/(site)"]'`,
    );
  });

  it("puts the params in, as development does, and a param cannot end the attribute", () => {
    const params = { lang: `x' onload='alert(1)"&<` };
    const name = nameFarmDocumentLayouts(documentIn("/[lang]"), getFarmLayoutKey, params);
    expect(name).toBe(
      ` data-farm-document-layouts='["/x&#39;%20onload%3D&#39;alert(1)%22%26%3C"]'`,
    );
    expect(markFarmDocumentLayouts(documentIn("/[lang]"), params)).toContain(`<html${name} lang=`);
  });
});
