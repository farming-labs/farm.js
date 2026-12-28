import { realpathSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { fileNamePattern } from "../utils/hook-filters";

/** Config keys that only the CLI and the build read. Their values never belong in a server bundle. */
const BUILD_CONFIG_KEYS = new Set(["desktop", "mobile", "vite"]);
const CONFIG_FACTORIES = new Set(["defineConfig", "defineFarmConfig"]);
const TYPE_WRAPPERS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
]);

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

type ConfigObject = Node & { properties: Node[] };

function childNodes(node: Node): Node[] {
  return Object.values(node)
    .flat()
    .filter((value): value is Node => typeof (value as Node | null)?.type === "string");
}

function withoutTypes(node: Node | undefined): Node | undefined {
  let current = node;
  while (current && TYPE_WRAPPERS.has(current.type)) current = current.expression as Node;
  return current;
}

function propertyName(property: Node): string | undefined {
  if (property.type !== "Property" || property.computed) return undefined;
  const key = property.key as Node & { name?: string; value?: unknown };
  if (key.type === "Identifier") return key.name;
  return typeof key.value === "string" ? key.value : undefined;
}

/** The expressions that are the config: `export default …` and `defineConfig(…)`. */
function configExpressions(node: Node): Node[] {
  const found = childNodes(node).flatMap(configExpressions);
  let config: Node | undefined;
  if (node.type === "ExportDefaultDeclaration") config = node.declaration as Node;
  if (node.type === "CallExpression") {
    const callee = node.callee as Node & { name?: string; property?: Node & { name?: string } };
    const name = callee.type === "Identifier" ? callee.name : callee.property?.name;
    if (name && CONFIG_FACTORIES.has(name)) config = (node.arguments as Node[])[0];
  }
  config = withoutTypes(config);
  if (config) found.push(config);
  return found;
}

/** Every name `node` reads or declares, apart from `removed` parts. A property key is neither. */
function namesIn(node: Node, removed?: ReadonlySet<Node>): string[] {
  if (removed?.has(node)) return [];
  if (node.type === "Identifier" || node.type === "JSXIdentifier") return [node.name as string];
  const key = node.computed || node.shorthand ? undefined : (node.key ?? node.property);
  return childNodes(node).flatMap((child) => (child === key ? [] : namesIn(child, removed)));
}

/** The object literals behind the config expressions, `const config = {…}` included. */
function configObjects(program: Node & { body: Node[] }): ConfigObject[] {
  const constants = new Map<string, Node | undefined>();
  for (const statement of program.body) {
    if (statement.type !== "VariableDeclaration" || statement.kind !== "const") continue;
    for (const { id, init } of statement.declarations as Array<{ id: Node; init: Node }>) {
      if (id.type === "Identifier") constants.set(id.name as string, withoutTypes(init));
    }
  }
  return configExpressions(program).flatMap((config) => {
    let object: Node | undefined = config;
    if (config.type === "Identifier") {
      // Once where it is declared and once here: nothing else can read or change it.
      const uses = namesIn(program).filter((name) => name === config.name).length;
      object = uses === 2 ? constants.get(config.name as string) : undefined;
    }
    return object?.type === "ObjectExpression" ? [object as ConfigObject] : [];
  });
}

function declaredNames(statement: Node): string[] {
  if (statement.type === "ImportDeclaration") {
    return (statement.specifiers as Array<{ local: Node }>).flatMap(({ local }) => namesIn(local));
  }
  if (statement.type === "VariableDeclaration") {
    return (statement.declarations as Array<{ id: Node }>).flatMap(({ id }) => namesIn(id));
  }
  return statement.type === "FunctionDeclaration" ? namesIn(statement.id as Node) : [];
}

/**
 * Remove the `desktop`, `mobile` and `vite` entries from the farm.config modules a server build
 * imports, with the imports and declarations that nothing else in the file reads. A server needs
 * the config's plugins, middleware, and integrations at runtime, but these entries are input for
 * the CLI and the build. A Vite plugin left in would load its build tools, and Vite, when the
 * server starts. Configs built some other way keep them.
 */
export function stripPlatformConfigSource(
  code: string,
  parse: (code: string) => unknown,
): string | null {
  if (![...BUILD_CONFIG_KEYS].some((key) => code.includes(key))) return null;
  const program = parse(code) as Node & { body: Node[] };
  const removals: Array<[number, number]> = [];
  const removed = new Set<Node>();
  for (const { properties } of configObjects(program)) {
    const strip = properties.map((property) => BUILD_CONFIG_KEYS.has(propertyName(property) ?? ""));
    // One removal per run of adjacent entries (`desktop` next to `mobile`), taking the
    // separating comma with it, so ranges never overlap and the literal stays valid.
    for (let first = 0; first < properties.length; first++) {
      if (!strip[first]) continue;
      let last = first;
      while (last + 1 < properties.length && strip[last + 1]) last++;
      for (const property of properties.slice(first, last + 1)) removed.add(property);
      if (last < properties.length - 1) {
        removals.push([properties[first].start, properties[last + 1].start]);
      } else if (first > 0) {
        removals.push([properties[first - 1].end, properties[last].end]);
      } else {
        const trailingComma = /^\s*,/.exec(code.slice(properties[last].end));
        removals.push([
          properties[first].start,
          properties[last].end + (trailingComma?.[0].length ?? 0),
        ]);
      }
      first = last;
    }
  }
  if (removals.length === 0) return null;

  // A removed statement can leave another unread, such as the import a removed `const` called.
  const orphans = new Set([...removed].flatMap((property) => namesIn(property)));
  for (let found = true; found; ) {
    found = false;
    for (const statement of program.body) {
      const names = removed.has(statement) ? [] : declaredNames(statement);
      if (names.length === 0 || !names.every((name) => orphans.has(name))) continue;
      const read = new Set(
        program.body.flatMap((other) => (other === statement ? [] : namesIn(other, removed))),
      );
      if (names.some((name) => read.has(name))) continue;
      for (const name of namesIn(statement)) orphans.add(name);
      removed.add(statement);
      removals.push([statement.start, statement.end]);
      found = true;
    }
  }

  removals.sort((left, right) => right[0] - left[0]);
  let output = code;
  for (const [start, end] of removals) output = output.slice(0, start) + output.slice(end);
  return output;
}

/** Module ids are real paths (a temp dir under /var is /private/var on macOS). */
function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

export function farmStripPlatformConfigPlugin(configFiles: readonly string[]): Plugin {
  const files = new Set(configFiles.flatMap((file) => [path.resolve(file), realPath(file)]));
  return {
    name: "farm:strip-platform-config",
    enforce: "pre",
    transform: {
      filter: { id: fileNamePattern(configFiles) },
      async handler(code, id) {
        const file = id.split("?", 1)[0];
        if (!files.has(path.resolve(file)) && !files.has(realPath(file))) return null;
        const { parseAst } = await import("rolldown/parseAst");
        const extension = path.extname(file).slice(1);
        const lang = /^[cm]?tsx?$/.test(extension)
          ? extension.endsWith("x")
            ? "tsx"
            : "ts"
          : extension.endsWith("x")
            ? "jsx"
            : "js";
        const stripped = stripPlatformConfigSource(code, (source) => parseAst(source, { lang }));
        return stripped === null ? null : { code: stripped, map: null };
      },
    },
  };
}
