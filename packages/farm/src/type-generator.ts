import { readFileSync, mkdirSync, statSync } from "fs";
import { createRequire } from "module";
import { basename, join, relative, dirname, extname } from "path";
import { initSync, parse } from "es-module-lexer";
import { writeFileIfChanged } from "./write-file-if-changed";
import { registerAPIRouteShape } from "./api/route-shape";
import {
  getPolyrouteRouteDeclarationFileName,
  isFarmAPIRouteFileName,
  isPolyrouteRouteFileName,
} from "./api/route-files";
import {
  readFarmDirectoryEntries,
  withFarmSourceSnapshotOf,
  type FarmSourceSnapshotStore,
} from "./utils/source-snapshot";

let moduleLexerInitialized = false;

const HTTP_METHODS = ["GET", "HEAD", "QUERY", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"];

type JSXRouteLang = "jsx" | "tsx";
const JSX_ROUTE_LANGS: Record<string, JSXRouteLang> = { ".jsx": "jsx", ".tsx": "tsx" };
let oxcUtils: typeof import("rolldown/utils") | undefined;

// Required on the first route that needs it rather than imported, so loading
// core never loads the native transformer until then.
function loadOxcUtils(): typeof import("rolldown/utils") {
  return (oxcUtils ??= createRequire(typeof __filename === "string" ? __filename : import.meta.url)(
    "rolldown/utils",
  ) as typeof import("rolldown/utils"));
}

function transformJSXRoute(content: string, lang: JSXRouteLang, filePath: string): string {
  const result = loadOxcUtils().transformSync(filePath, content, { lang, sourceType: "module" });
  if (result.errors.length > 0) throw result.errors[0];
  return result.code;
}

/**
 * The HTTP methods a Rust, Go, Python, or Blood route's `route.d.<ext>.ts` declares as
 * values. Ambient (`declare`) exports count; type aliases and interfaces do not,
 * since the client reads each method with `typeof`.
 */
function extractDeclaredMethods(content: string, filePath: string): string[] {
  const { program, errors } = loadOxcUtils().parseSync(filePath, content, { lang: "dts" });
  if (errors.length > 0) throw new Error(`${filePath}: ${errors[0].message}`);
  const names = new Set<string>();
  for (const statement of program.body) {
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declaration = statement.declaration;
    if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier") names.add(declarator.id.name);
      }
    } else if (
      (declaration?.type === "FunctionDeclaration" || declaration?.type === "TSDeclareFunction") &&
      declaration.id
    ) {
      names.add(declaration.id.name);
    } else if (!declaration && statement.exportKind !== "type") {
      for (const specifier of statement.specifiers) {
        if (specifier.exportKind === "type") continue;
        const exported = specifier.exported;
        names.add(exported.type === "Literal" ? String(exported.value) : exported.name);
      }
    }
  }
  return HTTP_METHODS.filter((method) => names.has(method));
}

function isFile(filePath: string): boolean {
  return statSync(filePath, { throwIfNoEntry: false })?.isFile() === true;
}

const API_CLIENT_METHOD_SEGMENTS = new Set([
  "get",
  "head",
  "query",
  "post",
  "put",
  "delete",
  "patch",
  "options",
]);

export interface APIRouteInfo {
  path: string;
  methods: string[];
  filePath: string;
  relativePath: string;
  /**
   * The `route.d.<ext>.ts` file that types a Rust, Go, Python, or Blood route. Without one,
   * every method the route module exports is typed as an untyped endpoint.
   */
  declaration?: { filePath: string; relativePath: string };
}

export interface APITypeGeneratorOptions {
  /** Include the Rust, Go, Python, and Blood routes Polyroute serves. */
  polyroute?: boolean;
  /** @internal Shared build snapshot to reuse cached directory listings. */
  sourceSnapshot?: FarmSourceSnapshotStore;
}

export class APITypeGenerator {
  private appDirs: string[];
  private polyroute: boolean;
  private sourceSnapshot?: FarmSourceSnapshotStore;

  constructor(appDir: string | readonly string[], options: APITypeGeneratorOptions = {}) {
    this.appDirs = Array.isArray(appDir) ? [...appDir] : [appDir as string];
    this.polyroute = options.polyroute === true;
    this.sourceSnapshot = options.sourceSnapshot;
  }

