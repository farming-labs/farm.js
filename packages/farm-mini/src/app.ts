import type { FarmConfig, FarmRenderer, MiniRenderer } from "./config.js";

export { defineConfig, type FarmConfig, type FarmRenderer, type MiniRenderer } from "./config.js";

export interface Metadata {
  title: string;
  description?: string;
}

export type RouteModule<
  T = string,
  Props extends object = Record<string, never>,
  Meta extends Metadata = Metadata,
> = {
  default: (props: Props) => T | Promise<T>;
} & (
  | { metadata: Meta; generateMetadata?: never }
  | { generateMetadata: (props: Props) => Meta | Promise<Meta>; metadata?: never }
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

/** A UTF-8 writer can use its own bytes to validate renderer HTML before returning it. */
type LoadWriter<Body extends DocumentBody> = (
  shell?: Shell,
) =>
  | WriteDocument<Body>
  | { write: WriteDocument<Body>; validateHtml: (html: string, document: Body) => void };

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

export function text(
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
  if (!/[&<>"']/.test(value)) return value;
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface Shell {
  literals: string[];
  slots: ("title" | "description" | "headHtml" | "bodyHtml")[];
  needsDescription: boolean;
}

function escapeField(value: string) {
  if (!/[&<>"']/.test(value)) return value;
  return value.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
}

function prepareShell(source: string, lang: string, needsHead: boolean): Shell {
  const [first = "", ...parts] = text(source, "shell", "INVALID_OPTIONS").split("{{farm:");
  const literals = [first];
  const slots: Shell["slots"] = [];
  for (const part of parts) {
    const end = part.indexOf("}}");
    const slot = part.slice(0, end);
    if (
      end === -1 ||
      (slot !== "lang" &&
        slot !== "title" &&
        slot !== "description" &&
        slot !== "headHtml" &&
        slot !== "bodyHtml")
    ) {
      throw new MiniError(
        "INVALID_OPTIONS",
        "Use only `{{farm:lang}}`, `{{farm:title}}`, `{{farm:description}}`, `{{farm:headHtml}}` and `{{farm:bodyHtml}}` in `shell`.",
      );
    }
    const literal = part.slice(end + 2);
    if (slot === "lang") {
      literals[literals.length - 1] += escapeField(lang) + literal;
    } else {
      slots.push(slot);
      literals.push(literal);
    }
  }
  const body = slots.indexOf("bodyHtml");
  const head = slots.indexOf("headHtml");
  if (body === -1 || slots.lastIndexOf("bodyHtml") !== body) {
    throw new MiniError("INVALID_OPTIONS", "Include exactly one `{{farm:bodyHtml}}` in `shell`.");
  }
  if (head > body || slots.lastIndexOf("headHtml") !== head || (needsHead && head === -1)) {
    throw new MiniError(
      "INVALID_OPTIONS",
      "Place one `{{farm:headHtml}}` before `{{farm:bodyHtml}}` in `shell`.",
    );
  }
  return { literals, slots, needsDescription: slots.includes("description") };
}

export function record(value: unknown): value is object {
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

export function createDocumentRenderer<T, Body extends DocumentBody>(
  config: FarmConfig<T>,
  load: LoadWriter<Body>,
  needsHead = false,
) {
  if (
    !record(config) ||
    Object.keys(config).some((key) => !["lang", "renderer", "root", "shell"].includes(key))
  ) {
    throw new MiniError(
      "INVALID_OPTIONS",
      "Pass a config with only `lang`, `root`, `renderer` or `shell`.",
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
  const { shell: template } = config;
  const shell =
    template === undefined
      ? undefined
      : prepareShell(template, lang, needsHead || !!renderer?.renderToStringWithHead);
  const writer = load(shell);
  const write = typeof writer === "function" ? writer : writer.write;
  const validateHtml = typeof writer === "function" ? undefined : writer.validateHtml;

  return async function renderDocument<Props extends object>(
    page: RouteModule<T, Props>,
    props: Props = {} as Props,
    renderHead?: (title: string, description: string | undefined, metadata: Metadata) => string,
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
    if (description !== undefined || shell?.needsDescription)
      text(description, "metadata.description");

    const extraHead = renderHead?.(title, description, meta);
    const body = renderer?.createElement
      ? renderer.createElement(page.default, props)
      : await page.default(props);
    let head = "";
    let html: string;
    if (renderer?.renderToStringWithHead) {
      const markup = await renderer.renderToStringWithHead(body);
      head = text(markup?.head, "renderer.head", "INVALID_OUTPUT");
      html = markup.html;
    } else if (renderer) {
      html = await renderer.renderToString(body);
    } else {
      html = text(body, "body");
    }
    if (renderer && (!validateHtml || typeof html !== "string")) {
      text(html, "renderer.html", "INVALID_OUTPUT");
    }
    if (extraHead) head = extraHead + head;
    const document = write(
      lang,
      shell ? escapeField(title) : title,
      shell ? escapeField(description ?? "") : (description ?? null),
      head,
      html,
      !!renderer,
    );
    if (renderer) validateHtml?.(html, document);
    return document;
  };
}

export function appFactory<Body extends DocumentBody>(load: LoadWriter<Body>): CreateApp<Body> {
  return function createApp<T>(config: FarmConfig<T> = {}): FarmApp<T, Body> {
    const renderDocument = createDocumentRenderer(config, load);
    return {
      renderDocument<Props extends object>(page: RouteModule<T, Props>, props?: Props) {
        return renderDocument(page, props);
      },
      async renderPage<Props extends object>(page: RouteModule<T, Props>, props?: Props) {
        return new Response(await renderDocument(page, props), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    };
  };
}
