import { createFarmRouter } from "./router.js";
import { MiniError, record } from "./text.js";

const parameter = /^(?:\[\[\.\.\.([A-Za-z0-9_$-]+)\]\]|\[(?:\.\.\.)?([A-Za-z0-9_$-]+)\])$/;

// The shared router normalizes paths for navigation. Public documents reject unsafe segments
// before matching and keep the encoded path for canonical URLs.
function publicUrl(path: string) {
  if (path === "/") return path;
  if (!path.startsWith("/")) return;
  const parts = path.slice(1).split("/");
  try {
    for (const [i, part] of parts.entries()) {
      const value = decodeURIComponent(part);
      if (!value || value === "." || value === ".." || /[\p{Cc}/\\]/u.test(value)) return;
      parts[i] = encodeURIComponent(value);
    }
  } catch (error) {
    if (error instanceof URIError) return;
    throw error;
  }
  return "/" + parts.join("/");
}

export function createRoutes(paths: string[], checkPath: (path: string) => void) {
  for (const path of paths) {
    checkPath(
      path
        .split("/")
        .map((part) => (parameter.test(part) ? "param" : part))
        .join("/"),
    );
  }
  let router: ReturnType<typeof createFarmRouter>;
  try {
    router = createFarmRouter(paths);
  } catch (cause) {
    throw new MiniError("INVALID_INPUT", `Correct the page routes. ${(cause as Error).message}`, {
      cause,
    });
  }
  return {
    match(raw: string) {
      const path = publicUrl(raw);
      if (!path || path.endsWith(".md")) return;
      const match = router.match(path);
      if (match) return { path, pattern: match.route.path, params: match.params };
    },
    expand(pattern: string, values: unknown) {
      const invalid = (cause?: unknown) =>
        new MiniError(
          "INVALID_INPUT",
          `Return an array of unique, unreserved paths as parameter objects from \`generateStaticParams\` for ${pattern}.`,
          { cause },
        );
      if (!Array.isArray(values)) throw invalid();
      const names = new Map<string, boolean>();
      for (const part of pattern.split("/")) {
        const match = parameter.exec(part);
        if (match) names.set((match[1] ?? match[2])!, part.includes("..."));
      }
      const seen = new Set<string>();
      const result = [];
      for (const value of values) {
        if (!record(value)) throw invalid();
        const params: Record<string, string | string[]> = Object.create(null);
        for (const [key, item] of Object.entries(value)) {
          if (!names.has(key)) throw invalid();
          if (typeof item === "string") {
            params[key] = item;
          } else if (
            names.get(key) &&
            Array.isArray(item) &&
            item.every((v) => typeof v === "string")
          ) {
            params[key] = item;
          } else throw invalid();
        }
        let path: string;
        try {
          path = router.build(pattern, params);
        } catch (cause) {
          throw invalid(cause);
        }
        checkPath(path);
        const match = router.match(path);
        if (seen.has(path) || match?.route.path !== pattern) {
          throw new MiniError(
            "INVALID_INPUT",
            `Remove the duplicate or shadowed path ${path} from \`generateStaticParams\` for ${pattern}.`,
          );
        }
        seen.add(path);
        result.push({ path, params: match.params });
      }
      return result;
    },
  };
}
