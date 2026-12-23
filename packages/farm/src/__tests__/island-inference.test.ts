// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  inferFarmIslandStrategy,
  inferFarmRouteRootStrategy,
  invalidateFarmRouteRootInferences,
  resolveFarmRouteRootStrategy,
} from "../island-inference";
import * as routeGroups from "../routing/route-groups";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-island-inference-"));
let count = 0;

/** Writes `files` (name → source) into a fresh app directory; returns the first file's path. */
function app(files: Record<string, string>): string {
  const dir = path.join(root, `app-${count++}`, "src");
  for (const [name, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), source);
  }
  return path.join(dir, Object.keys(files)[0]!);
}

function infer(files: Record<string, string>) {
  const file = app(files);
  return inferFarmIslandStrategy(file, path.dirname(path.dirname(file)));
}

const client = (body: string) => `"use client";\nimport { useState } from "react";\n${body}`;

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("inferFarmIslandStrategy", () => {
  it("lets an island that only changes state on a click wait for one", () => {
    const result = infer({
      "like.tsx": client(`export function Like() {
        const [likes, setLikes] = useState(0);
        return <button type="button" onClick={() => setLikes(likes + 1)}>{likes}</button>;
      }`),
    });
    expect(result.strategy).toBe("interaction");
    expect(result.files).toHaveLength(1);
  });

  it("allows browser APIs inside handlers and same-page links it handles", () => {
    const result = infer({
      "toc.tsx": client(`export function Toc({ ids }: { ids: string[] }) {
        const [active, setActive] = useState(ids[0]);
        return <ol>{ids.map((id) => (
          <li key={id} data-active={id === active ? "" : undefined}>
            <a href={\`#\${id}\`} onClick={() => { setActive(id); navigator.clipboard?.writeText(id); }}>{id}</a>
          </li>))}</ol>;
      }`),
    });
    expect(result.strategy).toBe("interaction");
  });

  it("follows the app's own imports, and keeps load for what they do", () => {
    const passing = infer({
      "menu.tsx": client(
        `import { Item } from "./item";\nexport function Menu() { return <ul><Item /></ul>; }`,
      ),
      "item.tsx": `export function Item() { return <li><a href="/docs">Docs</a></li>; }`,
    });
    expect(passing.strategy).toBe("interaction");
    expect(passing.files).toHaveLength(2);

    const failing = infer({
      "menu.tsx": client(
        `import { useWidth } from "./width";\nexport function Menu() { return <p>{useWidth()}</p>; }`,
      ),
      "width.ts": `import { useEffect, useState } from "react";\nexport function useWidth() { const [w, setW] = useState(0); useEffect(() => setW(1), []); return w; }`,
    });
    expect(failing.strategy).toBeNull();
    expect(failing.reason).toContain("width.ts: calls useEffect");
  });

  it.each([
    [
      "an effect",
      `export function A() { useEffect(() => {}, []); return null; }`,
      "calls useEffect",
    ],
    [
      "React.useLayoutEffect",
      `import * as React from "react";\nexport function A() { React.useLayoutEffect(() => {}); return null; }`,
      "calls useLayoutEffect",
    ],
    [
      "an external store",
      `export function A() { useSyncExternalStore(() => () => {}, () => 1); return null; }`,
      "calls useSyncExternalStore",
    ],
    [
      "a ref",
      `export function A() { return <div ref={(node) => node?.focus()} />; }`,
      "sets a ref on <div>",
    ],
    [
      "autoFocus",
      `export function A() { return <button autoFocus>Go</button>; }`,
      "sets autoFocus",
    ],
    [
      "a hover handler",
      `export function A() { return <div onMouseEnter={() => {}} />; }`,
      "handles onMouseEnter",
    ],
    [
      "a key handler",
      `export function A() { return <div onKeyDown={() => {}} />; }`,
      "handles onKeyDown",
    ],
    ["a field", `export function A() { return <input name="q" />; }`, "renders <input>"],
    [
      "props spread onto an element",
      `export function A(props: object) { return <button {...props} />; }`,
      "spreads props onto <button>",
    ],
    [
      "a click on a link to another page",
      `export function A() { return <a href="/next" onClick={() => {}}>Next</a>; }`,
      "handles a click on a link",
    ],
    ["a class component", `export class A { render() { return null; } }`, "declares a class"],
    [
      "code that runs as the module loads",
      `window.addEventListener("resize", () => {});\nexport function A() { return null; }`,
      "runs code as it loads",
    ],
    [
      "a top-level call",
      `const width = window.innerWidth.toString();\nexport function A() { return <p>{width}</p>; }`,
      "runs code as it loads",
    ],
    [
      "a package import",
      `import { motion } from "motion/react";\nexport function A() { return <motion.div />; }`,
      "imports motion/react",
    ],
    [
      "createElement",
      `import { createElement } from "react";\nexport function A() { return createElement("button"); }`,
      "calls createElement",
    ],
    [
      "a runtime import",
      `export function A() { void import("./b"); return null; }`,
      "imports a module at runtime",
    ],
  ])("keeps load for %s", (_name, body, reason) => {
    const result = infer({ "a.tsx": client(body) });
    expect(result.strategy).toBeNull();
    expect(result.reason).toContain(reason);
  });

  it("allows document.createElement in a handler, context, and memo", () => {
    const result = infer({
      "copy.tsx": client(`import { createContext, memo, useContext } from "react";
        const Theme = createContext("light");
        export const Copy = memo(function Copy({ text }: { text: string }) {
          const theme = useContext(Theme);
          return <button className={theme} onClick={() => { const area = document.createElement("textarea"); area.value = text; }}>Copy</button>;
        });`),
    });
    expect(result.strategy).toBe("interaction");
  });

  it("ignores type-only and stylesheet imports", () => {
    const result = infer({
      "nav.tsx": client(
        `import type { Section } from "@acme/types";\nimport "./nav.css";\nexport function Nav({ s }: { s: Section }) { return <nav>{String(s)}</nav>; }`,
      ),
      "nav.css": "nav { color: red }",
    });
    expect(result.strategy).toBe("interaction");
  });

  it("sees a change to a file it already read", () => {
    const file = app({
      "a.tsx": client(`export function A() { return <button onClick={() => {}}>A</button>; }`),
    });
    const appRoot = path.dirname(path.dirname(file));
    expect(inferFarmIslandStrategy(file, appRoot).strategy).toBe("interaction");
    fs.writeFileSync(file, client(`export function A() { useEffect(() => {}); return null; }`));
    const future = new Date(Date.now() + 5_000);
    fs.utimesSync(file, future, future);
    expect(inferFarmIslandStrategy(file, appRoot).strategy).toBeNull();
  });
});

