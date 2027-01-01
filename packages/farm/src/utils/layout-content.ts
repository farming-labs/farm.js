import {
  MAX_REEXPORTS,
  readFarmModuleComponents,
  type ComponentSource,
  type ImportedName,
  type ModuleComponents,
} from "./async-children";

/**
 * Follows the content of a layout, its pages and route slots, through the components it gives them
 * to: `<Providers>{children}</Providers>`.
 */

export interface FarmLayoutContent {
  /**
   * A client component gets it, most often a context provider. A page reads that component's
   * context only as its descendant, so both hydrate in one React root.
   */
  toClient: boolean;
  /**
   * A server component around it, or the layout itself, calls one of React's hooks, itself or
   * through a hook of the app, that a server tree cannot describe, nor what is inside it. `"maybe"`
   * for a hook of a package, or one that this cannot follow.
   */
  inHooks: boolean | "maybe";
}

export interface FarmLayoutContentResolver {
  /** The source of an app module. */
  readModule(file: string): string | null;
  isClientModule(file: string): boolean;
  /** The file of an import, or null for a package. */
  resolve(importer: string, specifier: string): string | null;
  /** Whether a package's export (`"*"` for the whole package) is a client component. */
  isClientPackage(importer: string, specifier: string, name: string): boolean;
  /** Whether a tree describes a component that calls this hook of React's; `use` with a promise. */
  describesHook?(name: string): boolean;
}

type FoundComponent =
  | { file: string; module: ModuleComponents; name: string; source: ComponentSource }
  | "client"
  | null;

/** A component that this cannot follow counts as a server component. */
export function followFarmLayoutContent(
  layoutFile: string,
  resolver: FarmLayoutContentResolver,
): FarmLayoutContent {
  const seen = new Set<string>();
  const content: FarmLayoutContent = { toClient: false, inHooks: false };

  const findExport = (file: string, name: string, depth: number): FoundComponent => {
    if (depth > MAX_REEXPORTS) return null;
    if (resolver.isClientModule(file)) return "client";
    const code = resolver.readModule(file);
    const module = code === null ? null : readFarmModuleComponents(code, file);
    if (!module) return null;
    const target = module.exports.get(name);
    if (typeof target === "string") return findBinding(file, module, target, depth);
    if (target) return findImport(file, target, depth);
    for (const specifier of module.stars) {
      const found = findImport(file, { specifier, name }, depth);
      if (found) return found;
    }
    return null;
  };

  const findImport = (importer: string, imported: ImportedName, depth: number): FoundComponent => {
    const file = resolver.resolve(importer, imported.specifier);
    if (file !== null) return findExport(file, imported.name, depth + 1);
    return resolver.isClientPackage(importer, imported.specifier, imported.name) ? "client" : null;
  };

  const findBinding = (
    file: string,
    module: ModuleComponents,
    name: string,
    depth: number,
  ): FoundComponent => {
    const source = module.components.get(name);
    if (source) return { file, module, name, source };
    const imported = module.imports.get(name);
    return imported ? findImport(file, imported, depth) : null;
  };

  const noteHooks = (found: Exclude<FoundComponent, "client" | null>, seenHooks: Set<string>) => {
    const { file, module, source } = found;
    for (const called of source.hooks) {
      const [name, member] = called.split(".") as [string, string?];
      const imported = module.imports.get(name);
      const isReact = imported?.specifier === "react";
      const hook = member ?? imported?.name ?? name;
      const readsContext = hook === "use" && source.readsContext;
      if (isReact && !readsContext && resolver.describesHook?.(hook)) continue;
      const key = `${file}\0${name}`;
      if (seenHooks.has(key)) continue;
      seenHooks.add(key);
      const own = isReact ? null : findBinding(file, module, name, 0);
      if (isReact) content.inHooks = true;
      else if (own && own !== "client") noteHooks(own, seenHooks);
      else content.inHooks ||= "maybe";
    }
  };

  /** Follows the content into a component that gets it in the props that `carries` names. */
  const visit = (found: FoundComponent, carries: (prop: string) => boolean, key: string): void => {
    if (found === null) return;
    if (found === "client") {
      content.toClient = true;
      return;
    }
    const { file, module, source } = found;
    const visited = [file, found.name, key].join("\0");
    if (seen.has(visited)) return;
    seen.add(visited);
    noteHooks(found, new Set());
    for (const use of source.uses) {
      const props = new Set(use.passes.filter(([, from]) => carries(from)).map(([prop]) => prop));
      if (props.size === 0) continue;
      const namespace = use.member === undefined ? undefined : module.imports.get(use.name);
      const target =
        namespace?.name === "*"
          ? findImport(file, { ...namespace, name: use.member! }, 0)
          : findBinding(file, module, use.name, 0);
      const inside = (prop: string) => prop === "*" || props.has("*") || props.has(prop);
      visit(target, inside, [...props].sort().join());
    }
  };

  // A layout's other props are its content: `children`, and a prop for each route slot.
  visit(findExport(layoutFile, "default", 0), (prop) => prop !== "params", "");
  return content;
}
