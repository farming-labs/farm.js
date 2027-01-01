import path from "node:path";
import { parseAst } from "rolldown/parseAst";
import { memoizeInFarmSourceSnapshot } from "./source-snapshot";

/**
 * Finds the async server components that a synchronous page or layout renders. React cannot run them
 * in the browser, so such an owner cannot hydrate as one root: outside `<Suspense>` the whole page
 * goes blank, and inside it the content stays without its client components.
 */

type AstNode = Record<string, any>;

export interface ImportedName {
  specifier: string;
  /** The export's name; `"*"` for the whole module. */
  name: string;
}

/**
 * Whether props are data, which can cross to the browser on their own: `"inherited"` when that
 * depends on the props the component around them gets.
 */
type PlainProps = boolean | "inherited";

/** What an element or a reference leads to: an app's server or client component, or neither. */
type ComponentKind = "server" | "client" | "other";

export interface ComponentUse {
  /** The binding: `Row`, or `Parts` in `<Parts.Row />`. */
  name: string;
  member?: string;
  /**
   * The props that carry a prop of the component around it, as `[prop, its prop]`: `"children"` for
   * what is between the tags, and `"*"` for all of them (`{...props}`).
   */
  passes: ReadonlyArray<readonly [prop: string, from: string]>;
  /**
   * Every render has it, and outside the elements of other components: one of those may be a
   * `<Suspense>`, or render one around its children.
   */
  certain: boolean;
  plain: PlainProps;
  /**
   * Whether a server tree can carry the props: elements too, but no value that the source does not
   * show to be data.
   */
  tree: PlainProps;
}

export interface ComponentSource {
  async: boolean;
  /** A function: something else that renders, such as a context, has no place in a server tree. */
  isFunction: boolean;
  /** Its own code reads the page, or makes elements that a server tree cannot hold. */
  opaque: boolean;
  uses: ComponentUse[];
  /** The other bindings its code reads: a function it calls may return elements too. */
  references: Set<string>;
  /** Its own code needs the browser: an event handler, a ref, a form action or a hook. */
  interactive: boolean;
  /** The hooks it calls, as written: `useId`, or `React.useId`. */
  hooks: Set<string>;
  /** It calls `use` with a value that may be a context: the source does not show a promise. */
  readsContext: boolean;
}

export interface ModuleComponents {
  components: Map<string, ComponentSource>;
  imports: Map<string, ImportedName>;
  exports: Map<string, string | ImportedName>;
  /** The specifiers of `export * from "..."`. */
  stars: string[];
}

export interface FarmAsyncChildren {
  /** Every render has an async component outside `<Suspense>`: one root never works. */
  certain: boolean;
  /**
   * Outside the async components, the owner has nothing that needs its own code in the browser, and
   * its client components get only data. They work the same as islands.
   */
  plain: boolean;
  /** Outside the async components, a server tree holds all of the owner, and it works the same. */
  tree: boolean;
}

export interface FarmAsyncChildrenResolver {
  /** The source of an app module; null for a client component, which renders in the browser. */
  readServerModule(file: string): string | null;
  /** The file of an import, or null for a package. */
  resolve(importer: string, specifier: string): string | null;
}

/** Matches source that can declare an async component. */
export const FARM_ASYNC_SOURCE = /\basync\b/;

