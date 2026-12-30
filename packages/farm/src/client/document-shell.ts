import { FARM_SHELL_OUTLET, type FarmDocumentShell } from "./document-shell-script";

export interface FarmDocumentShellHooks {
  /** Moves content that streamed late into its place (revealFarmStreamedContent). */
  reveal(root: ParentNode): unknown;
  /** Readies parsed nodes for the page (adoptFarmParsedNodes). */
  adopt(root: ParentNode): void;
  /** Makes the scripts of parsed nodes run (activateNavigationScripts). */
  activate(root: ParentNode): void;
  /** Keeps the live islands of a tree in the one that replaces it, with their state and new props. */
  carryOver?(current: ParentNode, next: ParentNode): unknown;
  /** Lets go of the islands of a tree that leaves the page. */
  dispose?(root: Node): void;
}

/** A node that the layout rendered, and the props that follow it when it is an island. */
interface Unit {
  node: Node;
  props?: Node;
}

// Scripts ran already, and the rest are parts of streamed content that is in its place by now.
const IGNORED = 'script,template[id^="B:"],div[hidden][id^="S:"]';
const ISLAND = "f-island";

/**
 * Brings the root layout of the page on screen up to date with a new response for the same page (a
 * refresh). It compares what the server rendered then and now, and changes only that: a text, an
 * attribute, or the children of an element. All else keeps its DOM, with its state.
 *
 * The first nested layout or the page stays: the client replaces it on its own.
 *
 * @internal
 */
export function updateFarmDocumentShell(
  /** The response's `#root`, or its body. */
  nextRoot: Element | null | undefined,
  hooks: FarmDocumentShellHooks,
): boolean {
  const shell = window.__FARM_SHELL__;
  if (!shell?.tree || !nextRoot) return false;
  hooks.reveal(shell.tree as Element);
  hooks.reveal(nextRoot);
  return new ShellUpdate(shell, nextRoot, hooks).run();
}

class ShellUpdate {
  private readonly outlets: Set<Node>;
  private readonly liveOutlet: Element | null;
  /** The source of the layout's own scripts, which may have changed the elements they name. */
  private readonly scripts: string;
  private changed = false;

  constructor(
    private readonly shell: FarmDocumentShell,
    private readonly nextRoot: Element,
    private readonly hooks: FarmDocumentShellHooks,
  ) {
    const tree = shell.tree as Element;
    this.liveOutlet =
      document.getElementById("root")?.querySelector<HTMLElement>(FARM_SHELL_OUTLET) ?? null;
    this.outlets = new Set(
      [tree, nextRoot].flatMap((root) => root.querySelector(FARM_SHELL_OUTLET) ?? []),
    );
    this.scripts = Array.from(
      tree.querySelectorAll("script:not([src]):not([type]),script:not([src])[type*='javascript']"),
      (script) => script.textContent,
    ).join("\n");
  }

  run(): boolean {
    // Without an outlet the page is inside an island, whose content the island owns.
    if (this.liveOutlet) {
      const focused = document.activeElement as HTMLElement | null;
      this.patchChildren(this.shell.tree!, this.nextRoot);
      if (focused?.isConnected && focused !== document.activeElement) {
        focused.focus({ preventScroll: true });
      }
    }
    return this.changed;
  }

  private patchChildren(previous: Node, next: Node): void {
    const from = readUnits(previous);
    const to = readUnits(next);
    let before: Unit | undefined;
    let old: Unit[] = [];
    let fresh: Unit[] = [];
    const flush = (after?: Unit) => {
      if (old.length > 0 || fresh.length > 0) {
        const inserted = this.replace(previous, old, fresh, before, after);
        before = inserted.at(-1) ?? before;
      }
      old = [];
      fresh = [];
    };
    for (const [unit, replacement] of this.align(from, to)) {
      if (!replacement) old.push(unit!);
      else if (!unit) fresh.push(replacement);
      else {
        flush(unit);
        before = this.patch(previous, unit, replacement, before);
      }
    }
    flush();
  }

  /** Brings one unit up to date. Returns the unit that is in its place now. */
  private patch(parent: Node, unit: Unit, next: Unit, before?: Unit): Unit {
    if (this.isSame(unit, next)) return unit;
    if (unit.node.nodeType !== 1) this.patchText(unit.node, next.node);
    else if ((unit.node as Element).matches(ISLAND)) {
      return this.replace(parent, [unit], [next], before)[0] ?? unit;
    } else if (!this.isScripted(unit.node as Element)) {
      this.patchAttributes(unit.node as Element, next.node as Element);
      this.patchChildren(unit.node, next.node);
    }
    return unit;
  }