  /**
   * Scan all API route files and extract route information
   */
  scanAPIRoutes(): APIRouteInfo[] {
    const scan = () => {
      const methodSources = new Map<string, Map<string, APIRouteInfo>>();

      for (const appDir of this.appDirs) {
        const apiDir = join(appDir, "api");
        if (!readFarmDirectoryEntries(apiDir)) continue;

        const discovered: APIRouteInfo[] = [];
        this.scanDirectory(apiDir, appDir, discovered);
        for (const route of discovered) {
          const routeMethods = methodSources.get(route.path) ?? new Map<string, APIRouteInfo>();
          for (const method of route.methods) {
            routeMethods.set(method, route);
          }
          methodSources.set(route.path, routeMethods);
        }
      }

      const routes: APIRouteInfo[] = [];
      for (const [routePath, methods] of methodSources) {
        const routesByFile = new Map<string, APIRouteInfo>();
        for (const [method, route] of methods) {
          const existing = routesByFile.get(route.filePath);
          if (existing) {
            existing.methods.push(method);
          } else {
            routesByFile.set(route.filePath, {
              ...route,
              path: routePath,
              methods: [method],
            });
          }
        }
        routes.push(...routesByFile.values());
      }

      return routes.sort(
        (left, right) =>
          left.path.localeCompare(right.path) || left.filePath.localeCompare(right.filePath),
      );
    };

    return this.sourceSnapshot ? withFarmSourceSnapshotOf(this.sourceSnapshot, scan) : scan();
  }

  private scanDirectory(dir: string, appDir: string, routes: APIRouteInfo[], basePath = "") {
    const items = readFarmDirectoryEntries(dir);
    if (!items) return;

    for (const item of items) {
      const fullPath = join(dir, item.name);

      if (item.isDirectory()) {
        const newBasePath = basePath ? `${basePath}/${item.name}` : item.name;
        this.scanDirectory(fullPath, appDir, routes, newBasePath);
      } else if (isFarmAPIRouteFileName(item.name, this.polyroute)) {
        const routeInfo = this.extractRouteInfo(fullPath, appDir, basePath);
        if (routeInfo) {
          routes.push(routeInfo);
        }
      }
    }
  }

  private extractRouteInfo(
    filePath: string,
    appDir: string,
    basePath: string,
  ): APIRouteInfo | null {
    const relativePath = relative(appDir, filePath);
    const apiPath = basePath ? `/api/${basePath}` : "/api";
    const fileName = basename(filePath);
    if (isPolyrouteRouteFileName(fileName)) {
      // A Polyroute module exports every method and the route answers the ones it
      // handles, so only a declaration file can narrow the methods or type them.
      const declarationPath = join(
        dirname(filePath),
        getPolyrouteRouteDeclarationFileName(fileName),
      );
      if (!isFile(declarationPath)) {
        return { path: apiPath, methods: [...HTTP_METHODS], filePath, relativePath };
      }
      try {
        const methods = extractDeclaredMethods(
          readFileSync(declarationPath, "utf-8"),
          declarationPath,
        );
        if (methods.length === 0) return null;
        return {
          path: apiPath,
          methods,
          filePath,
          relativePath,
          declaration: {
            filePath: declarationPath,
            relativePath: relative(appDir, declarationPath),
          },
        };
      } catch (error) {
        console.warn(`Failed to read route declaration ${declarationPath}:`, error);
        return null;
      }
    }

    try {
      const content = readFileSync(filePath, "utf-8");
      const methods = this.extractExportedMethods(content, filePath);

      if (methods.length === 0) {
        return null;
      }

      return {
        path: apiPath,
        methods,
        filePath,
        relativePath,
      };
    } catch (error) {
      console.warn(`Failed to read route file ${filePath}:`, error);
      return null;
    }
  }

  private extractExportedMethods(content: string, filePath: string): string[] {
    if (!moduleLexerInitialized) {
      initSync();
      moduleLexerInitialized = true;
    }
    const httpMethods = HTTP_METHODS;
    // es-module-lexer cannot read JSX, so compile route.tsx/route.jsx first. The
    // output is only lexed for export names, and type-only exports are erased.
    const lang = JSX_ROUTE_LANGS[extname(filePath)];
    const source = lang ? transformJSXRoute(content, lang, filePath) : content;
    const [, exports] = parse(source);
    const valueExports = new Set(
      exports
        .filter((specifier) => !this.isTypeOnlyExportSpecifier(source, specifier.s))
        .map((specifier) => specifier.n),
    );
    return httpMethods.filter((method) => valueExports.has(method));
  }

  private isTypeOnlyExportSpecifier(content: string, exportNameStart: number): boolean {
    let cursor = exportNameStart - 1;

    while (cursor >= 0) {
      while (cursor >= 0 && /\s/.test(content[cursor])) cursor--;

      if (content.slice(cursor - 1, cursor + 1) === "*/") {
        const commentStart = content.lastIndexOf("/*", cursor - 1);
        if (commentStart >= 0) {
          cursor = commentStart - 1;
          continue;
        }
      }

      const lineStart = content.lastIndexOf("\n", cursor) + 1;
      const lineCommentStart = content.indexOf("//", lineStart);
      if (lineCommentStart >= 0 && lineCommentStart <= cursor) {
        cursor = lineCommentStart - 1;
        continue;
      }

      break;
    }

    const tokenEnd = cursor + 1;
    while (cursor >= 0 && /[A-Za-z0-9_$]/.test(content[cursor])) cursor--;
    return content.slice(cursor + 1, tokenEnd) === "type";
  }