/** Ends a cycle of modules that export each other's names. */
export const MAX_REEXPORTS = 20;
const COMPONENT_NAME = /^[A-Z]/;
const HOOK_NAME = /^use[A-Z]/;
const INTERACTIVE_ATTRIBUTE = /^(?:on[A-Z]\w*|ref|action|formAction)$/;
const FUNCTION_TYPES = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "FunctionDeclaration",
]);
/** What makes a new value, such as a promise. */
const CALL_TYPES = new Set(["AwaitExpression", "CallExpression", "NewExpression"]);
/** What may not run, or run more than once, in a render. */
const CONDITIONAL_TYPES = new Set([
  ...FUNCTION_TYPES,
  "ConditionalExpression",
  "DoWhileStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "IfStatement",
  "LogicalExpression",
  "SwitchStatement",
  "TryStatement",
  "WhileStatement",
]);
/** The props of a page and a layout that are data. */
const ROUTE_DATA_PROPS = new Set(["params", "searchParams"]);
/** React's components that a server tree holds. */
const TREE_REACT_COMPONENTS = new Set(["Fragment", "StrictMode", "Suspense"]);
/** Calls that make elements from components and props that `ComponentUse` does not show. */
const ELEMENT_CALLS = new Set(["cloneElement", "createElement", "jsx", "jsxs"]);
const BROWSER_GLOBALS = new Set([
  "document",
  "localStorage",
  "location",
  "navigator",
  "sessionStorage",
  "window",
]);
/** Calls on data that return data, or what their callback does. */
const DATA_METHODS = new Set(["filter", "flatMap", "join", "map", "slice"]);
/** Calls that return the component they get. */
const COMPONENT_WRAPPERS = new Set(["cache", "memo"]);
/** Expressions around a value that types add. */
const TYPE_WRAPPERS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
]);

/** The async components `ownerFile`'s default export renders, or null without one. */
export function findFarmAsyncChildren(
  ownerFile: string,
  resolver: FarmAsyncChildrenResolver,
): FarmAsyncChildren | null {
  const rendered = walkComponents(ownerFile, resolver, false);
  if (!rendered.async) return null;
  if (rendered.certain) return { certain: true, plain: false, tree: false };
  const { plain, tree } = walkComponents(ownerFile, resolver, true);
  return { certain: false, plain, tree };
}

/** How a component is rendered. */
interface Rendering {
  certain: boolean;
  /** Whether the props it gets are data. */
  plain: boolean;
  /** Whether a server tree can carry the props it gets. */
  tree: boolean;
}

function walkComponents(
  ownerFile: string,
  resolver: FarmAsyncChildrenResolver,
  /** Also follow what a component's code calls and reads, not only the elements it renders. */
  followReferences: boolean,
): { async: boolean; certain: boolean; plain: boolean; tree: boolean } {
  const seen = new Set<string>();
  const result = { async: false, certain: false, plain: true, tree: true };

  /** Visits an export of an app module. */
  const visitExport = (
    file: string,
    name: string,
    how: Rendering,
    depth: number,
  ): ComponentKind => {
    if (depth > MAX_REEXPORTS) return "other";
    const code = resolver.readServerModule(file);
    if (code === null) return "client";
    const module = readFarmModuleComponents(code, file);
    if (!module) return "other";
    const target = module.exports.get(name);
    if (typeof target === "string") return visitBinding(file, module, target, how, depth);
    if (target) return visitImport(file, target, how, depth);
    for (const specifier of module.stars) {
      const kind = visitImport(file, { specifier, name }, how, depth);
      if (kind === "server") return kind;
    }
    return "other";
  };

  const visitImport = (
    importer: string,
    imported: ImportedName,
    how: Rendering,
    depth: number,
  ): ComponentKind => {
    const file = imported.name === "*" ? null : resolver.resolve(importer, imported.specifier);
    return file === null ? "other" : visitExport(file, imported.name, how, depth + 1);
  };

  const visitBinding = (
    file: string,
    module: ModuleComponents,
    name: string,
    how: Rendering,
    depth: number,
  ): ComponentKind => {
    const component = module.components.get(name);
    if (!component) {
      const imported = module.imports.get(name);
      return imported === undefined ? "other" : visitImport(file, imported, how, depth);
    }
    const kind = component.isFunction ? "server" : "other";
    const isOwner = seen.size === 0;
    if (component.async && !isOwner) {
      result.async = true;
      if (how.certain) result.certain = true;
      return kind;
    }
    const key = [file, name, how.certain, how.plain, how.tree].join("\0");
    if (seen.has(key)) return kind;
    seen.add(key);
    if (component.interactive) result.plain = false;
    if (component.interactive || component.opaque) result.tree = false;
    for (const use of component.uses) {
      const next = {
        certain: how.certain && use.certain,
        plain: use.plain === "inherited" ? how.plain : use.plain,
        tree: use.tree === "inherited" ? how.tree : use.tree,
      };
      const imported = module.imports.get(use.name);
      const used =
        use.member !== undefined && imported?.name === "*"
          ? visitImport(file, { ...imported, name: use.member }, next, 0)
          : visitBinding(file, module, use.name, next, 0);
      // A client component, or one that this cannot follow.
      if (used !== "server" && !next.plain) result.plain = false;
      if (
        used === "client" ? !next.tree : used === "other" && !(isFarmLink(imported) && next.plain)
      )
        result.tree = false;
    }
    if (followReferences) {
      for (const reference of component.references) {
        const target = module.components.get(reference);
        // A call of an async function is how a component gets data.
        if (!target?.async) {
          visitBinding(file, module, reference, { certain: false, plain: false, tree: false }, 0);
        }
      }
    }
    return kind;
  };

  // The props of a page or layout are data, but for the content a layout wraps (ROUTE_DATA_PROPS).
  // A tree has a place for that content.
  const how = { certain: true, plain: false, tree: true };
  if (visitExport(ownerFile, "default", how, 0) !== "server") result.tree = false;
  return result;
}

