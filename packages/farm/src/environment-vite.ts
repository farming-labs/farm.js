import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { createFarmDiagnostic, createFarmSourceLocator, formatFarmDiagnostic } from "./diagnostics";
import type { FarmEnvironment } from "./environment";
import { findFarmClientOnlyImport } from "./islands-react-server-exports";
import { getFarmSourceRoots, type ResolvedFarmLayer } from "./layers";
import { getFarmRendererComponentExtensions, type FarmRenderer } from "./renderer";
import {
  findClientNodeBuiltinChain,
  isProgrammaticRouteActionProxy,
  type FarmProgrammaticRoutesPluginApi,
} from "./programmatic-routes-client";
import { PROGRAMMATIC_ROUTE_FILE_NAMES, parseProgrammaticRouteModuleId } from "./routes-shared";
import {
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
} from "./server-components-mode";
import { getFarmClientReachableModules, hasUseClientDirective } from "./utils/client-component";
import { type FarmSourceSnapshotStore, withFarmSourceSnapshotOf } from "./utils/source-snapshot";

type EnvironmentFunctionKind = "createServerOnlyFn" | "createClientOnlyFn" | "createIsomorphicFn";

interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

interface EnvironmentCall {
  node: AstNode;
  kind: EnvironmentFunctionKind;
}

interface Replacement {
  start: number;
  end: number;
  code: string;
}

export interface TransformEnvironmentFunctionsOptions {
  code: string;
  id: string;
  environment: FarmEnvironment;
  parse: (code: string) => AstNode;
  /**
   * The renderer's component extensions, such as `.svelte` or `.vue`. Its Vite plugin has
   * compiled these files to JavaScript by the time this transform runs.
   */
  componentExtensions?: ReadonlySet<string>;
}

export interface TransformEnvironmentFunctionsResult {
  code: string;
}

const ENVIRONMENT_IMPORTS = new Set([
  "@farm.js/core",
  "@farm.js/core/environment",
  "@farm.js/core/server",
]);
const ENVIRONMENT_FUNCTIONS = new Set<EnvironmentFunctionKind>([
  "createServerOnlyFn",
  "createClientOnlyFn",
  "createIsomorphicFn",
]);
const ENVIRONMENT_FUNCTION_NAME = new RegExp([...ENVIRONMENT_FUNCTIONS].join("|"));
const MODULE_EXTENSION_RE = /\.[cm]?[jt]sx?$/;

export function transformEnvironmentFunctions(
  options: TransformEnvironmentFunctionsOptions,
): TransformEnvironmentFunctionsResult | null {
  if (
    !isTransformableModule(options.id, options.componentExtensions) ||
    !containsEnvironmentFunction(options.code)
  ) {
    return null;
  }

  let output = options.code;
  let transformed = false;

  for (let pass = 0; pass < 20; pass++) {
    const ast = options.parse(output);
    const bindings = findEnvironmentFunctionBindings(ast);
    if (bindings.named.size === 0 && bindings.namespaces.size === 0) break;

    const calls = findEnvironmentCalls(ast, bindings);
    if (calls.length === 0) break;

    const innermostCalls = calls.filter(
      (call) =>
        !calls.some(
          (candidate) =>
            candidate !== call &&
            candidate.node.start > call.node.start &&
            candidate.node.end < call.node.end,
        ),
    );
    const replacements = innermostCalls.map((call) =>
      createReplacement(output, options.id, options.environment, call),
    );

    output = applyReplacements(output, replacements);
    transformed = true;
  }

  if (!transformed) return null;

  const remainingAst = options.parse(output);
  const remainingBindings = findEnvironmentFunctionBindings(remainingAst);
  if (findEnvironmentCalls(remainingAst, remainingBindings).length > 0) {
    throw transformError(options.id, "environment functions are nested too deeply");
  }

  return { code: output };
}

