import path from "node:path";
import { parseAst } from "rolldown/parseAst";
import {
  isFarmMarkdownPageFile,
  parseMarkdownFrontmatter,
  readFarmMarkdownRouteConfig,
} from "../app-markdown-runtime";
import type { FarmRouteRuntimeConfig } from "../route-runtime";
import type { RouteModule } from "../types";

export type StaticRouteConfigExports = Pick<
  RouteModule,
  "ssg" | "ppr" | "experimental_ppr" | "revalidate" | "dynamic"
> &
  FarmRouteRuntimeConfig;

export type StaticRouteModuleConfigResult =
  | {
      status: "resolved";
      config: StaticRouteConfigExports;
      hasStaticPathsExport: boolean;
    }
  | {
      status: "fallback";
    };

const ROUTE_CONFIG_EXPORT_NAMES = new Set<keyof StaticRouteConfigExports>([
  "runtime",
  "regions",
  "maxDuration",
  "ssg",
  "ppr",
  "experimental_ppr",
  "revalidate",
  "dynamic",
]);

const STATIC_PATH_EXPORT_NAMES = new Set(["getStaticPaths", "generateStaticParams"]);

const SCRIPT_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"]);

const CONFIG_OR_DYNAMIC_EXPORT_HINT =
  /\b(?:runtime|regions|maxDuration|ssg|ppr|experimental_ppr|revalidate|dynamic|getStaticPaths|generateStaticParams)\b|export\s*\*|\bmodule\.exports\b|\bexports\s*[[.]|\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})|\bas\s*["']/;

const COMMONJS_EXPORT_HINT = /\bmodule\.exports\b|\bexports\s*[[.]/;

interface AstNode {
  type: string;
  [key: string]: any;
}

function getParseLang(filePath: string): "js" | "jsx" | "ts" | "tsx" | null {
  const ext = path.extname(filePath).toLowerCase();
  if (!SCRIPT_EXTENSIONS.has(ext)) return null;
  if (ext === ".tsx") return "tsx";
  if (ext === ".ts" || ext === ".mts" || ext === ".cts") return "ts";
  if (ext === ".jsx") return "jsx";
  return "js";
}

function getExportName(node: AstNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === "Identifier" && typeof node.name === "string") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}

function unwrapTypeWrapper(node: AstNode | null | undefined): AstNode | null {
  let current = node ?? null;
  while (
    current &&
    (current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression" ||
      current.type === "ParenthesizedExpression")
  ) {
    current = current.expression ?? null;
  }
  return current;
}

type EvalResult = { ok: true; value: unknown } | { ok: false };

function evaluatePrimitiveLiteral(
  node: AstNode | null | undefined,
  localConsts: ReadonlyMap<string, AstNode>,
  seen: Set<string>,
): EvalResult {
  const expr = unwrapTypeWrapper(node);
  if (!expr) return { ok: false };

  if (expr.type === "Literal") {
    if (
      typeof expr.value === "string" ||
      typeof expr.value === "number" ||
      typeof expr.value === "boolean" ||
      expr.value === null
    ) {
      return { ok: true, value: expr.value };
    }
    return { ok: false };
  }

  if (expr.type === "TemplateLiteral") {
    if (
      Array.isArray(expr.expressions) &&
      expr.expressions.length === 0 &&
      Array.isArray(expr.quasis) &&
      expr.quasis.length === 1 &&
      typeof expr.quasis[0]?.value?.cooked === "string"
    ) {
      return { ok: true, value: expr.quasis[0].value.cooked };
    }
    return { ok: false };
  }

  if (expr.type === "Identifier") {
    const target = localConsts.get(expr.name);
    // A module may declare its own `undefined`.
    if (!target && expr.name === "undefined") {
      return { ok: true, value: undefined };
    }
    if (!target || seen.has(expr.name)) return { ok: false };
    // Top-level initializers run in source order: a const read before its declaration has run
    // throws when the module loads, so only the module itself can say what happens.
    if (
      typeof target.end !== "number" ||
      typeof expr.start !== "number" ||
      target.end > expr.start
    ) {
      return { ok: false };
    }
    seen.add(expr.name);
    return evaluatePrimitiveLiteral(target, localConsts, seen);
  }

  if (expr.type === "UnaryExpression") {
    const inner = evaluatePrimitiveLiteral(expr.argument, localConsts, seen);
    if (!inner.ok) return { ok: false };
    if (expr.operator === "-" && typeof inner.value === "number") {
      return { ok: true, value: -inner.value };
    }
    if (expr.operator === "+" && typeof inner.value === "number") {
      return { ok: true, value: +inner.value };
    }
    if (expr.operator === "!") {
      return { ok: true, value: !inner.value };
    }
    return { ok: false };
  }

  return { ok: false };
}

function evaluateConfigExportValue(
  name: keyof StaticRouteConfigExports,
  node: AstNode | null | undefined,
  localConsts: ReadonlyMap<string, AstNode>,
  source: string,
  allowInlineArray: boolean,
): EvalResult {
  const expr = unwrapTypeWrapper(node);
  if (!expr) return { ok: false };

  if (expr.type === "ArrayExpression") {
    if (!allowInlineArray || !Array.isArray(expr.elements)) return { ok: false };
    // Guard against top-level mutation of an exported array (e.g. `regions.push(...)`):
    // if the identifier appears more than once anywhere in the file, fall back to evaluation.
    const matches = source.match(new RegExp(`\\b${name}\\b`, "g"));
    if (!matches || matches.length > 1) return { ok: false };

    const items: unknown[] = [];
    for (const element of expr.elements) {
      if (!element || element.type === "SpreadElement") return { ok: false };
      const evaluated = evaluatePrimitiveLiteral(element, localConsts, new Set());
      if (!evaluated.ok) return { ok: false };
      items.push(evaluated.value);
    }
    return { ok: true, value: items };
  }

  return evaluatePrimitiveLiteral(expr, localConsts, new Set());
}

function collectPatternIdentifiers(pattern: AstNode | null | undefined, out: Set<string>): void {
  if (!pattern) return;
  switch (pattern.type) {
    case "Identifier":
      if (typeof pattern.name === "string") out.add(pattern.name);
      return;
    case "AssignmentPattern":
      collectPatternIdentifiers(pattern.left, out);
      return;
    case "RestElement":
      collectPatternIdentifiers(pattern.argument, out);
      return;
    case "ObjectPattern":
      for (const prop of pattern.properties ?? []) {
        collectPatternIdentifiers(prop.type === "RestElement" ? prop.argument : prop.value, out);
      }
      return;
    case "ArrayPattern":
      for (const el of pattern.elements ?? []) {
        collectPatternIdentifiers(el, out);
      }
      return;
  }
}

/**
 * Statically extracts literal route config exports (`runtime`, `regions`, `maxDuration`,
 * `ssg`, `ppr`, `experimental_ppr`, `revalidate`, `dynamic`) and detects whether
 * `getStaticPaths` or `generateStaticParams` is exported.
 *
 * Returns `{ status: "fallback" }` whenever any config export could be computed dynamically,
 * re-exported, mutated, or defined in a non-JS/TS component file so callers can fall back to
 * evaluating the module through the Vite runner.
 */
export function extractStaticRouteModuleConfig(
  filePath: string,
  source: string,
): StaticRouteModuleConfigResult {
  if (filePath.includes("?")) {
    return { status: "fallback" };
  }

  if (isFarmMarkdownPageFile(filePath)) {
    const { body } = parseMarkdownFrontmatter(source);
    return {
      status: "resolved",
      config: readFarmMarkdownRouteConfig(body),
      hasStaticPathsExport: false,
    };
  }

  const lang = getParseLang(filePath);
  if (!lang) {
    return { status: "fallback" };
  }

  if (!CONFIG_OR_DYNAMIC_EXPORT_HINT.test(source)) {
    return {
      status: "resolved",
      config: {},
      hasStaticPathsExport: false,
    };
  }

  if (COMMONJS_EXPORT_HINT.test(source)) {
    return { status: "fallback" };
  }

  let program: AstNode;
  try {
    program = parseAst(source, { lang }) as unknown as AstNode;
  } catch {
    return { status: "fallback" };
  }

  const body: AstNode[] = Array.isArray(program.body) ? program.body : [];
  const localConsts = new Map<string, AstNode>();

  for (const stmt of body) {
    const decl =
      stmt.type === "VariableDeclaration"
        ? stmt
        : stmt.type === "ExportNamedDeclaration" && stmt.declaration?.type === "VariableDeclaration"
          ? stmt.declaration
          : null;
    if (!decl || decl.kind !== "const") continue;
    for (const declarator of decl.declarations ?? []) {
      if (declarator.id?.type === "Identifier" && declarator.init) {
        localConsts.set(declarator.id.name, declarator.init);
      }
    }
  }

  const config: Record<string, unknown> = {};
  let hasStaticPathsExport = false;

  for (const stmt of body) {
    // `export import revalidate = Config.value`, `export namespace`, `export enum`: TypeScript
    // exports whose value only running the module gives.
    if (
      (stmt.type === "TSImportEqualsDeclaration" && stmt.isExport) ||
      (stmt.type === "ExportNamedDeclaration" &&
        (stmt.declaration?.type === "TSImportEqualsDeclaration" ||
          stmt.declaration?.type === "TSModuleDeclaration" ||
          stmt.declaration?.type === "TSEnumDeclaration") &&
        stmt.declaration.declare !== true)
    ) {
      return { status: "fallback" };
    }
    if (stmt.type === "ExportAllDeclaration") {
      if (stmt.exportKind === "type") continue;
      return { status: "fallback" };
    }

    if (stmt.type !== "ExportNamedDeclaration") continue;
    if (stmt.exportKind === "type") continue;

    if (stmt.source) {
      for (const specifier of stmt.specifiers ?? []) {
        if (specifier.exportKind === "type") continue;
        const exportedName = getExportName(specifier.exported);
        if (
          exportedName &&
          (ROUTE_CONFIG_EXPORT_NAMES.has(exportedName as keyof StaticRouteConfigExports) ||
            STATIC_PATH_EXPORT_NAMES.has(exportedName))
        ) {
          return { status: "fallback" };
        }
      }
      continue;
    }

    if (stmt.declaration) {
      const decl = stmt.declaration;
      if (decl.type === "VariableDeclaration") {
        for (const declarator of decl.declarations ?? []) {
          if (declarator.id?.type === "Identifier") {
            const name = declarator.id.name as string;
            if (STATIC_PATH_EXPORT_NAMES.has(name)) {
              hasStaticPathsExport = true;
              continue;
            }
            if (!ROUTE_CONFIG_EXPORT_NAMES.has(name as keyof StaticRouteConfigExports)) {
              continue;
            }
            if (decl.kind !== "const") {
              return { status: "fallback" };
            }
            const evaluated = evaluateConfigExportValue(
              name as keyof StaticRouteConfigExports,
              declarator.init,
              localConsts,
              source,
              true,
            );
            if (!evaluated.ok) return { status: "fallback" };
            config[name] = evaluated.value;
          } else {
            const boundNames = new Set<string>();
            collectPatternIdentifiers(declarator.id, boundNames);
            for (const name of boundNames) {
              if (
                ROUTE_CONFIG_EXPORT_NAMES.has(name as keyof StaticRouteConfigExports) ||
                STATIC_PATH_EXPORT_NAMES.has(name)
              ) {
                return { status: "fallback" };
              }
            }
          }
        }
      } else if (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") {
        const name = decl.id?.name;
        if (typeof name === "string") {
          if (STATIC_PATH_EXPORT_NAMES.has(name)) {
            hasStaticPathsExport = true;
          } else if (ROUTE_CONFIG_EXPORT_NAMES.has(name as keyof StaticRouteConfigExports)) {
            return { status: "fallback" };
          }
        }
      }
      continue;
    }

    for (const specifier of stmt.specifiers ?? []) {
      if (specifier.exportKind === "type") continue;
      const exportedName = getExportName(specifier.exported);
      if (!exportedName) continue;
      if (STATIC_PATH_EXPORT_NAMES.has(exportedName)) {
        hasStaticPathsExport = true;
        continue;
      }
      if (!ROUTE_CONFIG_EXPORT_NAMES.has(exportedName as keyof StaticRouteConfigExports)) {
        continue;
      }
      const localName = getExportName(specifier.local);
      if (!localName) return { status: "fallback" };
      const init = localConsts.get(localName);
      if (!init) return { status: "fallback" };
      const evaluated = evaluateConfigExportValue(
        exportedName as keyof StaticRouteConfigExports,
        init,
        localConsts,
        source,
        false,
      );
      if (!evaluated.ok) return { status: "fallback" };
      config[exportedName] = evaluated.value;
    }
  }

  return {
    status: "resolved",
    config: config as StaticRouteConfigExports,
    hasStaticPathsExport,
  };
}