  /**
   * Pairs the units of one element then and now, in order: the most that are the same or, failing
   * that, can become each other. A unit without a counterpart comes with `undefined`.
   */
  private align(from: Unit[], to: Unit[]): [Unit | undefined, Unit | undefined][] {
    const pairs: [Unit | undefined, Unit | undefined][] = [];
    let start = 0;
    let [oldEnd, newEnd] = [from.length, to.length];
    while (start < oldEnd && start < newEnd && this.isSame(from[start]!, to[start]!)) {
      pairs.push([from[start], to[start]]);
      start++;
    }
    const tail: typeof pairs = [];
    while (oldEnd > start && newEnd > start && this.isSame(from[oldEnd - 1]!, to[newEnd - 1]!)) {
      tail.unshift([from[--oldEnd], to[--newEnd]]);
    }
    const old = from.slice(start, oldEnd);
    const fresh = to.slice(start, newEnd);
    if (old.length * fresh.length > 10_000) {
      // Long lists that changed all over: by position.
      for (let at = 0; at < Math.max(old.length, fresh.length); at++) {
        const [unit, next] = [old[at], fresh[at]];
        if (unit && next && this.canBecome(unit, next)) pairs.push([unit, next]);
        else
          pairs.push(
            ...(
              [
                [unit, undefined],
                [undefined, next],
              ] as const
            )
              .filter(([a, b]) => a || b)
              .map(([a, b]) => [a, b] as [typeof a, typeof b]),
          );
      }
      return pairs.concat(tail);
    }
    // The longest common subsequence, where a unit that is the same counts more.
    const width = fresh.length + 1;
    const best = new Uint32Array((old.length + 1) * width);
    const worth = (unit: Unit, next: Unit) =>
      this.isSame(unit, next) ? 3 : this.canBecome(unit, next) ? 2 : 0;
    const worths = old.map((unit) => fresh.map((next) => worth(unit, next)));
    for (let i = old.length - 1; i >= 0; i--) {
      for (let j = fresh.length - 1; j >= 0; j--) {
        const paired = worths[i]![j]! && worths[i]![j]! + best[(i + 1) * width + j + 1]!;
        best[i * width + j] = Math.max(
          paired,
          best[(i + 1) * width + j]!,
          best[i * width + j + 1]!,
        );
      }
    }
    let [i, j] = [0, 0];
    while (i < old.length || j < fresh.length) {
      const here = best[i * width + j]!;
      const value = i < old.length && j < fresh.length ? worths[i]![j]! : 0;
      if (value && here === value + best[(i + 1) * width + j + 1]!) {
        pairs.push([old[i++], fresh[j++]]);
      } else if (j === fresh.length || (i < old.length && here === best[(i + 1) * width + j]!)) {
        pairs.push([old[i++], undefined]);
      } else pairs.push([undefined, fresh[j++]]);
    }
    return pairs.concat(tail);
  }

  private patchText(previous: Node, next: Node): void {
    const live = this.shell.live.get(previous);
    previous.nodeValue = next.nodeValue;
    if (!live) return;
    live.nodeValue = next.nodeValue;
    this.changed = true;
  }

  private patchAttributes(previous: Element, next: Element): void {
    const live = this.shell.live.get(previous) as Element | undefined;
    for (const { name } of Array.from(previous.attributes)) {
      if (next.hasAttribute(name) || name === "nonce") continue;
      if (name === "class") live?.classList.remove(...previous.classList);
      else live?.removeAttribute(name);
      previous.removeAttribute(name);
      this.changed = true;
    }
    for (const { name, value, namespaceURI } of Array.from(next.attributes)) {
      if (previous.getAttribute(name) === value || name === "nonce") continue;
      if (name === "class" && live && live.className !== previous.className) {
        // Names that a script added stay.
        live.classList.remove(...previous.classList);
        live.classList.add(...next.classList);
      } else live?.setAttributeNS(namespaceURI, name, value);
      previous.setAttributeNS(namespaceURI, name, value);
      this.changed = true;
    }
  }

  /** Puts the `fresh` units in place of the `old` ones, between `before` and `after`. */
  private replace(parent: Node, old: Unit[], fresh: Unit[], before?: Unit, after?: Unit): Unit[] {
    const { shell, hooks } = this;
    const live = shell.live.get(parent);
    if (!live) return [];
    const place = (unit?: Unit) => {
      const node =
        unit && (this.outlets.has(unit.node) ? this.liveOutlet : shell.live.get(unit.node));
      return node?.parentNode === live ? node : null;
    };
    const tail = (unit?: Unit) => (unit?.props && place({ node: unit.props })) || place(unit);

    let first = place(old[0]);
    let last = tail(old.at(-1));
    if (old.length > 0 && !(first && last)) {
      // The page changed these in another way since. All that is between the neighbors goes.
      first = tail(before)?.nextSibling ?? (before ? null : live.firstChild);
      last = place(after)?.previousSibling ?? (after ? null : live.lastChild);
    }
    const removed = document.createDocumentFragment();
    let reference: Node | null = last
      ? last.nextSibling
      : (place(after) ?? tail(before)?.nextSibling ?? null);
    if (first && last) {
      // After its islands were found: they leave their place only with the rest.
      for (let node: ChildNode | null = first as ChildNode; node; ) {
        const following: ChildNode | null = node === last ? null : node.nextSibling;
        removed.append(node);
        node = following;
      }
    }
    if (reference && reference.parentNode !== live) reference = null;

    const inserted = this.takeFresh(fresh, removed);
    hooks.dispose?.(removed);
    hooks.adopt(inserted);
    hooks.activate(inserted);
    if (this.liveOutlet && removed.contains(this.liveOutlet)) {
      const outlet = inserted.querySelector(FARM_SHELL_OUTLET);
      outlet?.replaceWith(this.liveOutlet);
      // The client takes the next page from the response.
      if (outlet) this.nextRoot.append(outlet);
    }
    const nodes = Array.from(inserted.childNodes);
    live.insertBefore(inserted, reference);

    // The copy follows.
    const oldLast = old.at(-1);
    const next = oldLast ? (oldLast.props ?? oldLast.node).nextSibling : (after?.node ?? null);
    for (let node: Node | null = old[0]?.node ?? null; node && node !== next; ) {
      const following: Node | null = node.nextSibling;
      parent.removeChild(node);
      node = following;
    }
    const copies = document.createDocumentFragment();
    for (const node of nodes) copies.append(shell.copy(node, this.liveOutlet));
    const outlet = copies.querySelector(FARM_SHELL_OUTLET);
    if (outlet) this.outlets.add(outlet);
    const units = readUnits(copies);
    parent.insertBefore(copies, next);
    this.changed = true;
    return units;
  }