/** A server tree holds a `Link` as its anchor. */
function isFarmLink(imported: ImportedName | undefined): boolean {
  return imported?.name === "Link" && imported.specifier.startsWith("@farm.js/core");
}

/**
 * What `findFarmAsyncChildren` reads from a module, as text: an edit that keeps it cannot change the
 * plan of a page that renders the module.
 */
export function describeFarmModuleComponents(code: string, file: string): unknown {
  const module = readFarmModuleComponents(code, file);
  if (!module) return null;
  const uses = (component: ComponentSource) => [
    ...new Set(
      component.uses.map((use) =>
        [
          use.name,
          use.member ?? "",
          use.certain ? "certain" : "",
          use.plain,
          use.tree,
          ...use.passes,
        ].join(),
      ),
    ),
  ];
  return [
    [...module.components].map(([name, component]) => [
      name,
      component.async,
      component.isFunction,
      component.interactive,
      component.opaque,
      [...component.hooks],
      component.readsContext,
      uses(component),
      [...component.references],
    ]),
    [...module.imports],
    [...module.exports],
    module.stars,
  ];
}

export function readFarmModuleComponents(code: string, file: string): ModuleComponents | null {
  const extension = path.extname(file).slice(1);
  const lang = /^[cm]?ts$/.test(extension) ? "ts" : /^[cm]?jsx?$/.test(extension) ? "jsx" : "tsx";
  return memoizeInFarmSourceSnapshot(`module-components:${lang}`, code, () => {
    let program: AstNode;
    try {
      program = parseAst(code, { lang }) as unknown as AstNode;
    } catch {
      return null;
    }
    return scanProgram(program);
  });
}

