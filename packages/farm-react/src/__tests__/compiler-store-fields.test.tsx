import React, { act, StrictMode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import type { Store } from "@farm.js/core/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createCompiledRoot, type CompiledRoot } from "../compiled-root";
import { compileReactModule } from "../compiler";
import { normalizeReactCompilerOptions } from "../index";
import { loadCompiledAndOriginal, removeCompiledModules } from "./compiled-module-harness";

const source = `"use compiler";
import { createStore as storeOf } from "@farm.js/core/client";
export const stock = storeOf({ count: 0, name: "Apples" });
export function Quantity() {
  const count = stock.use("count");
  return <output data-count={count}>{count}</output>;
}
export function ProductName() {
  const name = stock.use("name");
  return <span>{name}</span>;
}`;

declare global {
  var __farmStorePlan: (name: string) => void;
  var __farmEffectLog: (line: string) => void;
}
const roots: Array<Root | CompiledRoot> = [];
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  vi.unstubAllGlobals();
});
afterAll(removeCompiledModules);

describe("shared store field bindings", () => {
  it.each(["static", "hybrid"] as const)(
    "patches two %s readers of the same field",
    async (mode) => {
      const plan = vi.fn();
      vi.stubGlobal("__farmStorePlan", plan);
      const { compiled, original, names, reasons } = await loadCompiledAndOriginal(
        source,
        mode,
        (code) =>
          code.replace(
            /const (\w+) = import\.meta\.hot \? \w+ : (\w+);/,
            (_, factory, production) =>
              `const ${factory} = (def, features) => ${production}({ ...def, render: (...args) => { globalThis.__farmStorePlan(def.displayName); return def.render(...args); } }, features);`,
          ),
      );
      expect(names, reasons.join("\n")).toEqual(["Quantity", "ProductName"]);
      for (const module of [original, compiled]) {
        const store = module.stock as unknown as Store<{ count: number; name: string }>;
        const use = vi.spyOn(store, "use");
        const host = document.createElement("div");
        const root = createRoot(host);
        roots.push(root);
        const view = (two: boolean) => (
          <>
            <module.Quantity />
            {two && <module.Quantity />}
            <module.ProductName />
          </>
        );
        await act(async () => root.render(view(true)));
        const outputs = [...host.querySelectorAll("output")];
        expect(outputs).toHaveLength(2);
        if (module === compiled)
          expect(plan.mock.calls.map(([name]) => name)).toEqual([
            "Quantity",
            "Quantity",
            "ProductName",
          ]);
        plan.mockClear();
        use.mockClear();
        await act(async () => {
          store.count.set(1);
        });
        expect(use.mock.calls.map(([key]) => key)).toEqual(["count", "count"]);
        for (const node of outputs) {
          expect(node.parentNode).toBe(host);
          expect(node.textContent).toBe("1");
          expect(node.dataset.count).toBe("1");
        }
        expect(host.querySelector("span")?.textContent).toBe("Apples");
        expect(plan).not.toHaveBeenCalled();
        use.mockClear();
        await act(async () => {
          store.count.set(1);
        });
        expect(use).not.toHaveBeenCalled();
        await act(async () => root.render(view(false)));
        use.mockClear();
        await act(async () => {
          store.count.set(2);
        });
        expect(use.mock.calls).toEqual([["count"]]);
        expect(host.querySelector("output")?.textContent).toBe("2");
      }
    },
  );

  it("composes a store selection with local state and store writes in events", async () => {
    const fixture =
      source +
      `
      import { useState } from "react";
      export function AddItem() {
        const quantity = stock.use("count");
        return <button onClick={() => stock.count.set((n) => n + 1)}>Add ({quantity})</button>;
      }
      export function LocalTotal() {
        const quantity = stock.use("count");
        const [extra, setExtra] = useState(0);
        return <button onClick={() => setExtra(extra + 1)}>{quantity + extra}</button>;
      }`;
    const { compiled, original, names, reasons } = await loadCompiledAndOriginal(fixture);
    expect(names, reasons.join("\n")).toContain("AddItem");
    expect(names, reasons.join("\n")).toContain("LocalTotal");
    for (const module of [original, compiled]) {
      const host = document.createElement("div");
      const root = createRoot(host);
      roots.push(root);
      await act(async () =>
        root.render(
          <>
            <module.AddItem />
            <module.LocalTotal />
          </>,
        ),
      );
      const [add, local] = host.querySelectorAll("button");
      await act(async () => add!.click());
      await act(async () => local!.click());
      expect(host.textContent).toBe("Add (1)2");
    }
  });

  it("runs effects that read store fields and context like React", async () => {
    const fixture =
      source +
      `
      import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
      export const Theme = createContext("light");
      export function Counter() {
        const count = stock.use("count");
        const doubled = count * 2;
        useEffect(() => {
          globalThis.__farmEffectLog("count " + count + " doubled " + doubled);
          return () => globalThis.__farmEffectLog("cleanup " + count);
        }, [count]);
        return <button onClick={() => stock.count.set((n) => n + 1)}>{count}</button>;
      }
      export function Label() {
        const name = stock.use("name");
        useLayoutEffect(() => {
          globalThis.__farmEffectLog("name " + name);
        }, [name]);
        return <span>{name}</span>;
      }
      export function Themed() {
        const theme = useContext(Theme);
        const [clicks, setClicks] = useState(0);
        useEffect(() => {
          globalThis.__farmEffectLog("theme " + theme + " " + clicks);
        }, [theme, clicks]);
        return <i onClick={() => setClicks(clicks + 1)}>{theme}</i>;
      }`;
    const { compiled, original, names, reasons } = await loadCompiledAndOriginal(fixture);
    expect(names, reasons.join("\n")).toEqual(
      expect.arrayContaining(["Counter", "Label", "Themed"]),
    );
    const logs: string[][] = [];
    for (const module of [original, compiled]) {
      const log: string[] = [];
      logs.push(log);
      vi.stubGlobal("__farmEffectLog", (line: string) => log.push(line));
      const store = module.stock as unknown as Store<{ count: number; name: string }>;
      const host = document.createElement("div");
      const root = createRoot(host);
      roots.push(root);
      await act(async () =>
        root.render(
          <module.Theme.Provider value="dark">
            <module.Counter />
            <module.Label />
            <module.Themed />
          </module.Theme.Provider>,
        ),
      );
      await act(async () => host.querySelector("button")!.click());
      await act(async () => {
        store.name.set("Pears");
      });
      await act(async () => host.querySelector("i")!.click());
      expect(host.textContent).toBe("1Pearsdark");
      await act(async () => {
        store.count.set(0);
        store.name.set("Apples");
      });
    }
    // Each component's effects run in React's order. The compiled runtime runs a component's
    // passive effects at commit, so their order across sibling components can differ.
    const byComponent = (log: string[]) => ({
      counter: log.filter((line) => /^(count|cleanup) /.test(line)),
      label: log.filter((line) => line.startsWith("name ")),
      themed: log.filter((line) => line.startsWith("theme ")),
    });
    expect(byComponent(logs[0]!)).toEqual({
      counter: [
        "count 0 doubled 0",
        "cleanup 0",
        "count 1 doubled 2",
        "cleanup 1",
        "count 0 doubled 0",
      ],
      label: ["name Apples", "name Pears", "name Apples"],
      themed: ["theme dark 0", "theme dark 1"],
    });
    expect(byComponent(logs[1]!)).toEqual(byComponent(logs[0]!));
  });

  it("keeps what a user types into fields bound to store fields, as React does", async () => {
    const fixture = `"use compiler";
      import { createStore } from "@farm.js/core/client";
      export const form = createStore({ name: "a", bio: "x", done: false });
      export function NameField() {
        const name = form.use("name");
        return <input value={name} onChange={(e) => form.name.set(e.target.value)} />;
      }
      export function BioField() {
        const bio = form.use("bio");
        return <textarea value={bio} onChange={(e) => form.bio.set(e.target.value)} />;
      }
      export function DoneField() {
        const done = form.use("done");
        return <input type="checkbox" checked={done} onChange={(e) => form.done.set(e.target.checked)} />;
      }`;
    const { compiled, original, names, reasons } = await loadCompiledAndOriginal(fixture);
    expect(names, reasons.join("\n")).toEqual(
      expect.arrayContaining(["NameField", "BioField", "DoneField"]),
    );
    const typeInto = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const prototype = Object.getPrototypeOf(field) as object;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const traces: string[][] = [];
    for (const module of [original, compiled]) {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () =>
        root.render(
          <>
            <module.NameField />
            <module.BioField />
            <module.DoneField />
          </>,
        ),
      );
      const [name, done] = host.querySelectorAll("input");
      const bio = host.querySelector("textarea")!;
      const trace: string[] = [];
      for (const value of ["ab", "abc"]) {
        await act(async () => typeInto(name!, value));
        trace.push(name!.value);
      }
      for (const value of ["xy", "xyz"]) {
        await act(async () => typeInto(bio, value));
        trace.push(bio.value);
      }
      for (let click = 0; click < 2; click += 1) {
        await act(async () => done!.click());
        trace.push(String(done!.checked));
      }
      traces.push(trace);
      host.remove();
    }
    expect(traces[0]).toEqual(["ab", "abc", "xy", "xyz", "true", "false"]);
    expect(traces[1]).toEqual(traces[0]);
  });

  it("renders object snapshots through React as their type changes", async () => {
    const fixture = source
      .replace("count: 0", 'count: "initial"')
      .replace(
        "<output data-count={count}>{count}</output>",
        '<output>{typeof count === "object" ? count.label : count}</output>',
      );
    const { compiled, names } = await loadCompiledAndOriginal(fixture);
    expect(names).toContain("Quantity");
    const store = compiled.stock as unknown as Store<{ count: string | { label: string } }>;
    const host = document.createElement("div");
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<compiled.Quantity />));
    for (const value of [{ label: "first" }, { label: "second" }, "final"]) {
      await act(async () => {
        store.count.set(value);
      });
      expect(host.textContent).toBe(typeof value === "string" ? value : value.label);
    }
  });

  it("hydrates server output in Strict Mode and stops rendering after unmount", async () => {
    const { compiled, names } = await loadCompiledAndOriginal(source);
    expect(names).toEqual(["Quantity", "ProductName"]);
    const store = compiled.stock as unknown as Store<{ count: number; name: string }>;
    const view = (
      <StrictMode>
        <compiled.Quantity />
        <compiled.ProductName />
      </StrictMode>
    );
    const host = document.createElement("div");
    host.innerHTML = renderToString(view);
    const first = host.firstChild;
    const errors = vi.fn();
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, view, { onRecoverableError: errors });
    });
    roots.push(root);
    await act(async () => {
      store.set({ count: 4, name: "Pears" });
    });
    expect(host.firstChild).toBe(first);
    expect(host.textContent).toBe("4Pears");
    expect(errors).not.toHaveBeenCalled();
    await act(async () => roots.pop()!.unmount());
    const read = vi.spyOn(store, "use");
    await act(async () => {
      store.count.set(5);
    });
    expect(read).not.toHaveBeenCalled();
    expect(host.childNodes).toHaveLength(0);
  });

  it("hands the subscribing wrapper to React DOM at a standalone root", async () => {
    const { compiled, names } = await loadCompiledAndOriginal(source);
    expect(names).toContain("Quantity");
    const host = document.createElement("div");
    const onFallback = vi.fn();
    const root = createCompiledRoot(host, { onFallback });
    roots.push(root);
    await act(async () => root.render(<compiled.Quantity />));
    expect(onFallback).toHaveBeenCalled();
    await act(async () => {
      (compiled.stock as unknown as Store<{ count: number }>).count.set(8);
    });
    expect(host.textContent).toBe("8");
  });

  it("keeps store-only readers on ordinary React during automatic inference", async () => {
    const result = await compileReactModule(
      source.replace('"use compiler";', ""),
      "/app/Value.tsx",
      normalizeReactCompilerOptions(true),
    );
    expect(result.compiled).toEqual([]);
  });

  it.each([
    ["store from props", "function Value({stock})", 'const value = stock.use("count");'],
    ["computed selector", "function Value({key})", "const value = stock.use(key);"],
    ["multiple keys", "function Value()", 'const value = stock.use(["count"]);'],
    [
      "special React prop",
      "function Value()",
      'const key = stock.use("count"); const value = key;',
    ],
    ["extended store", "function Value()", 'const value = extended.use("count");'],
    ["lookalike store", "function Value()", 'const value = lookalike.use("count");'],
    ["late selector", "function Value()", 'const one = 1; const value = stock.use("count");'],
    ["mutable store", "function Value()", 'const value = other.use("count");'],
  ])("leaves %s on React", async (_, declaration, body) => {
    const result = await compileReactModule(
      `"use compiler"; import {createStore} from "@farm.js/core/client";
      const stock = createStore({count: 0});
      let other = stock;
      const extended = createStore({count: 0}, () => ({}));
      const lookalike = { use() { return 1; } };
      export ${declaration} { ${body} return <output>{value}</output>; }`,
      "/app/Value.tsx",
      normalizeReactCompilerOptions(true),
    );
    expect(result.compiled).toEqual([]);
  });
});
