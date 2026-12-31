import React, { StrictMode, useState } from "react";
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCompiledComponentWithFeatures,
  createCompilerKeyedArrayAppend,
  createCompilerKeyedArrayFilter,
  createCompilerKeyedArrayMapPipeline,
  createCompilerKeyedArrayMappedStructuralAppend,
  createCompilerKeyedArrayQueuedMapPipeline,
  createCompilerKeyedArraySlice,
  createCompilerKeyedArrayStructuralAppend,
  createCompilerKeyedArrayStructuralAppendMapPipeline,
  keyedRowsAppendOnlyRuntimeFeature,
  keyedRowsStructuralAppendMapHintedRuntimeFeature,
  type CompilerKeyedRowElement,
} from "../compiler-runtime";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

interface Item {
  id: string;
  label: string;
}

interface Counters {
  executions: number;
  listRenders: number;
  keyReads: number;
  descriptorReads: number;
  bindingReads: number;
}

const roots: Root[] = [];

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function flushCompilerUpdates(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function hintedAppend(previous: Item[], additions: readonly Item[]): unknown {
  return createCompilerKeyedArrayAppend(previous, [...previous, ...additions]);
}

function hintedStructuralAppend(previous: Item[], additions: readonly Item[]): unknown {
  return createCompilerKeyedArrayStructuralAppend(previous, [...previous, ...additions]);
}

function hintedMappedStructuralAppend(previous: Item[], additions: readonly Item[]): unknown {
  return createCompilerKeyedArrayMappedStructuralAppend(previous, [...previous, ...additions]);
}

function hintedMap(previous: Item[], mapper: (item: Item, index: number) => Item): unknown {
  return createCompilerKeyedArrayMapPipeline(previous, (current, applyMap) =>
    applyMap(current, (current as Item[]).map, mapper),
  );
}

function hintedQueuedMap(previous: Item[], mapper: (item: Item, index: number) => Item): unknown {
  return createCompilerKeyedArrayQueuedMapPipeline(previous, (current, applyMap) =>
    applyMap(current, (current as Item[]).map, mapper),
  );
}

function hintedStructuralAppendMap(
  previous: Item[],
  mapper: (item: Item, index: number) => Item,
): unknown {
  return createCompilerKeyedArrayStructuralAppendMapPipeline(previous, (current, applyMap) =>
    applyMap(current, (current as Item[]).map, mapper),
  );
}

function hintedFilter(previous: Item[], removed: ReadonlySet<string>): unknown {
  return createCompilerKeyedArrayFilter(
    previous,
    previous.filter,
    (item: Item) => !removed.has(item.id),
  );
}

function hintedSlice(previous: Item[], start: number, end: number): unknown {
  return createCompilerKeyedArraySlice(previous, previous.slice, start, end);
}

function rowDescriptor(item: Item, text = item.label): CompilerKeyedRowElement {
  return {
    kind: "element",
    tag: "li",
    attributes: [{ name: "data-key", value: item.id }],
    styles: [],
    children: [text],
  };
}

function createAppendHarness(
  initialItems: Item[],
  readsCollection = false,
  structuralAppend = false,
  feature = keyedRowsStructuralAppendMapHintedRuntimeFeature,
) {
  const counters: Counters = {
    executions: 0,
    listRenders: 0,
    keyReads: 0,
    descriptorReads: 0,
    bindingReads: 0,
  };
  let append: (additions: readonly Item[]) => void = () => undefined;
  let filterThenAppend: (removed: ReadonlySet<string>, additions: readonly Item[]) => void = () =>
    undefined;
  let sliceThenAppend: (start: number, end: number, additions: readonly Item[]) => void = () =>
    undefined;
  let filterAppendThenMap: (
    removed: ReadonlySet<string>,
    additions: readonly Item[],
    editedId: string,
    nextLabel: string,
    secondLabel?: string,
  ) => void = () => undefined;
  let sliceAppendThenMap: (
    start: number,
    end: number,
    additions: readonly Item[],
    editedId: string,
    nextLabel: string,
    secondLabel?: string,
  ) => void = () => undefined;
  let filterMapThenAppend: (
    removed: ReadonlySet<string>,
    additions: readonly Item[],
    editedId: string,
    nextLabel: string,
    secondLabel?: string,
  ) => void = () => undefined;
  let sliceMapThenAppend: (
    start: number,
    end: number,
    additions: readonly Item[],
    editedId: string,
    nextLabel: string,
  ) => void = () => undefined;
  let filterMapThenAppendUnlinked: (
    removed: ReadonlySet<string>,
    additions: readonly Item[],
    editedId: string,
    nextLabel: string,
  ) => void = () => undefined;
  let filterTransformThenAppend: (
    removed: ReadonlySet<string>,
    additions: readonly Item[],
    mapper: (item: Item, index: number) => Item,
  ) => void = () => undefined;
  let mapFilterThenAppend: (
    removed: ReadonlySet<string>,
    additions: readonly Item[],
    editedId: string,
    nextLabel: string,
  ) => void = () => undefined;
  let filterAppendThenTransform: (
    removed: ReadonlySet<string>,
    additions: readonly Item[],
    mapper: (item: Item, index: number) => Item,
  ) => void = () => undefined;
  let sliceAppendThenTransform: (
    start: number,
    end: number,
    additions: readonly Item[],
    mapper: (item: Item, index: number) => Item,
  ) => void = () => undefined;
  let filterSliceAppendThenMap: (
    removed: ReadonlySet<string>,
    start: number,
    end: number,
    additions: readonly Item[],
    editedId: string,
    nextLabel: string,
  ) => void = () => undefined;
  let plainThenAppend: (addition: Item) => void = () => undefined;
  const Inventory = createCompiledComponentWithFeatures(
    {
      displayName: "AppendInventory",
      initialize: () => [initialItems],
      render(_props: Record<string, never>, state, blocks) {
        counters.executions += 1;
        const items = () => state[0].get() as Item[];
        append = (additions) =>
          state[0].set((previous) =>
            structuralAppend
              ? hintedStructuralAppend(previous as Item[], additions)
              : hintedAppend(previous as Item[], additions),
          );
        filterThenAppend = (removed, additions) => {
          state[0].set((previous) => hintedFilter(previous as Item[], removed));
          state[0].set((previous) => hintedStructuralAppend(previous as Item[], additions));
        };
        sliceThenAppend = (start, end, additions) => {
          state[0].set((previous) => hintedSlice(previous as Item[], start, end));
          state[0].set((previous) => hintedStructuralAppend(previous as Item[], additions));
        };
        filterAppendThenMap = (removed, additions, editedId, nextLabel, secondLabel) => {
          state[0].set((previous) => hintedFilter(previous as Item[], removed));
          state[0].set((previous) => hintedStructuralAppend(previous as Item[], additions));
          state[0].set((previous) =>
            hintedStructuralAppendMap(previous as Item[], (item) =>
              item.id === editedId ? { ...item, label: nextLabel } : item,
            ),
          );
          if (secondLabel !== undefined) {
            state[0].set((previous) =>
              hintedStructuralAppendMap(previous as Item[], (item) =>
                item.id === editedId ? { ...item, label: secondLabel } : item,
              ),
            );
          }
        };
        sliceAppendThenMap = (start, end, additions, editedId, nextLabel, secondLabel) => {
          state[0].set((previous) => hintedSlice(previous as Item[], start, end));
          state[0].set((previous) => hintedStructuralAppend(previous as Item[], additions));
          state[0].set((previous) =>
            hintedStructuralAppendMap(previous as Item[], (item) =>
              item.id === editedId ? { ...item, label: nextLabel } : item,
            ),
          );
          if (secondLabel !== undefined) {
            state[0].set((previous) =>
              hintedStructuralAppendMap(previous as Item[], (item) =>
                item.id === editedId ? { ...item, label: secondLabel } : item,
              ),
            );
          }
        };
        filterMapThenAppend = (removed, additions, editedId, nextLabel, secondLabel) => {
          state[0].set((previous) => hintedFilter(previous as Item[], removed));
          state[0].set((previous) =>
            hintedMap(previous as Item[], (item) =>
              item.id === editedId ? { ...item, label: nextLabel } : item,
            ),
          );
          if (secondLabel !== undefined) {
            state[0].set((previous) =>
              hintedMap(previous as Item[], (item) =>
                item.id === editedId ? { ...item, label: secondLabel } : item,
              ),
            );
          }
          state[0].set((previous) => hintedMappedStructuralAppend(previous as Item[], additions));
        };
        sliceMapThenAppend = (start, end, additions, editedId, nextLabel) => {
          state[0].set((previous) => hintedSlice(previous as Item[], start, end));
          state[0].set((previous) =>
            hintedMap(previous as Item[], (item) =>
              item.id === editedId ? { ...item, label: nextLabel } : item,
            ),
          );
          state[0].set((previous) => hintedMappedStructuralAppend(previous as Item[], additions));
        };
        filterMapThenAppendUnlinked = (removed, additions, editedId, nextLabel) => {
          state[0].set((previous) => hintedFilter(previous as Item[], removed));
          state[0].set((previous) =>
            hintedMap(previous as Item[], (item) =>
              item.id === editedId ? { ...item, label: nextLabel } : item,
            ),
          );
          state[0].set((previous) => hintedStructuralAppend(previous as Item[], additions));
        };
        filterTransformThenAppend = (removed, additions, mapper) => {
          state[0].set((previous) => hintedFilter(previous as Item[], removed));
          state[0].set((previous) => hintedMap(previous as Item[], mapper));
          state[0].set((previous) => hintedMappedStructuralAppend(previous as Item[], additions));
        };
        mapFilterThenAppend = (removed, additions, editedId, nextLabel) => {
          state[0].set((previous) =>
            hintedQueuedMap(previous as Item[], (item) =>
              item.id === editedId ? { ...item, label: nextLabel } : item,
            ),
          );
          state[0].set((previous) => hintedFilter(previous as Item[], removed));
          state[0].set((previous) => hintedMappedStructuralAppend(previous as Item[], additions));
        };
        filterAppendThenTransform = (removed, additions, mapper) => {
          state[0].set((previous) => hintedFilter(previous as Item[], removed));
          state[0].set((previous) => hintedStructuralAppend(previous as Item[], additions));
          state[0].set((previous) => hintedStructuralAppendMap(previous as Item[], mapper));
        };
        sliceAppendThenTransform = (start, end, additions, mapper) => {
          state[0].set((previous) => hintedSlice(previous as Item[], start, end));
          state[0].set((previous) => hintedStructuralAppend(previous as Item[], additions));
          state[0].set((previous) => hintedStructuralAppendMap(previous as Item[], mapper));
        };
        filterSliceAppendThenMap = (removed, start, end, additions, editedId, nextLabel) => {
          state[0].set((previous) => hintedFilter(previous as Item[], removed));
          state[0].set((previous) => hintedSlice(previous as Item[], start, end));
          state[0].set((previous) => hintedStructuralAppend(previous as Item[], additions));
          state[0].set((previous) =>
            hintedStructuralAppendMap(previous as Item[], (item) =>
              item.id === editedId ? { ...item, label: nextLabel } : item,
            ),
          );
        };
        plainThenAppend = (addition) => {
          state[0].set((previous) => [...(previous as Item[])]);
          state[0].set((previous) => hintedAppend(previous as Item[], [addition]));
        };
        const text = (item: Item) =>
          readsCollection ? `${items().length}: ${item.label}` : item.label;
        return (
          <section>
            <blocks.KeyedRows
              collectionDependency={0}
              dependencies={[0]}
              filterIndexIndependent={!readsCollection}
              id={0}
              items={items}
              structureDependencies={[0]}
              render={() => {
                counters.listRenders += 1;
                return (
                  <ul>
                    {items().map((item) => (
                      <li data-key={item.id} key={item.id}>
                        {text(item)}
                      </li>
                    ))}
                  </ul>
                );
              }}
              rowKey={(item) => {
                counters.keyReads += 1;
                return (item as Item).id;
              }}
              create={(item) => {
                counters.descriptorReads += 1;
                const row = item as Item;
                return rowDescriptor(row, text(row));
              }}
              bindings={[
                {
                  kind: "text",
                  path: [],
                  dependencies: readsCollection ? [0] : [],
                  read: (item) => {
                    counters.bindingReads += 1;
                    return [text(item as Item)];
                  },
                },
              ]}
            />
          </section>
        );
      },
      bindings: [{ kind: "block", id: 0, dependencies: [0] }],
    },
    [feature],
  );
  return {
    Inventory,
    counters,
    append: (additions: readonly Item[]) => append(additions),
    filterThenAppend: (removed: ReadonlySet<string>, additions: readonly Item[]) =>
      filterThenAppend(removed, additions),
    sliceThenAppend: (start: number, end: number, additions: readonly Item[]) =>
      sliceThenAppend(start, end, additions),
    filterAppendThenMap: (
      removed: ReadonlySet<string>,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
      secondLabel?: string,
    ) => filterAppendThenMap(removed, additions, editedId, nextLabel, secondLabel),
    sliceAppendThenMap: (
      start: number,
      end: number,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
      secondLabel?: string,
    ) => sliceAppendThenMap(start, end, additions, editedId, nextLabel, secondLabel),
    filterMapThenAppend: (
      removed: ReadonlySet<string>,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
      secondLabel?: string,
    ) => filterMapThenAppend(removed, additions, editedId, nextLabel, secondLabel),
    sliceMapThenAppend: (
      start: number,
      end: number,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
    ) => sliceMapThenAppend(start, end, additions, editedId, nextLabel),
    filterMapThenAppendUnlinked: (
      removed: ReadonlySet<string>,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
    ) => filterMapThenAppendUnlinked(removed, additions, editedId, nextLabel),
    filterTransformThenAppend: (
      removed: ReadonlySet<string>,
      additions: readonly Item[],
      mapper: (item: Item, index: number) => Item,
    ) => filterTransformThenAppend(removed, additions, mapper),
    mapFilterThenAppend: (
      removed: ReadonlySet<string>,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
    ) => mapFilterThenAppend(removed, additions, editedId, nextLabel),
    filterAppendThenTransform: (
      removed: ReadonlySet<string>,
      additions: readonly Item[],
      mapper: (item: Item, index: number) => Item,
    ) => filterAppendThenTransform(removed, additions, mapper),
    sliceAppendThenTransform: (
      start: number,
      end: number,
      additions: readonly Item[],
      mapper: (item: Item, index: number) => Item,
    ) => sliceAppendThenTransform(start, end, additions, mapper),
    filterSliceAppendThenMap: (
      removed: ReadonlySet<string>,
      start: number,
      end: number,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
    ) => filterSliceAppendThenMap(removed, start, end, additions, editedId, nextLabel),
    plainThenAppend: (addition: Item) => plainThenAppend(addition),
  };
}

describe("compiled keyed-array append hints", () => {
  it.each(
    [keyedRowsStructuralAppendMapHintedRuntimeFeature, keyedRowsAppendOnlyRuntimeFeature].flatMap(
      (feature) =>
        (
          [
            ["key", "id", 1],
            ["descriptor", "label", 1],
            ["binding", "label", 2],
            ["committed duplicate", "id", 0],
            ["incoming duplicate", "id", 0],
          ] as const
        ).map(([phase, field, failAt]) => ({ feature, phase, field, failAt })),
    ),
  )(
    "$feature.name keeps the owned map and DOM untouched when append preparation rejects a $phase",
    async ({ feature, phase, field, failAt }) => {
      const maps = new Set<Map<unknown, { element: Element }>>();
      const originalSet = Map.prototype.set;
      vi.spyOn(Map.prototype, "set").mockImplementation(
        function (this: Map<unknown, unknown>, key, value) {
          if (value?.element instanceof Element)
            maps.add(this as Map<unknown, { element: Element }>);
          return originalSet.call(this, key, value);
        },
      );
      const harness = createAppendHarness([{ id: "a", label: "Alpha" }], false, false, feature);
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      roots.push(root);
      await act(async () => root.render(<harness.Inventory />));
      const retained = container.querySelector("li")!;
      const ownedMaps = [...maps].filter((map) =>
        [...map.values()].some((row) => row.element === retained),
      );
      expect(ownedMaps.length).toBeGreaterThan(0);
      let reads = 0;
      let snapshot: { sizes: number[]; rows: Element[] } | undefined;
      const rejected: Item = { id: "c", label: "Gamma" };
      Object.defineProperty(rejected, field, {
        get() {
          reads += 1;
          if (reads === (failAt || 1)) {
            snapshot = {
              sizes: ownedMaps.map((map) => map.size),
              rows: [...container.querySelectorAll("li")],
            };
            if (failAt) throw new Error(`Rejected ${phase}`);
          }
          if (phase === "committed duplicate") return "a";
          if (phase === "incoming duplicate") return "b";
          return field === "id" ? "c" : "Gamma";
        },
      });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      await act(async () => {
        harness.append([{ id: "b", label: "Beta" }, rejected]);
        await flushCompilerUpdates();
      });
      expect(snapshot).toEqual({ sizes: ownedMaps.map(() => 1), rows: [retained] });
      expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
        "Alpha",
        "Beta",
        "Gamma",
      ]);
      if (failAt) {
        expect(container.querySelector("li")).toBe(retained);
        expect(errors).not.toHaveBeenCalled();
      } else {
        // Duplicate keys deliberately hand the complete list back to React.
        expect(harness.counters.listRenders).toBeGreaterThan(1);
        expect(errors.mock.calls.every((args) => String(args[0]).includes("same key"))).toBe(true);
      }
      // Recovery must not retain a detached, partially prepared row in the map.
      await act(async () => {
        harness.append([{ id: "d", label: "Delta" }]);
        await flushCompilerUpdates();
      });
      expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
        "Alpha",
        "Beta",
        "Gamma",
        "Delta",
      ]);
    },
  );

  it("creates only appended rows while preserving every existing DOM identity", async () => {
    const initialItems = Array.from(
      { length: 2_048 },
      (_, index): Item => ({ id: `row-${index}`, label: `Row ${index}` }),
    );
    const harness = createAppendHarness(initialItems);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const first = container.querySelector('[data-key="row-0"]');
    const last = container.querySelector('[data-key="row-2047"]');
    harness.counters.keyReads = 0;
    harness.counters.descriptorReads = 0;
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.append([
        { id: "row-2048", label: "Row 2048" },
        { id: "row-2049", label: "Row 2049" },
      ]);
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-key="row-0"]')).toBe(first);
    expect(container.querySelector('[data-key="row-2047"]')).toBe(last);
    expect(container.querySelectorAll("li")).toHaveLength(2_050);
    expect(container.querySelector("li:last-child")?.textContent).toBe("Row 2049");
    expect(harness.counters.executions).toBe(1);
    expect(harness.counters.listRenders).toBe(1);
    expect(harness.counters.keyReads).toBe(2);
    expect(harness.counters.descriptorReads).toBe(2);
    expect(harness.counters.bindingReads).toBe(2);
  });

  it("composes queued append hints before one compiler flush", async () => {
    const harness = createAppendHarness([{ id: "a", label: "Alpha" }]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    harness.counters.keyReads = 0;

    await act(async () => {
      harness.append([{ id: "b", label: "Beta" }]);
      harness.append([
        { id: "c", label: "Gamma" },
        { id: "d", label: "Delta" },
      ]);
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
      "Delta",
    ]);
    expect(harness.counters.keyReads).toBe(3);
  });

  it("removes rejected rows and creates only the appended suffix in one queued commit", async () => {
    const initialItems = Array.from(
      { length: 2_048 },
      (_, index): Item => ({ id: `row-${index}`, label: `Row ${index}` }),
    );
    const harness = createAppendHarness(initialItems, false, true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const first = container.querySelector('[data-key="row-0"]');
    const last = container.querySelector('[data-key="row-2047"]');
    const removed = container.querySelector('[data-key="row-1024"]');
    harness.counters.keyReads = 0;
    harness.counters.descriptorReads = 0;
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.filterThenAppend(new Set(["row-1024"]), [{ id: "row-2048", label: "Row 2048" }]);
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-key="row-0"]')).toBe(first);
    expect(container.querySelector('[data-key="row-2047"]')).toBe(last);
    expect(container.querySelector('[data-key="row-1024"]')).toBeNull();
    expect(removed?.isConnected).toBe(false);
    expect(container.querySelectorAll("li")).toHaveLength(2_048);
    expect(container.querySelector("li:last-child")?.textContent).toBe("Row 2048");
    expect(harness.counters.executions).toBe(1);
    expect(harness.counters.listRenders).toBe(1);
    expect(harness.counters.descriptorReads).toBe(1);
    expect(harness.counters.bindingReads).toBe(1);
  });

  it("patches mapped survivors while creating only the appended suffix", async () => {
    const initialItems = Array.from(
      { length: 2_048 },
      (_, index): Item => ({ id: `row-${index}`, label: `Row ${index}` }),
    );
    const harness = createAppendHarness(initialItems, false, true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const edited = container.querySelector('[data-key="row-512"]');
    const untouched = container.querySelector('[data-key="row-1536"]');
    const removed = container.querySelector('[data-key="row-0"]');
    harness.counters.keyReads = 0;
    harness.counters.descriptorReads = 0;
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.sliceAppendThenMap(
        1,
        initialItems.length,
        [
          { id: "row-2048", label: "Row 2048" },
          { id: "row-2049", label: "Row 2049" },
        ],
        "row-512",
        "Edited survivor",
        "Edited survivor twice",
      );
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-key="row-512"]')).toBe(edited);
    expect(container.querySelector('[data-key="row-1536"]')).toBe(untouched);
    expect(container.querySelector('[data-key="row-0"]')).toBeNull();
    expect(removed?.isConnected).toBe(false);
    expect(edited?.textContent).toBe("Edited survivor twice");
    expect(container.querySelector("li:last-child")?.textContent).toBe("Row 2049");
    expect(container.querySelectorAll("li")).toHaveLength(2_049);
    expect(harness.counters.executions).toBe(1);
    expect(harness.counters.listRenders).toBe(1);
    expect(harness.counters.descriptorReads).toBe(2);
    expect(harness.counters.bindingReads).toBe(3);
  });

  it("retains mapped survivors when the append runs after the maps", async () => {
    const initialItems = Array.from(
      { length: 2_048 },
      (_, index): Item => ({ id: `row-${index}`, label: `Row ${index}` }),
    );
    const harness = createAppendHarness(initialItems, false, true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const edited = container.querySelector('[data-key="row-512"]');
    const untouched = container.querySelector('[data-key="row-1536"]');
    const removed = container.querySelector('[data-key="row-1024"]');
    harness.counters.keyReads = 0;
    harness.counters.descriptorReads = 0;
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.filterMapThenAppend(
        new Set(["row-1024"]),
        [{ id: "row-2048", label: "Row 2048" }],
        "row-512",
        "Edited survivor",
        "Edited survivor twice",
      );
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-key="row-512"]')).toBe(edited);
    expect(container.querySelector('[data-key="row-1536"]')).toBe(untouched);
    expect(container.querySelector('[data-key="row-1024"]')).toBeNull();
    expect(removed?.isConnected).toBe(false);
    expect(edited?.textContent).toBe("Edited survivor twice");
    expect(container.querySelector("li:last-child")?.textContent).toBe("Row 2048");
    expect(container.querySelectorAll("li")).toHaveLength(2_048);
    expect(harness.counters.executions).toBe(1);
    expect(harness.counters.listRenders).toBe(1);
    expect(harness.counters.keyReads).toBe(2);
    expect(harness.counters.descriptorReads).toBe(1);
    expect(harness.counters.bindingReads).toBe(2);
  });

  it("retains mapped survivors from a sliced interval before appending", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
        { id: "d", label: "Delta" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const beta = container.querySelector('[data-key="b"]');
    const gamma = container.querySelector('[data-key="c"]');

    await act(async () => {
      harness.sliceMapThenAppend(1, 3, [{ id: "e", label: "Epsilon" }], "c", "Gamma edited");
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Beta",
      "Gamma edited",
      "Epsilon",
    ]);
    expect(container.querySelector('[data-key="b"]')).toBe(beta);
    expect(container.querySelector('[data-key="c"]')).toBe(gamma);
    expect(harness.counters.executions).toBe(1);
    expect(harness.counters.listRenders).toBe(1);
  });

  it("retains mapped lineage when removal follows the map before appending", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const beta = container.querySelector('[data-key="b"]');
    const gamma = container.querySelector('[data-key="c"]');

    await act(async () => {
      harness.mapFilterThenAppend(
        new Set(["a"]),
        [{ id: "d", label: "Delta" }],
        "c",
        "Gamma edited",
      );
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Beta",
      "Gamma edited",
      "Delta",
    ]);
    expect(container.querySelector('[data-key="b"]')).toBe(beta);
    expect(container.querySelector('[data-key="c"]')).toBe(gamma);
    expect(harness.counters.executions).toBe(1);
    expect(harness.counters.listRenders).toBe(1);
  });

  it("keeps the complete fallback when mapped append authorization is absent", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    harness.counters.keyReads = 0;

    await act(async () => {
      harness.filterMapThenAppendUnlinked(
        new Set(["b"]),
        [{ id: "d", label: "Delta" }],
        "c",
        "Gamma edited",
      );
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha",
      "Gamma edited",
      "Delta",
    ]);
    expect(harness.counters.keyReads).toBe(3);
  });

  it("falls back atomically when a pre-append map changes a surviving key", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const alpha = container.querySelector('[data-key="a"]');

    await act(async () => {
      harness.filterTransformThenAppend(new Set(["c"]), [{ id: "d", label: "Delta" }], (item) =>
        item.id === "b" ? { ...item, id: "renamed-b", label: "Renamed" } : item,
      );
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha",
      "Renamed",
      "Delta",
    ]);
    expect(container.querySelector('[data-key="a"]')).toBe(alpha);
    expect(container.querySelector('[data-key="b"]')).toBeNull();
    expect(container.querySelector('[data-key="renamed-b"]')).not.toBeNull();
  });

  it("creates an appended row from its final mapped value", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));

    await act(async () => {
      harness.sliceAppendThenTransform(0, 2, [{ id: "d", label: "Delta" }], (item) =>
        item.id === "b" || item.id === "d" ? { ...item, label: `${item.label} mapped` } : item,
      );
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-key="a"]')).not.toBeNull();
    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha",
      "Beta mapped",
      "Delta mapped",
    ]);
    expect(harness.counters.executions).toBe(1);
    expect(harness.counters.listRenders).toBe(1);
  });

  it("removes filtered rows, patches mapped survivors, and creates only the suffix", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const alpha = container.querySelector('[data-key="a"]');
    const gamma = container.querySelector('[data-key="c"]');
    const beta = container.querySelector('[data-key="b"]');
    harness.counters.keyReads = 0;
    harness.counters.descriptorReads = 0;
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.filterAppendThenMap(
        new Set(["b"]),
        [{ id: "d", label: "Delta" }],
        "c",
        "Gamma edited",
        "Gamma edited twice",
      );
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha",
      "Gamma edited twice",
      "Delta",
    ]);
    expect(container.querySelector('[data-key="a"]')).toBe(alpha);
    expect(container.querySelector('[data-key="c"]')).toBe(gamma);
    expect(beta?.isConnected).toBe(false);
    expect(harness.counters.executions).toBe(1);
    expect(harness.counters.listRenders).toBe(1);
    expect(harness.counters.keyReads).toBe(2);
    expect(harness.counters.descriptorReads).toBe(1);
    expect(harness.counters.bindingReads).toBe(2);
  });

  it("retains original survivor positions through queued filter and slice chains", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
        { id: "d", label: "Delta" },
        { id: "e", label: "Epsilon" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const gamma = container.querySelector('[data-key="c"]');
    const epsilon = container.querySelector('[data-key="e"]');
    const removed = [
      ...container.querySelectorAll('[data-key="a"], [data-key="b"], [data-key="d"]'),
    ];
    harness.counters.keyReads = 0;
    harness.counters.descriptorReads = 0;
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.filterSliceAppendThenMap(
        new Set(["b", "d"]),
        1,
        3,
        [{ id: "f", label: "Phi" }],
        "e",
        "Epsilon edited",
      );
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Gamma",
      "Epsilon edited",
      "Phi",
    ]);
    expect(container.querySelector('[data-key="c"]')).toBe(gamma);
    expect(container.querySelector('[data-key="e"]')).toBe(epsilon);
    expect(removed.every((row) => !row.isConnected)).toBe(true);
    expect(harness.counters.keyReads).toBe(2);
    expect(harness.counters.descriptorReads).toBe(1);
    expect(harness.counters.bindingReads).toBe(2);
  });

  it("composes multiple queued appends after one structural update", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
        { id: "d", label: "Delta" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const alpha = container.querySelector('[data-key="a"]');
    const delta = container.querySelector('[data-key="d"]');
    harness.counters.descriptorReads = 0;
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.filterThenAppend(new Set(["b", "c"]), [{ id: "e", label: "Epsilon" }]);
      harness.append([{ id: "f", label: "Phi" }]);
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha",
      "Delta",
      "Epsilon",
      "Phi",
    ]);
    expect(container.querySelector('[data-key="a"]')).toBe(alpha);
    expect(container.querySelector('[data-key="d"]')).toBe(delta);
    expect(harness.counters.descriptorReads).toBe(2);
    expect(harness.counters.bindingReads).toBe(2);
  });

  it("retains a sliced interval before appending a fresh suffix", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
        { id: "d", label: "Delta" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const beta = container.querySelector('[data-key="b"]');
    const gamma = container.querySelector('[data-key="c"]');
    harness.counters.keyReads = 0;
    harness.counters.descriptorReads = 0;
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.sliceThenAppend(1, 3, [{ id: "e", label: "Epsilon" }]);
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Beta",
      "Gamma",
      "Epsilon",
    ]);
    expect(container.querySelector('[data-key="b"]')).toBe(beta);
    expect(container.querySelector('[data-key="c"]')).toBe(gamma);
    expect(harness.counters.keyReads).toBe(1);
    expect(harness.counters.descriptorReads).toBe(1);
    expect(harness.counters.bindingReads).toBe(1);
  });

  it("preserves focus and selection on a surviving controlled input", async () => {
    const initialItems: Item[] = [
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
      { id: "c", label: "Gamma" },
    ];
    let replaceFirst: () => void = () => undefined;
    let replaceMappedFirst: () => void = () => undefined;
    const Inventory = createCompiledComponentWithFeatures(
      {
        displayName: "StructuralAppendForm",
        initialize: () => [initialItems],
        render(_props: Record<string, never>, state, blocks) {
          const items = () => state[0].get() as Item[];
          replaceFirst = () => {
            state[0].set((previous) => hintedFilter(previous as Item[], new Set(["a"])));
            state[0].set((previous) =>
              hintedStructuralAppend(previous as Item[], [{ id: "d", label: "Delta" }]),
            );
            state[0].set((previous) =>
              hintedStructuralAppendMap(previous as Item[], (item) =>
                item.id === "b" ? { ...item, label: "Beta edited" } : item,
              ),
            );
          };
          replaceMappedFirst = () => {
            state[0].set((previous) => hintedFilter(previous as Item[], new Set(["c"])));
            state[0].set((previous) =>
              hintedMap(previous as Item[], (item) =>
                item.id === "b" ? { ...item, label: "Beta mapped before append" } : item,
              ),
            );
            state[0].set((previous) =>
              hintedMappedStructuralAppend(previous as Item[], [{ id: "e", label: "Epsilon" }]),
            );
          };
          return (
            <section>
              <blocks.KeyedRows
                collectionDependency={0}
                dependencies={[0]}
                filterIndexIndependent
                id={0}
                items={items}
                structureDependencies={[0]}
                render={() => (
                  <div>
                    {items().map((item) => (
                      <input data-key={item.id} key={item.id} readOnly value={item.label} />
                    ))}
                  </div>
                )}
                rowKey={(item) => (item as Item).id}
                create={(item) => ({
                  kind: "element",
                  tag: "input",
                  attributes: [
                    { name: "data-key", value: (item as Item).id },
                    { name: "readOnly", value: true },
                    { name: "value", value: (item as Item).label },
                  ],
                  styles: [],
                  children: [],
                })}
                bindings={[
                  {
                    kind: "attribute",
                    name: "value",
                    path: [],
                    read: (item) => (item as Item).label,
                  },
                ]}
              />
            </section>
          );
        },
        bindings: [{ kind: "block", id: 0, dependencies: [0] }],
      },
      [keyedRowsStructuralAppendMapHintedRuntimeFeature],
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<Inventory />));
    const beta = container.querySelector('[data-key="b"]') as HTMLInputElement;
    beta.focus();
    beta.setSelectionRange(1, 3);

    await act(async () => {
      replaceFirst();
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-key="b"]')).toBe(beta);
    expect(document.activeElement).toBe(beta);
    expect([beta.selectionStart, beta.selectionEnd]).toEqual([1, 3]);
    expect([...container.querySelectorAll("input")].map((input) => input.value)).toEqual([
      "Beta edited",
      "Gamma",
      "Delta",
    ]);

    await act(async () => {
      replaceMappedFirst();
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-key="b"]')).toBe(beta);
    expect(document.activeElement).toBe(beta);
    expect([beta.selectionStart, beta.selectionEnd]).toEqual([1, 3]);
    expect([...container.querySelectorAll("input")].map((input) => input.value)).toEqual([
      "Beta mapped before append",
      "Delta",
      "Epsilon",
    ]);
  });

  it("unmounts cleanly after a nested structural append", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () =>
      root.render(
        <main>
          <harness.Inventory />
        </main>,
      ),
    );

    await act(async () => {
      harness.filterThenAppend(new Set(["a"]), [{ id: "d", label: "Delta" }]);
      await flushCompilerUpdates();
    });

    roots.pop();
    await expect(
      act(async () => {
        root.unmount();
      }),
    ).resolves.toBeUndefined();
    expect(container.innerHTML).toBe("");
  });

  it("falls back before reusing a key removed earlier in the queued chain", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const beta = container.querySelector('[data-key="b"]');
    harness.counters.bindingReads = 0;

    await act(async () => {
      harness.filterThenAppend(new Set(["b"]), [{ id: "b", label: "Beta moved" }]);
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha",
      "Gamma",
      "Beta moved",
    ]);
    expect(container.querySelector('[data-key="b"]')).toBe(beta);
    expect(harness.counters.bindingReads).toBe(3);
  });

  it("falls back atomically when a following map changes a surviving key", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
      false,
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const alpha = container.querySelector('[data-key="a"]');

    await act(async () => {
      harness.filterAppendThenTransform(new Set(["c"]), [{ id: "d", label: "Delta" }], (item) =>
        item.id === "b" ? { ...item, id: "renamed-b", label: "Renamed" } : item,
      );
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha",
      "Renamed",
      "Delta",
    ]);
    expect(container.querySelector('[data-key="a"]')).toBe(alpha);
    expect(container.querySelector('[data-key="b"]')).toBeNull();
    expect(container.querySelector('[data-key="renamed-b"]')).not.toBeNull();
  });

  it("falls back when the committed array was mutated before the filtered map chain", async () => {
    const initialItems: Item[] = [
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
      { id: "c", label: "Gamma" },
    ];
    const harness = createAppendHarness(initialItems, false, true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const alpha = container.querySelector('[data-key="a"]');
    const beta = container.querySelector('[data-key="b"]');
    initialItems[1] = { id: "b", label: "Beta externally replaced" };
    harness.counters.keyReads = 0;

    await act(async () => {
      harness.filterAppendThenMap(
        new Set(["c"]),
        [{ id: "d", label: "Delta" }],
        "a",
        "Alpha edited",
      );
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha edited",
      "Beta externally replaced",
      "Delta",
    ]);
    expect(container.querySelector('[data-key="a"]')).toBe(alpha);
    expect(container.querySelector('[data-key="b"]')).toBe(beta);
    expect(harness.counters.keyReads).toBe(3);
  });

  it("falls back when committed data changes before a mapped structural append", async () => {
    const initialItems: Item[] = [
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
      { id: "c", label: "Gamma" },
    ];
    const harness = createAppendHarness(initialItems, false, true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    const alpha = container.querySelector('[data-key="a"]');
    const beta = container.querySelector('[data-key="b"]');
    initialItems[1] = { id: "b", label: "Beta externally replaced" };
    harness.counters.keyReads = 0;

    await act(async () => {
      harness.filterMapThenAppend(
        new Set(["c"]),
        [{ id: "d", label: "Delta" }],
        "a",
        "Alpha edited",
      );
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Alpha edited",
      "Beta externally replaced",
      "Delta",
    ]);
    expect(container.querySelector('[data-key="a"]')).toBe(alpha);
    expect(container.querySelector('[data-key="b"]')).toBe(beta);
    expect(harness.counters.keyReads).toBe(3);
  });

  it("rejects a hint chained after an unhinted update in the same flush", async () => {
    const harness = createAppendHarness([
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    harness.counters.keyReads = 0;

    await act(async () => {
      harness.plainThenAppend({ id: "c", label: "Gamma" });
      await flushCompilerUpdates();
    });

    expect(container.querySelectorAll("li")).toHaveLength(3);
    expect(harness.counters.keyReads).toBe(3);
  });

  it.each([keyedRowsStructuralAppendMapHintedRuntimeFeature, keyedRowsAppendOnlyRuntimeFeature])(
    "$name keeps custom iterators and revoked proxies on behavior-preserving fallback",
    async (feature) => {
      const initialItems: Item[] = [{ id: "a", label: "Alpha" }];
      const harness = createAppendHarness(initialItems, false, false, feature);
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      roots.push(root);
      await act(async () => root.render(<harness.Inventory />));
      Object.defineProperty(initialItems, Symbol.iterator, {
        configurable: true,
        value: function* () {
          yield { id: "x", label: "Iterator row" };
        },
      });

      await act(async () => {
        harness.append([{ id: "b", label: "Beta" }]);
        await flushCompilerUpdates();
      });

      expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
        "Iterator row",
        "Beta",
      ]);

      const { proxy, revoke } = Proxy.revocable([], {});
      revoke();
      const next: Item[] = [{ id: "safe", label: "Safe" }];
      expect(() => createCompilerKeyedArrayAppend(proxy, next)).not.toThrow();
      expect(createCompilerKeyedArrayAppend(proxy, next)).toBe(next);
      expect(() => createCompilerKeyedArrayStructuralAppend(proxy, next)).not.toThrow();
      expect(createCompilerKeyedArrayStructuralAppend(proxy, next)).toBe(next);
      expect(() => createCompilerKeyedArrayMappedStructuralAppend(proxy, next)).not.toThrow();
      expect(createCompilerKeyedArrayMappedStructuralAppend(proxy, next)).toBe(next);
      expect(() =>
        createCompilerKeyedArrayStructuralAppendMapPipeline(proxy, () => next),
      ).not.toThrow();
      expect(createCompilerKeyedArrayStructuralAppendMapPipeline(proxy, () => next)).toBe(next);

      const source = [{ id: "source", label: "Source" }];
      const customMap = function (this: Item[], mapper: (item: Item) => Item) {
        return this.map(mapper);
      };
      const customResult = createCompilerKeyedArrayStructuralAppendMapPipeline(
        source,
        (current, applyMap) =>
          applyMap(current, customMap, (item: Item) => ({ ...item, label: "Custom" })),
      );
      expect(customResult).toEqual([{ id: "source", label: "Custom" }]);
    },
  );

  it("keeps complete reconciliation when existing rows read collection state", async () => {
    const harness = createAppendHarness(
      [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
      ],
      true,
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<harness.Inventory />));
    harness.counters.keyReads = 0;

    await act(async () => {
      harness.append([{ id: "c", label: "Gamma" }]);
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "3: Alpha",
      "3: Beta",
      "3: Gamma",
    ]);
    expect(harness.counters.keyReads).toBe(3);

    harness.counters.keyReads = 0;
    await act(async () => {
      harness.filterThenAppend(new Set(["b"]), [{ id: "d", label: "Delta" }]);
      await flushCompilerUpdates();
    });

    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "3: Alpha",
      "3: Gamma",
      "3: Delta",
    ]);
    expect(harness.counters.keyReads).toBe(3);
  });

  it("shares one append hint across multiple keyed boundaries", async () => {
    const initialItems: Item[] = [{ id: "a", label: "Alpha" }];
    let append: () => void = () => undefined;
    let filterMapThenAppend: () => void = () => undefined;
    let keyReads = 0;
    const Inventory = createCompiledComponentWithFeatures(
      {
        displayName: "SharedAppendInventory",
        initialize: () => [initialItems],
        render(_props: Record<string, never>, state, blocks) {
          const items = () => state[0].get() as Item[];
          append = () =>
            state[0].set((previous) =>
              hintedAppend(previous as Item[], [{ id: "b", label: "Beta" }]),
            );
          filterMapThenAppend = () => {
            state[0].set((previous) => hintedFilter(previous as Item[], new Set(["a"])));
            state[0].set((previous) =>
              hintedMap(previous as Item[], (item) =>
                item.id === "b" ? { ...item, label: "Beta edited" } : item,
              ),
            );
            state[0].set((previous) =>
              hintedMappedStructuralAppend(previous as Item[], [{ id: "c", label: "Gamma" }]),
            );
          };
          const list = (id: number, owner: string) => (
            <blocks.KeyedRows
              collectionDependency={0}
              dependencies={[0]}
              filterIndexIndependent
              id={id}
              items={items}
              structureDependencies={[0]}
              render={() => (
                <ul data-owner={owner}>
                  {items().map((item) => (
                    <li data-key={item.id} key={item.id}>
                      {item.label}
                    </li>
                  ))}
                </ul>
              )}
              rowKey={(item) => {
                keyReads += 1;
                return (item as Item).id;
              }}
              create={(item) => rowDescriptor(item as Item)}
              bindings={[{ kind: "text", path: [], read: (item) => [(item as Item).label] }]}
            />
          );
          return (
            <section>
              {list(0, "first")}
              {list(1, "second")}
            </section>
          );
        },
        bindings: [
          { kind: "block", id: 0, dependencies: [0] },
          { kind: "block", id: 1, dependencies: [0] },
        ],
      },
      [keyedRowsStructuralAppendMapHintedRuntimeFeature],
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<Inventory />));
    keyReads = 0;

    await act(async () => {
      append();
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-owner="first"]')?.textContent).toBe("AlphaBeta");
    expect(container.querySelector('[data-owner="second"]')?.textContent).toBe("AlphaBeta");
    expect(keyReads).toBe(2);

    keyReads = 0;
    await act(async () => {
      filterMapThenAppend();
      await flushCompilerUpdates();
    });

    expect(container.querySelector('[data-owner="first"]')?.textContent).toBe("Beta editedGamma");
    expect(container.querySelector('[data-owner="second"]')?.textContent).toBe("Beta editedGamma");
    expect(keyReads).toBe(4);
  });

  it.each([keyedRowsStructuralAppendMapHintedRuntimeFeature, keyedRowsAppendOnlyRuntimeFeature])(
    "$name matches React through 2,000 deterministic appends",
    async (feature) => {
      const initialItems: Item[] = [{ id: "seed", label: "Seed" }];
      const harness = createAppendHarness(initialItems, false, false, feature);
      let appendReact: (item: Item) => void = () => undefined;
      function Normal() {
        const [items, setItems] = useState(initialItems);
        appendReact = (item) => setItems((previous) => [...previous, item]);
        return (
          <ol data-owner="react">
            {items.map((item) => (
              <li data-key={item.id} key={item.id}>
                {item.label}
              </li>
            ))}
          </ol>
        );
      }
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      roots.push(root);
      await act(async () =>
        root.render(
          <>
            <div data-owner="compiled">
              <harness.Inventory />
            </div>
            <Normal />
          </>,
        ),
      );

      let random = 0x12345678;
      for (let batch = 0; batch < 100; batch += 1) {
        await act(async () => {
          for (let update = 0; update < 20; update += 1) {
            random = (Math.imul(random, 1_664_525) + 1_013_904_223) >>> 0;
            const item = { id: `row-${batch}-${update}`, label: `Value ${random % 10_000}` };
            harness.append([item]);
            appendReact(item);
          }
          await flushCompilerUpdates();
        });
        expect(
          [...container.querySelectorAll('[data-owner="compiled"] li')].map((row) => row.outerHTML),
        ).toEqual(
          [...container.querySelectorAll('[data-owner="react"] li')].map((row) => row.outerHTML),
        );
      }
      expect(harness.counters.executions).toBe(1);
    },
    15_000,
  );

  // The stress suite also collects this file. Run the seeded cases there once.
  const test = it.runIf(process.env.FARM_REACT_STRESS === "1");

  test("matches React across 2,000 randomized structural removals, appends, and maps", async () => {
    const initialItems = Array.from(
      { length: 1_001 },
      (_, index): Item => ({ id: `row-${index}`, label: `Row ${index}` }),
    );
    const harness = createAppendHarness(initialItems, false, true);
    let updateReact: (
      kind: "filter" | "slice",
      removed: ReadonlySet<string>,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
    ) => void = () => undefined;
    function Normal() {
      const [items, setItems] = useState(initialItems);
      updateReact = (kind, removed, additions, editedId, nextLabel) => {
        setItems((previous) =>
          kind === "slice"
            ? previous.slice(0, previous.length - removed.size)
            : previous.filter((item) => !removed.has(item.id)),
        );
        setItems((previous) => [...previous, ...additions]);
        setItems((previous) =>
          previous.map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item)),
        );
      };
      return (
        <ol data-owner="react">
          {items.map((item) => (
            <li data-key={item.id} key={item.id}>
              {item.label}
            </li>
          ))}
        </ol>
      );
    }
    const compiledContainer = document.createElement("div");
    const reactContainer = document.createElement("div");
    document.body.append(compiledContainer, reactContainer);
    const compiledRoot = createRoot(compiledContainer);
    const reactRoot = createRoot(reactContainer);
    roots.push(compiledRoot, reactRoot);
    await act(async () => {
      compiledRoot.render(<harness.Inventory />);
      reactRoot.render(<Normal />);
    });
    const stableRow = compiledContainer.querySelector('[data-key="row-0"]');
    let active = initialItems.map((item) => item.id);
    let seed = 0x9e3779b9;
    let nextId = initialItems.length;

    for (let batch = 0; batch < 200; batch += 1) {
      const kind = batch % 2 === 0 ? "filter" : "slice";
      const removed = new Set<string>();
      if (kind === "slice") {
        for (const id of active.slice(-5)) removed.add(id);
      } else {
        const removable = active.slice(1);
        while (removed.size < 5) {
          seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
          removed.add(removable[seed % removable.length]);
        }
      }
      const additions = Array.from({ length: 5 }, () => {
        const id = `row-${nextId++}`;
        return { id, label: `Queued ${id}` };
      });
      const survivors =
        kind === "slice"
          ? active.slice(0, active.length - removed.size)
          : active.filter((id) => !removed.has(id));
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      const editedId = survivors[seed % survivors.length];
      const nextLabel = `Edited ${batch}-${seed % 10_000}`;
      await act(async () => {
        if (kind === "slice") {
          harness.sliceAppendThenMap(
            0,
            active.length - removed.size,
            additions,
            editedId,
            nextLabel,
          );
        } else {
          harness.filterAppendThenMap(removed, additions, editedId, nextLabel);
        }
        updateReact(kind, removed, additions, editedId, nextLabel);
        await flushCompilerUpdates();
      });
      expect([...compiledContainer.querySelectorAll("li")].map((row) => row.outerHTML)).toEqual(
        [...reactContainer.querySelectorAll("li")].map((row) => row.outerHTML),
      );
      active = kind === "slice" ? active.slice(0, active.length - removed.size) : survivors;
      active.push(...additions.map((item) => item.id));
    }

    expect(compiledContainer.querySelector('[data-key="row-0"]')).toBe(stableRow);
    expect(harness.counters.executions).toBe(1);
  }, 20_000);

  test("matches React across 2,000 randomized removals, maps, and later appends", async () => {
    const initialItems = Array.from(
      { length: 1_001 },
      (_, index): Item => ({ id: `row-${index}`, label: `Row ${index}` }),
    );
    const harness = createAppendHarness(initialItems, false, true);
    let updateReact: (
      kind: "filter" | "slice",
      removed: ReadonlySet<string>,
      additions: readonly Item[],
      editedId: string,
      nextLabel: string,
    ) => void = () => undefined;
    function Normal() {
      const [items, setItems] = useState(initialItems);
      updateReact = (kind, removed, additions, editedId, nextLabel) => {
        setItems((previous) =>
          kind === "slice"
            ? previous.slice(0, previous.length - removed.size)
            : previous.filter((item) => !removed.has(item.id)),
        );
        setItems((previous) =>
          previous.map((item) => (item.id === editedId ? { ...item, label: nextLabel } : item)),
        );
        setItems((previous) => [...previous, ...additions]);
      };
      return (
        <ol>
          {items.map((item) => (
            <li data-key={item.id} key={item.id}>
              {item.label}
            </li>
          ))}
        </ol>
      );
    }
    const compiledContainer = document.createElement("div");
    const reactContainer = document.createElement("div");
    document.body.append(compiledContainer, reactContainer);
    const compiledRoot = createRoot(compiledContainer);
    const reactRoot = createRoot(reactContainer);
    roots.push(compiledRoot, reactRoot);
    await act(async () => {
      compiledRoot.render(<harness.Inventory />);
      reactRoot.render(<Normal />);
    });
    const stableRow = compiledContainer.querySelector('[data-key="row-0"]');
    let active = initialItems.map((item) => item.id);
    let seed = 0x243f6a88;
    let nextId = initialItems.length;

    for (let batch = 0; batch < 200; batch += 1) {
      const kind = batch % 2 === 0 ? "filter" : "slice";
      const removed = new Set<string>();
      if (kind === "slice") {
        for (const id of active.slice(-5)) removed.add(id);
      } else {
        const removable = active.slice(1);
        while (removed.size < 5) {
          seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
          removed.add(removable[seed % removable.length]);
        }
      }
      const additions = Array.from({ length: 5 }, () => {
        const id = `row-${nextId++}`;
        return { id, label: `Mapped append ${id}` };
      });
      const survivors =
        kind === "slice"
          ? active.slice(0, active.length - removed.size)
          : active.filter((id) => !removed.has(id));
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      const editedId = survivors[seed % survivors.length];
      const nextLabel = `Mapped ${batch}-${seed % 10_000}`;
      await act(async () => {
        if (kind === "slice") {
          harness.sliceMapThenAppend(
            0,
            active.length - removed.size,
            additions,
            editedId,
            nextLabel,
          );
        } else {
          harness.filterMapThenAppend(removed, additions, editedId, nextLabel);
        }
        updateReact(kind, removed, additions, editedId, nextLabel);
        await flushCompilerUpdates();
      });
      expect([...compiledContainer.querySelectorAll("li")].map((row) => row.outerHTML)).toEqual(
        [...reactContainer.querySelectorAll("li")].map((row) => row.outerHTML),
      );
      active = survivors;
      active.push(...additions.map((item) => item.id));
    }

    expect(compiledContainer.querySelector('[data-key="row-0"]')).toBe(stableRow);
    expect(harness.counters.executions).toBe(1);
  }, 20_000);

  it("hydrates in StrictMode and drops a queued append after unmount", async () => {
    const harness = createAppendHarness([{ id: "a", label: "Alpha" }], false, true);
    const container = document.createElement("div");
    container.innerHTML = renderToString(
      <StrictMode>
        <harness.Inventory />
      </StrictMode>,
    );
    document.body.append(container);
    const recoverable: unknown[] = [];
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(
        container,
        <StrictMode>
          <harness.Inventory />
        </StrictMode>,
        { onRecoverableError: (error) => recoverable.push(error) },
      );
    });
    roots.push(root);

    await act(async () => {
      harness.append([{ id: "b", label: "Beta" }]);
      await flushCompilerUpdates();
    });
    expect(container.textContent).toBe("AlphaBeta");
    expect(recoverable).toEqual([]);

    await act(async () => {
      harness.filterMapThenAppend(
        new Set(["a"]),
        [{ id: "c", label: "Gamma" }],
        "b",
        "Beta edited",
      );
      await flushCompilerUpdates();
    });
    expect(container.textContent).toBe("Beta editedGamma");

    roots.pop();
    act(() => {
      harness.filterMapThenAppend(
        new Set(["b"]),
        [{ id: "d", label: "Delta" }],
        "c",
        "Gamma edited",
      );
      root.unmount();
    });
    await flushCompilerUpdates();
    expect(container.innerHTML).toBe("");
  });
});