function scanProgram(program: AstNode): ModuleComponents {
  const module: ModuleComponents = {
    components: new Map(),
    imports: new Map(),
    exports: new Map(),
    stars: [],
  };
  const scan = new ComponentScan(module, readDataNames(program));
  // Imports come first: a component's props are read against them.
  for (const statement of program.body as AstNode[]) scanImport(statement, module);
  for (const statement of program.body as AstNode[]) {
    const declaration = statement.declaration as AstNode | null | undefined;
    if (statement.type === "ExportAllDeclaration") {
      const specifier = String(statement.source.value);
      if (statement.exportKind === "type") continue;
      if (statement.exported) {
        module.exports.set(nameOf(statement.exported), { specifier, name: "*" });
      } else {
        module.stars.push(specifier);
      }
    } else if (statement.type === "ExportDefaultDeclaration") {
      const value = unwrap(declaration!);
      if (value.type === "Identifier") {
        module.exports.set("default", value.name);
      } else {
        const name = value.id?.name ?? "default";
        module.exports.set("default", name);
        scan.declare(name, value);
      }
    } else if (statement.type === "ExportNamedDeclaration") {
      if (statement.exportKind === "type") continue;
      if (declaration) {
        for (const name of scan.declareStatement(declaration)) module.exports.set(name, name);
        continue;
      }
      for (const specifier of statement.specifiers as AstNode[]) {
        if (specifier.exportKind === "type") continue;
        const local = nameOf(specifier.local);
        module.exports.set(
          nameOf(specifier.exported),
          statement.source ? { specifier: String(statement.source.value), name: local } : local,
        );
      }
    } else {
      scan.declareStatement(statement);
    }
  }
  scan.finish();
  return module;
}

function scanImport(statement: AstNode, module: ModuleComponents): void {
  if (statement.type !== "ImportDeclaration" || statement.importKind === "type") return;
  const specifier = String(statement.source.value);
  for (const entry of statement.specifiers as AstNode[]) {
    if (entry.importKind === "type") continue;
    const name =
      entry.type === "ImportDefaultSpecifier"
        ? "default"
        : entry.type === "ImportNamespaceSpecifier"
          ? "*"
          : nameOf(entry.imported);
    module.imports.set(entry.local.name, { specifier, name });
  }
}

class ComponentScan {
  /** Names bound to a function anywhere in the module: as a prop, one is not data. */
  private readonly functions = new Set<string>();
  /** Runs once every function's name is known. */
  private readonly pending: Array<() => void> = [];
  /** The names that the component being read binds its props to. */
  private props: ReadonlySet<string> = new Set();
  /** The names in that component that hold its props, or something made of them. */
  private held: HeldProps = new Map();
  /** The names in that component that a call gave a value to, such as `const user = getUser()`. */
  private called: ReadonlySet<string> = new Set();

  constructor(
    private readonly module: ModuleComponents,
    /** The names in the module that hold only data, as its source shows. */
    private readonly data: ReadonlySet<string>,
  ) {}

  /** Declares what a statement binds, and returns the names. */
  declareStatement(statement: AstNode): string[] {
    if (statement.type === "FunctionDeclaration" && statement.id) {
      this.declare(statement.id.name, statement);
      return [statement.id.name];
    }
    if (statement.type !== "VariableDeclaration") return [];
    const names: string[] = [];
    for (const declarator of statement.declarations as AstNode[]) {
      if (declarator.id.type !== "Identifier" || !declarator.init) continue;
      names.push(declarator.id.name);
      this.declare(declarator.id.name, declarator.init);
    }
    return names;
  }

  declare(name: string, value: AstNode): void {
    const source = unwrapComponent(value);
    const isFunction = FUNCTION_TYPES.has(source.type);
    if (isFunction) this.functions.add(name);
    const component: ComponentSource = {
      async: isFunction && source.async === true,
      isFunction,
      opaque: false,
      uses: [],
      references: new Set(),
      interactive: false,
      hooks: new Set(),
      readsContext: false,
    };
    this.module.components.set(name, component);
    this.noteFunctions(source);
    this.pending.push(() => {
      this.props = isFunction ? boundNames(source.params) : new Set();
      this.held = isFunction ? readHeldProps(source) : new Map();
      this.called = isFunction ? readCalled(source) : new Set();
      const body = isFunction ? (source.body as AstNode) : null;
      if (body?.type !== "BlockStatement") {
        this.visit(body ?? source, component, isFunction);
        return;
      }
      // After a return that may run, nothing renders every time.
      const returnsEarly = (body.body as AstNode[]).some(
        (statement) => statement.type !== "ReturnStatement" && mayReturn(statement),
      );
      for (const statement of body.body as AstNode[]) {
        this.visit(statement, component, statement.type === "ReturnStatement" && !returnsEarly);
      }
    });
  }