export interface FarmEnvironmentFunctionsPluginOptions {
  /** The app's root, srcDir, and layers: where Farm loads programmatic routes files from. */
  root?: string;
  srcDir?: string;
  layers?: readonly ResolvedFarmLayer[];
  serverComponents?: unknown;
  experimental?: { serverComponents?: unknown };
  /** The app's renderer: modules with its component extensions get the same transform. */
  renderer?: Pick<FarmRenderer, "componentExtensions"> | false;
  /** @internal Build-scoped source snapshot shared with route planning and bundle transforms. */
  sourceSnapshot?: FarmSourceSnapshotStore;
}

export function farmEnvironmentFunctionsPlugin(
  options: FarmEnvironmentFunctionsPluginOptions = {},
): Plugin {
  // Programmatic routes files hold server-only route hooks (guards, data, API handlers) and
  // whatever they import. The browser copy of a route imports only its component module, so
  // none of them, nor the modules that export route definitions, may reach the client.
  let routesFiles = new Set<string>();
  const componentExtensions = new Set(
    getFarmRendererComponentExtensions(options.renderer || undefined),
  );
  let farmApi: FarmProgrammaticRoutesPluginApi | undefined;
  let isBuild = false;
  let projectRoot = process.cwd();
  let sources: { for: unknown; files: ReadonlySet<string> } | undefined;
  const routeSourceFiles = (): ReadonlySet<string> => {
    const clientRoutes = farmApi?.getProgrammaticClientRoutes();
    if (sources?.for !== clientRoutes || !sources) {
      sources = {
        for: clientRoutes,
        files: new Set([
          ...routesFiles,
          ...[...(clientRoutes?.routeSourceFiles ?? [])].map(resolvedFile),
        ]),
      };
    }
    return sources.files;
  };
  // Only a path is relative to the root; a chain can end in a builtin id such as `node:fs`.
  const relativeFile = (file: string) =>
    path.isAbsolute(file) ? path.relative(projectRoot, file).replace(/\\/g, "/") || file : file;
  const routeSourceError = (file: string, importers: readonly string[] = []) =>
    formatFarmDiagnostic(
      createFarmDiagnostic(
        "CLIENT_ROUTES_FILE",
        file,
        "This module defines programmatic routes, but the browser bundle imports it" +
          (importers.length > 0 ? ` (from ${importers.map(relativeFile).join(", ")})` : "") +
          ". Routes files and the modules that define routes carry server-only guards, " +
          "data hooks, and API handlers, so they never reach the browser.",
      ),
      projectRoot,
    );

  const islandsMode =
    resolveFarmServerComponentsMode(readFarmServerComponentsConfig(options)) === "islands";
  let resolvedRoot: string | undefined;
  let resolvedRootPrefix: string | undefined;
  let cachedClientReachable: Set<string> | undefined;
  const diskUseClientCache = new Map<string, boolean>();
  const getResolvedRoot = () => {
    if (resolvedRoot === undefined) {
      resolvedRoot = realpathSync(options.root ?? projectRoot);
      resolvedRootPrefix = resolvedRoot.endsWith(path.sep)
        ? resolvedRoot
        : `${resolvedRoot}${path.sep}`;
    }
    return resolvedRoot;
  };
  const isInsideResolvedRoot = (file: string, root: string) =>
    file === root || file.startsWith(resolvedRootPrefix!);
  const hasDiskUseClientDirective = (file: string): boolean => {
    if (isBuild) {
      const cached = diskUseClientCache.get(file);
      if (cached !== undefined) return cached;
    }
    const value = existsSync(file) && hasUseClientDirective(readFileSync(file, "utf8"));
    if (isBuild) diskUseClientCache.set(file, value);
    return value;
  };
  const runWithBuildSnapshot = <T>(operation: () => T): T =>
    isBuild && options.sourceSnapshot
      ? withFarmSourceSnapshotOf(options.sourceSnapshot, operation)
      : operation();

  const plugin: Plugin = {
    name: "farm:environment-functions",
    enforce: "post",

    configResolved(config) {
      isBuild = config.command === "build";
      // `farm dev` checks each module for route definitions too, and islands mode checks the imports
      // of server modules. In other builds only modules with an environment function matter.
      plugin.transform =
        isBuild && !islandsMode
          ? { filter: { code: ENVIRONMENT_FUNCTION_NAME }, handler: transform }
          : transform;
      projectRoot = config.root;
      resolvedRoot = undefined;
      resolvedRootPrefix = undefined;
      cachedClientReachable = undefined;
      diskUseClientCache.clear();
      farmApi = config.plugins.find((plugin) => plugin.name === "farm")?.api as
        | FarmProgrammaticRoutesPluginApi
        | undefined;
      sources = undefined;
      routesFiles = new Set(
        getFarmSourceRoots({ ...options, root: options.root ?? config.root }).flatMap((source) =>
          PROGRAMMATIC_ROUTE_FILE_NAMES.map((name) =>
            resolvedFile(path.resolve(source.root, source.srcDir, name)),
          ),
        ),
      );
    },

    transform(code, id, transformOptions) {
      const environment = resolveBuildEnvironment(
        this as unknown as { environment?: { name?: string } },
        transformOptions?.ssr,
      );
      const parse = (source: string) => this.parse(source) as unknown as AstNode;
      const result = transformEnvironmentFunctions({
        code,
        id,
        environment,
        parse,
        componentExtensions,
      });
      // Development serves modules one by one, so check each as the browser asks for it.
      // A build checks the finished bundle instead, where only shipped modules count.
      if (
        environment === "client" &&
        !isBuild &&
        !parseProgrammaticRouteModuleId(id) &&
        routeSourceFiles().has(moduleFile(id)) &&
        !isProgrammaticRouteActionProxy(code)
      ) {
        this.error(routeSourceError(moduleFile(id)));
      }
      if (
        environment === "server" &&
        islandsMode &&
        isApplicationScript(id) &&
        !hasUseClientDirective(code) &&
        (code.includes("import") || code.includes("export"))
      ) {
        const file = id.split("?", 1)[0]!;
        const resolvedModuleFile = path.resolve(file);
        // Vite ids are real paths; a symlinked root must compare as one.
        const root = getResolvedRoot();
        const insideRoot = isInsideResolvedRoot(resolvedModuleFile, root);
        // The whole app counts: a client module can live outside `srcDir`, and one a shared
        // workspace package holds is outside the root, so its own directive has to count too.
        const reached = runWithBuildSnapshot(() => {
          const clientReachable = isBuild
            ? (cachedClientReachable ??= getFarmClientReachableModules(root, root))
            : getFarmClientReachableModules(root, root);
          if (clientReachable.has(resolvedModuleFile)) return null;
          if (!insideRoot && hasDiskUseClientDirective(resolvedModuleFile)) return null;
          const candidate = findFarmClientOnlyImport(code, file);
          if (candidate && insideRoot && hasDiskUseClientDirective(resolvedModuleFile)) {
            return null;
          }
          return candidate;
        });
        if (reached) {
          const chain = reached.chain
            .map((step) => path.relative(root, step).replace(/\\/g, "/"))
            .join(" -> ");
          // The position of the specifier string in the import that reaches the package.
          const importMatch = new RegExp(
            String.raw`\b(?:from|import)\s*["']` +
              reached.specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
              `["']`,
          ).exec(code);
          const importAt = importMatch
            ? importMatch.index + importMatch[0].search(/["']/)
            : undefined;
          const locate = createFarmSourceLocator(code, () => this.getCombinedSourcemap());
          this.error(
            formatFarmDiagnostic(
              createFarmDiagnostic(
                "SERVER_CLIENT_ONLY_IMPORT",
                file,
                `This module is server code, but its import of "${reached.specifier}" reaches "client-only" (${chain}), so that package can only run in the browser.`,
                importAt === undefined ? undefined : locate(importAt),
              ),
              root,
            ),
          );
        }
      }
      return result ? { code: result.code, map: null } : null;
    },

    generateBundle() {
      const context = this as unknown as { environment?: { name?: string } };
      if (resolveBuildEnvironment(context, false) !== "client") return;
      // Every module in the client graph counts, including one tree-shaking emptied: the
      // modules it imports for their side effects still ship.
      const forbidden = routeSourceFiles();
      for (const id of this.getModuleIds()) {
        if (parseProgrammaticRouteModuleId(id)) {
          // Defense in depth: a component module whose static imports reach a Node builtin
          // carries server-only code into the browser.
          const chain = findClientNodeBuiltinChain(id, (moduleId) => {
            return this.getModuleInfo(moduleId)?.importedIds;
          });
          if (chain) {
            this.error(
              formatFarmDiagnostic(
                createFarmDiagnostic(
                  "CLIENT_ROUTE_SERVER_IMPORT",
                  moduleFile(id),
                  `The browser bundle reaches the server-only module "${chain.at(-1)}" through this programmatic route module: ${chain
                    .map((step) => relativeFile(moduleFile(step)))
                    .join(" -> ")}.`,
                ),
                projectRoot,
              ),
            );
          }
          continue;
        }
        if (!forbidden.has(moduleFile(id))) continue;
        const info = this.getModuleInfo(id);
        if (isProgrammaticRouteActionProxy(info?.code)) continue;
        this.error(routeSourceError(moduleFile(id), info?.importers.map(moduleFile)));
      }
    },
  };
  const transform = plugin.transform as Extract<Plugin["transform"], (...args: never[]) => unknown>;
  return plugin;
}

/** An application's own script: not a package, a virtual module or Farm's generated code. */
function isApplicationScript(id: string): boolean {
  return (
    !id.startsWith("\0") &&
    !id.includes("/node_modules/") &&
    !id.includes("/.farm/") &&
    /\.[cm]?[jt]sx?(?:$|\?)/.test(id)
  );
}

function moduleFile(id: string): string {
  return id.split("?", 1)[0]!.replace(/\\/g, "/");
}

/** A file path as Vite ids spell it: symlinks resolved, forward slashes. */
function resolvedFile(filePath: string): string {
  try {
    return moduleFile(realpathSync(filePath));
  } catch {
    return moduleFile(filePath);
  }
}

function resolveBuildEnvironment(
  context: { environment?: { name?: string } },
  ssr: boolean | undefined,
): FarmEnvironment {
  if (context.environment?.name === "client") return "client";
  if (context.environment?.name === "rsc" || context.environment?.name === "ssr") {
    return "server";
  }
  return ssr ? "server" : "client";
}

function findEnvironmentFunctionBindings(ast: AstNode) {
  const named = new Map<string, EnvironmentFunctionKind>();
  const namespaces = new Set<string>();
  const body = Array.isArray(ast.body) ? ast.body : [];

  for (const statement of body) {
    if (!isAstNode(statement) || statement.type !== "ImportDeclaration") continue;
    const source = isAstNode(statement.source) ? statement.source.value : undefined;
    if (typeof source !== "string" || !ENVIRONMENT_IMPORTS.has(source)) continue;

    const specifiers = Array.isArray(statement.specifiers) ? statement.specifiers : [];
    for (const specifier of specifiers) {
      if (!isAstNode(specifier) || !isAstNode(specifier.local)) continue;
      const localName = specifier.local.name;
      if (typeof localName !== "string") continue;

      if (specifier.type === "ImportNamespaceSpecifier") {
        namespaces.add(localName);
        continue;
      }

      if (specifier.type !== "ImportSpecifier" || !isAstNode(specifier.imported)) continue;
      const importedName = specifier.imported.name ?? specifier.imported.value;
      if (isEnvironmentFunctionKind(importedName)) {
        named.set(localName, importedName);
      }
    }
  }

  return { named, namespaces };
}

function findEnvironmentCalls(
  ast: AstNode,
  bindings: ReturnType<typeof findEnvironmentFunctionBindings>,
): EnvironmentCall[] {
  const calls: EnvironmentCall[] = [];

  walkAst(ast, (node, ancestors) => {
    if (node.type !== "CallExpression" || !isAstNode(node.callee)) return;

    if (node.callee.type === "Identifier" && typeof node.callee.name === "string") {
      const kind = bindings.named.get(node.callee.name);
      if (kind && !isNameShadowed(node.callee.name, ancestors)) calls.push({ node, kind });
      return;
    }

    if (
      node.callee.type !== "MemberExpression" ||
      node.callee.computed === true ||
      !isAstNode(node.callee.object) ||
      !isAstNode(node.callee.property) ||
      node.callee.object.type !== "Identifier" ||
      node.callee.property.type !== "Identifier" ||
      typeof node.callee.object.name !== "string" ||
      typeof node.callee.property.name !== "string" ||
      !bindings.namespaces.has(node.callee.object.name) ||
      isNameShadowed(node.callee.object.name, ancestors) ||
      !isEnvironmentFunctionKind(node.callee.property.name)
    ) {
      return;
    }

    calls.push({ node, kind: node.callee.property.name });
  });

  return calls;
}

function createReplacement(
  code: string,
  id: string,
  environment: FarmEnvironment,
  call: EnvironmentCall,
): Replacement {
  const args = Array.isArray(call.node.arguments) ? call.node.arguments : [];
  if (args.length !== 1 || !isAstNode(args[0]) || args[0].type === "SpreadElement") {
    throw transformError(id, `${call.kind}() requires exactly one static argument`);
  }

  let replacement: string;
  if (call.kind === "createIsomorphicFn") {
    replacement = selectIsomorphicImplementation(code, id, environment, args[0]);
  } else {
    const expected = call.kind === "createServerOnlyFn" ? "server" : "client";
    replacement =
      environment === expected
        ? readNode(code, args[0])
        : `(0, ${readNode(code, call.node.callee as AstNode)})(undefined, ${JSON.stringify(environment)})`;
  }

  return {
    start: call.node.start,
    end: call.node.end,
    code: `(${replacement})`,
  };
}

function selectIsomorphicImplementation(
  code: string,
  id: string,
  environment: FarmEnvironment,
  optionsNode: AstNode,
): string {
  if (optionsNode.type !== "ObjectExpression") {
    throw transformError(id, "createIsomorphicFn() requires an inline options object");
  }

  const properties = Array.isArray(optionsNode.properties) ? optionsNode.properties : [];
  if (properties.some((property) => isAstNode(property) && property.type === "SpreadElement")) {
    throw transformError(id, "createIsomorphicFn() does not support spread properties");
  }

  let selectedProperty: AstNode | undefined;
  for (const property of properties) {
    if (!isAstNode(property) || property.type !== "Property" || property.computed === true) {
      continue;
    }
    const key = readPropertyName(property.key);
    if (key === environment) selectedProperty = property;
  }

  if (!selectedProperty || !isAstNode(selectedProperty.value)) {
    throw transformError(id, `createIsomorphicFn() requires a ${environment} implementation`);
  }
  if (selectedProperty.kind !== undefined && selectedProperty.kind !== "init") {
    throw transformError(id, "createIsomorphicFn() does not support getters or setters");
  }

  return selectedProperty.method === true
    ? renderObjectMethod(code, id, selectedProperty.value)
    : readNode(code, selectedProperty.value);
}

function renderObjectMethod(code: string, id: string, functionNode: AstNode): string {
  if (!isAstNode(functionNode.body) || !Array.isArray(functionNode.params)) {
    throw transformError(id, "createIsomorphicFn() received an unsupported method");
  }

  const params = functionNode.params.map((param) => {
    if (!isAstNode(param)) {
      throw transformError(id, "createIsomorphicFn() received an unsupported parameter");
    }
    return readNode(code, param);
  });
  const asyncPrefix = functionNode.async === true ? "async " : "";
  const generatorMarker = functionNode.generator === true ? "*" : "";
  return `${asyncPrefix}function${generatorMarker}(${params.join(", ")}) ${readNode(code, functionNode.body)}`;
}

function applyReplacements(code: string, replacements: Replacement[]): string {
  let output = code;
  for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
    output = output.slice(0, replacement.start) + replacement.code + output.slice(replacement.end);
  }
  return output;
}

function walkAst(
  node: AstNode,
  visit: (node: AstNode, ancestors: readonly AstNode[]) => void,
  ancestors: readonly AstNode[] = [],
) {
  visit(node, ancestors);
  const childAncestors = [...ancestors, node];

  for (const [key, value] of Object.entries(node)) {
    if (key === "start" || key === "end" || key === "loc" || key === "range") continue;
    if (isAstNode(value)) {
      walkAst(value, visit, childAncestors);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (isAstNode(item)) walkAst(item, visit, childAncestors);
      }
    }
  }
}

