import type { IncomingHttpHeaders, IncomingMessage, RequestListener } from "node:http";
import { readPart } from "./markdown.js";
import { createMcp } from "./mcp.js";
import {
  CACHE_CONTROL,
  encode,
  matches,
  prefersMarkdown,
  publicFile,
  type Answer,
} from "./response.js";
import {
  createSite,
  GENERATED,
  isPublicPath,
  type Entry,
  type PublicPage,
  type Site,
  type SiteOptions,
} from "./site.js";
import { MiniError, record } from "./text.js";

export type HandlerOptions<T = unknown, Paths extends string = string> = SiteOptions<T, Paths> & {
  /** Paths that moved for good, each with the path this handler serves instead. */
  redirects?: Readonly<Record<string, string>>;
  /** Serve a read-only MCP server at /mcp for pages with Markdown. Defaults to true. */
  mcp?: boolean;
};

export interface PublicHandler<T = string> extends RequestListener {
  /**
   * Answer a Web Request with the same pages, such as `export default { fetch: docs.fetch }` in a
   * Cloudflare Worker. Bodies are not compressed, because the platform does it.
   */
  fetch(request: Request): Promise<Response>;
  /** Refresh one registered HTML path. A successful replacement becomes its new page module. */
  revalidatePath(path: string, page?: PublicPage<T>): Promise<void>;
}