  finish(): void {
    for (const visit of this.pending) visit();
  }

  private noteFunctions(node: AstNode): void {
    walk(node, (child) => {
      if (child.type === "FunctionDeclaration" && child.id) this.functions.add(child.id.name);
      if (child.type === "VariableDeclarator" && child.id.type === "Identifier" && child.init) {
        const value = unwrapComponent(child.init);
        if (FUNCTION_TYPES.has(value.type)) this.functions.add(child.id.name);
      }
    });
  }

  private visit(node: unknown, component: ComponentSource, certain: boolean): void {
    if (Array.isArray(node)) {
      for (const child of node) this.visit(child, component, certain);
      return;
    }
    if (!isNode(node)) return;
    if (node.type === "JSXElement") {
      this.visitElement(node, component, certain);
      return;
    }
    if (node.type === "Identifier") {
      if (this.module.components.has(node.name) || this.module.imports.has(node.name)) {
        component.references.add(node.name);
      } else if (BROWSER_GLOBALS.has(node.name)) {
        component.opaque = true;
      }
      return;
    }
    if (node.type === "CallExpression") {
      const callee = unwrap(node.callee);
      const isMember = callee.type === "MemberExpression";
      const name = isMember ? callee.property?.name : (callee.name as string);
      if (typeof name === "string" && HOOK_NAME.test(name)) component.interactive = true;
      if (ELEMENT_CALLS.has(name)) component.opaque = true;
      if (name === "use" || HOOK_NAME.test(name)) {
        component.hooks.add(isMember ? `${unwrap(callee.object).name}.${name}` : name);
      }
      const hook = isMember ? name : (this.module.imports.get(name)?.name ?? name);
      if (hook === "use" && !this.isPromise(node.arguments[0])) component.readsContext = true;
    }
    const childCertain = certain && !CONDITIONAL_TYPES.has(node.type);
    for (const [key, child] of Object.entries(node)) {
      if (key !== "type" && child && typeof child === "object") {
        this.visit(child, component, childCertain);
      }
    }
  }

  /**
   * Whether the source shows that `use` gets a promise: it is made in the component, or comes from
   * its props. A module's own binding or an import can be a context.
   */
  private isPromise(node: AstNode | undefined): boolean {
    let value = node && unwrap(node);
    while (value?.type === "MemberExpression") value = unwrap(value.object);
    if (!value) return false;
    if (value.type !== "Identifier") return CALL_TYPES.has(value.type);
    const { name } = value;
    // A name that the module has too may be its own here, and another one in a function inside.
    const isOfModule = this.module.components.has(name) || this.module.imports.has(name);
    return this.props.has(name) || this.held.has(name) || (this.called.has(name) && !isOfModule);
  }

  private visitElement(node: AstNode, component: ComponentSource, certain: boolean): void {
    const { name: tag, attributes } = node.openingElement as AstNode;
    const [name, member] = readTag(tag);
    const isFragment = (member ?? name) === "Fragment";
    const isComponent = !isFragment && (member !== undefined || COMPONENT_NAME.test(name));
    if (this.module.imports.get(name)?.specifier === "react") {
      // <Suspense> and the like: React's own, on both sides.
      const own = member ?? this.module.imports.get(name)!.name;
      if (!TREE_REACT_COMPONENTS.has(own)) component.opaque = true;
    } else if (isComponent) {
      component.uses.push({
        name,
        member,
        passes: this.readPasses(node),
        certain,
        plain: this.readProps(node, (value) => this.readValue(value)),
        tree: this.readProps(node, (value) => readTreeValue(value, this.data, this.props)),
      });
    } else if (
      (attributes as AstNode[]).some(
        (attribute) =>
          attribute.type === "JSXSpreadAttribute" ||
          (INTERACTIVE_ATTRIBUTE.test(String(attribute.name?.name)) &&
            attribute.value?.type === "JSXExpressionContainer"),
      )
    ) {
      component.interactive = true;
    }
    this.visit(attributes, component, certain && !isComponent);
    this.visit(node.children, component, certain && !isComponent);
  }