  /** Takes units out of the response, with what is between them, and the live islands they keep. */
  private takeFresh(units: Unit[], removed: DocumentFragment): DocumentFragment {
    const fragment = document.createDocumentFragment();
    if (units.length === 0) return fragment;
    const parent = units[0]!.node.parentNode!;
    const before = units[0]!.node.previousSibling;
    const last = units.at(-1)!;
    const end = (last.props ?? last.node).nextSibling;
    const nodes = () => {
      const list: Node[] = [];
      for (let node = before ? before.nextSibling : parent.firstChild; node && node !== end; ) {
        list.push(node);
        node = node.nextSibling;
      }
      return list;
    };
    // While they are in the response, where an island finds its props.
    this.hooks.carryOver?.(removed, {
      querySelectorAll: (selector: string) =>
        nodes().flatMap((node) =>
          node.nodeType !== 1
            ? []
            : [
                ...((node as Element).matches(selector) ? [node] : []),
                ...(node as Element).querySelectorAll(selector),
              ],
        ),
    } as unknown as ParentNode);
    fragment.append(...nodes());
    return fragment;
  }

  /** Whether one can become the other: the same element, island or slot, around the outlet or not. */
  private canBecome({ node: from }: Unit, { node: to }: Unit): boolean {
    if (!isAlike(from, to) || this.outlets.has(from) !== this.outlets.has(to)) return false;
    const holdsOutlet = (node: Node) =>
      Array.from(this.outlets).some((outlet) => node.contains(outlet));
    return holdsOutlet(from) === holdsOutlet(to);
  }

  private isSame(previous: Unit, next: Unit): boolean {
    const a = previous.node;
    const b = next.node;
    if (this.outlets.has(a) || this.outlets.has(b)) {
      return this.outlets.has(a) && this.outlets.has(b);
    }
    if (a.nodeName !== b.nodeName) return false;
    if (a.nodeType !== 1) return a.nodeValue === b.nodeValue;
    const [from, to] = [a as Element, b as Element];
    if (from.matches(ISLAND)) {
      return isAlike(from, to) && previous.props?.textContent === next.props?.textContent;
    }
    if (from.hasAttribute("data-farm-route-slot")) return isAlike(from, to);
    if (from.attributes.length !== to.attributes.length) return false;
    for (const { name, value } of Array.from(from.attributes)) {
      if (name !== "nonce" && to.getAttribute(name) !== value) return false;
    }
    const children = readUnits(from);
    const others = readUnits(to);
    return (
      children.length === others.length &&
      children.every((unit, index) => this.isSame(unit, others[index]!))
    );
  }

  /** A script of the layout looks the element up, and may have filled it. */
  private isScripted({ id, classList }: Element): boolean {
    if (!this.scripts) return false;
    const names = Array.from(classList, (name) => `.${name}`);
    if (id) names.push(`#${id}`, `"${id}"`, `'${id}'`);
    return names.some((name) => this.scripts.includes(name));
  }
}

/** The nodes that a layout rendered into `parent`. */
function readUnits(parent: Node): Unit[] {
  const units: Unit[] = [];
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === 1 && (node as Element).matches(IGNORED)) {
      const last = units.at(-1);
      if (last && (node as HTMLScriptElement).type === "f/props") last.props ??= node;
    } else if (node.nodeType !== 8) units.push({ node });
  }
  return units;
}

const IDENTITY = ["id", "src", "export", "data-farm-route-slot"];

function isAlike(from: Node, to: Node): boolean {
  if (from.nodeName !== to.nodeName) return false;
  if (from.nodeType !== 1) return true;
  const [a, b] = [from as Element, to as Element];
  // An image is the same one with another source; an island is not.
  return IDENTITY.every(
    (name) =>
      (a.localName !== ISLAND && (name === "src" || name === "export")) ||
      a.getAttribute(name) === b.getAttribute(name),
  );
}
