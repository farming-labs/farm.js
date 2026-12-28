import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isProxy } from "node:util/types";
import type { TransformResult } from "rolldown/utils";

export interface ConfigLoadDiagnostic {
  stack?: string;
  location?: string;
}

// V8 gives ordinary errors a shared stack accessor. A config can replace it with its own.
const nativeStack = Object.getOwnPropertyDescriptor(new Error(), "stack");

export interface TransformedFarmConfig {
  code: string;
  map: TransformResult["map"];
  /** Offsets in the rewritten code, including the quotes around each import specifier. */
  edits: { start: number; end: number; originalLength: number }[];
}

// Oxc's generated columns precede the replacement of helper imports with file URLs.
function columnBeforeImportEdits(config: TransformedFarmConfig, line: number, column: number) {
  if (!config.edits.length) return column;
  const lineStart = config.code.split("\n", line - 1).reduce((n, text) => n + text.length + 1, 0);
  const offset = lineStart + column;
  for (const { start, end, originalLength } of config.edits) {
    if (start < lineStart || start > offset) continue;
    if (offset < end) return undefined;
    column -= end - start - originalLength;
  }
  return column;
}

function bundleMap(file: string) {
  const inline =
    /\n\/\/# sourceMappingURL=data:application\/json;(?:charset=[\w-]+;)?base64,([\w+/=]+)\s*$/.exec(
      readFileSync(file, "utf8"),
    );
  return inline ? new TraceMap(Buffer.from(inline[1], "base64").toString("utf8")) : undefined;
}

export function mapConfigLoadError(
  error: unknown,
  {
    moduleUrl,
    modulePath,
    fastConfig,
    files,
    root,
  }: {
    moduleUrl: string;
    modulePath: string | null;
    fastConfig: TransformedFarmConfig | null;
    files: string[];
    root: string;
  },
): ConfigLoadDiagnostic {
  const diagnostic: ConfigLoadDiagnostic = {};
  try {
    if (!error || (typeof error !== "object" && typeof error !== "function")) return diagnostic;
    const stack: unknown = Reflect.get(error, "stack");
    if (typeof stack !== "string") return diagnostic;
    diagnostic.stack = stack;

    const generated = new Set([moduleUrl]);
    let trace: TraceMap | undefined;
    if (modulePath) {
      trace = bundleMap(modulePath);
      const realBundle = realpathSync(modulePath);
      if (realBundle !== modulePath) {
        generated.add(pathToFileURL(realBundle).href + new URL(moduleUrl).search);
      }
    } else if (fastConfig?.map) {
      trace = new TraceMap({
        ...fastConfig.map,
        version: 3,
        sources: fastConfig.map.sources.map((s) => s ?? null),
      });
    }
    const projectRoot = realpathSync(root);
    // Vite's module runner applies the bundle's map itself and reports Windows paths with `/`.
    const localFiles = new Map(
      files.flatMap((file) => [
        [file, file],
        [file.split(path.sep).join("/"), file],
      ]),
    );
    const sources = [...generated, ...localFiles.keys()];
    const frames = stack.split("\n").flatMap((frame) => {
      const match = /^(\s*at .+):(\d+):(\d+)(\)?)$/.exec(frame);
      if (!match) return frame;
      const [, callSite, lineText, columnText, suffix] = match;
      // V8 display names can contain parentheses, so identify the source from the end.
      const id = suffix
        ? sources.find((source) => callSite.endsWith(` (${source}`))
        : callSite.replace(/^\s*at (?:async )?/, "");
      if (!id) return frame;
      let line = Number(lineText);
      let column = Number(columnText);
      if (line < 1 || column < 1) return frame;
      let file = localFiles.get(id);
      let mapped = frame;
      if (generated.has(id)) {
        const adjusted = fastConfig
          ? columnBeforeImportEdits(fastConfig, line, column - 1)
          : column - 1;
        if (!trace || adjusted === undefined) return [];
        const pos = originalPositionFor(trace, { line, column: adjusted });
        if (pos.source === null) return [];
        file = pos.source.startsWith("file:")
          ? fileURLToPath(pos.source)
          : path.resolve(path.dirname(modulePath ?? files[0]), pos.source);
        line = pos.line;
        column = pos.column + 1;
        mapped = `${callSite.slice(0, -id.length)}${file}:${line}:${column}${suffix}`;
        // A module outside the project files, such as a layer installed in node_modules, keeps
        // its frame, but the location names a project file.
        if (!files.includes(file)) return mapped;
      } else if (!file) {
        return frame;
      }
      const relative = path.relative(projectRoot, realpathSync(file)).split(path.sep).join("/");
      diagnostic.location ??= `${relative}:${line}:${column}`;
      return mapped;
    });
    const mappedStack = frames.join("\n");
    diagnostic.stack = mappedStack;
    if (mappedStack !== stack && !isProxy(error) && !Object.isFrozen(error)) {
      const ownStack = Object.getOwnPropertyDescriptor(error, "stack");
      if (
        ownStack?.writable ||
        (nativeStack?.set && ownStack?.set === nativeStack.set && ownStack.get === nativeStack.get)
      ) {
        Reflect.set(error, "stack", mappedStack);
      }
    }
  } catch {
    // A missing map or an unreadable or read-only stack must preserve the original failure.
  }
  return diagnostic;
}