  private readPasses(node: AstNode): ComponentUse["passes"] {
    if (this.held.size === 0) return [];
    const passes: Array<readonly [string, string]> = [];
    const note = (prop: string, value: AstNode | null) => {
      for (const from of propsIn(value, this.held)) passes.push([prop, from]);
    };
    for (const attribute of node.openingElement.attributes as AstNode[]) {
      if (attribute.type === "JSXSpreadAttribute") note("*", attribute.argument);
      else note(nameOf(attribute.name), attribute.value);
    }
    for (const child of node.children as AstNode[]) note("children", child);
    return passes;
  }

  private readProps(node: AstNode, readValue: (value: AstNode) => PlainProps): PlainProps {
    let plain: PlainProps = true;
    for (const value of [...node.openingElement.attributes, ...node.children] as AstNode[]) {
      const own = value.type === "JSXSpreadAttribute" ? false : readValue(value);
      if (own === false) return false;
      if (own === "inherited") plain = own;
    }
    return plain;
  }

  /** Whether a prop is data, as far as its source tells. */
  private readValue(node: AstNode): PlainProps {
    let plain: PlainProps = true;
    const note = (own: PlainProps) => {
      if (own === false || plain === true) plain = own;
    };
    walk(node, (child, parent, key) => {
      if (child.type === "JSXElement" || child.type === "JSXFragment") note(false);
      if (FUNCTION_TYPES.has(child.type)) note(false);
      if (child.type !== "Identifier") return;
      // A property's name is not a binding.
      if (parent?.type === "MemberExpression" && key === "property" && !parent.computed) {
        if (child.name === "bind") note(false);
        return;
      }
      if (parent?.type === "Property" && key === "key" && !parent.computed && !parent.shorthand) {
        return;
      }
      // A call's result is taken for data.
      if (parent?.type === "CallExpression" && key === "callee") return;
      if (this.functions.has(child.name) || this.module.imports.has(child.name)) note(false);
      else if (child.name === "children") note("inherited");
      else if (this.props.has(child.name) && !ROUTE_DATA_PROPS.has(child.name)) note("inherited");
    });
    return plain;
  }
}

/**
 * Whether a server tree can carry a prop's value. Only what the source shows to be data or elements
 * counts: a call or an import can return anything.
 */
function readTreeValue(
  node: AstNode | null | undefined,
  data: ReadonlySet<string>,
  props: ReadonlySet<string> = new Set(),
): PlainProps {
  const read = (child: AstNode | null | undefined) => readTreeValue(child, data, props);
  const all = (nodes: ReadonlyArray<AstNode | null | undefined>): PlainProps => {
    const kinds = nodes.map(read);
    if (kinds.includes(false)) return false;
    return kinds.includes("inherited") ? "inherited" : true;
  };
  // An attribute without a value, or a hole in an array.
  if (!node) return true;
  const value = unwrap(node);
  switch (value.type) {
    case "JSXAttribute":
      return read(value.value);
    case "JSXExpressionContainer":
    case "ChainExpression":
      return read(value.expression);
    case "Literal":
      return !value.regex && typeof value.value !== "bigint";
    case "JSXElement":
    case "JSXFragment":
      // What is in it is read where it renders.
      return true;
    case "JSXEmptyExpression":
    case "JSXText":
    case "TemplateLiteral":
    case "BinaryExpression":
    case "UnaryExpression":
      return true;
    case "ConditionalExpression":
      return all([value.consequent, value.alternate]);
    case "LogicalExpression":
      // `&&` gives its left side only when that is falsy: nothing a tree could not carry.
      return all(value.operator === "&&" ? [value.right] : [value.left, value.right]);
    case "ArrayExpression":
      return all(value.elements);
    case "SpreadElement":
      return read(value.argument);
    case "ObjectExpression":
      return all(
        (value.properties as AstNode[]).map((property) =>
          property.type === "SpreadElement" ? property : property.value,
        ),
      );
    case "Identifier":
      if (props.has(value.name)) return "inherited";
      return value.name === "undefined" || data.has(value.name);
    case "MemberExpression":
      return isEnvironment(value) || read(value.object);
    case "CallExpression": {
      const callee = unwrap(value.callee);
      if (callee.type !== "MemberExpression" || callee.computed) return false;
      if (!DATA_METHODS.has(callee.property.name)) return false;
      const returned = value.arguments.map((argument: AstNode) => {
        if (!FUNCTION_TYPES.has(argument.type)) return argument;
        if (argument.body.type !== "BlockStatement") return argument.body;
        const [last] = argument.body.body.slice(-1);
        // One `return`, at its end.
        return last?.type === "ReturnStatement" && !argument.body.body.slice(0, -1).some(mayReturn)
          ? last.argument
          : argument;
      });
      return all([callee.object, ...returned]);
    }
    default:
      return false;
  }
}