function isNameShadowed(name: string, ancestors: readonly AstNode[]): boolean {
  for (const [index, ancestor] of ancestors.entries()) {
    if (isFunctionNode(ancestor)) {
      const params = Array.isArray(ancestor.params) ? ancestor.params : [];
      if (params.some((param) => patternContainsName(param, name))) return true;
      if (patternContainsName(ancestor.id, name)) return true;
      if (
        isAstNode(ancestor.body) &&
        ancestors.slice(index + 1).includes(ancestor.body) &&
        functionBodyDeclaresVarName(ancestor.body, name)
      ) {
        return true;
      }
    }

    if (ancestor.type === "CatchClause" && patternContainsName(ancestor.param, name)) {
      return true;
    }

    if (
      (ancestor.type === "BlockStatement" || ancestor.type === "StaticBlock") &&
      blockDeclaresName(ancestor, name)
    ) {
      return true;
    }

    if (loopDeclaresName(ancestor, name)) return true;

    if (
      ancestor.type === "SwitchStatement" &&
      ancestors.slice(index + 1).some((candidate) => candidate.type === "SwitchCase") &&
      switchDeclaresName(ancestor, name)
    ) {
      return true;
    }

    if (
      ancestor.type === "ClassExpression" &&
      patternContainsName(ancestor.id, name) &&
      ancestors.slice(index + 1).some((candidate) => candidate.type === "ClassBody")
    ) {
      return true;
    }
  }

  return false;
}