  /**
   * Generate TypeScript code for the API router
   */
  generateAPIRouter(
    routes: APIRouteInfo[],
    options: {
      outFile?: string;
      pluginConfigs?: readonly string[];
      pluginRoutes?: readonly { path: string; method: string }[];
    } = {},
  ): string {
    const imports: string[] = [];
    const coreAPITypes: string[] = [];
    const pluginTypes: string[] = [];
    if (options.pluginConfigs?.length) {
      coreAPITypes.push("PluginAPIRouter");
      options.pluginConfigs.forEach((filePath, index) => {
        const importPath = this.getRouteImportPath({ filePath } as APIRouteInfo, options.outFile);
        imports.push(`import type FarmPluginConfig${index} from ${JSON.stringify(importPath)};`);
        pluginTypes.push(`PluginAPIRouter<typeof FarmPluginConfig${index}>`);
      });
    }

    // Group routes by path to handle multiple methods
    const routeGroups = new Map<string, APIRouteInfo[]>();

    for (const route of routes) {
      const key = route.path;
      if (!routeGroups.has(key)) {
        routeGroups.set(key, []);
      }
      routeGroups.get(key)!.push(route);
    }

    const routeMethodsByPath = new Map<string, Set<string>>();
    for (const [routePath, routeList] of routeGroups) {
      const cleanPath = routePath === "/api" ? "" : routePath.replace(/^\/api\//, "");
      routeMethodsByPath.set(
        cleanPath,
        new Set(routeList.flatMap((route) => route.methods.map((method) => method.toLowerCase()))),
      );
    }
    for (const route of options.pluginRoutes ?? []) {
      const cleanPath = route.path === "/api" ? "" : route.path.replace(/^\/api\//, "");
      const methods = routeMethodsByPath.get(cleanPath) ?? new Set<string>();
      methods.add(route.method.toLowerCase());
      routeMethodsByPath.set(cleanPath, methods);
    }

    // Build nested structure
    const createRouteTreeNode = () => Object.create(null) as Record<string, any>;
    const nestedStructure = createRouteTreeNode();
    const usedRouteNames = new Map<string, number>();

    for (const [path, routeList] of routeGroups) {
      const routeName = this.uniqueRouteName(path, usedRouteNames);
      const cleanPath = path === "/api" ? "" : path.replace(/^\/api\//, "");
      const parts = cleanPath ? cleanPath.split("/") : [];

      // Keep the final source for each method, matching runtime layer precedence.
      const methodSources = new Map<string, APIRouteInfo>();
      for (const route of routeList) {
        for (const method of route.methods) methodSources.set(method, route);
      }
      const allMethods = [...methodSources.keys()];

      // Generate imports
      const methodTypes = new Map<string, string>();
      for (const method of allMethods) {
        const source = methodSources.get(method)!;
        if (!source.declaration && isPolyrouteRouteFileName(basename(source.filePath))) {
          // Nothing describes the input or response of an undeclared Rust, Go, Python, or Blood route.
          if (!coreAPITypes.includes("TypedEndpoint")) coreAPITypes.push("TypedEndpoint");
          methodTypes.set(method, "TypedEndpoint<any, any>");
          continue;
        }
        const importPath = this.getRouteImportPath(source.declaration ?? source, options.outFile);
        const importName = `${method}_${routeName}`;
        imports.push(
          `import type { ${method} as ${importName} } from ${JSON.stringify(importPath)};`,
        );
        methodTypes.set(method, `typeof ${importName}`);
      }

      if (parts.length === 0) {
        for (const method of allMethods) {
          nestedStructure[method.toLowerCase()] = methodTypes.get(method);
        }
      } else {
        const hasMethodCollision = parts.some((part, index) => {
          if (part === "$params" || (index === 0 && part === "integrations")) return true;
          if (!API_CLIENT_METHOD_SEGMENTS.has(part)) return false;
          const parentPath = parts.slice(0, index).join("/");
          return routeMethodsByPath.get(parentPath)?.has(part) === true;
        });
        const typePath = hasMethodCollision ? [`/${cleanPath}`] : parts;
        // Build nested object
        let current = nestedStructure;
        for (let i = 0; i < typePath.length; i++) {
          const part = typePath[i];
          if (i === typePath.length - 1) {
            // Last part - add methods
            current[part] = createRouteTreeNode();
            for (const method of allMethods) {
              current[part][method.toLowerCase()] = methodTypes.get(method);
            }
          } else {
            // Intermediate part - create nested object
            if (!Object.prototype.hasOwnProperty.call(current, part)) {
              current[part] = createRouteTreeNode();
            }
            current = current[part];
          }
        }
      }
    }

    // Convert nested structure to TypeScript code
    const typeExports = this.structureToTypeString(nestedStructure, 1);
    const manifest = new Map<string, Set<string>>();
    const shapes = new Map();
    for (const route of routes) {
      registerAPIRouteShape(shapes, route.path, route.filePath, "app");
      const methods = manifest.get(route.path) ?? new Set<string>();
      for (const method of route.methods) methods.add(method);
      manifest.set(route.path, methods);
    }
    for (const route of options.pluginRoutes ?? []) {
      registerAPIRouteShape(shapes, route.path, `plugin:${route.path}`, "app");
      const methods = manifest.get(route.path) ?? new Set<string>();
      if (methods.has(route.method))
        throw new Error(`Duplicate API route for ${route.method} ${route.path}`);
      methods.add(route.method);
      manifest.set(route.path, methods);
    }
    const routeManifest = [...manifest]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, methods]) => ({ path, methods: [...methods].sort() }));
    const manifestSource = routeManifest.length
      ? `[\n${routeManifest
          .map(
            ({ path, methods }) =>
              `  {\n    path: ${JSON.stringify(path)},\n    methods: [${methods.map((method) => JSON.stringify(method)).join(", ")}],\n  },`,
          )
          .join("\n")}\n]`
      : "[]";
    if (coreAPITypes.length) {
      imports.unshift(`import type { ${coreAPITypes.join(", ")} } from "@farm.js/core/api";`);
    }

    return `/**
 * Auto-generated API router types
 * This file is automatically generated - do not edit manually
 *
 * Server modules are imported only as types. Runtime data contains paths and methods only.
 */

${imports.join("\n")}

// Type-only representation of your API routes
export type APIRouter = ${pluginTypes.length ? `${pluginTypes.join(" & ")} & ` : ""}{
${typeExports}
};

// Pass this schema-free manifest to createApiClients({ routes: apiRoutes }).
export const apiRoutes = ${manifestSource} as const;
`;
  }