function readRedirects(redirects: unknown, { find, match }: Site) {
  if (!record(redirects)) {
    throw new MiniError("INVALID_OPTIONS", "Pass `redirects` as an object keyed by the old path.");
  }
  const moved = new Map<string, string>();
  for (const [from, to] of Object.entries(redirects)) {
    if (
      !isPublicPath(from) ||
      find(from) ||
      typeof to !== "string" ||
      // Location must be header-safe. The matcher validates percent-encoded parameters.
      /[^!-~]|[?#]/.test(to) ||
      Object.hasOwn(redirects, to) ||
      !(find(to) || match?.(to))
    ) {
      throw new MiniError(
        "INVALID_OPTIONS",
        `Point \`redirects\` from an unused path to a served path. Check ${JSON.stringify(from)}.`,
      );
    }
    moved.set(from, to);
  }
  return moved;
}

export async function createHandler(options: HandlerOptions): Promise<PublicHandler<unknown>> {
  const { redirects = {}, mcp = true, ...siteOptions } = options ?? {};
  if (typeof mcp !== "boolean") {
    throw new MiniError("INVALID_OPTIONS", "Set `mcp` to true or false.");
  }
  const site = await createSite(siteOptions as SiteOptions, { mcp });
  const { find, match, missing, readable, revalidatePath } = site;
  const moved = readRedirects(redirects, site);
  const answerMcp = createMcp(site);

  function isMcp(target: string) {
    if (!mcp || !target.startsWith("/mcp")) return false;
    return (target.length === 4 || target[4] === "?") && readable().length > 0;
  }

  type HeadersIn = Pick<IncomingHttpHeaders, "accept" | "accept-encoding" | "if-none-match">;

  function answer(
    method: string | undefined,
    target: string,
    headers: HeadersIn,
  ): Answer | Promise<Answer> {
    if (method !== "GET" && method !== "HEAD") {
      return { status: 405, headers: { Allow: "GET, HEAD" } };
    }
    const query = target.indexOf("?");
    const path = query === -1 ? target : target.slice(0, query);
    const entry = find(path);
    if (!entry) {
      const bare = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : "";
      const location =
        moved.get(path) ?? (bare && (find(bare) || match?.(bare)) ? bare : undefined);
      if (location) {
        const search = query === -1 ? "" : target.slice(query);
        const headers = { Location: location + search, "Cache-Control": CACHE_CONTROL };
        return { status: 301, headers };
      }
      const render = match?.(path);
      if (render) {
        return render()
          .then((result) => select(result, method, path, target, query, headers, true))
          .catch((error): Answer => {
            console.error(error);
            return { status: 500, headers: { "Cache-Control": "private, no-store" } };
          });
      }
    }
    return select(entry, method, path, target, query, headers);
  }

  function select(
    entry: Entry | undefined,
    method: string,
    path: string,
    target: string,
    query: number,
    headers: HeadersIn,
    live = false,
  ): Answer {
    const { file, alternate } = entry ?? missing;
    const markdown =
      alternate && (prefersMarkdown(headers.accept) || (!entry && path.endsWith(".md")));
    const whole = markdown ? alternate : file;
    const part =
      query === -1 || !whole.markdown ? undefined : readPart(whole.markdown, target.slice(query));
    const selected = part
      ? publicFile(part.text, "text/markdown", { Vary: "Accept", Link: String(whole.headers.Link) })
      : live
        ? whole
        : encode(whole, headers["accept-encoding"]);
    const sent = live
      ? { ...selected.headers, "Cache-Control": "private, no-store" }
      : selected.headers;
    const status = entry ? (part?.status ?? 200) : 404;
    const condition = headers["if-none-match"];
    if (status === 200 && condition && matches(condition, selected.tag)) {
      return { status: 304, headers: sent };
    }
    return {
      status,
      headers: sent,
      body: method === "HEAD" ? undefined : selected.body,
    };
  }

  // Apart from the listener, which would otherwise allocate these closures for every page.
  const serveMcp: RequestListener = (req, res) => {
    const { method, headers } = req;
    const header = (name: string) => headers[name]?.toString();
    const read = (limit: number) => readBody(req, limit);
    answerMcp({ method, host: headers.host, header, read }).then(
      ({ status, headers, body }) => res.writeHead(status, headers).end(body),
      () => res.destroy(),
    );
  };

  const handler: RequestListener = (req, res) => {
    const { url = "" } = req;
    // A proxy may send the whole URL, and Node passes it on as is.
    const target = url.startsWith("/") ? url : readTarget(url);
    if (isMcp(target)) return serveMcp(req, res);
    const result = answer(req.method, target, req.headers);
    if (result instanceof Promise) {
      void result.then(({ status, headers, body }) => {
        if (!res.destroyed) res.writeHead(status, headers).end(body);
      });
    } else res.writeHead(result.status, result.headers).end(result.body);
  };

  async function fetch(request: Request) {
    const { method } = request;
    const { host, pathname, search } = new URL(request.url);
    const target = pathname + search;
    const header = (name: string) => request.headers.get(name) ?? undefined;
    const { status, headers, body } = isMcp(target)
      ? await answerMcp({ method, host, header, read: (limit) => readStream(request, limit) })
      : await answer(method, target, {
          accept: header("accept"),
          "if-none-match": header("if-none-match"),
        });
    const sent = new Headers();
    for (const [name, value] of Object.entries(headers)) sent.set(name, String(value));
    if (method === "HEAD") return new Response(undefined, { status, headers: sent });
    // The platform measures what it sends, which it may compress first.
    sent.delete("Content-Length");
    return new Response(body as Buffer<ArrayBuffer> | undefined, { status, headers: sent });
  }
  return Object.assign(handler, { fetch, revalidatePath });
}

/** The path and query of a whole URL. */
function readTarget(target: string) {
  const url = /^https?:\/\//i.test(target) ? URL.parse(target) : null;
  return url ? url.pathname + url.search : target;
}

/** The body as text, or undefined past the limit. The rest is read and dropped. */
function readBody(req: IncomingMessage, limit: number) {
  return new Promise<string | undefined>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else resolve(undefined);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}

async function readStream({ body }: Request, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (!body) return "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > limit) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

export async function renderFiles(options: SiteOptions): Promise<Map<string, Buffer>> {
  const site = await createSite(options, { exporting: true });
  const files = new Map<string, Buffer>();
  function add(name: string, body: Buffer) {
    if (files.has(name)) {
      throw new MiniError("INVALID_INPUT", `Two pages would be written to ${name}. Rename one.`);
    }
    files.set(name, body);
  }
  for (const path of [...site.paths(), ...GENERATED]) {
    const body = site.find(path)?.file.body;
    if (!body) continue;
    if (GENERATED.includes(path) || /\.(?:html|md)$/.test(path)) add(path.slice(1), body);
    else add((path.slice(1) || "index") + ".html", body);
  }
  if (site.hasNotFound) add("404.html", site.missing.file.body);
  return files;
}
