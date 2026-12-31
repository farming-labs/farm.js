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
}

export interface ComponentSource {
  async: boolean;
  uses: ComponentUse[];
  /** The other bindings its code reads: a function it calls may return elements too. */
  references: Set<string>;
  /** Its own code needs the browser: an event handler, a ref, a form action or a hook. */
  interactive: boolean;
  /** The hooks it calls: a binding, or the object of `React.useId()`. */
  hooks: Set<string>;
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
  return {
    certain: rendered.certain,
    plain: !rendered.certain && walkComponents(ownerFile, resolver, true).plain,
  };
}

/** How a component is rendered. */
interface Rendering {
  certain: boolean;
  /** Whether the props it gets are data. */
  plain: boolean;
}

function walkComponents(
  ownerFile: string,
  resolver: FarmAsyncChildrenResolver,
  /** Also follow what a component's code calls and reads, not only the elements it renders. */
  followReferences: boolean,
): { async: boolean; certain: boolean; plain: boolean } {
  const seen = new Set<string>();
  const result = { async: false, certain: false, plain: true };

  /** Visits an export of an app module. Returns whether it is server code. */
  const visitExport = (file: string, name: string, how: Rendering, depth: number): boolean => {
    const code = depth > MAX_REEXPORTS ? null : resolver.readServerModule(file);
    const module = code === null ? null : readFarmModuleComponents(code, file);
    if (!module) return false;
    const target = module.exports.get(name);
    if (typeof target === "string") return visitBinding(file, module, target, how, depth);
    if (target) return visitImport(file, target, how, depth);
    return module.stars.some((specifier) => visitImport(file, { specifier, name }, how, depth));
  };

  const visitImport = (
    importer: string,
    imported: ImportedName,
    how: Rendering,
    depth: number,
  ): boolean => {
    const file = imported.name === "*" ? null : resolver.resolve(importer, imported.specifier);
    return file !== null && visitExport(file, imported.name, how, depth + 1);
  };

  const visitBinding = (
    file: string,
    module: ModuleComponents,
    name: string,
    how: Rendering,
    depth: number,
  ): boolean => {
    const component = module.components.get(name);
    if (!component) {
      const imported = module.imports.get(name);
      return imported !== undefined && visitImport(file, imported, how, depth);
    }
    const isOwner = seen.size === 0;
    if (component.async && !isOwner) {
      result.async = true;
      if (how.certain) result.certain = true;
      return true;
    }
    const key = [file, name, how.certain, how.plain].join("\0");
    if (seen.has(key)) return true;
    seen.add(key);
    if (component.interactive) result.plain = false;
    for (const use of component.uses) {
      const next = {
        certain: how.certain && use.certain,
        plain: use.plain === "inherited" ? how.plain : use.plain,
      };
      const namespace = use.member === undefined ? undefined : module.imports.get(use.name);
      const isServer =
        namespace?.name === "*"
          ? visitImport(file, { ...namespace, name: use.member! }, next, 0)
          : visitBinding(file, module, use.name, next, 0);
      // A client component, or one that this cannot follow.
      if (!isServer && !next.plain) result.plain = false;
    }
    if (followReferences) {
      for (const reference of component.references) {
        const target = module.components.get(reference);
        // A call of an async function is how a component gets data.
        if (!target?.async) {
          visitBinding(file, module, reference, { certain: false, plain: false }, 0);
        }
      }
    }
    return true;
  };

  // The props of a page or layout are data, but for the content a layout wraps (ROUTE_DATA_PROPS).
  visitExport(ownerFile, "default", { certain: true, plain: false }, 0);
  return result;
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
        [use.name, use.member ?? "", use.certain ? "certain" : "", use.plain, ...use.passes].join(),
      ),
    ),
  ];
  return [
    [...module.components].map(([name, component]) => [
      name,
      component.async,
      component.interactive,
      [...component.hooks],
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
  const scan = new ComponentScan(module);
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

  constructor(private readonly module: ModuleComponents) {}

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
      uses: [],
      references: new Set(),
      interactive: false,
      hooks: new Set(),
    };
    this.module.components.set(name, component);
    this.noteFunctions(source);
    this.pending.push(() => {
      this.props = isFunction ? boundNames(source.params) : new Set();
      this.held = isFunction ? readHeldProps(source) : new Map();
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
      }
      return;
    }
    if (node.type === "CallExpression") {
      const callee = unwrap(node.callee);
      const isMember = callee.type === "MemberExpression";
      const name = isMember ? callee.property?.name : (callee.name as string);
      if (typeof name === "string" && HOOK_NAME.test(name)) component.interactive = true;
      if (name === "use" || HOOK_NAME.test(name)) {
        component.hooks.add(isMember ? String(unwrap(callee.object).name) : name);
      }
    }
    const childCertain = certain && !CONDITIONAL_TYPES.has(node.type);
    for (const [key, child] of Object.entries(node)) {
      if (key !== "type" && child && typeof child === "object") {
        this.visit(child, component, childCertain);
      }
    }
  }

  private visitElement(node: AstNode, component: ComponentSource, certain: boolean): void {
    const { name: tag, attributes } = node.openingElement as AstNode;
    const [name, member] = readTag(tag);
    const isFragment = (member ?? name) === "Fragment";
    const isComponent = !isFragment && (member !== undefined || COMPONENT_NAME.test(name));
    if (this.module.imports.get(name)?.specifier === "react") {
      // <Suspense> and the like: React's own, on both sides.
    } else if (isComponent) {
      component.uses.push({
        name,
        member,
        passes: this.readPasses(node),
        certain,
        plain: this.readProps(node),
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

  private readProps(node: AstNode): PlainProps {
    let plain: PlainProps = true;
    for (const value of [...node.openingElement.attributes, ...node.children] as AstNode[]) {
      const own = value.type === "JSXSpreadAttribute" ? false : this.readValue(value);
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