describe("resolveFarmRouteRootStrategy", () => {
  it("matches server layouts only for a hydrating layout's root and matches each layout once", () => {
    const file = app({
      "app/page.tsx": "export default function Page() { return null; }",
      "app/layout.tsx":
        'import { Effect } from "./effect"; export default function Layout() { return <Effect />; }',
      "app/effect.tsx":
        '"use client"; import { useEffect } from "react"; export function Effect() { useEffect(() => {}); return null; }',
    });
    const server = {
      pattern: "/",
      modulePath: path.join(path.dirname(file), "layout.tsx"),
      shouldHydrate: false,
      hasIsolatedClientBoundaries: false,
      islandStrategy: null,
    };
    const shop = { ...server, pattern: "/(shop)", modulePath: file, shouldHydrate: true };
    const covers = vi.spyOn(routeGroups, "routeBoundaryCoversDirectory");
    const resolve = (directory: string, layout: typeof shop) =>
      resolveFarmRouteRootStrategy(
        { modulePath: file, pattern: "/item", directory },
        { shouldHydrate: false, islandStrategy: "idle" },
        [server, layout],
        path.dirname(path.dirname(file)),
        true,
      );
    try {
      expect(resolve("/(other)/item", shop)).toBe("idle");
      expect(covers).toHaveBeenCalledExactlyOnceWith("/(shop)", "/(other)/item");
      covers.mockClear();
      expect(
        resolve("/(shop)/item", {
          ...shop,
          shouldHydrate: false,
          hasIsolatedClientBoundaries: true,
        }),
      ).toBe("idle");
      expect(covers).toHaveBeenCalledExactlyOnceWith("/(shop)", "/(shop)/item");
      covers.mockClear();
      // The server ancestor renders an effect that prevents the root from waiting.
      expect(resolve("/(shop)/item", shop)).toBe("load");
      expect(covers.mock.calls.map(([pattern]) => pattern).sort()).toEqual(["/", "/(shop)"]);
    } finally {
      covers.mockRestore();
    }
  });

  /** A route under a layout that hydrates as one root around `provider`, with `page` inside it. */
  function route(provider: string, page: string, extra: Record<string, string> = {}) {
    const file = app({
      "app/shop/page.tsx": page,
      "app/shop/layout.tsx": `import { CartProvider } from "../../components/cart";
export default function Layout({ children }: { children: React.ReactNode }) {
  return <CartProvider>{children}</CartProvider>;
}`,
      "components/cart.tsx": provider,
      ...extra,
    });
    const appRoot = path.dirname(path.dirname(path.dirname(path.dirname(file))));
    const appDir = path.dirname(path.dirname(file));
    return (declared: "load" | "interaction" | null = "load", islandsMode = true) =>
      resolveFarmRouteRootStrategy(
        { modulePath: file, pattern: "/shop" },
        { shouldHydrate: false, islandStrategy: null },
        [
          {
            pattern: "/shop",
            modulePath: path.join(appDir, "shop", "layout.tsx"),
            shouldHydrate: true,
            hasIsolatedClientBoundaries: false,
            // What the plans report for a hydrating module that declares nothing.
            islandStrategy: declared,
          },
        ],
        appRoot,
        islandsMode,
      );
  }

  const provider = client(`import { createContext } from "react";
const Cart = createContext<string[]>([]);
export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items] = useState<string[]>([]);
  return <Cart.Provider value={items}>{children}</Cart.Provider>;
}`);
  const page = `import { AddButton } from "../../components/add";
export default function Page() { return <AddButton />; }`;

  it("lets a root of components that only react to clicks wait for one", () => {
    const strategy = route(provider, page, {
      "components/add.tsx": client(
        `export function AddButton() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }`,
      ),
    });
    expect(strategy()).toBe("interaction");
    // Only islands mode infers; the default stays everywhere else.
    expect(strategy("load", false)).toBe("load");
  });

  it("keeps load when any client component in the root cannot wait", () => {
    const strategy = route(provider, page, {
      "components/add.tsx": client(
        `export function AddButton() { useEffect(() => {}, []); return <button>Add</button>; }`,
      ),
    });
    expect(strategy()).toBe("load");
  });

  it("reads a route's graph once, until a file it read changes", () => {
    const strategy = route(provider, page, {
      "components/add.tsx": client(
        `export function AddButton() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }`,
      ),
    });
    expect(strategy()).toBe("interaction");
    const reads = vi.spyOn(fs, "readFileSync");
    try {
      // Every request to the route asks again; none of them reads the page's graph.
      expect(strategy()).toBe("interaction");
      expect(strategy()).toBe("interaction");
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }

    // An edit to a component the root renders decides the next request.
    const add = path.join(root, `app-${count - 1}`, "src", "components", "add.tsx");
    fs.writeFileSync(
      add,
      client(`export function AddButton() { useEffect(() => {}); return null; }`),
    );
    const future = new Date(Date.now() + 5_000);
    fs.utimesSync(add, future, future);
    expect(strategy()).toBe("load");
  });

  it("lists a route's client components again after invalidation", () => {
    const strategy = route(provider, page, {
      "components/add.tsx": client(
        `export function AddButton() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }`,
      ),
    });
    expect(strategy()).toBe("interaction");
    invalidateFarmRouteRootInferences();
    const reads = vi.spyOn(fs, "readFileSync");
    try {
      expect(strategy()).toBe("interaction");
      expect(reads).toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });

  it("keeps a route's inference when a watched change cannot alter it", async () => {
    const strategy = route(provider, page, {
      "components/add.tsx": client(
        `export function AddButton() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }`,
      ),
      "styles.css": "a { color: red; }",
    });
    const src = path.join(root, `app-${count - 1}`, "src");
    const listsAgain = (change: () => void) => {
      expect(strategy()).toBe("interaction");
      change();
      const reads = vi.spyOn(fs, "readFileSync");
      try {
        expect(strategy()).toBe("interaction");
        return reads.mock.calls.length > 0;
      } finally {
        reads.mockRestore();
      }
    };

    // An update to a file no inference read, a stylesheet, keeps it.
    expect(
      listsAgain(() => invalidateFarmRouteRootInferences(path.join(src, "styles.css"), "update")),
    ).toBe(false);
    // An update to a file it read forgets it, even when the edit kept the file's mtime.
    expect(
      listsAgain(() =>
        invalidateFarmRouteRootInferences(path.join(src, "components", "add.tsx"), "update"),
      ),
    ).toBe(true);
    // The dev server's watcher passes each change on.
    const { farmPlugin } = await import("../vite");
    const plugin = farmPlugin({ root: path.dirname(src) }) as unknown as {
      watchChange(id: string, change: { event: "create" | "update" | "delete" }): void;
    };
    expect(
      listsAgain(() => plugin.watchChange(path.join(src, "styles.css"), { event: "update" })),
    ).toBe(false);
    expect(
      listsAgain(() =>
        plugin.watchChange(path.join(src, "components", "add.tsx"), { event: "update" }),
      ),
    ).toBe(true);
    // A file added or removed, where an import may resolve now, forgets every inference.
    expect(
      listsAgain(() => invalidateFarmRouteRootInferences(path.join(src, "new.tsx"), "create")),
    ).toBe(true);
    expect(
      listsAgain(() => invalidateFarmRouteRootInferences(path.join(src, "styles.css"), "delete")),
    ).toBe(true);
    // So does an update to a package manifest or an installed package's file: neither is stamped.
    expect(
      listsAgain(() =>
        invalidateFarmRouteRootInferences(path.join(src, "..", "package.json"), "update"),
      ),
    ).toBe(true);
    expect(
      listsAgain(() =>
        invalidateFarmRouteRootInferences(
          path.join(src, "..", "node_modules", "ui", "index.js"),
          "update",
        ),
      ),
    ).toBe(true);
  });

  it("keeps what a module declares", () => {
    const strategy = route(provider, page, {
      "components/add.tsx": client(`export const island = "load";
export function AddButton() { return <button onClick={() => {}}>Add</button>; }`),
    });
    expect(strategy()).toBe("load");
  });

  it("reuses a shared layout owner inference across distinct pages and preserves multi-owner precedence", () => {
    const dir = path.join(root, `app-${count++}`);
    const files: Record<string, string> = {
      "components/provider.tsx": client(
        `export function Provider({ children }: { children: React.ReactNode }) { return <div onClick={() => {}}>{children}</div>; }`,
      ),
      "components/add.tsx": client(
        `export function AddButton() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }`,
      ),
      "components/effect.tsx": client(
        `export function EffectWidget() { useEffect(() => {}); return null; }`,
      ),
      "components/declared.tsx": client(
        `export const island = "visible";\nexport function DeclaredWidget() { return <button onClick={() => {}}>ok</button>; }`,
      ),
      "app/layout.tsx": provider,
      "app/page-a/page.tsx": `import { AddButton } from "../../components/add";\nexport default function PageA() { return <AddButton />; }`,
      "app/page-b/page.tsx": `import { AddButton } from "../../components/add";\nexport default function PageB() { return <AddButton />; }`,
      "app/effect-page/page.tsx": `import { EffectWidget } from "../../components/effect";\nexport default function EffectPage() { return <EffectWidget />; }`,
      "app/declared-layout.tsx": `import { DeclaredWidget } from "../components/declared";\nexport default function DeclaredLayout({ children }: { children: React.ReactNode }) { return <div><DeclaredWidget />{children}</div>; }`,
    };
    for (const [relative, source] of Object.entries(files)) {
      const target = path.join(dir, "src", relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source);
    }

    const layoutPath = path.join(dir, "src", "app", "layout.tsx");
    const pageAPath = path.join(dir, "src", "app", "page-a", "page.tsx");
    const pageBPath = path.join(dir, "src", "app", "page-b", "page.tsx");
    const effectPagePath = path.join(dir, "src", "app", "effect-page", "page.tsx");
    const declaredLayoutPath = path.join(dir, "src", "app", "declared-layout.tsx");
    const providerPath = path.join(dir, "src", "components", "provider.tsx");

    expect(inferFarmRouteRootStrategy([pageAPath, layoutPath], dir).strategy).toBe("interaction");

    // Second page sharing the same layout must not re-read the layout or its provider.
    const reads = vi.spyOn(fs, "readFileSync");
    try {
      expect(inferFarmRouteRootStrategy([pageBPath, layoutPath], dir).strategy).toBe("interaction");
      const readPaths = reads.mock.calls.map(([target]) => String(target));
      expect(readPaths).not.toContain(layoutPath);
      expect(readPaths).not.toContain(providerPath);
    } finally {
      reads.mockRestore();
    }

    // Precedence: a declared strategy on a later owner wins over a load-forcing component on an earlier owner.
    const declaredOverLoad = inferFarmRouteRootStrategy([effectPagePath, declaredLayoutPath], dir);
    expect(declaredOverLoad.declared).toBe(true);
    expect(declaredOverLoad.strategy).toBeNull();

    // Precedence: a missing owner wins over a declared owner.
    const missingPath = path.join(dir, "src", "app", "missing", "page.tsx");
    const missingOverDeclared = inferFarmRouteRootStrategy([declaredLayoutPath, missingPath], dir);
    expect(missingOverDeclared.declared).toBeUndefined();
    expect(missingOverDeclared.reason).toContain("could not be listed");
  });
});
