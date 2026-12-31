import type { FarmConfig, FarmRenderer, MiniRenderer } from "./config.js";

export { defineConfig, type FarmConfig, type FarmRenderer, type MiniRenderer } from "./config.js";

export interface Metadata {
  title: string;
  description?: string;
}

export type RouteModule<T = string, Props extends object = Record<string, never>> = {
  default: (props: Props) => T | Promise<T>;
} & (
  | { metadata: Metadata; generateMetadata?: never }
  | { generateMetadata: (props: Props) => Metadata | Promise<Metadata>; metadata?: never }
);

type DocumentBody = string | Uint8Array<ArrayBuffer>;

export interface FarmApp<T = string, Body extends DocumentBody = DocumentBody> {
  /** Write the validated HTML directly to a file or HTTP body. The host supplies headers. */
  renderDocument(page: RouteModule<T>): Promise<Body>;
  renderDocument<Props extends object>(page: RouteModule<T, Props>, props: Props): Promise<Body>;
  renderPage(page: RouteModule<T>): Promise<Response>;
  renderPage<Props extends object>(page: RouteModule<T, Props>, props: Props): Promise<Response>;
}

export interface CreateApp<Body extends DocumentBody> {
  (config?: FarmConfig & { renderer?: never }): FarmApp<string, Body>;
  <T>(config: FarmConfig<T>): FarmApp<T, Body>;
}

export type WriteDocument<Body extends DocumentBody> = (
  lang: string,
  title: string,
  description: string | null,
  head: string,
  body: string,
  trusted: boolean,
) => Body;

/** A rejected configuration, page or writer. Renderer exceptions pass through. */
export class MiniError extends TypeError {
  constructor(
    readonly code: "INVALID_OPTIONS" | "INVALID_INPUT" | "INVALID_OUTPUT" | "WRITER_UNAVAILABLE",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MiniError";
  }
}

function text(
  value: unknown,
  key: string,
  code: "INVALID_INPUT" | "INVALID_OUTPUT" | "INVALID_OPTIONS" = "INVALID_INPUT",
): string {
  if (typeof value !== "string" || value.includes("\0") || !value.isWellFormed()) {
    throw new MiniError(code, `Pass a well-formed Unicode string without NUL for \`${key}\`.`);
  }
  return value;
}

/** Escape text or a quoted HTML attribute value. URL, script and style contexts need their own policies. */
export function escapeHtml(value: string): string {
  return escapeText(text(value, "value"));
}

export function escapeText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function record(value: unknown): value is object {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function resolveRenderer<T>(input: MiniRenderer<T> | FarmRenderer, root: string): MiniRenderer<T> {
  if (!record(input) || !("server" in input)) return input;
  if (
    typeof input.name !== "string" ||
    !input.name.trim() ||
    typeof input.server !== "string" ||
    !input.server.trim() ||
    input.appSetup !== undefined
  ) {
    throw new MiniError(
      "INVALID_OPTIONS",
      "Pass a renderer with a `name` and `server` entry. For `appSetup`, pass an initialized server module directly.",
    );
  }
  try {
    const { createRequire } = process.getBuiltinModule("node:module");
    const { resolve } = process.getBuiltinModule("node:path");
    const requireFromApp = createRequire(resolve(root, "package.json"));
    return requireFromApp(input.server);
  } catch (cause) {
    throw new MiniError(
      "INVALID_OPTIONS",
      `Cannot load \`${input.server}\` for \`${input.name}\`. Check the app's \`root\` or pass the server module directly.`,
      { cause },
    );
  }
}

export function appFactory<Body extends DocumentBody>(
  load: () => WriteDocument<Body>,
): CreateApp<Body> {
  return function createApp<T>(config: FarmConfig<T> = {}): FarmApp<T, Body> {
    if (
      !record(config) ||
      Object.keys(config).some((key) => !["lang", "renderer", "root"].includes(key))
    ) {
      throw new MiniError(
        "INVALID_OPTIONS",
        "Pass a config with only `lang`, `root` or `renderer`.",
      );
    }
    const { lang = "en", root = "." } = config;
    text(lang, "lang", "INVALID_OPTIONS");
    text(root, "root", "INVALID_OPTIONS");
    const renderer = config.renderer && resolveRenderer(config.renderer, root);
    if (
      "renderer" in config &&
      (typeof renderer?.renderToString !== "function" ||
        (renderer.createElement !== undefined && typeof renderer.createElement !== "function") ||
        (renderer.renderToStringWithHead !== undefined &&
          typeof renderer.renderToStringWithHead !== "function"))
    ) {
      throw new MiniError(
        "INVALID_OPTIONS",
        "Pass the server module as `renderer` with `renderToString` and optional `createElement` and `renderToStringWithHead` functions.",
      );
    }
    const write = load();

    async function renderDocument<Props extends object>(
      page: RouteModule<T, Props>,
      props: Props = {} as Props,
    ) {
      if (!record(page) || typeof page.default !== "function" || !record(props)) {
        throw new MiniError(
          "INVALID_INPUT",
          "Pass a page with a default function and an optional props object.",
        );
      }
      const { metadata, generateMetadata } = page;
      if (
        generateMetadata !== undefined &&
        (metadata !== undefined || typeof generateMetadata !== "function")
      ) {
        throw new MiniError(
          "INVALID_INPUT",
          "Export either `metadata` or a `generateMetadata` function.",
        );
      }
      const meta = generateMetadata ? await generateMetadata(props) : metadata;
      const title = text(meta?.title, "metadata.title");
      const description = meta?.description;
      if (description !== undefined) text(description, "metadata.description");

      const body = renderer?.createElement
        ? renderer.createElement(page.default, props)
        : await page.default(props);
      let head = "";
      let html: string;
      if (renderer?.renderToStringWithHead) {
        const markup = await renderer.renderToStringWithHead(body);
        head = text(markup?.head, "renderer.head", "INVALID_OUTPUT");
        html = text(markup?.html, "renderer.html", "INVALID_OUTPUT");
      } else if (renderer) {
        html = text(await renderer.renderToString(body), "renderer.html", "INVALID_OUTPUT");
      } else {
        html = text(body, "body");
      }
      return write(lang, title, description ?? null, head, html, !!renderer);
    }

    return {
      renderDocument,
      async renderPage<Props extends object>(page: RouteModule<T, Props>, props?: Props) {
        return new Response(await renderDocument(page, props), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    };
  };
}