/** `process.env.NAME` or `import.meta.env.NAME`. */
function isEnvironment(node: AstNode): boolean {
  const object = unwrap(node.object);
  if (object.type !== "MemberExpression" || object.property.name !== "env") return false;
  const owner = unwrap(object.object);
  return owner.type === "MetaProperty" || owner.name === "process";
}

/** The names that a module binds only to data: constants, and items of them in `items.map()`. */
function readDataNames(program: AstNode): Set<string> {
  const data = new Set<string>();
  const others = new Set<string>();
  const bind = (names: Iterable<string>, isData: boolean) => {
    for (const name of names) {
      if (isData && !others.has(name)) data.add(name);
      else {
        others.add(name);
        data.delete(name);
      }
    }
  };
  walk(program, (node, parent) => {
    if (node.type === "VariableDeclarator") {
      const isData = parent?.kind === "const" && node.init && node.id.type === "Identifier";
      bind(boundNames([node.id]), Boolean(isData) && readTreeValue(node.init, data) === true);
    } else if (FUNCTION_TYPES.has(node.type)) {
      const callee = parent?.type === "CallExpression" ? unwrap(parent.callee) : null;
      const isItem =
        callee?.type === "MemberExpression" &&
        DATA_METHODS.has(callee.property.name) &&
        readTreeValue(callee.object, data) === true;
      bind(boundNames(node.params), isItem);
    }
  });
  return data;
}

/** The names that a function's parameters bind. */
function boundNames(params: AstNode[]): Set<string> {
  const names = new Set<string>();
  const bind = (node: AstNode | null | undefined): void => {
    if (!node) return;
    if (node.type === "Identifier") names.add(node.name);
    else if (node.type === "ObjectPattern") (node.properties as AstNode[]).forEach(bind);
    else if (node.type === "Property") bind(node.value);
    else if (node.type === "ArrayPattern") (node.elements as AstNode[]).forEach(bind);
    else if (node.type === "AssignmentPattern") bind(node.left);
    else if (node.type === "RestElement") bind(node.argument);
  };
  params.forEach(bind);
  return names;
}

/** The props that a name holds: `"*"` for the whole props object, or what a rest element took. */
type HeldProps = Map<string, ReadonlySet<string>>;