function functionBodyDeclaresVarName(body: AstNode, name: string): boolean {
  if (body.type === "VariableDeclaration" && body.kind === "var") {
    const declarations = Array.isArray(body.declarations) ? body.declarations : [];
    if (
      declarations.some(
        (declaration) => isAstNode(declaration) && patternContainsName(declaration.id, name),
      )
    ) {
      return true;
    }
  }

  for (const [key, value] of Object.entries(body)) {
    if (key === "start" || key === "end" || key === "loc" || key === "range") continue;
    if (isAstNode(value)) {
      if (isNestedVarScope(value)) continue;
      if (functionBodyDeclaresVarName(value, name)) return true;
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (!isAstNode(item) || isNestedVarScope(item)) continue;
        if (functionBodyDeclaresVarName(item, name)) return true;
      }
    }
  }

  return false;
}

function isNestedVarScope(node: AstNode): boolean {
  return (
    isFunctionNode(node) || node.type === "ClassDeclaration" || node.type === "ClassExpression"
  );
}

function loopDeclaresName(node: AstNode, name: string): boolean {
  const declaration =
    node.type === "ForStatement"
      ? node.init
      : node.type === "ForInStatement" || node.type === "ForOfStatement"
        ? node.left
        : undefined;
  if (!isAstNode(declaration) || declaration.type !== "VariableDeclaration") return false;

  const declarations = Array.isArray(declaration.declarations) ? declaration.declarations : [];
  return declarations.some((item) => isAstNode(item) && patternContainsName(item.id, name));
}

