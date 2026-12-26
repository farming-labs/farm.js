import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin as RolldownPlugin } from "rolldown";
import type { Plugin } from "vite";

const SCRIPT_FILE_RE = /\.[cm]?[jt]sx?$/;
const DIRNAME_RE = /\b__(?:dirname|filename)\b/;
const SOURCE_LOCATION_RE = /\bimport\s*\.\s*meta\b|\b__(?:dirname|filename)\b/;

async function defineSourceValues(code: string, file: string, define: Record<string, string>) {
  const { transform } = await import("rolldown/utils");
  const result = await transform(file, code, {
    define,
    // The bundler compiles the result with the project's tsconfig, so leave JSX and unused
    // imports to it. It also reports a syntax error with the code around it.
    jsx: "preserve",
    typescript: { onlyRemoveTypeImports: true },
    tsconfig: false,
    sourcemap: true,
  });
  return result.errors.length > 0 ? null : { code: result.code, map: result.map };
}

function dirnameValues(file: string): Record<string, string> {
  return {
    __dirname: JSON.stringify(path.dirname(file)),
    __filename: JSON.stringify(file),
  };
}

/**
 * Node loads a bundled project module from a temporary file under `.farm`. Keep `import.meta.url`,
 * `__dirname` and their siblings naming the file they are written in, as a Vite config does.
 */
export function farmSourceLocationPlugin(): RolldownPlugin {
  return {
    name: "farm-source-location",
    transform: {
      filter: { id: SCRIPT_FILE_RE, code: SOURCE_LOCATION_RE },
      handler(code, id) {
        const { __dirname: dirname, __filename: filename } = dirnameValues(id);
        return defineSourceValues(code, id, {
          __dirname: dirname,
          __filename: filename,
          "import.meta.dirname": dirname,
          "import.meta.filename": filename,
          "import.meta.url": JSON.stringify(pathToFileURL(id).href),
        });
      },
    },
  };
}

/**
 * Servers bundle the config, and the project files it imports, a second time, as ES modules that
 * have no `__dirname`: a config that loads would stop the server from starting. Give those files
 * the values that loading the config read.
 */
export function farmConfigDirnamePlugin(configFiles: readonly string[]): Plugin {
  const files = new Set(configFiles.map(slashed));
  return {
    name: "farm:config-dirname",
    enforce: "pre",
    transform: {
      // The RSC pipeline loads the parts a server needs as `farm.config.ts?farm-rsc-plugins`.
      filter: { id: /\.[cm]?[jt]sx?(?:\?|$)/, code: DIRNAME_RE },
      async handler(code, id) {
        const file = path.resolve(id.split("?", 1)[0]);
        if (!files.has(slashed(file))) return null;
        const { parse } = await import("rolldown/utils");
        // The bundler gives a CommonJS module its own `__dirname`.
        if (!(await parse(file, code)).module.hasModuleSyntax) return null;
        return defineSourceValues(code, file, dirnameValues(file));
      },
    },
  };
}

function slashed(file: string): string {
  return path.resolve(file).replace(/\\/g, "/");
}