/** The names in a component's function that hold its props, or something made of them. */
function readHeldProps(source: AstNode): HeldProps {
  const held: HeldProps = new Map();
  const bindProps = (pattern: AstNode | undefined): void => {
    if (pattern?.type === "AssignmentPattern") bindProps(pattern.left);
    else if (pattern?.type === "Identifier") held.set(pattern.name, new Set(["*"]));
    else if (pattern?.type === "ObjectPattern") {
      for (const property of pattern.properties as AstNode[]) {
        const prop = property.type === "RestElement" || property.computed ? "*" : property.key;
        for (const name of boundNames([property])) {
          held.set(name, new Set([typeof prop === "string" ? prop : nameOf(prop)]));
        }
      }
    }
  };
  bindProps(source.params[0]);
  if (held.size === 0) return held;
  walk(source.body, (node) => {
    if (node.type !== "VariableDeclarator" || !node.init) return;
    const value = unwrap(node.init);
    // `const { children } = props;`
    if (node.id.type === "ObjectPattern" && held.get(value.name)?.has("*")) {
      bindProps(node.id);
      return;
    }
    const props = propsIn(value, held);
    if (props.size > 0) for (const name of boundNames([node.id])) held.set(name, props);
  });
  return held;
}

/** The names in a function that a call gave a value to. */
function readCalled(source: AstNode): Set<string> {
  const called = new Set<string>();
  walk(source.body, (node) => {
    if (node.type !== "VariableDeclarator" || !node.init) return;
    if (!CALL_TYPES.has(unwrap(node.init).type)) return;
    for (const name of boundNames([node.id])) called.add(name);
  });
  return called;
}

/** The props that an expression reads. */
function propsIn(node: AstNode | null, held: HeldProps): Set<string> {
  const props = new Set<string>();
  walk(node, (child, parent, key) => {
    if (child.type !== "Identifier") return;
    if (parent?.type === "MemberExpression" && key === "property" && !parent.computed) return;
    if (parent?.type === "Property" && key === "key" && !parent.computed && !parent.shorthand) {
      return;
    }
    const isPropsObject = parent?.type === "MemberExpression" && key === "object";
    for (const prop of held.get(child.name) ?? []) {
      // `props.children`
      props.add(prop === "*" && isPropsObject && !parent.computed ? nameOf(parent.property) : prop);
    }
  });
  return props;
}

/** Whether a statement has a `return` of the function it is in. */
function mayReturn(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(mayReturn);
  if (!isNode(node) || FUNCTION_TYPES.has(node.type)) return false;
  if (node.type === "ReturnStatement") return true;
  return Object.values(node).some((child) => typeof child === "object" && mayReturn(child));
}

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && typeof (value as AstNode).type === "string";
}

function walk(
  node: unknown,
  enter: (node: AstNode, parent: AstNode | null, key: string) => void,
  parent: AstNode | null = null,
  key = "",
): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, enter, parent, key);
    return;
  }
  if (!isNode(node)) return;
  enter(node, parent, key);
  for (const [childKey, child] of Object.entries(node)) {
    if (childKey !== "type" && child && typeof child === "object") {
      walk(child, enter, node, childKey);
    }
  }
}

function nameOf(node: AstNode): string {
  return String(node.name ?? node.value);
}

/** `Row` for `<Row>`, and `["Parts", "Row"]` for `<Parts.Row>`. */
function readTag(tag: AstNode): [name: string, member?: string] {
  if (tag.type !== "JSXMemberExpression") return [String(tag.name)];
  let object = tag.object as AstNode;
  while (object.type === "JSXMemberExpression") object = object.object;
  return [String(object.name), String(tag.property.name)];
}

function unwrap(node: AstNode): AstNode {
  let value = node;
  while (TYPE_WRAPPERS.has(value.type)) value = value.expression;
  return value;
}

/** The function in `memo(function Row() {})`, or the value itself. */
function unwrapComponent(node: AstNode): AstNode {
  const value = unwrap(node);
  if (value.type !== "CallExpression" || value.arguments.length === 0) return value;
  const callee = unwrap(value.callee);
  const name = callee.type === "MemberExpression" ? callee.property?.name : callee.name;
  return COMPONENT_WRAPPERS.has(name) ? unwrapComponent(value.arguments[0]) : value;
}