function switchDeclaresName(node: AstNode, name: string): boolean {
  const cases = Array.isArray(node.cases) ? node.cases : [];
  return cases.some((switchCase) => {
    if (!isAstNode(switchCase) || !Array.isArray(switchCase.consequent)) return false;
    return switchCase.consequent.some((statement) => {
      if (!isAstNode(statement)) return false;
      if (
        (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") &&
        patternContainsName(statement.id, name)
      ) {
        return true;
      }
      if (statement.type !== "VariableDeclaration" || statement.kind === "var") return false;
      const declarations = Array.isArray(statement.declarations) ? statement.declarations : [];
      return declarations.some(
        (declaration) => isAstNode(declaration) && patternContainsName(declaration.id, name),
      );
    });
  });
}

function blockDeclaresName(block: AstNode, name: string): boolean {
  const statements = Array.isArray(block.body) ? block.body : [];
  for (const statement of statements) {
    if (!isAstNode(statement)) continue;
    if (
      (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") &&
      patternContainsName(statement.id, name)
    ) {
      return true;
    }
    if (statement.type !== "VariableDeclaration" || !Array.isArray(statement.declarations)) {
      continue;
    }
    if (
      statement.declarations.some(
        (declaration) => isAstNode(declaration) && patternContainsName(declaration.id, name),
      )
    ) {
      return true;
    }
  }
  return false;
}

function patternContainsName(value: unknown, name: string): boolean {
  if (!isAstNode(value)) return false;
  if (value.type === "Identifier") return value.name === name;

  if (value.type === "RestElement") return patternContainsName(value.argument, name);
  if (value.type === "AssignmentPattern") return patternContainsName(value.left, name);
  if (value.type === "Property") return patternContainsName(value.value, name);

  const elements = Array.isArray(value.elements)
    ? value.elements
    : Array.isArray(value.properties)
      ? value.properties
      : [];
  return elements.some((element) => patternContainsName(element, name));
}

function isFunctionNode(node: AstNode): boolean {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

function readPropertyName(value: unknown): string | undefined {
  if (!isAstNode(value)) return undefined;
  if (value.type === "Identifier" && typeof value.name === "string") return value.name;
  if (value.type === "Literal" && typeof value.value === "string") return value.value;
  return undefined;
}

function readNode(code: string, node: AstNode): string {
  return code.slice(node.start, node.end);
}

function isAstNode(value: unknown): value is AstNode {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as AstNode).type === "string" &&
    typeof (value as AstNode).start === "number" &&
    typeof (value as AstNode).end === "number"
  );
}

function isEnvironmentFunctionKind(value: unknown): value is EnvironmentFunctionKind {
  return typeof value === "string" && ENVIRONMENT_FUNCTIONS.has(value as EnvironmentFunctionKind);
}

function containsEnvironmentFunction(code: string): boolean {
  return ENVIRONMENT_FUNCTION_NAME.test(code);
}

function isTransformableModule(
  id: string,
  componentExtensions: ReadonlySet<string> = new Set(),
): boolean {
  const [cleanId = id, query = ""] = id.split("?", 2);
  if (/\.d\.[cm]?ts$/.test(cleanId)) return false;
  if (MODULE_EXTENSION_RE.test(cleanId)) return true;
  // A `.svelte` or `.vue` style block is a sub-request of the same file, and it is CSS.
  return (
    componentExtensions.has(path.extname(cleanId).toLowerCase()) &&
    !/(?:^|&)type=style\b/.test(query)
  );
}

function transformError(id: string, message: string): Error {
  return new Error(`[Farm environment functions] ${message} in ${id.split("?", 1)[0]}`);
}