  private getRouteImportPath(
    route: Pick<APIRouteInfo, "filePath" | "relativePath">,
    outFile?: string,
  ): string {
    if (!outFile) {
      return `../app/${route.relativePath.replace(/\\/g, "/").replace(/\.(ts|tsx|js|jsx)$/, "")}`;
    }

    const relativeImport = relative(dirname(outFile), route.filePath)
      .replace(/\\/g, "/")
      .replace(/\.(ts|tsx|js|jsx)$/, "");
    return relativeImport.startsWith(".") ? relativeImport : `./${relativeImport}`;
  }

  private pathToRouteName(path: string): string {
    // Replace (not strip) invalid identifier characters, so /api/id and
    // /api/[id] do not normalize to the same name.
    return (path === "/api" ? "root" : path.replace(/^\/api\//, ""))
      .replace(/\//g, "_")
      .replace(/[^a-zA-Z0-9_]/g, "_");
  }

  private uniqueRouteName(path: string, usedNames: Map<string, number>): string {
    const base = this.pathToRouteName(path);
    const seen = usedNames.get(base);
    usedNames.set(base, (seen ?? 0) + 1);
    // Suffix any remaining collision so the generated import aliases are
    // always distinct identifiers.
    return seen ? `${base}_${seen + 1}` : base;
  }

  private structureToTypeString(obj: any, indent: number): string {
    const spaces = "  ".repeat(indent);
    const lines: string[] = [];

    for (const [key, value] of Object.entries(obj)) {
      const propertyKey = this.toTypePropertyKey(key);

      if (typeof value === "string") {
        // It's a type reference
        lines.push(`${spaces}${propertyKey}: ${value};`);
      } else if (typeof value === "object") {
        // It's a nested object
        lines.push(`${spaces}${propertyKey}: {`);
        lines.push(this.structureToTypeString(value, indent + 1));
        lines.push(`${spaces}};`);
      }
    }

    return lines.join("\n");
  }

  private toTypePropertyKey(key: string): string {
    return /^[$A-Z_][0-9A-Z_$]*$/i.test(key) ? key : JSON.stringify(key);
  }

  /**
   * Generate the API index file
   */
  generateAPIIndex(outputPath: string): void {
    const routes = this.scanAPIRoutes();
    const content = this.generateAPIRouter(routes, { outFile: outputPath });

    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileIfChanged(outputPath, content);
    console.log(`✅ Generated API types for ${routes.length} routes`);
  }
}
