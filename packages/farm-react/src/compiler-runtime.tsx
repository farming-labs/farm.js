import React from "react";
import { flushSync } from "react-dom";
import { materializeIterable } from "./iterable";

export type CompilerStateUpdater = unknown | ((previous: unknown) => unknown);
export type CompilerRuntimeReactivity = "static" | "hybrid";

interface CompilerKeyedMapUpdateHint {
  readonly sourceToken: object;
  readonly changedIndices: readonly number[];
  readonly previous?: CompilerKeyedMapUpdateHint;
}

interface CompilerKeyedArrayAppendHint {
  readonly sourceToken: object;
  readonly startIndex: number;
  readonly resultLength: number;
  readonly mappedItemSources?: ReadonlyMap<number, unknown> | CompilerMappedItemSources;
  readonly mappedItemValues?: ReadonlyMap<number, unknown>;
  readonly mappedSurvivorsValidated?: boolean;
  readonly structuralUpdate?: CompilerKeyedArrayFilterHint;
  readonly previous?: CompilerKeyedArrayAppendHint;
}

interface CompilerKeyedArrayFilterHint {
  readonly kind: "filter" | "slice";
  readonly sourceToken: object;
  readonly sourceLength: number;
  readonly resultLength: number;
  readonly removedIndices?: readonly number[];
  readonly retainedEnd?: number;
  readonly retainedStart?: number;
  readonly mappedItemSources?: CompilerMappedItemSources;
  readonly previous?: CompilerKeyedArrayFilterHint;
}

interface CompilerKeyedArrayPrependHint {
  readonly sourceToken: object;
  readonly sourceLength: number;
  readonly resultLength: number;
  readonly prefixLength: number;
  readonly mappedItemSources?: ReadonlyMap<number, unknown> | CompilerMappedItemSources;
  readonly mappedItemValues?: ReadonlyMap<number, unknown>;
  readonly mappedSurvivorsValidated?: boolean;
  readonly structuralUpdate?: CompilerKeyedArrayFilterHint;
  readonly previous?: CompilerKeyedArrayPrependHint;
}

interface CompilerKeyedArrayRollingWindowHint {
  readonly sourceToken: object;
  readonly sourceLength: number;
  readonly resultLength: number;
  readonly retainedEnd: number;
  readonly retainedStart: number;
  readonly mapped?: true;
  readonly previous?: CompilerKeyedArrayRollingWindowHint;
}

interface CompilerKeyedArrayPositionHint {
  readonly kind: "insert" | "remove" | "replace";
  readonly sourceToken: object;
  readonly sourceLength: number;
  readonly resultLength: number;
  readonly position: number;
}

interface CompilerKeyedArrayBatchInsertHint {
  readonly sourceToken: object;
  readonly sourceLength: number;
  readonly resultLength: number;
  readonly position: number;
}

interface CompilerKeyedArrayWindowReplaceHint {
  readonly sourceToken: object;
  readonly sourceLength: number;
  readonly resultLength: number;
  readonly position: number;
  readonly removedCount: number;
  readonly insertedCount: number;
  readonly previous?: CompilerKeyedArrayWindowReplaceHint;
}

const enum CompilerKeyedArrayReorderKind {
  Reverse,
  Permutation,
}

interface CompilerKeyedArrayReorderHint {
  /** An omitted kind is an exact identity order. */
  readonly kind?: CompilerKeyedArrayReorderKind;
  readonly sourceToken: object;
  readonly sourceLength: number;
  readonly resultLength: number;
  readonly mapped?: boolean;
  readonly mappedItemSources?: CompilerMappedItemSources;
  readonly rollingWindowMapUpdate?: true;
  readonly rollingWindowUpdate?: CompilerKeyedArrayRollingWindowHint;
  readonly structuralUpdate?: CompilerKeyedArrayFilterHint;
}

interface CompilerMappedItemSources {
  readonly queuedSourceItems?: readonly unknown[];
  get(item: unknown): unknown;
  has(item: unknown): boolean;
}

function reversedCompilerKeyedArrayOrder(
  order: CompilerKeyedArrayReorderKind | undefined,
): CompilerKeyedArrayReorderKind | undefined {
  return order === CompilerKeyedArrayReorderKind.Reverse
    ? undefined
    : (order ?? CompilerKeyedArrayReorderKind.Reverse);
}

type CompilerKeyedCollectionKind = "set" | "map";
type CompilerKeyedCollectionMutation = "set-add" | "set-delete" | "map-set" | "map-delete";

interface CompilerKeyedCollectionDraft {
  readonly kind: CompilerKeyedCollectionKind;
  readonly changedKeys: unknown[];
}

interface CompilerKeyedCollectionUpdateHint {
  readonly kind: CompilerKeyedCollectionKind;
  readonly sourceToken: object;
  readonly changedKeys: readonly unknown[];
  readonly previous?: CompilerKeyedCollectionUpdateHint;
}

const COMPILER_KEYED_COLLECTION_TOKENS = /* @__PURE__ */ new WeakMap<object, object>();
const COMPILER_KEYED_MAP_UPDATES = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedMapUpdateHint
>();
const COMPILER_KEYED_ARRAY_APPENDS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedArrayAppendHint
>();
const COMPILER_KEYED_ARRAY_FILTERS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedArrayFilterHint
>();
const COMPILER_KEYED_ARRAY_PREPENDS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedArrayPrependHint
>();
const COMPILER_KEYED_ARRAY_ROLLING_WINDOWS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedArrayRollingWindowHint
>();
const COMPILER_KEYED_ARRAY_POSITIONS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedArrayPositionHint
>();
const COMPILER_KEYED_ARRAY_BATCH_INSERTS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedArrayBatchInsertHint
>();
const COMPILER_KEYED_ARRAY_WINDOW_REPLACEMENTS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedArrayWindowReplaceHint
>();
const COMPILER_KEYED_ARRAY_REORDERS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedArrayReorderHint
>();
const COMPILER_KEYED_COLLECTION_DRAFTS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedCollectionDraft
>();
const COMPILER_KEYED_COLLECTION_UPDATES = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedCollectionUpdateHint
>();
const COMPILER_KEYED_COMMITTED_COLLECTIONS = /* @__PURE__ */ new WeakSet<object>();
const COMPILER_KEYED_COMMITTED_ITEM_SNAPSHOTS = /* @__PURE__ */ new WeakMap<
  object,
  readonly unknown[]
>();
const NATIVE_ARRAY_PROTOTYPE = /* @__PURE__ */ (() => Array.prototype)();
const NATIVE_ARRAY_ITERATOR = /* @__PURE__ */ (() => Array.prototype[Symbol.iterator])();
const NATIVE_ARRAY_FILTER = /* @__PURE__ */ (() => Array.prototype.filter)();
const NATIVE_ARRAY_MAP = /* @__PURE__ */ (() => Array.prototype.map)();
const NATIVE_ARRAY_SLICE = /* @__PURE__ */ (() => Array.prototype.slice)();
const NATIVE_ARRAY_TO_SPLICED = /* @__PURE__ */ (() =>
  (Array.prototype as unknown as { toSpliced?: (...args: readonly unknown[]) => unknown })
    .toSpliced)();
const NATIVE_ARRAY_WITH = /* @__PURE__ */ (() =>
  (Array.prototype as unknown as { with?: (...args: readonly unknown[]) => unknown }).with)();
const NATIVE_ARRAY_TO_REVERSED = /* @__PURE__ */ (() =>
  (Array.prototype as unknown as { toReversed?: (...args: readonly unknown[]) => unknown })
    .toReversed)();
const NATIVE_ARRAY_TO_SORTED = /* @__PURE__ */ (() =>
  (Array.prototype as unknown as { toSorted?: (...args: readonly unknown[]) => unknown })
    .toSorted)();
const NATIVE_REFLECT_APPLY = /* @__PURE__ */ (() => Reflect.apply)();

function compilerObject(value: unknown): object | undefined {
  return (typeof value === "object" && value !== null) || typeof value === "function"
    ? (value as object)
    : undefined;
}

function compilerKeyedCollectionToken(value: unknown): object | undefined {
  const target = compilerObject(value);
  if (!target) return undefined;
  let token = COMPILER_KEYED_COLLECTION_TOKENS.get(target);
  if (!token) {
    token = {};
    COMPILER_KEYED_COLLECTION_TOKENS.set(target, token);
  }
  return token;
}

function commitCompilerKeyedCollection(value: unknown): object | undefined {
  const target = compilerObject(value);
  if (!target) return undefined;
  COMPILER_KEYED_COMMITTED_COLLECTIONS.add(target);
  return compilerKeyedCollectionToken(target);
}

function commitCompilerKeyedCollectionWithItemSnapshot(
  value: unknown,
  instances?: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
): object | undefined {
  const token = commitCompilerKeyedCollection(value);
  if (!token) return undefined;
  if (!instances) {
    COMPILER_KEYED_COMMITTED_ITEM_SNAPSHOTS.delete(token);
    return token;
  }
  const items: unknown[] = [];
  let index = 0;
  for (const instance of instances.values()) {
    if (instance.index !== index) {
      COMPILER_KEYED_COMMITTED_ITEM_SNAPSHOTS.delete(token);
      return token;
    }
    items.push(instance.item);
    index += 1;
  }
  COMPILER_KEYED_COMMITTED_ITEM_SNAPSHOTS.set(token, items);
  return token;
}

function compilerKeyedMapChangedIndices(
  value: unknown,
  sourceToken: object | undefined,
): readonly number[] | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken) return undefined;
  const update = COMPILER_KEYED_MAP_UPDATES.get(target);
  if (!update || update.sourceToken !== sourceToken) return undefined;
  const changedIndices: number[] = [];
  for (
    let current: CompilerKeyedMapUpdateHint | undefined = update;
    current;
    current = current.previous
  ) {
    changedIndices.push(...current.changedIndices);
  }
  return changedIndices;
}

function compilerKeyedArrayAppendStart(
  value: unknown,
  sourceToken: object | undefined,
  expectedStart: number,
): number | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_APPENDS.get(target);
  if (!update || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayAppendHint[] = [];
  for (
    let current: CompilerKeyedArrayAppendHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }
  let length = expectedStart;
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const current = updates[index];
    if (current.startIndex !== length || current.resultLength < length) return undefined;
    length = current.resultLength;
  }
  return length === value.length ? expectedStart : undefined;
}

function compilerKeyedArrayStructuralAppendUpdate(
  value: unknown,
  sourceToken: object | undefined,
  expectedStart: number,
):
  | {
      readonly startIndex: number;
      readonly structuralUpdate?: CompilerKeyedArrayFilterHint;
      readonly structuralSurvivors?: {
        readonly indices: readonly number[];
        readonly keysStable: boolean;
      };
    }
  | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_APPENDS.get(target);
  if (!update || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayAppendHint[] = [];
  for (
    let current: CompilerKeyedArrayAppendHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }
  updates.reverse();
  const structuralUpdate = update.structuralUpdate;
  const first = updates[0];
  const survivorResult = structuralUpdate
    ? compilerKeyedArrayFilterSurvivorsFromUpdate(
        structuralUpdate,
        sourceToken,
        expectedStart,
        first.startIndex,
      )
    : undefined;
  if (structuralUpdate && !survivorResult) return undefined;
  let length = structuralUpdate ? first.startIndex : expectedStart;
  const startIndex = length;
  for (const current of updates) {
    if (current.startIndex !== length || current.resultLength < length) return undefined;
    length = current.resultLength;
  }
  return length === value.length
    ? {
        startIndex,
        structuralUpdate,
        ...(survivorResult ? { structuralSurvivors: survivorResult } : {}),
      }
    : undefined;
}

function compilerKeyedArrayFilterSurvivors(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
): { readonly indices: readonly number[]; readonly keysStable: boolean } | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_FILTERS.get(target);
  if (!update || update.sourceToken !== sourceToken) return undefined;
  return compilerKeyedArrayFilterSurvivorsFromUpdate(
    update,
    sourceToken,
    expectedLength,
    value.length,
  );
}

function compilerKeyedArrayFilterSurvivorsFromUpdate(
  update: CompilerKeyedArrayFilterHint,
  sourceToken: object | undefined,
  expectedLength: number,
  resultLength: number,
): { readonly indices: readonly number[]; readonly keysStable: boolean } | undefined {
  if (!sourceToken || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayFilterHint[] = [];
  for (
    let current: CompilerKeyedArrayFilterHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }

  // oxlint-disable-next-line unicorn/no-new-array -- Known row count; avoid Array.from mapping callbacks.
  let survivors = new Array<number>(expectedLength);
  for (let index = 0; index < expectedLength; index += 1) survivors[index] = index;
  let keysStable = true;
  for (let updateIndex = updates.length - 1; updateIndex >= 0; updateIndex -= 1) {
    const current = updates[updateIndex];
    if (current.sourceLength !== survivors.length) return undefined;
    if (current.kind === "slice") {
      const start = current.retainedStart;
      const end = current.retainedEnd;
      if (
        start === undefined ||
        end === undefined ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        end > current.sourceLength ||
        current.resultLength !== end - start
      ) {
        return undefined;
      }
      survivors = survivors.slice(start, end);
      continue;
    }
    keysStable = false;
    const removed = new Set<number>();
    for (const index of current.removedIndices || []) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= current.sourceLength)
        return undefined;
      removed.add(index);
    }
    if (current.resultLength !== current.sourceLength - removed.size) return undefined;
    survivors = survivors.filter((_sourceIndex, index) => !removed.has(index));
  }
  return survivors.length === resultLength ? { indices: survivors, keysStable } : undefined;
}

function compilerKeyedArraySliceSurvivorRangeFromUpdate(
  update: CompilerKeyedArrayFilterHint,
  sourceToken: object | undefined,
  expectedLength: number,
  resultLength: number,
): { readonly end: number; readonly start: number } | undefined {
  if (!sourceToken || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayFilterHint[] = [];
  for (
    let current: CompilerKeyedArrayFilterHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken || current.kind !== "slice") return undefined;
    updates.push(current);
  }

  let length = expectedLength;
  let start = 0;
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const current = updates[index];
    const retainedStart = current.retainedStart;
    const retainedEnd = current.retainedEnd;
    if (
      current.sourceLength !== length ||
      retainedStart === undefined ||
      retainedEnd === undefined ||
      !Number.isSafeInteger(retainedStart) ||
      !Number.isSafeInteger(retainedEnd) ||
      retainedStart < 0 ||
      retainedEnd < retainedStart ||
      retainedEnd > current.sourceLength ||
      current.resultLength !== retainedEnd - retainedStart
    ) {
      return undefined;
    }
    start += retainedStart;
    length = current.resultLength;
  }
  return length === resultLength ? { end: start + length, start } : undefined;
}

function compilerKeyedArrayStructuralAppendMapUpdate(
  value: unknown,
  sourceToken: object | undefined,
  expectedStart: number,
  requireMappedUpdate = false,
):
  | {
      readonly startIndex: number;
      readonly mappedItemSources?: ReadonlyMap<number, unknown> | CompilerMappedItemSources;
      readonly mappedSurvivorsValidated?: true;
      readonly structuralSurvivorRange?: {
        readonly end: number;
        readonly start: number;
      };
      readonly structuralSurvivors?: readonly number[];
    }
  | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_APPENDS.get(target);
  if (
    !update ||
    update.sourceToken !== sourceToken ||
    !update.structuralUpdate ||
    (requireMappedUpdate && !update.mappedItemSources)
  ) {
    return undefined;
  }
  const updates: CompilerKeyedArrayAppendHint[] = [];
  for (
    let current: CompilerKeyedArrayAppendHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }
  updates.reverse();
  const first = updates[0];
  const structuralSurvivorRange = compilerKeyedArraySliceSurvivorRangeFromUpdate(
    update.structuralUpdate,
    sourceToken,
    expectedStart,
    first.startIndex,
  );
  const structuralSurvivors = structuralSurvivorRange
    ? undefined
    : compilerKeyedArrayFilterSurvivorsFromUpdate(
        update.structuralUpdate,
        sourceToken,
        expectedStart,
        first.startIndex,
      )?.indices;
  if (!structuralSurvivorRange && !structuralSurvivors) return undefined;
  let length = first.startIndex;
  const startIndex = length;
  for (const current of updates) {
    if (current.startIndex !== length || current.resultLength < length) return undefined;
    length = current.resultLength;
  }
  return length === value.length
    ? {
        startIndex,
        ...(structuralSurvivorRange ? { structuralSurvivorRange } : {}),
        ...(structuralSurvivors ? { structuralSurvivors } : {}),
        ...(update.mappedItemSources ? { mappedItemSources: update.mappedItemSources } : {}),
        ...(update.mappedSurvivorsValidated ? { mappedSurvivorsValidated: true as const } : {}),
      }
    : undefined;
}

function compilerKeyedArrayFilterSource(
  update: CompilerKeyedArrayFilterHint,
  resultLength: number,
): { readonly sourceLength: number; readonly sourceToken: object } | undefined {
  if (update.resultLength !== resultLength) return undefined;
  let current = update;
  while (current.previous) {
    if (
      current.sourceToken !== current.previous.sourceToken ||
      current.sourceLength !== current.previous.resultLength
    ) {
      return undefined;
    }
    current = current.previous;
  }
  return { sourceLength: current.sourceLength, sourceToken: current.sourceToken };
}

function compilerKeyedArrayPrependLength(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
): number | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_PREPENDS.get(target);
  if (!update || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayPrependHint[] = [];
  for (
    let current: CompilerKeyedArrayPrependHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }

  let length = expectedLength;
  let prefixLength = 0;
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const current = updates[index];
    if (
      current.sourceLength !== length ||
      current.prefixLength < 1 ||
      current.resultLength !== current.sourceLength + current.prefixLength
    ) {
      return undefined;
    }
    length = current.resultLength;
    prefixLength += current.prefixLength;
  }
  return length === value.length ? prefixLength : undefined;
}

function compilerKeyedArrayStructuralPrependUpdate(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
):
  | {
      readonly prefixLength: number;
      readonly structuralUpdate?: CompilerKeyedArrayFilterHint;
      readonly structuralSurvivors?: {
        readonly indices: readonly number[];
        readonly keysStable: boolean;
      };
    }
  | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_PREPENDS.get(target);
  if (!update || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayPrependHint[] = [];
  for (
    let current: CompilerKeyedArrayPrependHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }
  updates.reverse();
  const structuralUpdate = update.structuralUpdate;
  const first = updates[0];
  const survivorResult = structuralUpdate
    ? compilerKeyedArrayFilterSurvivorsFromUpdate(
        structuralUpdate,
        sourceToken,
        expectedLength,
        first.sourceLength,
      )
    : undefined;
  if (structuralUpdate && !survivorResult) return undefined;
  let length = structuralUpdate ? first.sourceLength : expectedLength;
  let prefixLength = 0;
  for (const current of updates) {
    if (
      current.sourceLength !== length ||
      current.prefixLength < 1 ||
      current.resultLength !== current.sourceLength + current.prefixLength
    ) {
      return undefined;
    }
    length = current.resultLength;
    prefixLength += current.prefixLength;
  }
  return length === value.length
    ? {
        prefixLength,
        structuralUpdate,
        ...(survivorResult ? { structuralSurvivors: survivorResult } : {}),
      }
    : undefined;
}

function compilerKeyedArrayStructuralPrependMapUpdate(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
  requireMappedUpdate = false,
):
  | {
      readonly prefixLength: number;
      readonly mappedItemSources?: ReadonlyMap<number, unknown> | CompilerMappedItemSources;
      readonly mappedSurvivorsValidated?: true;
      readonly structuralSurvivorRange?: {
        readonly end: number;
        readonly start: number;
      };
      readonly structuralSurvivors?: readonly number[];
    }
  | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_PREPENDS.get(target);
  if (
    !update ||
    update.sourceToken !== sourceToken ||
    !update.structuralUpdate ||
    (requireMappedUpdate && !update.mappedItemSources)
  ) {
    return undefined;
  }
  const updates: CompilerKeyedArrayPrependHint[] = [];
  for (
    let current: CompilerKeyedArrayPrependHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }
  updates.reverse();
  const first = updates[0];
  const structuralSurvivorRange = compilerKeyedArraySliceSurvivorRangeFromUpdate(
    update.structuralUpdate,
    sourceToken,
    expectedLength,
    first.sourceLength,
  );
  const structuralSurvivors = structuralSurvivorRange
    ? undefined
    : compilerKeyedArrayFilterSurvivorsFromUpdate(
        update.structuralUpdate,
        sourceToken,
        expectedLength,
        first.sourceLength,
      )?.indices;
  if (!structuralSurvivorRange && !structuralSurvivors) return undefined;
  let length = first.sourceLength;
  let prefixLength = 0;
  for (const current of updates) {
    if (
      current.sourceLength !== length ||
      current.prefixLength < 1 ||
      current.resultLength !== current.sourceLength + current.prefixLength
    ) {
      return undefined;
    }
    length = current.resultLength;
    prefixLength += current.prefixLength;
  }
  return length === value.length
    ? {
        prefixLength,
        ...(structuralSurvivorRange ? { structuralSurvivorRange } : {}),
        ...(structuralSurvivors ? { structuralSurvivors } : {}),
        ...(update.mappedItemSources ? { mappedItemSources: update.mappedItemSources } : {}),
        ...(update.mappedSurvivorsValidated ? { mappedSurvivorsValidated: true as const } : {}),
      }
    : undefined;
}

function compilerKeyedArrayRollingWindows(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
): readonly CompilerKeyedArrayRollingWindowHint[] | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_ROLLING_WINDOWS.get(target);
  if (!update || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayRollingWindowHint[] = [];
  for (
    let current: CompilerKeyedArrayRollingWindowHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }
  updates.reverse();

  let length = expectedLength;
  for (const current of updates) {
    if (
      current.sourceLength !== length ||
      current.retainedStart < 1 ||
      current.retainedStart > current.sourceLength ||
      current.retainedEnd !== current.sourceLength ||
      current.resultLength <= current.retainedEnd - current.retainedStart
    ) {
      return undefined;
    }
    length = current.resultLength;
  }
  return length === value.length ? updates : undefined;
}

function compilerKeyedArrayMappedRollingWindows(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
):
  | {
      readonly mapped?: true;
      readonly updates: readonly CompilerKeyedArrayRollingWindowHint[];
    }
  | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const directUpdate = COMPILER_KEYED_ARRAY_ROLLING_WINDOWS.get(target);
  const mappedUpdate = directUpdate ? undefined : COMPILER_KEYED_ARRAY_REORDERS.get(target);
  const mappedRollingUpdate =
    mappedUpdate?.mapped &&
    mappedUpdate.rollingWindowMapUpdate &&
    mappedUpdate.kind === undefined &&
    !mappedUpdate.structuralUpdate &&
    mappedUpdate.rollingWindowUpdate &&
    mappedUpdate.resultLength === value.length
      ? mappedUpdate
      : undefined;
  const update = directUpdate || mappedRollingUpdate?.rollingWindowUpdate;
  if (!update || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayRollingWindowHint[] = [];
  for (
    let current: CompilerKeyedArrayRollingWindowHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }
  updates.reverse();

  let length = expectedLength;
  for (const current of updates) {
    if (
      current.sourceLength !== length ||
      current.retainedStart < 1 ||
      current.retainedStart > current.sourceLength ||
      current.retainedEnd !== current.sourceLength ||
      current.resultLength <= current.retainedEnd - current.retainedStart
    ) {
      return undefined;
    }
    length = current.resultLength;
  }
  return length === value.length
    ? {
        updates,
        ...(mappedRollingUpdate || update.mapped ? { mapped: true } : {}),
      }
    : undefined;
}

function compilerKeyedArrayPosition(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
): CompilerKeyedArrayPositionHint | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_POSITIONS.get(target);
  if (
    !update ||
    update.sourceToken !== sourceToken ||
    update.sourceLength !== expectedLength ||
    update.resultLength !== value.length ||
    update.position < 0 ||
    update.position > expectedLength ||
    (update.kind === "insert" && update.resultLength !== expectedLength + 1) ||
    (update.kind === "remove" &&
      (update.resultLength >= expectedLength || update.position > update.resultLength)) ||
    (update.kind === "replace" &&
      (update.position >= expectedLength || update.resultLength !== expectedLength))
  ) {
    return undefined;
  }
  return update;
}

function compilerKeyedArrayBatchInsert(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
): CompilerKeyedArrayBatchInsertHint | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_BATCH_INSERTS.get(target);
  if (
    !update ||
    update.sourceToken !== sourceToken ||
    update.sourceLength !== expectedLength ||
    update.resultLength !== value.length ||
    update.resultLength < expectedLength + 2 ||
    update.position < 0 ||
    update.position > expectedLength
  ) {
    return undefined;
  }
  return update;
}

function compilerKeyedArrayWindowReplacements(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
): CompilerKeyedArrayWindowReplaceHint[] | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_WINDOW_REPLACEMENTS.get(target);
  if (!update || update.sourceToken !== sourceToken) return undefined;
  const updates: CompilerKeyedArrayWindowReplaceHint[] = [];
  for (
    let current: CompilerKeyedArrayWindowReplaceHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.sourceToken !== sourceToken) return undefined;
    updates.push(current);
  }
  updates.reverse();

  let length = expectedLength;
  for (const current of updates) {
    if (
      current.sourceLength !== length ||
      current.position < 0 ||
      current.position >= current.sourceLength ||
      current.removedCount < 1 ||
      current.position + current.removedCount > current.sourceLength ||
      current.insertedCount < 0 ||
      current.resultLength !== current.sourceLength - current.removedCount + current.insertedCount
    ) {
      return undefined;
    }
    length = current.resultLength;
  }
  return length === value.length ? updates : undefined;
}

function compilerKeyedArrayReorder(
  value: unknown,
  sourceToken: object | undefined,
  expectedLength: number,
): CompilerKeyedArrayReorderHint | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken || !Array.isArray(value)) return undefined;
  const update = COMPILER_KEYED_ARRAY_REORDERS.get(target);
  if (
    !update ||
    update.sourceToken !== sourceToken ||
    update.sourceLength !== expectedLength ||
    (!update.structuralUpdate && update.resultLength !== expectedLength) ||
    update.resultLength !== value.length
  ) {
    return undefined;
  }
  return update;
}

function compilerKeyedCollectionChangedKeys(
  value: unknown,
  sourceToken: object | undefined,
  kind: CompilerKeyedCollectionKind,
): readonly unknown[] | undefined {
  const target = compilerObject(value);
  if (!target || !sourceToken) return undefined;
  const update = COMPILER_KEYED_COLLECTION_UPDATES.get(target);
  if (!update || update.kind !== kind || update.sourceToken !== sourceToken) return undefined;
  const changedKeys: unknown[] = [];
  for (
    let current: CompilerKeyedCollectionUpdateHint | undefined = update;
    current;
    current = current.previous
  ) {
    if (current.kind !== kind || current.sourceToken !== sourceToken) return undefined;
    changedKeys.push(...current.changedKeys);
  }
  return changedKeys;
}

function recordCompilerKeyedMapUpdate(
  previous: unknown,
  value: unknown,
  changedIndices: readonly number[],
): unknown {
  const previousTarget = compilerObject(previous);
  const valueTarget = compilerObject(value);
  const sourceToken = compilerKeyedCollectionToken(previousTarget);
  if (valueTarget && sourceToken) {
    const previousUpdate =
      previousTarget && !COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget)
        ? COMPILER_KEYED_MAP_UPDATES.get(previousTarget)
        : undefined;
    COMPILER_KEYED_MAP_UPDATES.set(valueTarget, {
      sourceToken: previousUpdate?.sourceToken || sourceToken,
      changedIndices,
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
  }
  return value;
}

function executeCompilerKeyedMapPipeline(
  previous: unknown,
  pipeline: (...values: readonly unknown[]) => unknown,
  record: (previous: unknown, value: unknown) => unknown,
): unknown {
  let eligible = true;
  const applyMap = (collection: unknown, method: unknown, callback: unknown): unknown => {
    const value = NATIVE_REFLECT_APPLY(
      method as (...values: readonly unknown[]) => unknown,
      collection,
      [callback],
    );
    if (method !== NATIVE_ARRAY_MAP) {
      eligible = false;
      return value;
    }
    try {
      if (!Array.isArray(value) || Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE) {
        eligible = false;
      }
    } catch {
      eligible = false;
    }
    return value;
  };
  const value = NATIVE_REFLECT_APPLY(pipeline, undefined, [previous, applyMap]);
  return eligible ? record(previous, value) : value;
}

function recordCompilerKeyedMapPipelineUpdate(previous: unknown, value: unknown): unknown {
  try {
    if (
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      value.length !== previous.length
    ) {
      return value;
    }
    const finalChangedIndices: number[] = [];
    for (let index = 0; index < previous.length; index += 1) {
      const previousDescriptor = Object.getOwnPropertyDescriptor(previous, index);
      const mappedDescriptor = Object.getOwnPropertyDescriptor(value, index);
      if (
        !previousDescriptor ||
        !("value" in previousDescriptor) ||
        !mappedDescriptor ||
        !("value" in mappedDescriptor)
      ) {
        return value;
      }
      if (mappedDescriptor.value !== previousDescriptor.value) finalChangedIndices.push(index);
    }
    return recordCompilerKeyedMapUpdate(previous, value, finalChangedIndices);
  } catch {
    // Metadata must never change the result of a successful native update.
    return value;
  }
}

/**
 * @internal Executes a compiler-proven Array.map pipeline and records its final same-order delta.
 * The three-argument value/index form remains accepted for older generated output.
 */
export function createCompilerKeyedMapUpdate(
  previous: unknown,
  valueOrPipeline: unknown,
  changedIndices?: unknown,
): unknown {
  if (Array.isArray(changedIndices)) {
    return recordCompilerKeyedMapUpdate(previous, valueOrPipeline, changedIndices);
  }
  if (changedIndices !== undefined || typeof valueOrPipeline !== "function") {
    return valueOrPipeline;
  }
  return executeCompilerKeyedMapPipeline(
    previous,
    valueOrPipeline as (...values: readonly unknown[]) => unknown,
    recordCompilerKeyedMapPipelineUpdate,
  );
}

function recordCompilerKeyedArrayMapPipeline(previous: unknown, value: unknown): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      value.length !== previous.length
    ) {
      return value;
    }

    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousReorder = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    const structuralUpdate =
      previousReorder?.structuralUpdate ||
      (!previousReorder ? COMPILER_KEYED_ARRAY_FILTERS.get(previousTarget) : undefined);
    const structuralSource = structuralUpdate
      ? compilerKeyedArrayFilterSource(structuralUpdate, previous.length)
      : undefined;
    const previousSource =
      previousReorder && !previousReorder.structuralUpdate ? previousReorder : undefined;
    if (
      !committedSource &&
      (!previousSource || previousSource.resultLength !== previous.length) &&
      !structuralSource
    ) {
      return value;
    }
    const sourceToken =
      previousSource?.sourceToken ||
      structuralSource?.sourceToken ||
      compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    const previousMappedItemSources =
      previousReorder?.mappedItemSources || structuralUpdate?.mappedItemSources;
    const mappedItemSources = new Map<unknown, unknown>();
    for (let index = 0; index < value.length; index += 1) {
      const previousDescriptor = Object.getOwnPropertyDescriptor(previous, index);
      const mappedDescriptor = Object.getOwnPropertyDescriptor(value, index);
      if (
        !previousDescriptor ||
        !("value" in previousDescriptor) ||
        !mappedDescriptor ||
        !("value" in mappedDescriptor)
      ) {
        return value;
      }
      const previousItem = previousDescriptor.value;
      // Keep every replacement directly connected to the committed row instead of retaining a
      // chain of intermediate map results.
      const sourceItem = previousMappedItemSources?.has(previousItem)
        ? previousMappedItemSources.get(previousItem)
        : previousItem;
      const mappedItem = mappedDescriptor.value;
      if (!Object.is(mappedItem, sourceItem)) mappedItemSources.set(mappedItem, sourceItem);
    }
    const hint: CompilerKeyedArrayReorderHint = {
      kind: committedSource ? undefined : previousReorder?.kind,
      sourceToken,
      sourceLength:
        previousSource?.sourceLength ?? structuralSource?.sourceLength ?? previous.length,
      resultLength: value.length,
      mapped: true,
      mappedItemSources,
      ...(structuralUpdate ? { structuralUpdate } : {}),
    };
    // A safe map may retain a native reorder or an index-independent structural prefix.
    COMPILER_KEYED_ARRAY_REORDERS.set(valueTarget, hint);
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/**
 * @internal Executes proven native maps within a keyed reorder pipeline.
 * The three-argument form remains accepted for older generated output.
 */
export function createCompilerKeyedArrayMapPipeline(
  previous: unknown,
  methodOrPipeline: unknown,
  callback?: unknown,
): unknown {
  if (callback !== undefined) {
    const value = NATIVE_REFLECT_APPLY(
      methodOrPipeline as (...values: readonly unknown[]) => unknown,
      previous,
      [callback],
    );
    if (methodOrPipeline !== NATIVE_ARRAY_MAP) return value;
    return recordCompilerKeyedArrayMapPipeline(previous, value);
  }
  return executeCompilerKeyedMapPipeline(
    previous,
    methodOrPipeline as (...values: readonly unknown[]) => unknown,
    recordCompilerKeyedArrayMapPipeline,
  );
}

function recordCompilerKeyedArrayQueuedMapPipeline(previous: unknown, value: unknown): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      value.length !== previous.length
    ) {
      return value;
    }

    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousReorder = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    if (
      !committedSource &&
      (!previousReorder ||
        previousReorder.structuralUpdate ||
        previousReorder.resultLength !== previous.length)
    ) {
      return value;
    }
    const sourceToken =
      previousReorder?.sourceToken || compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    const sourceItems = previousReorder?.mappedItemSources?.queuedSourceItems || previous;
    let mappedItemSources: Map<unknown, unknown> | undefined;
    const readMappedItemSources = (): Map<unknown, unknown> => {
      if (mappedItemSources) return mappedItemSources;
      const sources = new Map<unknown, unknown>();
      for (let index = 0; index < value.length; index += 1) {
        const sourceDescriptor = Object.getOwnPropertyDescriptor(sourceItems, index);
        const mappedDescriptor = Object.getOwnPropertyDescriptor(value, index);
        if (
          !sourceDescriptor ||
          !("value" in sourceDescriptor) ||
          !mappedDescriptor ||
          !("value" in mappedDescriptor)
        ) {
          throw new TypeError();
        }
        if (!Object.is(sourceDescriptor.value, mappedDescriptor.value)) {
          sources.set(mappedDescriptor.value, sourceDescriptor.value);
        }
      }
      mappedItemSources = sources;
      return sources;
    };
    COMPILER_KEYED_ARRAY_REORDERS.set(valueTarget, {
      kind: previousReorder?.kind,
      sourceToken,
      sourceLength: previousReorder?.sourceLength ?? previous.length,
      resultLength: value.length,
      mapped: true,
      // Array.map preserves positions. Retain the first queued source collection and validate its
      // data properties against the final collection once, immediately before the DOM commit.
      // This avoids rescanning every intermediate Array produced by separately queued setters.
      mappedItemSources: {
        queuedSourceItems: sourceItems,
        get: (item) => readMappedItemSources().get(item),
        has: (item) => readMappedItemSources().has(item),
      },
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Executes a queued native map next to a compiler-proven keyed-array reorder. */
export function createCompilerKeyedArrayQueuedMapPipeline(
  previous: unknown,
  pipeline: (...values: readonly unknown[]) => unknown,
): unknown {
  return executeCompilerKeyedMapPipeline(
    previous,
    pipeline,
    recordCompilerKeyedArrayQueuedMapPipeline,
  );
}

function compilerRollingWindowSourceLength(update: CompilerKeyedArrayRollingWindowHint): number {
  let first = update;
  while (first.previous) first = first.previous;
  return first.sourceLength;
}

function recordCompilerKeyedArrayRollingWindowMapPipeline(
  previous: unknown,
  value: unknown,
): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      value.length !== previous.length
    ) {
      return value;
    }

    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousReorder = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    const previousRollingWindow =
      !committedSource && !previousReorder
        ? COMPILER_KEYED_ARRAY_ROLLING_WINDOWS.get(previousTarget)
        : undefined;
    if (
      !committedSource &&
      ((!previousReorder && !previousRollingWindow) ||
        (previousReorder &&
          (!previousReorder.rollingWindowMapUpdate ||
            previousReorder.resultLength !== previous.length)) ||
        (previousRollingWindow && previousRollingWindow.resultLength !== previous.length))
    ) {
      return value;
    }
    const sourceToken =
      previousReorder?.sourceToken ||
      previousRollingWindow?.sourceToken ||
      compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    COMPILER_KEYED_ARRAY_REORDERS.set(valueTarget, {
      sourceToken,
      sourceLength:
        previousReorder?.sourceLength ??
        (previousRollingWindow
          ? compilerRollingWindowSourceLength(previousRollingWindow)
          : previous.length),
      resultLength: value.length,
      mapped: true,
      rollingWindowMapUpdate: true,
      ...(previousReorder?.rollingWindowUpdate || previousRollingWindow
        ? {
            rollingWindowUpdate: previousReorder?.rollingWindowUpdate || previousRollingWindow,
          }
        : {}),
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Executes a safe map inside one compiler-proven rolling-window setter chain. */
export function createCompilerKeyedArrayRollingWindowMapPipeline(
  previous: unknown,
  pipeline: (...values: readonly unknown[]) => unknown,
): unknown {
  return executeCompilerKeyedMapPipeline(
    previous,
    pipeline,
    recordCompilerKeyedArrayRollingWindowMapPipeline,
  );
}

/** @internal Executes a native reorder after a proven same-key map pipeline. */
export function createCompilerKeyedArrayMapReorder(
  previous: unknown,
  method: unknown,
  ...args: readonly unknown[]
): unknown {
  const value = NATIVE_REFLECT_APPLY(
    method as (...values: readonly unknown[]) => unknown,
    previous,
    args,
  );

  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      value.length !== previous.length ||
      (method !== NATIVE_ARRAY_TO_REVERSED && method !== NATIVE_ARRAY_TO_SORTED) ||
      (method === NATIVE_ARRAY_TO_REVERSED && args.length !== 0) ||
      (method === NATIVE_ARRAY_TO_SORTED &&
        (args.length > 1 ||
          (args.length === 1 && args[0] !== undefined && typeof args[0] !== "function")))
    ) {
      return value;
    }
    for (let index = 0; index < previous.length; index += 1) {
      if (
        !Object.prototype.hasOwnProperty.call(previous, index) ||
        !Object.prototype.hasOwnProperty.call(value, index)
      ) {
        return value;
      }
    }

    const previousReorder = COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    const source = previousReorder?.mapped ? previousReorder : undefined;
    if (!source || source.resultLength !== previous.length) return value;
    COMPILER_KEYED_ARRAY_REORDERS.set(valueTarget, {
      kind:
        method !== NATIVE_ARRAY_TO_REVERSED
          ? CompilerKeyedArrayReorderKind.Permutation
          : reversedCompilerKeyedArrayOrder(source.kind),
      sourceToken: source.sourceToken,
      sourceLength: source.sourceLength,
      resultLength: value.length,
      mapped: true,
      mappedItemSources: source.mappedItemSources,
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Records a compiler-proven immutable keyed-array append and returns the Array. */
export function createCompilerKeyedArrayAppend(previous: unknown, value: unknown): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      previous[Symbol.iterator] !== NATIVE_ARRAY_ITERATOR
    ) {
      return value;
    }
    const startIndex = previous.length;
    if (value.length < startIndex) return value;
    const sourceToken = compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    const previousUpdate = !COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget)
      ? COMPILER_KEYED_ARRAY_APPENDS.get(previousTarget)
      : undefined;
    COMPILER_KEYED_ARRAY_APPENDS.set(valueTarget, {
      sourceToken: previousUpdate?.sourceToken || sourceToken,
      startIndex,
      resultLength: value.length,
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
    return value;
  } catch {
    // Metadata must never change the behavior of an otherwise valid update.
    return value;
  }
}

/** @internal Records an append that may follow a compiler-proven structural update. */
export function createCompilerKeyedArrayStructuralAppend(
  previous: unknown,
  value: unknown,
): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      previous[Symbol.iterator] !== NATIVE_ARRAY_ITERATOR
    ) {
      return value;
    }
    const startIndex = previous.length;
    if (value.length < startIndex) return value;
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_APPENDS.get(previousTarget);
    const directStructuralUpdate =
      !committedSource && !previousUpdate
        ? COMPILER_KEYED_ARRAY_FILTERS.get(previousTarget)
        : undefined;
    const structuralSource = directStructuralUpdate
      ? compilerKeyedArrayFilterSource(directStructuralUpdate, previous.length)
      : undefined;
    const structuralUpdate =
      previousUpdate?.structuralUpdate || (structuralSource ? directStructuralUpdate : undefined);
    const sourceToken =
      previousUpdate?.sourceToken ||
      structuralSource?.sourceToken ||
      compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    COMPILER_KEYED_ARRAY_APPENDS.set(valueTarget, {
      sourceToken,
      startIndex,
      resultLength: value.length,
      ...(structuralUpdate ? { structuralUpdate } : {}),
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
    return value;
  } catch {
    // Metadata must never change the behavior of an otherwise valid update.
    return value;
  }
}

/** @internal Records an append that directly follows compiler-proven mapped structural work. */
export function createCompilerKeyedArrayMappedStructuralAppend(
  previous: unknown,
  value: unknown,
): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      previous[Symbol.iterator] !== NATIVE_ARRAY_ITERATOR
    ) {
      return value;
    }
    const startIndex = previous.length;
    if (value.length < startIndex) return value;
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_APPENDS.get(previousTarget);
    const previousMappedUpdate =
      !committedSource && !previousUpdate
        ? COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget)
        : undefined;
    const mappedStructuralUpdate =
      previousMappedUpdate?.mapped &&
      previousMappedUpdate.kind === undefined &&
      previousMappedUpdate.structuralUpdate &&
      previousMappedUpdate.resultLength === previous.length
        ? previousMappedUpdate
        : undefined;
    const structuralUpdate =
      previousUpdate?.structuralUpdate || mappedStructuralUpdate?.structuralUpdate;
    const sourceToken = previousUpdate?.sourceToken || mappedStructuralUpdate?.sourceToken;
    const mappedItemSources =
      previousUpdate?.mappedItemSources || mappedStructuralUpdate?.mappedItemSources;
    if (!sourceToken || !structuralUpdate || !mappedItemSources) return value;
    COMPILER_KEYED_ARRAY_APPENDS.set(valueTarget, {
      sourceToken,
      startIndex,
      resultLength: value.length,
      structuralUpdate,
      mappedItemSources,
      ...(previousUpdate?.mappedSurvivorsValidated ? { mappedSurvivorsValidated: true } : {}),
      ...(previousUpdate?.mappedItemValues
        ? { mappedItemValues: previousUpdate.mappedItemValues }
        : {}),
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
    return value;
  } catch {
    // Metadata must never change the behavior of an otherwise valid update.
    return value;
  }
}

/** @internal Executes safe maps while retaining structural append lineage. */
export function createCompilerKeyedArrayStructuralAppendMapPipeline(
  previous: unknown,
  pipeline: (...values: readonly unknown[]) => unknown,
): unknown {
  let appendUpdate: CompilerKeyedArrayAppendHint | undefined;
  let committedItems: readonly unknown[] | undefined;
  let survivorRange: { readonly end: number; readonly start: number } | undefined;
  let survivorIndices: readonly number[] | undefined;
  let mappedItemSources = new Map<number, unknown>();
  let mappedItemValues = new Map<number, unknown>();
  try {
    const previousTarget = compilerObject(previous);
    if (
      !previousTarget ||
      !Array.isArray(previous) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      !(appendUpdate = COMPILER_KEYED_ARRAY_APPENDS.get(previousTarget)) ||
      !appendUpdate.structuralUpdate ||
      appendUpdate.resultLength !== previous.length
    ) {
      appendUpdate = undefined;
    } else {
      committedItems = COMPILER_KEYED_COMMITTED_ITEM_SNAPSHOTS.get(appendUpdate.sourceToken);
      const structuralAppend = committedItems
        ? compilerKeyedArrayStructuralAppendMapUpdate(
            previous,
            appendUpdate.sourceToken,
            committedItems.length,
          )
        : undefined;
      survivorRange = structuralAppend?.structuralSurvivorRange;
      survivorIndices = structuralAppend?.structuralSurvivors;
      if (!survivorRange && !survivorIndices) {
        appendUpdate = undefined;
      } else {
        if (appendUpdate.mappedSurvivorsValidated && appendUpdate.mappedItemSources) {
          mappedItemSources = new Map(
            appendUpdate.mappedItemSources as ReadonlyMap<number, unknown>,
          );
        }
        if (appendUpdate.mappedItemValues) {
          mappedItemValues = new Map(appendUpdate.mappedItemValues);
        }
      }
    }
  } catch {
    appendUpdate = undefined;
  }

  let eligible = appendUpdate !== undefined;
  const applyMap = (collection: unknown, method: unknown, callback: unknown): unknown => {
    if (method !== NATIVE_ARRAY_MAP || !eligible) {
      const value = NATIVE_REFLECT_APPLY(
        method as (...values: readonly unknown[]) => unknown,
        collection,
        [callback],
      );
      if (method !== NATIVE_ARRAY_MAP) eligible = false;
      return value;
    }

    let expectedIndex = 0;
    let expectedLength = -1;
    try {
      if (
        !Array.isArray(collection) ||
        Object.getPrototypeOf(collection) !== NATIVE_ARRAY_PROTOTYPE
      ) {
        eligible = false;
      } else {
        expectedLength = collection.length;
      }
    } catch {
      eligible = false;
    }
    const wrappedCallback = (item: unknown, index: number, source: unknown): unknown => {
      if (index !== expectedIndex) eligible = false;
      expectedIndex = index + 1;
      const survivorCount = survivorRange
        ? survivorRange.end - survivorRange.start
        : (survivorIndices?.length ?? 0);
      let committedItem: unknown;
      if (index < survivorCount) {
        const sourceIndex = survivorRange ? survivorRange.start + index : survivorIndices?.[index];
        committedItem = sourceIndex === undefined ? undefined : committedItems?.[sourceIndex];
        if (mappedItemValues.has(index)) {
          if (!Object.is(item, mappedItemValues.get(index))) eligible = false;
        } else if (appendUpdate?.mappedItemSources && !appendUpdate.mappedSurvivorsValidated) {
          const mappedStructuralSources =
            appendUpdate.mappedItemSources as CompilerMappedItemSources;
          const sourceItem = mappedStructuralSources.has(item)
            ? mappedStructuralSources.get(item)
            : item;
          if (!Object.is(sourceItem, committedItem)) eligible = false;
        } else if (!Object.is(item, committedItem)) {
          eligible = false;
        }
      }
      const mappedItem = NATIVE_REFLECT_APPLY(
        callback as (...values: readonly unknown[]) => unknown,
        undefined,
        [item, index, source],
      );
      if (index < survivorCount) {
        if (Object.is(mappedItem, committedItem)) {
          mappedItemSources.delete(index);
          mappedItemValues.delete(index);
        } else {
          mappedItemSources.set(index, committedItem);
          mappedItemValues.set(index, mappedItem);
        }
      }
      return mappedItem;
    };
    const value = NATIVE_REFLECT_APPLY(
      method as (...values: readonly unknown[]) => unknown,
      collection,
      [wrappedCallback],
    );
    try {
      if (
        expectedIndex !== expectedLength ||
        !Array.isArray(value) ||
        Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
        value.length !== expectedLength
      ) {
        eligible = false;
      }
    } catch {
      eligible = false;
    }
    return value;
  };
  const value = NATIVE_REFLECT_APPLY(pipeline, undefined, [previous, applyMap]);
  if (!eligible || !appendUpdate) return value;
  try {
    const valueTarget = compilerObject(value);
    if (!valueTarget) return value;
    COMPILER_KEYED_ARRAY_APPENDS.set(valueTarget, {
      ...appendUpdate,
      mappedItemSources,
      mappedItemValues,
      mappedSurvivorsValidated: true,
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Records a compiler-proven immutable keyed-array prepend and returns the Array. */
export function createCompilerKeyedArrayPrepend(previous: unknown, value: unknown): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      previous[Symbol.iterator] !== NATIVE_ARRAY_ITERATOR
    ) {
      return value;
    }
    const sourceLength = previous.length;
    const prefixLength = value.length - sourceLength;
    if (prefixLength < 1) return value;
    const sourceToken = compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    const previousUpdate = !COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget)
      ? COMPILER_KEYED_ARRAY_PREPENDS.get(previousTarget)
      : undefined;
    COMPILER_KEYED_ARRAY_PREPENDS.set(valueTarget, {
      sourceToken: previousUpdate?.sourceToken || sourceToken,
      sourceLength,
      resultLength: value.length,
      prefixLength,
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
    return value;
  } catch {
    // Metadata must never change the behavior of an otherwise valid update.
    return value;
  }
}

/** @internal Records a prepend that may follow a compiler-proven structural update. */
export function createCompilerKeyedArrayStructuralPrepend(
  previous: unknown,
  value: unknown,
): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      previous[Symbol.iterator] !== NATIVE_ARRAY_ITERATOR
    ) {
      return value;
    }
    const sourceLength = previous.length;
    const prefixLength = value.length - sourceLength;
    if (prefixLength < 1) return value;
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_PREPENDS.get(previousTarget);
    const directStructuralUpdate =
      !committedSource && !previousUpdate
        ? COMPILER_KEYED_ARRAY_FILTERS.get(previousTarget)
        : undefined;
    const structuralSource = directStructuralUpdate
      ? compilerKeyedArrayFilterSource(directStructuralUpdate, previous.length)
      : undefined;
    const structuralUpdate =
      previousUpdate?.structuralUpdate || (structuralSource ? directStructuralUpdate : undefined);
    const sourceToken =
      previousUpdate?.sourceToken ||
      structuralSource?.sourceToken ||
      compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    COMPILER_KEYED_ARRAY_PREPENDS.set(valueTarget, {
      sourceToken,
      sourceLength,
      resultLength: value.length,
      prefixLength,
      ...(structuralUpdate ? { structuralUpdate } : {}),
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
    return value;
  } catch {
    // Metadata must never change the behavior of an otherwise valid update.
    return value;
  }
}

/** @internal Records a prepend that directly follows compiler-proven mapped structural work. */
export function createCompilerKeyedArrayMappedStructuralPrepend(
  previous: unknown,
  value: unknown,
): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      previous[Symbol.iterator] !== NATIVE_ARRAY_ITERATOR
    ) {
      return value;
    }
    const sourceLength = previous.length;
    const prefixLength = value.length - sourceLength;
    if (prefixLength < 1) return value;
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_PREPENDS.get(previousTarget);
    const previousMappedUpdate =
      !committedSource && !previousUpdate
        ? COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget)
        : undefined;
    const mappedStructuralUpdate =
      previousMappedUpdate?.mapped &&
      previousMappedUpdate.kind === undefined &&
      previousMappedUpdate.structuralUpdate &&
      previousMappedUpdate.resultLength === previous.length
        ? previousMappedUpdate
        : undefined;
    const structuralUpdate =
      previousUpdate?.structuralUpdate || mappedStructuralUpdate?.structuralUpdate;
    const sourceToken = previousUpdate?.sourceToken || mappedStructuralUpdate?.sourceToken;
    const mappedItemSources =
      previousUpdate?.mappedItemSources || mappedStructuralUpdate?.mappedItemSources;
    if (!sourceToken || !structuralUpdate || !mappedItemSources) return value;
    COMPILER_KEYED_ARRAY_PREPENDS.set(valueTarget, {
      sourceToken,
      sourceLength,
      resultLength: value.length,
      prefixLength,
      structuralUpdate,
      mappedItemSources,
      ...(previousUpdate?.mappedSurvivorsValidated ? { mappedSurvivorsValidated: true } : {}),
      ...(previousUpdate?.mappedItemValues
        ? { mappedItemValues: previousUpdate.mappedItemValues }
        : {}),
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
    return value;
  } catch {
    // Metadata must never change the behavior of an otherwise valid update.
    return value;
  }
}

/** @internal Executes safe maps while retaining structural prepend lineage. */
export function createCompilerKeyedArrayStructuralPrependMapPipeline(
  previous: unknown,
  pipeline: (...values: readonly unknown[]) => unknown,
): unknown {
  let prependUpdate: CompilerKeyedArrayPrependHint | undefined;
  let committedItems: readonly unknown[] | undefined;
  let survivorRange: { readonly end: number; readonly start: number } | undefined;
  let survivorIndices: readonly number[] | undefined;
  let prefixLength = 0;
  try {
    const previousTarget = compilerObject(previous);
    if (
      !previousTarget ||
      !Array.isArray(previous) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      !(prependUpdate = COMPILER_KEYED_ARRAY_PREPENDS.get(previousTarget)) ||
      !prependUpdate.structuralUpdate ||
      prependUpdate.resultLength !== previous.length
    ) {
      prependUpdate = undefined;
    } else {
      committedItems = COMPILER_KEYED_COMMITTED_ITEM_SNAPSHOTS.get(prependUpdate.sourceToken);
      const structuralPrepend = committedItems
        ? compilerKeyedArrayStructuralPrependMapUpdate(
            previous,
            prependUpdate.sourceToken,
            committedItems.length,
          )
        : undefined;
      survivorRange = structuralPrepend?.structuralSurvivorRange;
      survivorIndices = structuralPrepend?.structuralSurvivors;
      prefixLength = structuralPrepend?.prefixLength || 0;
      if (!survivorRange && !survivorIndices) {
        prependUpdate = undefined;
      }
    }
  } catch {
    prependUpdate = undefined;
  }

  let eligible = prependUpdate !== undefined;
  const survivorCount = survivorRange
    ? survivorRange.end - survivorRange.start
    : (survivorIndices?.length ?? 0);
  const applyMap = (collection: unknown, method: unknown, callback: unknown): unknown => {
    if (method !== NATIVE_ARRAY_MAP || !eligible) {
      const value = NATIVE_REFLECT_APPLY(
        method as (...values: readonly unknown[]) => unknown,
        collection,
        [callback],
      );
      if (method !== NATIVE_ARRAY_MAP) eligible = false;
      return value;
    }

    let expectedIndex = 0;
    let expectedLength = -1;
    try {
      if (
        !Array.isArray(collection) ||
        Object.getPrototypeOf(collection) !== NATIVE_ARRAY_PROTOTYPE
      ) {
        eligible = false;
      } else {
        expectedLength = collection.length;
      }
    } catch {
      eligible = false;
    }
    const wrappedCallback = (item: unknown, index: number, source: unknown): unknown => {
      if (index !== expectedIndex) eligible = false;
      expectedIndex = index + 1;
      return NATIVE_REFLECT_APPLY(
        callback as (...values: readonly unknown[]) => unknown,
        undefined,
        [item, index, source],
      );
    };
    const value = NATIVE_REFLECT_APPLY(
      method as (...values: readonly unknown[]) => unknown,
      collection,
      [wrappedCallback],
    );
    try {
      if (
        expectedIndex !== expectedLength ||
        !Array.isArray(value) ||
        Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
        value.length !== expectedLength
      ) {
        eligible = false;
      }
    } catch {
      eligible = false;
    }
    return value;
  };
  const value = NATIVE_REFLECT_APPLY(pipeline, undefined, [previous, applyMap]);
  if (!eligible || !prependUpdate) return value;
  try {
    const valueTarget = compilerObject(value);
    if (
      !valueTarget ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      value.length !== prefixLength + survivorCount
    ) {
      return value;
    }
    const mappedItemSources = new Map<number, unknown>();
    const mappedItemValues = new Map<number, unknown>();
    for (let index = 0; index < survivorCount; index += 1) {
      const sourceIndex = survivorRange ? survivorRange.start + index : survivorIndices![index];
      const committedItem = committedItems![sourceIndex];
      const mappedItem = value[prefixLength + index];
      if (Object.is(mappedItem, committedItem)) continue;
      mappedItemSources.set(index, committedItem);
      mappedItemValues.set(index, mappedItem);
    }
    COMPILER_KEYED_ARRAY_PREPENDS.set(valueTarget, {
      ...prependUpdate,
      mappedItemSources,
      mappedItemValues,
      mappedSurvivorsValidated: true,
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Executes Array.filter while recording compiler-proven removal positions. */
export function createCompilerKeyedArrayFilter(
  previous: unknown,
  method: unknown,
  predicate: unknown,
): unknown {
  let canHint = false;
  let sourceLength = 0;
  try {
    canHint =
      Array.isArray(previous) &&
      Object.getPrototypeOf(previous) === NATIVE_ARRAY_PROTOTYPE &&
      method === NATIVE_ARRAY_FILTER &&
      typeof predicate === "function";
    if (canHint) sourceLength = (previous as unknown[]).length;
  } catch {
    canHint = false;
  }

  if (!canHint) {
    return NATIVE_REFLECT_APPLY(method as (...args: unknown[]) => unknown, previous, [predicate]);
  }

  const removedIndices: number[] = [];
  let visited = 0;
  const wrappedPredicate = function (
    this: unknown,
    item: unknown,
    index: number,
    collection: unknown[],
  ): unknown {
    visited += 1;
    const keep = NATIVE_REFLECT_APPLY(predicate as (...args: unknown[]) => unknown, this, [
      item,
      index,
      collection,
    ]);
    if (!keep) removedIndices.push(index);
    return keep;
  };
  const value = NATIVE_REFLECT_APPLY(method as (...args: unknown[]) => unknown, previous, [
    wrappedPredicate,
  ]);

  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      visited !== sourceLength ||
      value.length !== sourceLength - removedIndices.length
    ) {
      return value;
    }
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousMappedUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    const mappedUpdate =
      previousMappedUpdate?.mapped &&
      previousMappedUpdate.kind === undefined &&
      previousMappedUpdate.resultLength === sourceLength
        ? previousMappedUpdate
        : undefined;
    const sourceToken = mappedUpdate?.sourceToken || compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    const previousUpdate = !committedSource
      ? COMPILER_KEYED_ARRAY_FILTERS.get(previousTarget) || mappedUpdate?.structuralUpdate
      : undefined;
    const mappedItemSources = mappedUpdate?.mappedItemSources || previousUpdate?.mappedItemSources;
    COMPILER_KEYED_ARRAY_FILTERS.set(valueTarget, {
      kind: "filter",
      sourceToken: previousUpdate?.sourceToken || sourceToken,
      sourceLength,
      resultLength: value.length,
      removedIndices,
      ...(mappedItemSources ? { mappedItemSources } : {}),
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
  } catch {
    // Metadata must never change the result of a successful native filter.
  }
  return value;
}

/** @internal Executes a compiler-proven native Array.slice and records its retained interval. */
export function createCompilerKeyedArraySlice(
  previous: unknown,
  method: unknown,
  ...args: readonly number[]
): unknown {
  const canHint = (() => {
    try {
      return (
        Array.isArray(previous) &&
        Object.getPrototypeOf(previous) === NATIVE_ARRAY_PROTOTYPE &&
        method === NATIVE_ARRAY_SLICE &&
        args.length > 0 &&
        args.length <= 2 &&
        args.every((value) => Number.isSafeInteger(value))
      );
    } catch {
      return false;
    }
  })();
  const value = NATIVE_REFLECT_APPLY(method as (...values: number[]) => unknown, previous, args);
  if (!canHint) return value;

  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE
    ) {
      return value;
    }
    const sourceLength = (previous as unknown[]).length;
    const normalize = (relative: number): number =>
      relative < 0 ? Math.max(sourceLength + relative, 0) : Math.min(relative, sourceLength);
    const retainedStart = normalize(args[0]);
    const retainedEnd = args.length === 2 ? normalize(args[1]) : sourceLength;
    const resultLength = Math.max(retainedEnd - retainedStart, 0);
    if (value.length !== resultLength || resultLength >= sourceLength) return value;
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousMappedUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    const mappedUpdate =
      previousMappedUpdate?.mapped &&
      previousMappedUpdate.kind === undefined &&
      previousMappedUpdate.resultLength === sourceLength
        ? previousMappedUpdate
        : undefined;
    const sourceToken = mappedUpdate?.sourceToken || compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    const previousUpdate = !committedSource
      ? COMPILER_KEYED_ARRAY_FILTERS.get(previousTarget) || mappedUpdate?.structuralUpdate
      : undefined;
    const mappedItemSources = mappedUpdate?.mappedItemSources || previousUpdate?.mappedItemSources;
    COMPILER_KEYED_ARRAY_FILTERS.set(valueTarget, {
      kind: "slice",
      sourceToken: previousUpdate?.sourceToken || sourceToken,
      sourceLength,
      resultLength,
      retainedEnd: Math.max(retainedEnd, retainedStart),
      retainedStart,
      ...(mappedItemSources ? { mappedItemSources } : {}),
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
  } catch {
    // Metadata must never change the result of a successful native slice.
  }
  return value;
}

/** @internal Retains mapped lineage through a compiler-proven terminal filter or slice. */
export function finalizeCompilerKeyedArrayMappedStructuralUpdate(value: unknown): unknown {
  try {
    const valueTarget = compilerObject(value);
    const structuralUpdate = valueTarget
      ? COMPILER_KEYED_ARRAY_FILTERS.get(valueTarget)
      : undefined;
    const mappedItemSources = structuralUpdate?.mappedItemSources;
    if (!valueTarget || !structuralUpdate || !mappedItemSources) return value;
    const source = compilerKeyedArrayFilterSource(structuralUpdate, structuralUpdate.resultLength);
    if (!source) return value;
    COMPILER_KEYED_ARRAY_REORDERS.set(valueTarget, {
      sourceToken: source.sourceToken,
      sourceLength: source.sourceLength,
      resultLength: structuralUpdate.resultLength,
      mapped: true,
      mappedItemSources,
      structuralUpdate,
    });
  } catch {
    // Metadata must never change the result of a successful native pipeline.
  }
  return value;
}

/** @internal Records a compiler-proven retained tail followed by incoming keyed rows. */
export function createCompilerKeyedArrayRollingWindow(
  previous: unknown,
  retained: unknown,
  value: unknown,
): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const retainedTarget = compilerObject(retained);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !retainedTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(retained) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(retained) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE
    ) {
      return value;
    }
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_ROLLING_WINDOWS.get(previousTarget);
    if (!committedSource && !previousUpdate) return value;
    const immediateSourceToken = compilerKeyedCollectionToken(previousTarget);
    const sourceToken = previousUpdate?.sourceToken || immediateSourceToken;
    const slice = COMPILER_KEYED_ARRAY_FILTERS.get(retainedTarget);
    if (
      !immediateSourceToken ||
      !sourceToken ||
      !slice ||
      slice.previous ||
      slice.kind !== "slice" ||
      slice.sourceToken !== immediateSourceToken ||
      slice.sourceLength !== previous.length ||
      slice.retainedStart === undefined ||
      slice.retainedEnd !== previous.length ||
      slice.retainedStart < 1 ||
      slice.resultLength !== retained.length ||
      (previousUpdate && previousUpdate.resultLength !== previous.length) ||
      value.length <= retained.length
    ) {
      return value;
    }
    for (let index = 0; index < retained.length; index += 1) {
      if (!Object.is(value[index], retained[index])) return value;
    }
    COMPILER_KEYED_ARRAY_ROLLING_WINDOWS.set(valueTarget, {
      sourceToken,
      sourceLength: previous.length,
      resultLength: value.length,
      retainedEnd: slice.retainedEnd,
      retainedStart: slice.retainedStart,
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
  } catch {
    // Metadata must never change the result of a successful array update.
  }
  return value;
}

/** @internal Records one rolling step inside a compiler-proven mapped window chain. */
export function createCompilerKeyedArrayMappedRollingWindow(
  previous: unknown,
  retained: unknown,
  value: unknown,
): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const retainedTarget = compilerObject(retained);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !retainedTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(retained) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(retained) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE
    ) {
      return value;
    }
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousDirectUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_ROLLING_WINDOWS.get(previousTarget);
    const previousReorder =
      !committedSource && !previousDirectUpdate
        ? COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget)
        : undefined;
    const previousMappedUpdate =
      previousReorder?.mapped &&
      previousReorder.rollingWindowMapUpdate &&
      previousReorder.kind === undefined &&
      !previousReorder.structuralUpdate &&
      previousReorder.resultLength === previous.length
        ? previousReorder
        : undefined;
    const previousUpdate = previousDirectUpdate || previousMappedUpdate?.rollingWindowUpdate;
    if (!committedSource && !previousUpdate && !previousMappedUpdate) return value;
    const immediateSourceToken = compilerKeyedCollectionToken(previousTarget);
    const sourceToken =
      previousMappedUpdate?.sourceToken || previousUpdate?.sourceToken || immediateSourceToken;
    const sliceSourceToken = previousMappedUpdate?.sourceToken || immediateSourceToken;
    const slice = COMPILER_KEYED_ARRAY_FILTERS.get(retainedTarget);
    if (
      !immediateSourceToken ||
      !sourceToken ||
      !slice ||
      slice.previous ||
      slice.kind !== "slice" ||
      slice.sourceToken !== sliceSourceToken ||
      slice.sourceLength !== previous.length ||
      slice.retainedStart === undefined ||
      slice.retainedEnd !== previous.length ||
      slice.retainedStart < 1 ||
      slice.resultLength !== retained.length ||
      retained[Symbol.iterator] !== NATIVE_ARRAY_ITERATOR ||
      (previousUpdate && previousUpdate.resultLength !== previous.length) ||
      value.length <= retained.length
    ) {
      return value;
    }
    COMPILER_KEYED_ARRAY_ROLLING_WINDOWS.set(valueTarget, {
      sourceToken,
      sourceLength: previous.length,
      resultLength: value.length,
      retainedEnd: slice.retainedEnd,
      retainedStart: slice.retainedStart,
      ...(previousMappedUpdate || previousUpdate?.mapped ? { mapped: true } : {}),
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
  } catch {
    // Metadata must never change the result of a successful array update.
  }
  return value;
}

/** @internal Executes a native known-position insert, removal, or replacement and records it. */
export function createCompilerKeyedArrayPositionUpdate(
  previous: unknown,
  method: unknown,
  kind: "insert" | "remove" | "replace",
  position: number,
  ...args: readonly unknown[]
): unknown {
  const callArgs = [position, ...args];
  const value = NATIVE_REFLECT_APPLY(
    method as (...values: readonly unknown[]) => unknown,
    previous,
    callArgs,
  );

  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget) ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      !Number.isSafeInteger(position)
    ) {
      return value;
    }

    const sourceLength = previous.length;
    const normalizedPosition =
      position < 0 ? Math.max(sourceLength + position, 0) : Math.min(position, sourceLength);
    const deleteCount = args[0];
    const removedCount = sourceLength - value.length;
    const validInsert =
      kind === "insert" &&
      method === NATIVE_ARRAY_TO_SPLICED &&
      args.length === 2 &&
      Object.is(args[0], 0) &&
      value.length === sourceLength + 1;
    const validRemove =
      kind === "remove" &&
      method === NATIVE_ARRAY_TO_SPLICED &&
      args.length === 1 &&
      Number.isSafeInteger(deleteCount) &&
      (deleteCount as number) > 0 &&
      normalizedPosition < sourceLength &&
      removedCount === Math.min(deleteCount as number, sourceLength - normalizedPosition);
    const validReplace =
      kind === "replace" &&
      value.length === sourceLength &&
      ((method === NATIVE_ARRAY_WITH &&
        args.length === 1 &&
        position >= -sourceLength &&
        position < sourceLength) ||
        (method === NATIVE_ARRAY_TO_SPLICED &&
          args.length === 2 &&
          Object.is(args[0], 1) &&
          normalizedPosition < sourceLength));
    if (!validInsert && !validRemove && !validReplace) return value;

    const sourceToken = compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    COMPILER_KEYED_ARRAY_POSITIONS.set(valueTarget, {
      kind,
      sourceToken,
      sourceLength,
      resultLength: value.length,
      position: normalizedPosition,
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Executes a native exact-position batch insertion and records it. */
export function createCompilerKeyedArrayBatchInsert(
  previous: unknown,
  method: unknown,
  position: number,
  ...items: readonly unknown[]
): unknown {
  const value = NATIVE_REFLECT_APPLY(
    method as (...values: readonly unknown[]) => unknown,
    previous,
    [position, 0, ...items],
  );

  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget) ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      method !== NATIVE_ARRAY_TO_SPLICED ||
      !Number.isSafeInteger(position) ||
      items.length < 2 ||
      value.length !== previous.length + items.length
    ) {
      return value;
    }
    for (let index = 0; index < previous.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(previous, index)) return value;
    }
    const sourceToken = compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    COMPILER_KEYED_ARRAY_BATCH_INSERTS.set(valueTarget, {
      sourceToken,
      sourceLength: previous.length,
      resultLength: value.length,
      position:
        position < 0
          ? Math.max(previous.length + position, 0)
          : Math.min(position, previous.length),
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Executes a native exact-window replacement and records it. */
export function createCompilerKeyedArrayWindowReplace(
  previous: unknown,
  method: unknown,
  position: number,
  deleteCount: number,
  ...items: readonly unknown[]
): unknown {
  const value = NATIVE_REFLECT_APPLY(
    method as (...values: readonly unknown[]) => unknown,
    previous,
    [position, deleteCount, ...items],
  );

  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      method !== NATIVE_ARRAY_TO_SPLICED ||
      !Number.isSafeInteger(position) ||
      !Number.isSafeInteger(deleteCount) ||
      deleteCount <= 0
    ) {
      return value;
    }
    for (let index = 0; index < previous.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(previous, index)) return value;
    }
    const normalizedPosition =
      position < 0 ? Math.max(previous.length + position, 0) : Math.min(position, previous.length);
    const removedCount = Math.min(deleteCount, previous.length - normalizedPosition);
    if (removedCount < 1 || value.length !== previous.length - removedCount + items.length) {
      return value;
    }
    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_WINDOW_REPLACEMENTS.get(previousTarget);
    if (!committedSource && !previousUpdate) return value;
    const sourceToken = previousUpdate?.sourceToken || compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    COMPILER_KEYED_ARRAY_WINDOW_REPLACEMENTS.set(valueTarget, {
      sourceToken,
      sourceLength: previous.length,
      resultLength: value.length,
      position: normalizedPosition,
      removedCount,
      insertedCount: items.length,
      ...(previousUpdate ? { previous: previousUpdate } : {}),
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Executes a native reverse and records its exact keyed-row permutation. */
export function createCompilerKeyedArrayReorder(previous: unknown, method: unknown): unknown {
  const value = NATIVE_REFLECT_APPLY(
    method as (...values: readonly unknown[]) => unknown,
    previous,
    [],
  );

  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      method !== NATIVE_ARRAY_TO_REVERSED ||
      value.length !== previous.length
    ) {
      return value;
    }

    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    if (
      !committedSource &&
      (!previousUpdate ||
        previousUpdate.sourceLength !== previous.length ||
        previousUpdate.resultLength !== previous.length)
    ) {
      return value;
    }
    const sourceToken = previousUpdate?.sourceToken || compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    COMPILER_KEYED_ARRAY_REORDERS.set(valueTarget, {
      kind: reversedCompilerKeyedArrayOrder(previousUpdate?.kind),
      sourceToken,
      sourceLength: previous.length,
      resultLength: value.length,
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Executes a native immutable sort and records its keyed-row permutation. */
export function createCompilerKeyedArraySort(
  previous: unknown,
  method: unknown,
  ...args: readonly unknown[]
): unknown {
  const value = NATIVE_REFLECT_APPLY(
    method as (...values: readonly unknown[]) => unknown,
    previous,
    args,
  );

  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (
      !previousTarget ||
      !valueTarget ||
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      method !== NATIVE_ARRAY_TO_SORTED ||
      args.length > 1 ||
      (args.length === 1 && args[0] !== undefined && typeof args[0] !== "function") ||
      value.length !== previous.length
    ) {
      return value;
    }
    for (let index = 0; index < previous.length; index += 1) {
      if (!(index in previous)) return value;
    }

    const committedSource = COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget);
    const previousUpdate = committedSource
      ? undefined
      : COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    if (
      !committedSource &&
      (!previousUpdate ||
        previousUpdate.sourceLength !== previous.length ||
        previousUpdate.resultLength !== previous.length)
    ) {
      return value;
    }
    const sourceToken = previousUpdate?.sourceToken || compilerKeyedCollectionToken(previousTarget);
    if (!sourceToken) return value;
    COMPILER_KEYED_ARRAY_REORDERS.set(valueTarget, {
      kind: CompilerKeyedArrayReorderKind.Permutation,
      sourceToken,
      sourceLength: previous.length,
      resultLength: value.length,
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

function recordCompilerKeyedArrayStructuralReorder(
  previous: unknown,
  value: unknown,
  kind: CompilerKeyedArrayReorderKind,
): unknown {
  try {
    const previousTarget = compilerObject(previous);
    const valueTarget = compilerObject(value);
    if (!previousTarget || !valueTarget || !Array.isArray(previous) || !Array.isArray(value)) {
      return value;
    }

    const previousUpdate = COMPILER_KEYED_ARRAY_REORDERS.get(previousTarget);
    const structuralUpdate =
      previousUpdate?.structuralUpdate ||
      (!previousUpdate ? COMPILER_KEYED_ARRAY_FILTERS.get(previousTarget) : undefined);
    const structuralSource = structuralUpdate
      ? compilerKeyedArrayFilterSource(structuralUpdate, previous.length)
      : undefined;
    if (
      !structuralUpdate ||
      !structuralSource ||
      (previousUpdate && previousUpdate.resultLength !== previous.length)
    ) {
      return value;
    }
    const sourceToken = previousUpdate?.sourceToken || structuralSource?.sourceToken;
    if (!sourceToken) return value;
    const mappedItemSources =
      previousUpdate?.mappedItemSources || structuralUpdate.mappedItemSources;
    COMPILER_KEYED_ARRAY_REORDERS.set(valueTarget, {
      kind:
        kind === CompilerKeyedArrayReorderKind.Reverse
          ? reversedCompilerKeyedArrayOrder(previousUpdate?.kind)
          : CompilerKeyedArrayReorderKind.Permutation,
      sourceToken,
      sourceLength: previousUpdate?.sourceLength || structuralSource.sourceLength,
      resultLength: value.length,
      structuralUpdate,
      ...(mappedItemSources ? { mappedItemSources } : {}),
    });
  } catch {
    // Metadata must never change the result of a successful native update.
  }
  return value;
}

/** @internal Executes a native reverse after a compiler-proven filter or slice pipeline. */
export function createCompilerKeyedArrayStructuralReorder(
  previous: unknown,
  method: unknown,
): unknown {
  const value = NATIVE_REFLECT_APPLY(
    method as (...values: readonly unknown[]) => unknown,
    previous,
    [],
  );
  try {
    if (
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      method !== NATIVE_ARRAY_TO_REVERSED ||
      value.length !== previous.length
    ) {
      return value;
    }
  } catch {
    return value;
  }
  return recordCompilerKeyedArrayStructuralReorder(
    previous,
    value,
    CompilerKeyedArrayReorderKind.Reverse,
  );
}

/** @internal Executes a native sort after a compiler-proven filter or slice pipeline. */
export function createCompilerKeyedArrayStructuralSort(
  previous: unknown,
  method: unknown,
  ...args: readonly unknown[]
): unknown {
  const value = NATIVE_REFLECT_APPLY(
    method as (...values: readonly unknown[]) => unknown,
    previous,
    args,
  );
  try {
    if (
      !Array.isArray(previous) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(previous) !== NATIVE_ARRAY_PROTOTYPE ||
      Object.getPrototypeOf(value) !== NATIVE_ARRAY_PROTOTYPE ||
      method !== NATIVE_ARRAY_TO_SORTED ||
      args.length > 1 ||
      (args.length === 1 && args[0] !== undefined && typeof args[0] !== "function") ||
      value.length !== previous.length
    ) {
      return value;
    }
    for (let index = 0; index < previous.length; index += 1) {
      if (!(index in previous)) return value;
    }
  } catch {
    return value;
  }
  return recordCompilerKeyedArrayStructuralReorder(
    previous,
    value,
    CompilerKeyedArrayReorderKind.Permutation,
  );
}

/** @internal Preserves a proven native collection mutation while recording its executed key. */
export function applyCompilerKeyedCollectionMutation(
  collection: unknown,
  method: unknown,
  operation: CompilerKeyedCollectionMutation,
  key: unknown,
  value?: unknown,
): unknown {
  const args = operation === "map-set" ? [key, value] : [key];
  const result = NATIVE_REFLECT_APPLY(method as (...args: unknown[]) => unknown, collection, args);
  const target = compilerObject(collection);
  if (!target) return result;

  const kind: CompilerKeyedCollectionKind = operation.startsWith("set-") ? "set" : "map";
  const nativeMethod =
    operation === "set-add"
      ? NATIVE_SET_ADD
      : operation === "set-delete"
        ? NATIVE_SET_DELETE
        : operation === "map-set"
          ? NATIVE_MAP_SET
          : NATIVE_MAP_DELETE;
  const nativePrototype = kind === "set" ? NATIVE_SET_PROTOTYPE : NATIVE_MAP_PROTOTYPE;
  if (method !== nativeMethod || Object.getPrototypeOf(collection) !== nativePrototype) {
    return result;
  }

  const existing = COMPILER_KEYED_COLLECTION_DRAFTS.get(target);
  if (existing && existing.kind !== kind) return result;
  if (existing) existing.changedKeys.push(key);
  else COMPILER_KEYED_COLLECTION_DRAFTS.set(target, { kind, changedKeys: [key] });
  return result;
}

/** @internal Connects compiler-owned immutable Set/Map mutations to their committed source. */
export function createCompilerKeyedCollectionUpdate(
  previous: unknown,
  value: unknown,
  kind: CompilerKeyedCollectionKind,
): unknown {
  const previousTarget = compilerObject(previous);
  const valueTarget = compilerObject(value);
  if (!previousTarget || !valueTarget || previousTarget === valueTarget) return value;
  const draft = COMPILER_KEYED_COLLECTION_DRAFTS.get(valueTarget);
  if (!draft || draft.kind !== kind || draft.changedKeys.length === 0) return value;

  const sourceToken = compilerKeyedCollectionToken(previousTarget);
  if (!sourceToken) return value;
  const previousUpdate = !COMPILER_KEYED_COMMITTED_COLLECTIONS.has(previousTarget)
    ? COMPILER_KEYED_COLLECTION_UPDATES.get(previousTarget)
    : undefined;
  COMPILER_KEYED_COLLECTION_UPDATES.set(valueTarget, {
    kind,
    sourceToken: previousUpdate?.sourceToken || sourceToken,
    changedKeys: [...draft.changedKeys],
    ...(previousUpdate ? { previous: previousUpdate } : {}),
  });
  return value;
}

export interface CompilerCell {
  get(): unknown;
  set(next: CompilerStateUpdater): void;
}

interface RuntimeCell extends CompilerCell {
  flush(): boolean;
  replace(next: unknown): void;
}

type SelectableTextControl = HTMLInputElement | HTMLTextAreaElement;

interface InputSelectionSnapshot {
  element: SelectableTextControl;
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
}

export interface CompilerTextBinding<Props> {
  kind: "text";
  /** Runtime tracking is useful only for compiler-proven short-circuiting readers. */
  tracking?: "dynamic";
  path: readonly number[];
  /** Stable ref target emitted by newer compiler versions. */
  target?: number;
  dependencies: readonly number[];
  read(props: Props, state: readonly CompilerCell[]): unknown;
}

export interface CompilerAttributeBinding<Props> {
  kind: "attribute";
  /** Runtime tracking is useful only for compiler-proven short-circuiting readers. */
  tracking?: "dynamic";
  path: readonly number[];
  /** Stable ref target emitted by newer compiler versions. */
  target?: number;
  dependencies: readonly number[];
  name: string;
  read(props: Props, state: readonly CompilerCell[]): unknown;
}

export interface CompilerStyleBinding<Props> {
  kind: "style";
  /** Runtime tracking is useful only for compiler-proven short-circuiting readers. */
  tracking?: "dynamic";
  path: readonly number[];
  /** Stable ref target emitted by newer compiler versions. */
  target?: number;
  dependencies: readonly number[];
  name: string;
  read(props: Props, state: readonly CompilerCell[]): unknown;
}

export interface CompilerConditionalBlockBinding {
  kind: "block";
  id: number;
  /** Nearest conditional boundary that owns this block, when nested. */
  parent?: number;
  dependencies: readonly number[];
}

export interface CompilerConditionalBlockProps {
  id: number;
  render(): React.ReactNode;
}

export interface CompilerKeyedListBlockProps {
  id: number;
  render(): React.ReactNode;
}

export interface CompilerHostElement {
  kind: "element";
  tag: string;
  attributes: readonly { name: string; value: unknown }[];
  styles: readonly { name: string; value: unknown }[];
  children: readonly (CompilerHostElement | unknown)[];
  /** Ids of the keyed row events this element of a host-block row handles. */
  events?: readonly number[];
  /** Direct-child structure owned without creating another React fiber. */
  block?: CompilerHostBlock;
}

export type CompilerKeyedRowElement = CompilerHostElement;

// Shared by every delegated row onChange so React sees a handler without a
// per-row allocation; the container's delegated listener does the work.
const delegatedRowChangePlaceholder: React.EventHandler<React.SyntheticEvent> = () => undefined;

export interface CompilerKeyedRowEvent {
  name: string;
  /**
   * Host-element path relative to the keyed row root. Host-block rows omit it: mounting the row
   * records each element's events from its descriptor.
   */
  path?: readonly number[];
  invoke(item: unknown, index: number, event: React.SyntheticEvent): unknown;
}

export interface CompilerKeyedRowConditionalBranch {
  bindings: readonly CompilerKeyedRowBinding[];
}

export interface CompilerKeyedRowConditional {
  id: number;
  /** Host-container path relative to the keyed row root. */
  path: readonly number[];
  test(item: unknown, index: number): unknown;
  logical: boolean;
  truthy?: CompilerKeyedRowConditionalBranch;
  falsy?: CompilerKeyedRowConditionalBranch;
}

export interface CompilerHostConditionalBinding {
  kind: "text" | "attribute" | "style";
  path: readonly number[];
  name?: string;
  read(): unknown;
}

export interface CompilerStaticRangeBinding {
  kind: "text" | "attribute" | "style";
  /** Static segment before range N, or the trailing segment at ranges.length. */
  segment: number;
  /** Direct host sibling inside that static segment. */
  sibling: number;
  /** Host-element path relative to the selected static sibling. */
  path: readonly number[];
  name?: string;
  read(): unknown;
}

export interface CompilerHostConditionalBranch {
  create(): CompilerHostElement;
  bindings: readonly CompilerHostConditionalBinding[];
}

export interface CompilerHostConditionalRanges {
  kind: "conditional-ranges";
  id: number;
  ranges: readonly CompilerConditionalRange[];
  trailing: number;
  bindings?: readonly CompilerStaticRangeBinding[];
}

export interface CompilerHostKeyedRanges {
  kind: "keyed-ranges";
  id: number;
  ranges: readonly CompilerKeyedRange[];
  trailing: number;
  bindings?: readonly CompilerStaticRangeBinding[];
  /** Compiler output may store only static direct children and materialize rows from the ranges. */
  staticChildrenOnly?: boolean;
}

export interface CompilerHostMixedRanges {
  kind: "mixed-ranges";
  id: number;
  ranges: readonly CompilerMixedRange[];
  trailing: number;
  bindings?: readonly CompilerStaticRangeBinding[];
}

export type CompilerHostBlock =
  | CompilerHostConditionalRanges
  | CompilerHostKeyedRanges
  | CompilerHostMixedRanges;

export interface CompilerHostConditionalBlockProps {
  id: number;
  render(): React.ReactElement;
  test(): unknown;
  /** Logical && can produce a visible number instead of an empty branch. */
  logical?: boolean;
  truthy?: CompilerHostConditionalBranch;
  falsy?: CompilerHostConditionalBranch;
}

export interface CompilerConditionalRange {
  /** Number of static direct host siblings between this slot and the previous slot. */
  before: number;
  test(): unknown;
  /** Logical && can produce a visible number instead of an empty branch. */
  logical?: boolean;
  truthy?: CompilerHostConditionalBranch;
  falsy?: CompilerHostConditionalBranch;
}

export interface CompilerConditionalRangesBlockProps {
  id: number;
  render(): React.ReactElement;
  rootRef?: React.RefCallback<Element>;
  ranges: readonly CompilerConditionalRange[];
  /** Number of static direct host siblings after the final conditional slot. */
  trailing: number;
  bindings?: readonly CompilerStaticRangeBinding[];
}

export interface CompilerKeyedRowBinding {
  kind: "text" | "attribute" | "style";
  path: readonly number[];
  name?: string;
  /** Component state cells read by this binding, when emitted by the compiler. */
  dependencies?: readonly number[];
  /** A compiler-proven primitive value compared strictly with this row's key. */
  identityTarget?: {
    dependency: number;
    read(): unknown;
  };
  /** A compiler-proven native Set whose members are compared with this row's key. */
  membershipTarget?: {
    dependency: number;
    read(): unknown;
  };
  /** A compiler-proven native Map whose values are read with this row's key. */
  mapLookupTarget?: {
    dependency: number;
    read(): unknown;
  };
  read(item: unknown, index: number): unknown;
}

export interface CompilerKeyedRowsBlockProps {
  /** Receives the container when the rows block is the component's root element. */
  rootRef?: React.RefCallback<Element>;
  id: number;
  render(
    event: (
      item: unknown,
      index: number,
      eventId: number,
    ) => React.EventHandler<React.SyntheticEvent>,
    conditional: (
      item: unknown,
      index: number,
      conditionalId: number,
      render: (item: unknown, index: number) => React.ReactNode,
    ) => React.ReactNode,
  ): React.ReactElement;
  items(): Iterable<unknown> | null | undefined;
  /** Complete component-state dependencies used anywhere inside this boundary. */
  dependencies?: readonly number[];
  /** State cells that can change the row collection or its key projection. */
  structureDependencies?: readonly number[];
  /** Direct state cell supplying items, eligible for compiler-emitted update hints. */
  collectionDependency?: number;
  /** Compiler proof that shifted row indexes are not observed by this boundary. */
  filterIndexIndependent?: boolean;
  /** Compiler proof that prepending cannot expose shifted indexes to existing rows. */
  prependIndexIndependent?: boolean;
  /** Compiler proof that a known-position insert cannot expose shifted row indexes. */
  positionIndexIndependent?: boolean;
  /** Compiler proof that reordering cannot expose changed row indexes. */
  reorderIndexIndependent?: boolean;
  rowKey(item: unknown, index: number): React.Key;
  create(item: unknown, index: number): CompilerKeyedRowElement;
  bindings: readonly CompilerKeyedRowBinding[];
  events?: readonly CompilerKeyedRowEvent[];
  /** Route compiler-proven bubbling row events through the stable React container. */
  delegateEvents?: boolean;
  /**
   * Rows whose only non-delegatable event is onChange. React derives onChange from each row's
   * own fiber, so these rows stay React-owned under React DOM; a compiled root, which maps
   * onChange to native events itself, delegates them.
   */
  delegateEventsWithoutReact?: boolean;
  conditionals?: readonly CompilerKeyedRowConditional[];
  /** Row descriptors contain compiler-owned nested host scopes. */
  hostBlocks?: boolean;
  /**
   * Compiler proof that every value differing between rows is a binding, so a
   * row can be cloned from one already built with its bindings reapplied.
   */
  cloneRows?: boolean;
  /** Compiler-emitted lookup sharing plain-row binding path prefixes. */
  targets?: (root: Element) => (Element | null)[];
}

export interface CompilerKeyedRange {
  /** Number of static direct host siblings between this range and the previous range. */
  before: number;
  items(): Iterable<unknown> | null | undefined;
  rowKey(item: unknown, index: number): React.Key;
  create(item: unknown, index: number): CompilerKeyedRowElement;
  bindings: readonly CompilerKeyedRowBinding[];
  /** Compiler-proven bubbling row events, delegated to the ranges container. */
  events?: readonly CompilerKeyedRowEvent[];
}

/** Returns a row's React handler on React-owned paths, or nothing when the container delegates. */
export type CompilerKeyedRangeRowEvent = (
  item: unknown,
  index: number,
  eventId: number,
  rangeIndex: number,
) => React.EventHandler<React.SyntheticEvent> | undefined;

export type CompilerMixedRange =
  | ({ kind: "conditional" } & CompilerConditionalRange)
  | ({ kind: "keyed" } & CompilerKeyedRange);

export interface CompilerMixedRangesBlockProps {
  id: number;
  render(): React.ReactElement;
  create(): CompilerHostElement;
  rootRef?: React.RefCallback<Element>;
}

export interface CompilerKeyedRangesBlockProps {
  id: number;
  render(rowEvent?: CompilerKeyedRangeRowEvent): React.ReactElement;
  /** Route row events of every range through the stable container. */
  delegateEvents?: boolean;
  /**
   * Route row events through the container only on a root without React DOM, which maps
   * onChange to native events itself. Under React DOM, React renders the rows.
   */
  delegateEventsWithoutReact?: boolean;
  rootRef?: React.RefCallback<Element>;
  ranges: readonly CompilerKeyedRange[];
  /** Number of static direct host siblings after the final keyed range. */
  trailing: number;
  bindings?: readonly CompilerStaticRangeBinding[];
}

export interface CompilerComponentBlockProps {
  id: number;
  render(): React.ReactNode;
}

export interface CompilerBlockRuntime {
  Conditional: React.ComponentType<CompilerConditionalBlockProps>;
  HostConditional: React.ComponentType<CompilerHostConditionalBlockProps>;
  ConditionalRanges: React.ComponentType<CompilerConditionalRangesBlockProps>;
  KeyedList: React.ComponentType<CompilerKeyedListBlockProps>;
  KeyedRows: React.ComponentType<CompilerKeyedRowsBlockProps>;
  KeyedRanges: React.ComponentType<CompilerKeyedRangesBlockProps>;
  MixedRanges: React.ComponentType<CompilerMixedRangesBlockProps>;
  Component: React.ComponentType<CompilerComponentBlockProps>;
  /** A binding target's ref, which also sets the element's useRef object when it has one. */
  target(id: number, ref?: { current: unknown }): React.RefCallback<Element>;
  /**
   * Runs a component's changed effects after a commit (given its effect list), or cleans them all
   * up (without one). Only components with effects carry this runtime.
   */
  effects?(component: object, effects?: CompilerEffectList): void;
}

export type CompilerBinding<Props> =
  | CompilerTextBinding<Props>
  | CompilerAttributeBinding<Props>
  | CompilerStyleBinding<Props>
  | CompilerConditionalBlockBinding;

export interface CompiledComponentDefinition<Props> {
  displayName: string;
  /** Scheduler selected by the compiler. Hand-authored definitions default to `static`. */
  reactivity?: CompilerRuntimeReactivity;
  /** Stable development-only identity used to preserve state across compatible refreshes. */
  hmrId?: string;
  /** Changes when the compiler-owned state layout is no longer refresh-compatible. */
  stateSignature?: string;
  initialize(props: Props): readonly unknown[];
  /**
   * Compiler-emitted flat prop reads. Primitive values can share the local
   * dependency graph; identity-bearing values retain normal React rendering.
   */
  readProps?(props: Props): readonly unknown[];
  render(
    props: Props,
    state: readonly CompilerCell[],
    blocks: CompilerBlockRuntime,
  ): React.ReactElement;
  bindings: readonly CompilerBinding<Props>[];
  /**
   * The component's useEffect and useLayoutEffect calls, evaluated in its render scope after each
   * committed update: each callback with its dependency values (undefined runs it every time) and
   * whether it is a layout effect.
   */
  effects?(props: Props, state: readonly CompilerCell[]): CompilerEffectList;
}

type CompilerEffectList = ReadonlyArray<
  readonly [() => unknown, readonly unknown[] | undefined, boolean?]
>;

interface CompilerEffectState {
  dependencies: readonly unknown[] | undefined;
  cleanup: (() => void) | undefined;
  layout: boolean;
}

interface CompiledDefinitionReference<Props> {
  current: CompiledComponentDefinition<Props>;
}

interface CompilerHmrRegistryEntry {
  component: React.ComponentType<unknown>;
  definition: CompiledDefinitionReference<unknown>;
  refreshListeners: Set<() => void>;
  stateSignature: string;
  runtimeSignature: string;
}

type CompilerHmrRegistry = Map<string, CompilerHmrRegistryEntry>;

function getCompilerHmrRegistry(): CompilerHmrRegistry {
  const registryKey = Symbol.for("@farm.js/react/compiler-hmr-registry");
  const globalTarget = globalThis as typeof globalThis & Record<symbol, unknown>;
  const existing = globalTarget[registryKey];
  if (existing instanceof Map) return existing as CompilerHmrRegistry;
  const registry: CompilerHmrRegistry = new Map();
  globalTarget[registryKey] = registry;
  return registry;
}

function renderTextValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length === 1 ? renderTextValue(value[0]) : value.map(renderTextValue).join("");
  }
  if (value === null || value === undefined || typeof value === "boolean") return "";
  return String(value);
}

function isCompilerPrimitive(value: unknown): boolean {
  if (value === null) return true;
  const kind = typeof value;
  return (
    kind === "string" ||
    kind === "number" ||
    kind === "boolean" ||
    kind === "bigint" ||
    kind === "undefined"
  );
}

function findBindingTarget(
  root: Element,
  path: readonly number[],
  blockRoots: ReadonlySet<Element>,
): Element | null {
  let current: Element | null = root;
  for (const index of path) {
    if (!current) return null;
    current = [...current.children].filter((child) => !blockRoots.has(child))[index] || null;
  }
  return current;
}

const UNITLESS_STYLE_PROPERTIES = new Set([
  "animationIterationCount",
  "aspectRatio",
  "borderImageOutset",
  "borderImageSlice",
  "borderImageWidth",
  "boxFlex",
  "boxFlexGroup",
  "boxOrdinalGroup",
  "columnCount",
  "columns",
  "flex",
  "flexGrow",
  "flexNegative",
  "flexOrder",
  "flexPositive",
  "flexShrink",
  "fontWeight",
  "gridArea",
  "gridColumn",
  "gridColumnEnd",
  "gridColumnSpan",
  "gridColumnStart",
  "gridRow",
  "gridRowEnd",
  "gridRowSpan",
  "gridRowStart",
  "lineClamp",
  "lineHeight",
  "opacity",
  "order",
  "orphans",
  "scale",
  "tabSize",
  "widows",
  "zIndex",
  "zoom",
  "fillOpacity",
  "floodOpacity",
  "stopOpacity",
  "strokeDasharray",
  "strokeDashoffset",
  "strokeMiterlimit",
  "strokeOpacity",
  "strokeWidth",
]);

function unprefixedStyleName(name: string): string {
  const unprefixed = name.replace(/^(?:Webkit|Moz|ms|O)(?=[A-Z])/, "");
  return unprefixed ? unprefixed[0].toLowerCase() + unprefixed.slice(1) : name;
}

function isHtmlOrSvgElement(element: Element): element is HTMLElement | SVGElement {
  const view = element.ownerDocument.defaultView;
  return Boolean(
    view && (element instanceof view.HTMLElement || element instanceof view.SVGElement),
  );
}

function isInputElement(element: Element): element is HTMLInputElement {
  const view = element.ownerDocument.defaultView;
  return Boolean(view && element instanceof view.HTMLInputElement);
}

function isTextAreaElement(element: Element): element is HTMLTextAreaElement {
  const view = element.ownerDocument.defaultView;
  return Boolean(view && element instanceof view.HTMLTextAreaElement);
}

function isSelectElement(element: Element): element is HTMLSelectElement {
  const view = element.ownerDocument.defaultView;
  return Boolean(view && element instanceof view.HTMLSelectElement);
}

function isOptionElement(element: Element): element is HTMLOptionElement {
  const view = element.ownerDocument.defaultView;
  return Boolean(view && element instanceof view.HTMLOptionElement);
}

function isSelectableTextControl(
  element: Element | null | undefined,
): element is SelectableTextControl {
  return Boolean(element && (isInputElement(element) || isTextAreaElement(element)));
}

function updateStyle(element: Element, name: string, value: unknown): void {
  if (!isHtmlOrSvgElement(element)) return;
  const customProperty = name.startsWith("--");
  let nextValue = "";
  if (value !== null && value !== undefined && typeof value !== "boolean" && value !== "") {
    nextValue =
      typeof value === "number" &&
      value !== 0 &&
      !customProperty &&
      !UNITLESS_STYLE_PROPERTIES.has(unprefixedStyleName(name))
        ? `${value}px`
        : String(value).trim();
  }

  if (customProperty || name.includes("-")) {
    element.style.setProperty(name, nextValue);
  } else {
    (element.style as unknown as Record<string, string>)[name] = nextValue;
  }
}

function updateSelectValue(element: HTMLSelectElement, value: unknown): void {
  const options = [...element.options];
  if (element.multiple) {
    const selected = new Set(
      (Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]).map(
        String,
      ),
    );
    for (const option of options) option.selected = selected.has(option.value);
    return;
  }

  const selectedValue = value === null || value === undefined ? "" : String(value);
  let fallback: HTMLOptionElement | undefined;
  for (const option of options) {
    if (!option.disabled && !fallback) fallback = option;
    if (option.value === selectedValue) {
      option.selected = true;
      return;
    }
  }
  if (fallback) fallback.selected = true;
}

function compilerAttributeName(name: string): string {
  return name === "className" ? "class" : name === "htmlFor" ? "for" : name;
}

// The value and checked state compiled code last gave each controlled field. A compiled root puts
// them back after a change event, as React DOM restores controlled fields from their props.
const compilerControlledValues = /* @__PURE__ */ new WeakMap<Element, unknown>();
const compilerControlledChecked = /* @__PURE__ */ new WeakMap<Element, unknown>();

function recordControlledField(
  fields: WeakMap<Element, unknown>,
  element: Element,
  name: string,
  value: unknown,
): void {
  // React treats a null or undefined value or checked prop as uncontrolled.
  if (value == null) fields.delete(element);
  else fields.set(element, value);
  // React DOM puts a controlled field back from the props it keeps on the element (under
  // "__reactProps$" and a random suffix) when a field event ends. A binding that patched the field
  // outside a React render left those props behind, so a handler that refused an edit would get
  // an older value back: carry the new one into them. A field compiled code renders alone (a
  // compiled root) has none. Development builds freeze them, so they are replaced, as React does.
  const node = element as unknown as Record<string, object>;
  const key = Object.keys(node).find((candidate) => candidate.startsWith("__reactProps$"));
  if (key) node[key] = { ...node[key], [name]: value };
}

function updateAttribute(element: Element, name: string, value: unknown): void {
  const attributeName = compilerAttributeName(name);
  const stringifiesBoolean = attributeName.startsWith("data-") || attributeName.startsWith("aria-");

  if (name === "value" && (isInputElement(element) || isTextAreaElement(element))) {
    recordControlledField(compilerControlledValues, element, name, value);
    const nextValue = value === null || value === undefined ? "" : String(value);
    if (element.value !== nextValue) element.value = nextValue;
    // React synchronizes controlled input values with the native reset baseline.
    // React 18 to 19.2 defer this to blur for a focused number input, to preserve
    // in-progress editing; React 19.3 syncs it while focused too.
    // React keeps a textarea's default value (its text content) in step with its value too.
    if (
      value != null &&
      (isTextAreaElement(element) ||
        (isInputElement(element) &&
          (element.type !== "number" ||
            element.ownerDocument.activeElement !== element ||
            !/^(18|19\.[0-2])\./.test(React.version)))) &&
      element.defaultValue !== nextValue
    ) {
      element.defaultValue = nextValue;
    }
    return;
  }

  if (name === "value" && isSelectElement(element)) {
    recordControlledField(compilerControlledValues, element, name, value);
    updateSelectValue(element, value);
    return;
  }

  if (name === "checked" && isInputElement(element)) {
    recordControlledField(compilerControlledChecked, element, name, value);
    element.checked = Boolean(value);
    return;
  }

  if (name === "selected" && isOptionElement(element)) {
    element.selected = Boolean(value);
    return;
  }

  if (name === "disabled" && "disabled" in element) {
    (element as HTMLButtonElement).disabled = Boolean(value);
    return;
  }

  if (value === null || value === undefined || (value === false && !stringifiesBoolean)) {
    element.removeAttribute(attributeName);
  } else if (value === true && !stringifiesBoolean) {
    element.setAttribute(attributeName, "");
  } else {
    element.setAttribute(attributeName, compilerAttributeValue(element, name, String(value)));
  }
}

// React's sanitizeURL: a URL may start with C0 controls or spaces, and the
// parser drops tabs and newlines anywhere, so all of these still mean javascript:.
const JAVASCRIPT_URL =
  // oxlint-disable-next-line no-control-regex
  /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;
// React 19 replaces these URLs; React 18 only warns and writes them.
const BLOCKS_JAVASCRIPT_URLS = Number.parseInt(React.version, 10) > 18;

/**
 * The string React writes for a host prop: the same props React 19 runs
 * through sanitizeURL (custom elements are left alone, as React does).
 */
function compilerAttributeValue(element: Element, name: string, value: string): string {
  if (
    !BLOCKS_JAVASCRIPT_URLS ||
    (name !== "href" &&
      name !== "src" &&
      name !== "action" &&
      name !== "formAction" &&
      name !== "data")
  ) {
    return value;
  }
  const tag = element.localName;
  return (name !== "data" || tag === "object") && !tag.includes("-") && JAVASCRIPT_URL.test(value)
    ? "javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')"
    : value;
}

type CompilerBlockRefresh = (afterCommit?: () => void, dirtyState?: ReadonlySet<number>) => void;

export interface CompilerRuntimeFeatureOwner {
  setRoot(id: number, root: Element | null, expectedRoot?: Element | null): void;
  subscribe(id: number, refresh: CompilerBlockRefresh): () => void;
  /** Opaque identity used to detect compatible definition replacement. */
  getDefinitionVersion?(): unknown;
}

export interface CompilerRuntimeFeature {
  /** Stable identity used by Fast Refresh compatibility checks. */
  name: string;
  create(owner: CompilerRuntimeFeatureOwner): Partial<CompilerBlockRuntime>;
}

interface ConditionalBlockOwner {
  setRoot(id: number, root: Element | null, expectedRoot?: Element | null): void;
  subscribe(id: number, refresh: CompilerBlockRefresh): () => void;
}

function createConditionalBlockComponent(
  owner: ConditionalBlockOwner,
): React.ComponentType<CompilerConditionalBlockProps> {
  class FarmConditionalBlock extends React.Component<CompilerConditionalBlockProps> {
    static displayName = "FarmCompiledConditionalBlock";

    private unsubscribe: (() => void) | undefined;
    private root: Element | null = null;
    private rootId: number | undefined;

    private captureRoot = (root: Element | null) => {
      const previousRoot = this.root;
      const previousId = this.rootId;
      this.root = root;
      if (!root) {
        if (previousId !== undefined) owner.setRoot(previousId, null, previousRoot);
        this.rootId = undefined;
        return;
      }
      owner.setRoot(this.props.id, root);
      this.rootId = this.props.id;
    };

    private refresh = (afterCommit?: () => void) => {
      this.forceUpdate(afterCommit);
    };

    private subscribe(): void {
      this.unsubscribe = owner.subscribe(this.props.id, this.refresh);
    }

    componentDidMount(): void {
      this.subscribe();
    }

    componentDidUpdate(previous: CompilerConditionalBlockProps): void {
      if (previous.id === this.props.id) return;
      this.unsubscribe?.();
      if (this.root && this.rootId !== this.props.id) {
        if (this.rootId !== undefined) owner.setRoot(this.rootId, null, this.root);
        owner.setRoot(this.props.id, this.root);
        this.rootId = this.props.id;
      }
      this.subscribe();
    }

    componentWillUnmount(): void {
      this.unsubscribe?.();
      // React 18 lifecycle replay keeps refs attached; captureRoot owns deregistration.
    }

    render(): React.ReactNode {
      const node = this.props.render();
      if (!React.isValidElement(node)) {
        if (
          node === null ||
          node === undefined ||
          typeof node === "boolean" ||
          typeof node === "string" ||
          typeof node === "number" ||
          typeof node === "bigint"
        ) {
          return node;
        }
        throw new TypeError(
          `Compiled conditional block ${this.props.id} must return one host element or an empty value.`,
        );
      }
      if (typeof node.type !== "string") {
        throw new TypeError(
          `Compiled conditional block ${this.props.id} must return one host element.`,
        );
      }
      return React.cloneElement(node, {
        ref: this.captureRoot,
      } as React.Attributes);
    }
  }

  return FarmConditionalBlock;
}

function createKeyedListBlockComponent(
  owner: Pick<ConditionalBlockOwner, "subscribe">,
): React.ComponentType<CompilerKeyedListBlockProps> {
  class FarmKeyedListBlock extends React.Component<CompilerKeyedListBlockProps> {
    static displayName = "FarmCompiledKeyedListBlock";

    private unsubscribe: (() => void) | undefined;

    private refresh = (afterCommit?: () => void) => {
      this.forceUpdate(afterCommit);
    };

    private subscribe(): void {
      this.unsubscribe = owner.subscribe(this.props.id, this.refresh);
    }

    componentDidMount(): void {
      this.subscribe();
    }

    componentDidUpdate(previous: CompilerKeyedListBlockProps): void {
      if (previous.id === this.props.id) return;
      this.unsubscribe?.();
      this.subscribe();
    }

    componentWillUnmount(): void {
      this.unsubscribe?.();
    }

    render(): React.ReactNode {
      return this.props.render();
    }
  }

  return FarmKeyedListBlock;
}

interface CompilerHostInstance {
  element: Element;
  values: unknown[];
  scope?: CompilerHostTreeScope;
}

function isCompilerHostElement(value: unknown): value is CompilerHostElement {
  return (
    typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "element"
  );
}

/**
 * When React creates a controlled field it also sets its defaults, so the value and checked
 * attributes match and a form reset returns to the initial value. Later updates leave
 * defaultChecked alone, as React does.
 */
// Runs after updateAttribute, as React sets a new field's value before its default: assigning a
// changed value moves the caret to the end, which an earlier default would leave at the start.
function initializeFieldDefault(element: Element, name: string, value: unknown): void {
  if (
    name === "value" &&
    value != null &&
    (isInputElement(element) || isTextAreaElement(element))
  ) {
    element.defaultValue = String(value);
  } else if (name === "checked" && isInputElement(element)) {
    element.defaultChecked = Boolean(value);
  }
}

function createCompilerHostElement(document: Document, descriptor: CompilerHostElement): Element {
  const element = document.createElement(descriptor.tag);
  for (const attribute of descriptor.attributes) {
    updateAttribute(element, attribute.name, attribute.value);
    initializeFieldDefault(element, attribute.name, attribute.value);
  }
  for (const style of descriptor.styles) updateStyle(element, style.name, style.value);
  const appendChild = (child: unknown): void => {
    if (Array.isArray(child)) {
      for (const nested of child) appendChild(nested);
      return;
    }
    if (isCompilerHostElement(child)) {
      element.append(createCompilerHostElement(document, child));
      return;
    }
    const text = renderTextValue(child);
    if (text) element.append(document.createTextNode(text));
  };
  for (const child of materializeCompilerHostChildren(descriptor)) appendChild(child);
  // Select options and textarea text must exist before their controlled value
  // is finalized. Reapplying is harmless for other attributes and avoids a
  // transient/default selection becoming the compiled branch's final state.
  for (const attribute of descriptor.attributes) {
    if (attribute.name === "value" && (isSelectElement(element) || isTextAreaElement(element))) {
      updateAttribute(element, attribute.name, attribute.value);
    }
  }
  return element;
}

function matchesCompilerHostElement(
  element: Element,
  descriptor: CompilerHostElement,
  opaquePaths: ReadonlySet<string> = new Set(),
  path: readonly number[] = [],
): boolean {
  if (element.tagName.toLowerCase() !== descriptor.tag.toLowerCase()) return false;
  if (opaquePaths.has(path.join(".")) || descriptor.block) return true;
  const expectedChildren = flattenCompilerHostElements(descriptor.children);
  if (element.children.length !== expectedChildren.length) return false;
  return expectedChildren.every((child, index) =>
    matchesCompilerHostElement(element.children[index], child, opaquePaths, [...path, index]),
  );
}

function flattenCompilerHostElements(children: readonly unknown[]): CompilerHostElement[] {
  const elements: CompilerHostElement[] = [];
  const visit = (child: unknown): void => {
    if (Array.isArray(child)) {
      for (const nested of child) visit(nested);
    } else if (isCompilerHostElement(child)) {
      elements.push(child);
    }
  };
  for (const child of children) visit(child);
  return elements;
}

function materializeCompilerHostChildren(descriptor: CompilerHostElement): readonly unknown[] {
  const block = descriptor.block;
  if (block?.kind !== "keyed-ranges" || !block.staticChildrenOnly) {
    return descriptor.children;
  }
  const staticChildren = flattenCompilerHostElements(descriptor.children);
  const children: CompilerHostElement[] = [];
  let cursor = 0;
  for (const range of block.ranges) {
    children.push(...staticChildren.slice(cursor, cursor + range.before));
    cursor += range.before;
    const items = materializeIterable(range.items());
    children.push(...items.map((item, index) => range.create(item, index)));
  }
  children.push(...staticChildren.slice(cursor, cursor + block.trailing));
  return children;
}

function collectActiveCompilerHostBlockIds(
  descriptor: CompilerHostElement,
  ids: Set<number>,
): void {
  for (const child of flattenCompilerHostElements(materializeCompilerHostChildren(descriptor))) {
    collectActiveCompilerHostBlockIds(child, ids);
  }
  const block = descriptor.block;
  if (!block) return;
  ids.add(block.id);
}

function reconcileCompilerFallbackSubscriptions(
  owner: Pick<ConditionalBlockOwner, "subscribe">,
  subscriptions: Map<number, () => void>,
  ids: ReadonlySet<number>,
  refresh: CompilerBlockRefresh,
): void {
  for (const [id, unsubscribe] of subscriptions) {
    if (ids.has(id)) continue;
    unsubscribe();
    subscriptions.delete(id);
  }
  for (const id of ids) {
    if (!subscriptions.has(id)) subscriptions.set(id, owner.subscribe(id, refresh));
  }
}

function clearCompilerFallbackSubscriptions(subscriptions: Map<number, () => void>): void {
  for (const unsubscribe of subscriptions.values()) unsubscribe();
  subscriptions.clear();
}

/**
 * React can preserve a fallback subtree only while every mounted keyed range has
 * an unambiguous identity. Inspect the complete live descriptor because nested
 * row instances may own different blocks or keys than the first row.
 */
function hasUnsafeCompilerFallbackKeys(descriptor: CompilerHostElement): boolean {
  const visitKeyedRange = (range: CompilerKeyedRange): boolean => {
    const items = materializeIterable(range.items());
    const keys = items.map((item, index) => keyedRowIdentity(range.rowKey(item, index)));
    if (new Set(keys).size !== keys.length) return true;
    return items.some((item, index) => visit(range.create(item, index)));
  };
  const visit = (current: CompilerHostElement): boolean => {
    for (const child of flattenCompilerHostElements(current.children)) {
      if (visit(child)) return true;
    }
    const block = current.block;
    if (!block) return false;
    if (block.kind === "conditional-ranges") {
      for (const range of block.ranges) {
        const selection = hostConditionalSelection(range);
        if (selection.kind === "branch" && visit(selection.branch.create())) return true;
      }
      return false;
    }
    if (block.kind === "keyed-ranges") {
      return block.ranges.some(visitKeyedRange);
    }
    for (const range of block.ranges) {
      if (range.kind === "keyed") {
        if (visitKeyedRange(range)) return true;
        continue;
      }
      const selection = hostConditionalSelection(range);
      if (selection.kind === "branch" && visit(selection.branch.create())) return true;
    }
    return false;
  };

  try {
    return visit(descriptor);
  } catch {
    // Reading an iterable, key, or nested descriptor must be proven safe before
    // React is allowed to reuse the existing fallback subtree.
    return true;
  }
}

function findCompilerHostTarget(root: Element, path: readonly number[]): Element | null {
  let current: Element | null = root;
  // Walking siblings avoids materializing a live HTMLCollection per step.
  for (const index of path) {
    current = current && current.firstElementChild;
    for (let step = 0; step < index && current; step += 1) current = current.nextElementSibling;
  }
  return current;
}

const UNSET_STATIC_RANGE_BINDING = Symbol("unset static range binding");

function normalizedStaticRangeBindingValue(
  binding: CompilerStaticRangeBinding,
  value: unknown,
): unknown {
  return binding.kind === "text" ? renderTextValue(value) : value;
}

function applyStaticRangeBindings(
  bindings: readonly CompilerStaticRangeBinding[] | undefined,
  segments: readonly (readonly Element[])[],
  values: unknown[],
): boolean {
  const activeBindings = bindings || [];
  const targets: Element[] = [];
  for (let index = 0; index < activeBindings.length; index += 1) {
    const binding = activeBindings[index];
    if (
      !Number.isSafeInteger(binding.segment) ||
      binding.segment < 0 ||
      !Number.isSafeInteger(binding.sibling) ||
      binding.sibling < 0
    ) {
      return false;
    }
    const sibling = segments[binding.segment]?.[binding.sibling];
    const target = sibling && findCompilerHostTarget(sibling, binding.path);
    if (
      !target ||
      (binding.kind !== "text" &&
        ((binding.kind !== "style" && binding.kind !== "attribute") || !binding.name))
    ) {
      return false;
    }
    targets[index] = target;
  }

  const initializesValues = values.length === 0 && activeBindings.length > 0;
  if (!initializesValues && values.length !== activeBindings.length) return false;

  const nextValues: unknown[] = [];
  for (let index = 0; index < activeBindings.length; index += 1) {
    const binding = activeBindings[index];
    nextValues[index] = normalizedStaticRangeBindingValue(binding, binding.read());
  }

  for (let index = 0; index < activeBindings.length; index += 1) {
    const binding = activeBindings[index];
    const value = nextValues[index];
    const previous = initializesValues ? UNSET_STATIC_RANGE_BINDING : values[index];
    if (Object.is(previous, value)) continue;
    values[index] = value;
    const target = targets[index];
    if (binding.kind === "text") {
      target.textContent = value as string;
    } else if (binding.kind === "style") {
      updateStyle(target, binding.name!, value);
    } else {
      updateAttribute(target, binding.name!, value);
    }
  }
  return true;
}

interface CompilerKeyedRowInstance extends CompilerHostInstance {
  key: KeyedRowKey;
  /** Binding targets of a cloneRows row, whose structure never changes. */
  targets?: Element[];
  item: unknown;
  index: number;
  conditionalValues: ReadonlyMap<number, readonly unknown[]>;
}

interface CompilerKeyedRollingWindowDelta {
  readonly added: readonly CompilerKeyedRowInstance[];
  readonly removedKeys: readonly KeyedRowKey[];
}

const COMPILER_KEYED_ROLLING_WINDOW_DELTAS = /* @__PURE__ */ new WeakMap<
  object,
  CompilerKeyedRollingWindowDelta
>();

const COMPILER_KEYED_APPEND_DELTAS = /* @__PURE__ */ new WeakMap<
  object,
  readonly CompilerKeyedRowInstance[]
>();

function keyedRowInstancesByKey(
  instances: readonly CompilerKeyedRowInstance[],
): Map<KeyedRowKey, CompilerKeyedRowInstance> {
  return new Map(instances.map((instance) => [instance.key, instance]));
}

interface CompilerKeyedIdentityTargetSnapshot {
  eligible: boolean;
  key?: KeyedRowKey;
}

interface CompilerKeyedMembershipTargetSnapshot {
  eligible: boolean;
  values?: ReadonlySet<unknown>;
  previous?: CompilerKeyedMembershipTargetSnapshot;
  changes?: ReadonlyMap<unknown, boolean>;
  sourceToken?: object;
  targetedKeys?: ReadonlySet<KeyedRowKey>;
  depth?: number;
}

interface CompilerKeyedMapLookupTargetSnapshot {
  eligible: boolean;
  values?: ReadonlyMap<unknown, unknown>;
  previous?: CompilerKeyedMapLookupTargetSnapshot;
  changes?: ReadonlyMap<unknown, CompilerKeyedMapLookupValue>;
  sourceToken?: object;
  targetedKeys?: ReadonlySet<KeyedRowKey>;
  depth?: number;
}

interface CompilerKeyedMapLookupValue {
  present: boolean;
  value?: unknown;
}

const UNSET_KEYED_ROW_BINDING = Symbol("unset interactive keyed-row binding");

// Beyond this many changed positions a reorder takes the complete reconcile.
const KEYED_ROWS_MAX_MOVED = 64;

/**
 * The identity a keyed row is stored under. React compares keys as strings, so `1` and `"1"` are
 * the same key; numbers stay numbers here, and a string that is exactly a number's canonical
 * spelling maps to that number. Number identities skip a string conversion per row and make the
 * row maps' lookups cheaper, which keyed reconciliation does once per row on every update.
 */
type KeyedRowKey = string | number;

function keyedRowIdentity(key: unknown): KeyedRowKey {
  if (typeof key === "number") return key;
  const text = String(key);
  const first = text.charCodeAt(0);
  // Only digits, "-", "I"nfinity and "N"aN can start a canonical number spelling.
  if ((first >= 48 && first <= 57) || first === 45 || first === 73 || first === 78) {
    const number = Number(text);
    if (String(number) === text) return number;
  }
  return text;
}

function keyedIdentityTargetSnapshot(value: unknown): CompilerKeyedIdentityTargetSnapshot {
  const kind = typeof value;
  return value === null ||
    value === undefined ||
    kind === "string" ||
    kind === "number" ||
    kind === "bigint"
    ? { eligible: true, key: keyedRowIdentity(value) }
    : { eligible: false };
}

// Capture intrinsics at module evaluation, while allowing bundlers to omit each
// snapshot when its optional collection feature is unused.
const NATIVE_SET_PROTOTYPE = /* @__PURE__ */ (() => Set.prototype)();
const NATIVE_SET_ADD = /* @__PURE__ */ (() => Set.prototype.add)();
const NATIVE_SET_DELETE = /* @__PURE__ */ (() => Set.prototype.delete)();
const NATIVE_SET_HAS = /* @__PURE__ */ (() => Set.prototype.has)();
const NATIVE_SET_VALUES = /* @__PURE__ */ (() => Set.prototype.values)();
const KEYED_COLLECTION_SNAPSHOT_MAX_DEPTH = 64;

function materializeKeyedMembershipSnapshot(
  snapshot: CompilerKeyedMembershipTargetSnapshot,
): Set<unknown> | undefined {
  if (!snapshot.eligible) return undefined;
  if (snapshot.values) return new Set(snapshot.values);
  if (!snapshot.previous || !snapshot.changes) return undefined;
  const values = materializeKeyedMembershipSnapshot(snapshot.previous);
  if (!values) return undefined;
  for (const [key, present] of snapshot.changes) {
    if (present) NATIVE_SET_ADD.call(values, key);
    else NATIVE_SET_DELETE.call(values, key);
  }
  return values;
}

function keyedMembershipSnapshotHas(
  snapshot: CompilerKeyedMembershipTargetSnapshot,
  key: unknown,
): boolean | undefined {
  for (
    let current: CompilerKeyedMembershipTargetSnapshot | undefined = snapshot;
    current;
    current = current.previous
  ) {
    if (!current.eligible) return undefined;
    if (current.changes?.has(key)) return current.changes.get(key);
    if (current.values) return NATIVE_SET_HAS.call(current.values, key);
  }
  return undefined;
}

function keyedMembershipDeltaSnapshot(
  value: unknown,
  previous: CompilerKeyedMembershipTargetSnapshot,
): CompilerKeyedMembershipTargetSnapshot | undefined {
  if (!previous.eligible || !previous.sourceToken) return undefined;
  const target = compilerObject(value);
  if (!target) return undefined;
  const changedKeys = compilerKeyedCollectionChangedKeys(value, previous.sourceToken, "set");
  if (!changedKeys) return undefined;
  if (
    Object.getPrototypeOf(value) !== NATIVE_SET_PROTOTYPE ||
    Object.prototype.hasOwnProperty.call(value, "has") ||
    (value as Set<unknown>).has !== NATIVE_SET_HAS
  ) {
    return undefined;
  }

  const changes = new Map<unknown, boolean>();
  const targetedKeys = new Set<KeyedRowKey>();
  try {
    for (const key of changedKeys) {
      if (!keyedIdentityTargetSnapshot(key).eligible) return undefined;
      const present = NATIVE_SET_HAS.call(value as Set<unknown>, key);
      const before = keyedMembershipSnapshotHas(previous, key);
      if (before === undefined) return undefined;
      changes.set(key, present);
      if (before !== present) NATIVE_SET_ADD.call(targetedKeys, keyedRowIdentity(key));
    }
  } catch {
    return undefined;
  }
  const depth = (previous.depth || 0) + 1;
  if (depth > KEYED_COLLECTION_SNAPSHOT_MAX_DEPTH) return undefined;
  return {
    eligible: true,
    previous,
    changes,
    sourceToken: commitCompilerKeyedCollection(value),
    targetedKeys,
    depth,
  };
}

function keyedMembershipTargetSnapshot(
  value: unknown,
  previous?: CompilerKeyedMembershipTargetSnapshot,
): CompilerKeyedMembershipTargetSnapshot {
  if (previous) {
    const delta = keyedMembershipDeltaSnapshot(value, previous);
    if (delta) return delta;
  }
  if (typeof value !== "object" || value === null) return { eligible: false };
  let iterator: SetIterator<unknown>;
  try {
    iterator = NATIVE_SET_VALUES.call(value as Set<unknown>);
  } catch {
    return { eligible: false };
  }
  if (
    Object.getPrototypeOf(value) !== NATIVE_SET_PROTOTYPE ||
    Object.prototype.hasOwnProperty.call(value, "has") ||
    (value as Set<unknown>).has !== NATIVE_SET_HAS
  ) {
    return { eligible: false };
  }
  const values = new Set<unknown>();
  try {
    for (const entry of iterator) {
      if (!keyedIdentityTargetSnapshot(entry).eligible) return { eligible: false };
      NATIVE_SET_ADD.call(values, entry);
    }
  } catch {
    return { eligible: false };
  }
  return {
    eligible: true,
    values,
    sourceToken: commitCompilerKeyedCollection(value),
    depth: 0,
  };
}

function keyedMembershipChangedKeys(
  previousSnapshot: CompilerKeyedMembershipTargetSnapshot,
  nextSnapshot: CompilerKeyedMembershipTargetSnapshot,
): Set<KeyedRowKey> {
  if (nextSnapshot.targetedKeys) return new Set(nextSnapshot.targetedKeys);
  const previous = materializeKeyedMembershipSnapshot(previousSnapshot);
  const next = materializeKeyedMembershipSnapshot(nextSnapshot);
  const keys = new Set<KeyedRowKey>();
  if (!previous || !next) return keys;
  for (const value of previous) {
    if (!NATIVE_SET_HAS.call(next, value)) NATIVE_SET_ADD.call(keys, keyedRowIdentity(value));
  }
  for (const value of next) {
    if (!NATIVE_SET_HAS.call(previous, value)) NATIVE_SET_ADD.call(keys, keyedRowIdentity(value));
  }
  return keys;
}

const NATIVE_MAP_PROTOTYPE = /* @__PURE__ */ (() => Map.prototype)();
const NATIVE_MAP_GET = /* @__PURE__ */ (() => Map.prototype.get)();
const NATIVE_MAP_HAS = /* @__PURE__ */ (() => Map.prototype.has)();
const NATIVE_MAP_SET = /* @__PURE__ */ (() => Map.prototype.set)();
const NATIVE_MAP_DELETE = /* @__PURE__ */ (() => Map.prototype.delete)();
const NATIVE_MAP_ENTRIES = /* @__PURE__ */ (() => Map.prototype.entries)();

function isSafeKeyedMapLookupValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  );
}

function materializeKeyedMapLookupSnapshot(
  snapshot: CompilerKeyedMapLookupTargetSnapshot,
): Map<unknown, unknown> | undefined {
  if (!snapshot.eligible) return undefined;
  if (snapshot.values) return new Map(snapshot.values);
  if (!snapshot.previous || !snapshot.changes) return undefined;
  const values = materializeKeyedMapLookupSnapshot(snapshot.previous);
  if (!values) return undefined;
  for (const [key, entry] of snapshot.changes) {
    if (entry.present) NATIVE_MAP_SET.call(values, key, entry.value);
    else NATIVE_MAP_DELETE.call(values, key);
  }
  return values;
}

function keyedMapLookupSnapshotValue(
  snapshot: CompilerKeyedMapLookupTargetSnapshot,
  key: unknown,
): CompilerKeyedMapLookupValue | undefined {
  for (
    let current: CompilerKeyedMapLookupTargetSnapshot | undefined = snapshot;
    current;
    current = current.previous
  ) {
    if (!current.eligible) return undefined;
    const changed = current.changes?.get(key);
    if (changed) return changed;
    if (current.values) {
      const present = NATIVE_MAP_HAS.call(current.values, key);
      return {
        present,
        ...(present ? { value: NATIVE_MAP_GET.call(current.values, key) } : {}),
      };
    }
  }
  return undefined;
}

function keyedMapLookupDeltaSnapshot(
  value: unknown,
  previous: CompilerKeyedMapLookupTargetSnapshot,
): CompilerKeyedMapLookupTargetSnapshot | undefined {
  if (!previous.eligible || !previous.sourceToken) return undefined;
  const target = compilerObject(value);
  if (!target) return undefined;
  const changedKeys = compilerKeyedCollectionChangedKeys(value, previous.sourceToken, "map");
  if (!changedKeys) return undefined;
  if (
    Object.getPrototypeOf(value) !== NATIVE_MAP_PROTOTYPE ||
    Object.prototype.hasOwnProperty.call(value, "get") ||
    (value as Map<unknown, unknown>).get !== NATIVE_MAP_GET
  ) {
    return undefined;
  }

  const changes = new Map<unknown, CompilerKeyedMapLookupValue>();
  const targetedKeys = new Set<KeyedRowKey>();
  try {
    for (const key of changedKeys) {
      if (!keyedIdentityTargetSnapshot(key).eligible) return undefined;
      const present = NATIVE_MAP_HAS.call(value as Map<unknown, unknown>, key);
      const entry = present ? NATIVE_MAP_GET.call(value as Map<unknown, unknown>, key) : undefined;
      if (present && !isSafeKeyedMapLookupValue(entry)) return undefined;
      const before = keyedMapLookupSnapshotValue(previous, key);
      if (!before) return undefined;
      changes.set(key, { present, ...(present ? { value: entry } : {}) });
      if (before.present !== present || !Object.is(before.value, entry)) {
        NATIVE_SET_ADD.call(targetedKeys, keyedRowIdentity(key));
      }
    }
  } catch {
    return undefined;
  }
  const depth = (previous.depth || 0) + 1;
  if (depth > KEYED_COLLECTION_SNAPSHOT_MAX_DEPTH) return undefined;
  return {
    eligible: true,
    previous,
    changes,
    sourceToken: commitCompilerKeyedCollection(value),
    targetedKeys,
    depth,
  };
}

function keyedMapLookupTargetSnapshot(
  value: unknown,
  previous?: CompilerKeyedMapLookupTargetSnapshot,
): CompilerKeyedMapLookupTargetSnapshot {
  if (previous) {
    const delta = keyedMapLookupDeltaSnapshot(value, previous);
    if (delta) return delta;
  }
  if (typeof value !== "object" || value === null) return { eligible: false };
  let iterator: MapIterator<[unknown, unknown]>;
  try {
    iterator = NATIVE_MAP_ENTRIES.call(value as Map<unknown, unknown>);
  } catch {
    return { eligible: false };
  }
  if (
    Object.getPrototypeOf(value) !== NATIVE_MAP_PROTOTYPE ||
    Object.prototype.hasOwnProperty.call(value, "get") ||
    (value as Map<unknown, unknown>).get !== NATIVE_MAP_GET
  ) {
    return { eligible: false };
  }
  const values = new Map<unknown, unknown>();
  try {
    for (const [key, entry] of iterator) {
      if (!keyedIdentityTargetSnapshot(key).eligible || !isSafeKeyedMapLookupValue(entry)) {
        return { eligible: false };
      }
      NATIVE_MAP_SET.call(values, key, entry);
    }
  } catch {
    return { eligible: false };
  }
  return {
    eligible: true,
    values,
    sourceToken: commitCompilerKeyedCollection(value),
    depth: 0,
  };
}

function keyedMapLookupChangedKeys(
  previousSnapshot: CompilerKeyedMapLookupTargetSnapshot,
  nextSnapshot: CompilerKeyedMapLookupTargetSnapshot,
): Set<KeyedRowKey> {
  if (nextSnapshot.targetedKeys) return new Set(nextSnapshot.targetedKeys);
  const previous = materializeKeyedMapLookupSnapshot(previousSnapshot);
  const next = materializeKeyedMapLookupSnapshot(nextSnapshot);
  const keys = new Set<KeyedRowKey>();
  if (!previous || !next) return keys;
  for (const [key, value] of previous) {
    if (!Object.is(value, NATIVE_MAP_GET.call(next, key))) {
      NATIVE_SET_ADD.call(keys, keyedRowIdentity(key));
    }
  }
  for (const [key, value] of next) {
    if (!Object.is(value, NATIVE_MAP_GET.call(previous, key))) {
      NATIVE_SET_ADD.call(keys, keyedRowIdentity(key));
    }
  }
  return keys;
}

interface KeyedTargetSelection {
  keys: Iterable<KeyedRowKey>;
  count: number;
}

interface KeyedTargetRuntime {
  hasSafeTargets(props: CompilerKeyedRowsBlockProps, dirtyState?: ReadonlySet<number>): boolean;
  commit(props: CompilerKeyedRowsBlockProps, dirtyState?: ReadonlySet<number>): void;
  prepare(props: CompilerKeyedRowsBlockProps, bindingIndices: readonly number[]): boolean;
  select(
    props: CompilerKeyedRowsBlockProps,
    bindingIndex: number,
    dirtyState: ReadonlySet<number>,
    fallbackKeys: Iterable<KeyedRowKey>,
    fallbackCount: number,
  ): KeyedTargetSelection;
  commitPrepared(bindingIndices: readonly number[]): void;
  clear(): void;
}

type KeyedTargetKind = "identityTarget" | "membershipTarget" | "mapLookupTarget";

/** Two snapshot maps for a compiler-proven single target kind. The complete
 * runtime below remains the compatibility path for mixed and structural rows. */
function createSingleKindKeyedTargetRuntime<Snapshot extends { eligible: boolean }>(
  props: CompilerKeyedRowsBlockProps,
  kind: KeyedTargetKind,
  snapshot: (value: unknown, previous?: Snapshot) => Snapshot,
  changedKeys: (previous: Snapshot, next: Snapshot) => Set<KeyedRowKey>,
): KeyedTargetRuntime | undefined {
  if (
    !props.bindings.some(
      (binding) => binding.identityTarget || binding.membershipTarget || binding.mapLookupTarget,
    )
  )
    return undefined;
  const previous = new Map<number, Snapshot>();
  let next = new Map<number, Snapshot>();
  // A changed definition or hand-authored feature selection must fall back to
  // React before patching if it introduces an unsupported target kind.
  const compatible = (binding: CompilerKeyedRowBinding) =>
    (kind === "identityTarget" || !binding.identityTarget) &&
    (kind === "membershipTarget" || !binding.membershipTarget) &&
    (kind === "mapLookupTarget" || !binding.mapLookupTarget);
  return {
    hasSafeTargets(props, dirtyState) {
      for (const binding of props.bindings) {
        if (!compatible(binding)) return false;
        const target = binding[kind];
        if (
          kind !== "identityTarget" &&
          target &&
          (!dirtyState || dirtyState.has(target.dependency)) &&
          !snapshot(target.read()).eligible
        )
          return false;
      }
      return true;
    },
    commit(props, dirtyState) {
      if (!dirtyState) previous.clear();
      for (let index = 0; index < props.bindings.length; index++) {
        const target = props.bindings[index][kind];
        if (!target) previous.delete(index);
        else if (!dirtyState || dirtyState.has(target.dependency))
          previous.set(index, snapshot(target.read()));
      }
    },
    prepare(props, indices) {
      next = new Map();
      for (const index of indices) {
        const binding = props.bindings[index];
        if (!compatible(binding)) return false;
        const target = binding[kind];
        if (!target) continue;
        const value = snapshot(target.read(), previous.get(index));
        if (kind !== "identityTarget" && !value.eligible) return false;
        next.set(index, value);
      }
      return true;
    },
    select(props, index, dirtyState, fallbackKeys, fallbackCount) {
      const binding = props.bindings[index];
      const target = binding[kind];
      const before = previous.get(index);
      const after = next.get(index);
      if (
        target &&
        binding.dependencies?.length === 1 &&
        binding.dependencies[0] === target.dependency &&
        dirtyState.has(target.dependency) &&
        before?.eligible &&
        after?.eligible
      ) {
        const keys = changedKeys(before, after);
        return { keys, count: keys.size };
      }
      return { keys: fallbackKeys, count: fallbackCount };
    },
    commitPrepared(indices) {
      for (const index of indices) {
        const value = next.get(index);
        if (value) previous.set(index, value);
        else previous.delete(index);
      }
    },
    clear() {
      previous.clear();
      next.clear();
    },
  };
}

function createKeyedIdentityTargetRuntime(props: CompilerKeyedRowsBlockProps) {
  return createSingleKindKeyedTargetRuntime(
    props,
    "identityTarget",
    keyedIdentityTargetSnapshot,
    (previous, next) => {
      const keys = new Set<KeyedRowKey>();
      if (previous.key !== undefined) keys.add(previous.key);
      if (next.key !== undefined) keys.add(next.key);
      return keys;
    },
  );
}

function createKeyedMembershipTargetRuntime(props: CompilerKeyedRowsBlockProps) {
  return createSingleKindKeyedTargetRuntime(
    props,
    "membershipTarget",
    keyedMembershipTargetSnapshot,
    keyedMembershipChangedKeys,
  );
}

function createKeyedMapLookupTargetRuntime(props: CompilerKeyedRowsBlockProps) {
  return createSingleKindKeyedTargetRuntime(
    props,
    "mapLookupTarget",
    keyedMapLookupTargetSnapshot,
    keyedMapLookupChangedKeys,
  );
}

function createKeyedTargetRuntime(
  props: CompilerKeyedRowsBlockProps,
): KeyedTargetRuntime | undefined {
  if (
    !props.bindings.some(
      (binding) => binding.identityTarget || binding.membershipTarget || binding.mapLookupTarget,
    )
  ) {
    return undefined;
  }
  const identityTargets = new Map<number, CompilerKeyedIdentityTargetSnapshot>();
  const membershipTargets = new Map<number, CompilerKeyedMembershipTargetSnapshot>();
  const mapLookupTargets = new Map<number, CompilerKeyedMapLookupTargetSnapshot>();
  let nextIdentityTargets = new Map<number, CompilerKeyedIdentityTargetSnapshot>();
  let nextMembershipTargets = new Map<number, CompilerKeyedMembershipTargetSnapshot>();
  let nextMapLookupTargets = new Map<number, CompilerKeyedMapLookupTargetSnapshot>();

  return {
    hasSafeTargets(props, dirtyState) {
      for (const binding of props.bindings) {
        const membershipTarget = binding.membershipTarget;
        if (
          membershipTarget &&
          (!dirtyState || dirtyState.has(membershipTarget.dependency)) &&
          !keyedMembershipTargetSnapshot(membershipTarget.read()).eligible
        ) {
          return false;
        }
        const mapLookupTarget = binding.mapLookupTarget;
        if (
          mapLookupTarget &&
          (!dirtyState || dirtyState.has(mapLookupTarget.dependency)) &&
          !keyedMapLookupTargetSnapshot(mapLookupTarget.read()).eligible
        ) {
          return false;
        }
      }
      return true;
    },
    commit(props, dirtyState) {
      if (!dirtyState) {
        identityTargets.clear();
        membershipTargets.clear();
        mapLookupTargets.clear();
      }
      for (let bindingIndex = 0; bindingIndex < props.bindings.length; bindingIndex += 1) {
        const binding = props.bindings[bindingIndex];
        const identityTarget = binding.identityTarget;
        if (!identityTarget) {
          identityTargets.delete(bindingIndex);
        } else if (!dirtyState || dirtyState.has(identityTarget.dependency)) {
          identityTargets.set(bindingIndex, keyedIdentityTargetSnapshot(identityTarget.read()));
        }

        const membershipTarget = binding.membershipTarget;
        if (!membershipTarget) {
          membershipTargets.delete(bindingIndex);
        } else if (!dirtyState || dirtyState.has(membershipTarget.dependency)) {
          membershipTargets.set(
            bindingIndex,
            keyedMembershipTargetSnapshot(membershipTarget.read()),
          );
        }

        const mapLookupTarget = binding.mapLookupTarget;
        if (!mapLookupTarget) {
          mapLookupTargets.delete(bindingIndex);
        } else if (!dirtyState || dirtyState.has(mapLookupTarget.dependency)) {
          mapLookupTargets.set(bindingIndex, keyedMapLookupTargetSnapshot(mapLookupTarget.read()));
        }
      }
    },
    prepare(props, bindingIndices) {
      nextIdentityTargets = new Map();
      nextMembershipTargets = new Map();
      nextMapLookupTargets = new Map();
      for (const bindingIndex of bindingIndices) {
        const binding = props.bindings[bindingIndex];
        if (binding.identityTarget) {
          nextIdentityTargets.set(
            bindingIndex,
            keyedIdentityTargetSnapshot(binding.identityTarget.read()),
          );
        }
        if (binding.membershipTarget) {
          const snapshot = keyedMembershipTargetSnapshot(
            binding.membershipTarget.read(),
            membershipTargets.get(bindingIndex),
          );
          if (!snapshot.eligible) return false;
          nextMembershipTargets.set(bindingIndex, snapshot);
        }
        if (binding.mapLookupTarget) {
          const snapshot = keyedMapLookupTargetSnapshot(
            binding.mapLookupTarget.read(),
            mapLookupTargets.get(bindingIndex),
          );
          if (!snapshot.eligible) return false;
          nextMapLookupTargets.set(bindingIndex, snapshot);
        }
      }
      return true;
    },
    select(props, bindingIndex, dirtyState, fallbackKeys, fallbackCount) {
      const binding = props.bindings[bindingIndex];
      const identityTarget = binding.identityTarget;
      const previousIdentityTarget = identityTargets.get(bindingIndex);
      const nextIdentityTarget = nextIdentityTargets.get(bindingIndex);
      const canTargetIdentity = Boolean(
        identityTarget &&
        binding.dependencies?.length === 1 &&
        binding.dependencies[0] === identityTarget.dependency &&
        dirtyState.has(identityTarget.dependency) &&
        previousIdentityTarget?.eligible &&
        nextIdentityTarget?.eligible,
      );
      const membershipTarget = binding.membershipTarget;
      const previousMembershipTarget = membershipTargets.get(bindingIndex);
      const nextMembershipTarget = nextMembershipTargets.get(bindingIndex);
      const canTargetMembership = Boolean(
        membershipTarget &&
        binding.dependencies?.length === 1 &&
        binding.dependencies[0] === membershipTarget.dependency &&
        dirtyState.has(membershipTarget.dependency) &&
        previousMembershipTarget?.eligible &&
        nextMembershipTarget?.eligible,
      );
      const mapLookupTarget = binding.mapLookupTarget;
      const previousMapLookupTarget = mapLookupTargets.get(bindingIndex);
      const nextMapLookupTarget = nextMapLookupTargets.get(bindingIndex);
      const canTargetMapLookup = Boolean(
        mapLookupTarget &&
        binding.dependencies?.length === 1 &&
        binding.dependencies[0] === mapLookupTarget.dependency &&
        dirtyState.has(mapLookupTarget.dependency) &&
        previousMapLookupTarget?.eligible &&
        nextMapLookupTarget?.eligible,
      );

      if (canTargetMapLookup && previousMapLookupTarget && nextMapLookupTarget) {
        const keys = keyedMapLookupChangedKeys(previousMapLookupTarget, nextMapLookupTarget);
        return { keys, count: keys.size };
      }
      if (canTargetMembership && previousMembershipTarget && nextMembershipTarget) {
        const keys = keyedMembershipChangedKeys(previousMembershipTarget, nextMembershipTarget);
        return { keys, count: keys.size };
      }
      if (canTargetIdentity && previousIdentityTarget && nextIdentityTarget) {
        const keys = new Set<KeyedRowKey>();
        if (previousIdentityTarget.key !== undefined) keys.add(previousIdentityTarget.key);
        if (nextIdentityTarget.key !== undefined) keys.add(nextIdentityTarget.key);
        return { keys, count: keys.size };
      }
      return { keys: fallbackKeys, count: fallbackCount };
    },
    commitPrepared(bindingIndices) {
      for (const bindingIndex of bindingIndices) {
        const nextIdentityTarget = nextIdentityTargets.get(bindingIndex);
        const nextMembershipTarget = nextMembershipTargets.get(bindingIndex);
        const nextMapLookupTarget = nextMapLookupTargets.get(bindingIndex);
        if (nextIdentityTarget) identityTargets.set(bindingIndex, nextIdentityTarget);
        else identityTargets.delete(bindingIndex);
        if (nextMembershipTarget) {
          membershipTargets.set(bindingIndex, nextMembershipTarget);
        } else {
          membershipTargets.delete(bindingIndex);
        }
        if (nextMapLookupTarget) {
          mapLookupTargets.set(bindingIndex, nextMapLookupTarget);
        } else {
          mapLookupTargets.delete(bindingIndex);
        }
      }
    },
    clear() {
      identityTargets.clear();
      membershipTargets.clear();
      mapLookupTargets.clear();
    },
  };
}

function normalizedKeyedRowBindingValue(binding: CompilerKeyedRowBinding, value: unknown): unknown {
  return binding.kind === "text" ? renderTextValue(value) : value;
}

type CompilerKeyedRowBindingSource = Pick<CompilerKeyedRowsBlockProps, "bindings">;

function readKeyedRowBindingValues(
  props: CompilerKeyedRowBindingSource,
  item: unknown,
  index: number,
): unknown[] {
  const values: unknown[] = [];
  for (const binding of props.bindings) {
    values.push(normalizedKeyedRowBindingValue(binding, binding.read(item, index)));
  }
  return values;
}

type CompilerKeyedRowSource = Pick<CompilerKeyedRowsBlockProps, "bindings" | "create"> &
  Partial<Pick<CompilerKeyedRowsBlockProps, "cloneRows" | "targets">>;

// With cloneRows, everything outside the bindings is identical for every row.
// Once one row is built from its descriptor, the rest clone it and reapply
// their bindings. Keyed by the props object: a new render, which can close
// over new values, derives a new skeleton.
interface KeyedRowTemplate {
  element: Element;
  classNames: (string | undefined)[];
}

const KEYED_ROW_TEMPLATES = /* @__PURE__ */ new WeakMap<object, KeyedRowTemplate>();

function createKeyedRowInstance(
  props: CompilerKeyedRowSource,
  document: Document,
  key: KeyedRowKey,
  item: unknown,
  index: number,
): CompilerKeyedRowInstance {
  const template = props.cloneRows && KEYED_ROW_TEMPLATES.get(props);
  const element = template
    ? (template.element.cloneNode(true) as Element)
    : createCompilerHostElement(document, props.create(item, index));
  const instance: CompilerKeyedRowInstance = {
    key,
    element,
    values: readKeyedRowBindingValues(props, item, index),
    item,
    index,
    conditionalValues: EMPTY_KEYED_ROW_CONDITIONAL_VALUES,
  };
  if (props.cloneRows) {
    let targets = props.targets?.(element);
    let found = true;
    if (
      !targets ||
      targets.length !== props.bindings.length ||
      !props.bindings.every((_, index) => targets![index] != null)
    ) {
      // Validate every binding, including sparse lookup results, before using
      // generated targets. Incomplete lookups retain the full existing walk.
      targets = [];
      for (const binding of props.bindings) {
        const target = findCompilerHostTarget(element, binding.path);
        found &&= target !== null;
        targets.push(target);
      }
    }
    if (found) instance.targets = targets as Element[];
    if (template) {
      for (let bindingIndex = 0; bindingIndex < targets.length; bindingIndex += 1) {
        const value = instance.values[bindingIndex];
        // Only primitive strings can reuse the class copied by cloneNode.
        // Other values still need the normal coercion and attribute semantics.
        if (typeof value === "string" && value === template.classNames[bindingIndex]) continue;
        commitKeyedRowBinding(
          props.bindings[bindingIndex],
          instance,
          bindingIndex,
          instance.values[bindingIndex],
          targets[bindingIndex],
        );
      }
    } else {
      const skeleton = keyedRowTemplate(props, element, targets);
      if (skeleton) KEYED_ROW_TEMPLATES.set(props, skeleton);
    }
  }
  return instance;
}

function keyedRowTemplate(
  props: CompilerKeyedRowSource,
  element: Element,
  targets: readonly (Element | null)[],
): KeyedRowTemplate | undefined {
  // A clone updates bound attributes in place, which keeps a built row's
  // attribute order only if this row has every one of them. Otherwise wait for
  // a row that does.
  for (let bindingIndex = 0; bindingIndex < props.bindings.length; bindingIndex += 1) {
    const binding = props.bindings[bindingIndex];
    const target = targets[bindingIndex];
    if (!target || binding.kind === "style") return undefined;
    if (
      binding.kind === "attribute" &&
      !target.hasAttribute(compilerAttributeName(binding.name!))
    ) {
      return undefined;
    }
  }
  const template = element.cloneNode(true) as Element;
  const classNames: (string | undefined)[] = [];
  const classTargets = new Set<Element>();
  for (let bindingIndex = 0; bindingIndex < props.bindings.length; bindingIndex += 1) {
    const binding = props.bindings[bindingIndex];
    if (binding.kind === "text") findCompilerHostTarget(template, binding.path)!.textContent = "";
    if (
      binding.kind === "attribute" &&
      (binding.name === "className" || binding.name === "class")
    ) {
      const target = targets[bindingIndex]!;
      // A preceding class binding may change the clone before this one runs.
      if (!classTargets.has(target)) {
        classNames[bindingIndex] = target.getAttribute("class") ?? undefined;
        classTargets.add(target);
      }
    }
  }
  return { element: template, classNames };
}

function applyKeyedRowBindings(
  props: CompilerKeyedRowBindingSource,
  instance: CompilerKeyedRowInstance,
  item: unknown,
  index: number,
): void {
  if (props.bindings.length < 2) {
    if (props.bindings.length === 1) applyKeyedRowBinding(props, instance, item, index, 0);
    return;
  }
  const nextValues = readKeyedRowBindingValues(props, item, index);
  let targets: Array<Element | null> | undefined;
  for (let bindingIndex = 0; bindingIndex < props.bindings.length; bindingIndex += 1) {
    if (Object.is(instance.values[bindingIndex], nextValues[bindingIndex])) continue;
    targets ||= [];
    targets[bindingIndex] = keyedRowBindingTarget(props, instance, bindingIndex);
  }
  if (!targets) return;
  for (let bindingIndex = 0; bindingIndex < props.bindings.length; bindingIndex += 1) {
    const value = nextValues[bindingIndex];
    if (Object.is(instance.values[bindingIndex], value)) continue;
    commitKeyedRowBinding(
      props.bindings[bindingIndex],
      instance,
      bindingIndex,
      value,
      targets[bindingIndex],
    );
  }
}

function applyKeyedRowBinding(
  props: CompilerKeyedRowBindingSource,
  instance: CompilerKeyedRowInstance,
  item: unknown,
  index: number,
  bindingIndex: number,
): void {
  const binding = props.bindings[bindingIndex];
  const value = normalizedKeyedRowBindingValue(binding, binding.read(item, index));
  if (Object.is(instance.values[bindingIndex], value)) return;
  const target = keyedRowBindingTarget(props, instance, bindingIndex);
  commitKeyedRowBinding(binding, instance, bindingIndex, value, target);
}

function keyedRowBindingTarget(
  props: CompilerKeyedRowBindingSource,
  instance: CompilerKeyedRowInstance,
  bindingIndex: number,
): Element | null {
  return (
    instance.targets?.[bindingIndex] ||
    findCompilerHostTarget(instance.element, props.bindings[bindingIndex].path)
  );
}

function commitKeyedRowBinding(
  binding: CompilerKeyedRowBinding,
  instance: CompilerKeyedRowInstance,
  bindingIndex: number,
  value: unknown,
  target: Element | null | undefined,
): void {
  instance.values[bindingIndex] = value;
  if (!target) return;
  if (binding.kind === "text") {
    updateTextContent(target, value as string);
  } else if (binding.kind === "style" && binding.name) {
    updateStyle(target, binding.name, value);
  } else if (binding.kind === "attribute" && binding.name) {
    updateAttribute(target, binding.name, value);
  }
}

function updateTextContent(target: Element, value: string): void {
  // Like React's setTextContent: update a lone text node in place.
  const text = target.firstChild;
  if (value && text && text === target.lastChild && text.nodeType === 3) {
    (text as Text).data = value;
  } else {
    target.textContent = value;
  }
}

type CompilerPreparedKeyedRowBindingUpdate = readonly [
  bindingIndex: number,
  target: Element,
  value: unknown,
];

function prepareKeyedRowBindingUpdate(
  props: CompilerKeyedRowBindingSource,
  instance: CompilerKeyedRowInstance,
  item: unknown,
  index: number,
  bindingIndex: number,
): CompilerPreparedKeyedRowBindingUpdate | null | undefined {
  const binding = props.bindings[bindingIndex];
  const rawValue = binding.read(item, index);
  const value = normalizedKeyedRowBindingValue(binding, rawValue);
  if (Object.is(instance.values[bindingIndex], value)) return null;
  const target = keyedRowBindingTarget(props, instance, bindingIndex);
  if (!target || (binding.kind !== "text" && !binding.name)) return undefined;
  return [bindingIndex, target, value];
}

type CompilerPreparedKeyedRowBindingCommit = readonly [
  instance: CompilerKeyedRowInstance,
  update: CompilerPreparedKeyedRowBindingUpdate,
];

// Keep a single update as its tuple; allocate a list only for multiple changes.
type CompilerPreparedKeyedRowBindingUpdates =
  | CompilerPreparedKeyedRowBindingUpdate
  | CompilerPreparedKeyedRowBindingUpdate[];

function prepareKeyedRowBindingUpdates(
  props: CompilerKeyedRowBindingSource,
  instance: CompilerKeyedRowInstance,
  item: unknown,
  index: number,
): CompilerPreparedKeyedRowBindingUpdates | undefined {
  let first: CompilerPreparedKeyedRowBindingUpdate | undefined;
  let updates: CompilerPreparedKeyedRowBindingUpdate[] | undefined;
  for (let bindingIndex = 0; bindingIndex < props.bindings.length; bindingIndex += 1) {
    const update = prepareKeyedRowBindingUpdate(props, instance, item, index, bindingIndex);
    if (update === undefined) return undefined;
    if (update) {
      if (updates) updates.push(update);
      else if (first) {
        updates = [];
        updates.push(first);
        updates.push(update);
      } else first = update;
    }
  }
  return updates || first || NO_KEYED_ROW_BINDING_UPDATES;
}

// Shared by every row with nothing to patch; callers only iterate it.
const NO_KEYED_ROW_BINDING_UPDATES: CompilerPreparedKeyedRowBindingUpdates = [];

function applyPreparedKeyedRowBindingUpdates(
  props: CompilerKeyedRowBindingSource,
  instance: CompilerKeyedRowInstance,
  updates: Readonly<CompilerPreparedKeyedRowBindingUpdates>,
): void {
  if (typeof updates[0] === "number") {
    const [bindingIndex, target, value] = updates as CompilerPreparedKeyedRowBindingUpdate;
    commitKeyedRowBinding(props.bindings[bindingIndex], instance, bindingIndex, value, target);
    return;
  }
  for (const [
    bindingIndex,
    target,
    value,
  ] of updates as readonly CompilerPreparedKeyedRowBindingUpdate[]) {
    commitKeyedRowBinding(props.bindings[bindingIndex], instance, bindingIndex, value, target);
  }
}

type CompilerPreparedKeyedRowBindingSet = CompilerPreparedKeyedRowBindingUpdates[];

function prepareKeyedRowBindingSetUpdates(
  props: CompilerKeyedRowBindingSource,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  rows: { items: unknown[]; keys: KeyedRowKey[] },
  /** Instances already in row order, which skips the keyed lookups. */
  ordered?: readonly CompilerKeyedRowInstance[],
): CompilerPreparedKeyedRowBindingSet | undefined {
  const preparedUpdates: CompilerPreparedKeyedRowBindingUpdates[] = [];
  for (let index = 0; index < rows.items.length; index += 1) {
    const instance = ordered ? ordered[index] : instances.get(rows.keys[index]);
    if (!instance) return undefined;
    const updates = prepareKeyedRowBindingUpdates(props, instance, rows.items[index], index);
    if (!updates) return undefined;
    preparedUpdates.push(updates);
  }
  return preparedUpdates;
}

function keyedRowConditionalSnapshot(
  conditional: CompilerKeyedRowConditional,
  item: unknown,
  index: number,
): readonly unknown[] {
  const test = conditional.test(item, index);
  if (conditional.logical && !test) {
    return typeof test === "number" || typeof test === "bigint" ? ["primitive", test] : ["empty"];
  }
  const key = test ? "truthy" : "falsy";
  const branch = key === "truthy" ? conditional.truthy : conditional.falsy;
  if (!branch) return ["empty"];
  return [
    key,
    ...branch.bindings.map((binding) =>
      normalizedKeyedRowBindingValue(binding, binding.read(item, index)),
    ),
  ];
}

function readKeyedRowConditionalValues(
  props: CompilerKeyedRowsBlockProps,
  item: unknown,
  index: number,
): ReadonlyMap<number, readonly unknown[]> {
  if (!props.conditionals?.length) return EMPTY_KEYED_ROW_CONDITIONAL_VALUES;
  return new Map(
    props.conditionals.map((conditional) => [
      conditional.id,
      keyedRowConditionalSnapshot(conditional, item, index),
    ]),
  );
}

const EMPTY_KEYED_ROW_CONDITIONAL_VALUES: ReadonlyMap<number, readonly unknown[]> = new Map();

function keyedRowConditionalChanged(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[],
): boolean {
  return (
    !previous ||
    previous.length !== next.length ||
    next.some((value, index) => !Object.is(value, previous[index]))
  );
}

type CompilerHostConditionalSelection =
  | {
      kind: "branch";
      key: "truthy" | "falsy";
      branch: CompilerHostConditionalBranch;
    }
  | { kind: "empty" }
  | { kind: "fallback" };
type CompilerHostConditionalPreparedSelection = Exclude<
  CompilerHostConditionalSelection,
  { kind: "fallback" }
>;

function hostConditionalSelection(
  props: Pick<CompilerHostConditionalBlockProps, "test" | "logical" | "truthy" | "falsy">,
): CompilerHostConditionalSelection {
  const test = props.test();
  if (props.logical && !test) {
    // React renders 0, NaN, and (where supported) 0n from `value && <Element />`.
    // The host-only fast path cannot represent that primitive branch, so retain
    // React's exact behavior rather than coercing it to an empty branch.
    if (typeof test === "number" || typeof test === "bigint") return { kind: "fallback" };
    return { kind: "empty" };
  }
  const key = test ? "truthy" : "falsy";
  const branch = key === "truthy" ? props.truthy : props.falsy;
  return branch ? { kind: "branch", key, branch } : { kind: "empty" };
}

function normalizedHostConditionalBindingValue(
  binding: CompilerHostConditionalBinding,
  value: unknown,
): unknown {
  return binding.kind === "text" ? renderTextValue(value) : value;
}

function applyHostConditionalBindings(
  branch: CompilerHostConditionalBranch,
  instance: CompilerHostInstance,
): void {
  for (let bindingIndex = 0; bindingIndex < branch.bindings.length; bindingIndex += 1) {
    const binding = branch.bindings[bindingIndex];
    const rawValue = binding.read();
    const value = normalizedHostConditionalBindingValue(binding, rawValue);
    if (Object.is(instance.values[bindingIndex], value)) continue;
    instance.values[bindingIndex] = value;
    const target = findCompilerHostTarget(instance.element, binding.path);
    if (!target) continue;
    if (binding.kind === "text") {
      target.textContent = value as string;
    } else if (binding.kind === "style" && binding.name) {
      updateStyle(target, binding.name, rawValue);
    } else if (binding.kind === "attribute" && binding.name) {
      updateAttribute(target, binding.name, rawValue);
    }
  }
}

function prepareHostConditionalBindings(
  branch: CompilerHostConditionalBranch,
  instance: CompilerHostInstance,
): boolean {
  for (let bindingIndex = 0; bindingIndex < branch.bindings.length; bindingIndex += 1) {
    const binding = branch.bindings[bindingIndex];
    const rawValue = binding.read();
    const target = findCompilerHostTarget(instance.element, binding.path);
    if (
      !target ||
      (binding.kind !== "text" &&
        ((binding.kind !== "style" && binding.kind !== "attribute") || !binding.name))
    ) {
      return false;
    }
    instance.values[bindingIndex] = [
      target,
      normalizedHostConditionalBindingValue(binding, rawValue),
    ];
  }
  return true;
}

function applyPreparedHostConditionalBindings(
  branch: CompilerHostConditionalBranch,
  instance: CompilerHostInstance,
): void {
  for (let bindingIndex = 0; bindingIndex < branch.bindings.length; bindingIndex += 1) {
    const binding = branch.bindings[bindingIndex];
    const [target, value] = instance.values[bindingIndex] as readonly [Element, unknown];
    instance.values[bindingIndex] = value;
    if (binding.kind === "text") {
      target.textContent = value as string;
    } else if (binding.kind === "style") {
      updateStyle(target, binding.name!, value);
    } else {
      updateAttribute(target, binding.name!, value);
    }
  }
}

interface CompilerHostTreeScope {
  cleanup(): void;
  update(descriptor: CompilerHostElement): boolean;
}

const UNSET_HOST_CONDITIONAL_BINDING = Symbol("unset host conditional binding");

// The keyed row events of each mounted host-block row element, wherever it sits in the row: a
// branch, or after content of varying length. The rows container finds handlers through it.
const compilerHostElementEvents = /* @__PURE__ */ new WeakMap<Element, readonly number[]>();

function mountCompilerHostTree(
  owner: Pick<ConditionalBlockOwner, "subscribe">,
  element: Element,
  descriptor: CompilerHostElement,
  onFallback: () => void,
): CompilerHostTreeScope | null {
  if (!matchesCompilerHostElement(element, descriptor)) return null;
  if (descriptor.events) compilerHostElementEvents.set(element, descriptor.events);
  if (descriptor.block?.kind === "conditional-ranges") {
    const controller = new CompilerNestedConditionalRanges(
      owner,
      element,
      descriptor,
      descriptor.block,
      onFallback,
    );
    try {
      if (controller.adopt()) return controller;
      controller.cleanup();
      return null;
    } catch (error) {
      controller.cleanup();
      throw error;
    }
  }
  if (descriptor.block?.kind === "keyed-ranges") {
    const controller = new CompilerNestedKeyedRanges(
      owner,
      element,
      descriptor,
      descriptor.block,
      onFallback,
    );
    try {
      if (controller.adopt()) return controller;
      controller.cleanup();
      return null;
    } catch (error) {
      controller.cleanup();
      throw error;
    }
  }
  if (descriptor.block?.kind === "mixed-ranges") {
    const controller = new CompilerNestedMixedRanges(
      owner,
      element,
      descriptor,
      descriptor.block,
      onFallback,
    );
    try {
      if (controller.adopt()) return controller;
      controller.cleanup();
      return null;
    } catch (error) {
      controller.cleanup();
      throw error;
    }
  }

  const descriptors = flattenCompilerHostElements(descriptor.children);
  if (descriptors.length !== element.children.length) return null;
  const scopes: CompilerHostTreeScope[] = [];
  for (let index = 0; index < descriptors.length; index += 1) {
    const scope = mountCompilerHostTree(
      owner,
      element.children[index],
      descriptors[index],
      onFallback,
    );
    if (!scope) {
      for (const mounted of scopes) mounted.cleanup();
      return null;
    }
    scopes.push(scope);
  }
  let active = true;
  return {
    update(nextDescriptor) {
      if (!active || nextDescriptor.block || !matchesCompilerHostElement(element, nextDescriptor)) {
        return false;
      }
      const nextChildren = flattenCompilerHostElements(nextDescriptor.children);
      if (nextChildren.length !== scopes.length) return false;
      return scopes.every((scope, index) => scope.update(nextChildren[index]));
    },
    cleanup() {
      if (!active) return;
      active = false;
      for (const scope of scopes) scope.cleanup();
    },
  };
}

function mountCompilerHostInstance(
  owner: Pick<ConditionalBlockOwner, "subscribe">,
  element: Element,
  descriptor: CompilerHostElement,
  branch: Pick<CompilerHostConditionalBranch, "bindings">,
  onFallback: () => void,
  applyBindingsImmediately = true,
): CompilerHostInstance | null {
  const scope = mountCompilerHostTree(owner, element, descriptor, onFallback);
  if (!scope) return null;
  const instance: CompilerHostInstance = {
    element,
    scope,
    values: branch.bindings.map(() => UNSET_HOST_CONDITIONAL_BINDING),
  };
  if (!applyBindingsImmediately) return instance;
  try {
    applyHostConditionalBindings(branch as CompilerHostConditionalBranch, instance);
  } catch (error) {
    scope.cleanup();
    throw error;
  }
  return instance;
}

interface NestedConditionalRangeInstance {
  key: "truthy" | "falsy";
  host: CompilerHostInstance;
}

class CompilerNestedConditionalRanges implements CompilerHostTreeScope {
  private readonly instances: Array<NestedConditionalRangeInstance | null> = [];
  private readonly staticSegments: Element[][] = [];
  private readonly staticScopes: CompilerHostTreeScope[] = [];
  private readonly staticValues: unknown[] = [];
  private unsubscribe: (() => void) | undefined;
  private active = true;

  constructor(
    private readonly owner: Pick<ConditionalBlockOwner, "subscribe">,
    private readonly root: Element,
    private host: CompilerHostElement,
    private block: CompilerHostConditionalRanges,
    private readonly onFallback: () => void,
  ) {}

  private readSelections(): CompilerHostConditionalPreparedSelection[] | null {
    const selections: CompilerHostConditionalPreparedSelection[] = [];
    for (const range of this.block.ranges) {
      const selection = hostConditionalSelection(range);
      if (selection.kind === "fallback") return null;
      selections.push(selection);
    }
    return selections;
  }

  private mountStatic(
    elements: readonly Element[],
    descriptors: readonly CompilerHostElement[],
  ): boolean {
    if (elements.length !== descriptors.length) return false;
    for (let index = 0; index < elements.length; index += 1) {
      const scope = mountCompilerHostTree(
        this.owner,
        elements[index],
        descriptors[index],
        this.onFallback,
      );
      if (!scope) return false;
      this.staticScopes.push(scope);
    }
    return true;
  }

  adopt(): boolean {
    if (!Number.isSafeInteger(this.block.trailing) || this.block.trailing < 0) return false;
    const selections = this.readSelections();
    if (!selections) return false;
    const elements = [...this.root.children];
    const descriptors = flattenCompilerHostElements(this.host.children);
    if (elements.length !== descriptors.length) return false;
    let cursor = 0;

    for (let index = 0; index < this.block.ranges.length; index += 1) {
      const range = this.block.ranges[index];
      if (!Number.isSafeInteger(range.before) || range.before < 0) {
        this.cleanup();
        return false;
      }
      const staticEnd = cursor + range.before;
      if (
        staticEnd > elements.length ||
        !this.mountStatic(elements.slice(cursor, staticEnd), descriptors.slice(cursor, staticEnd))
      ) {
        this.cleanup();
        return false;
      }
      this.staticSegments.push(elements.slice(cursor, staticEnd));
      cursor = staticEnd;

      const selection = selections[index];
      if (selection.kind === "empty") {
        this.instances.push(null);
        continue;
      }
      const element = elements[cursor];
      if (!element) {
        this.cleanup();
        return false;
      }
      const descriptor = selection.branch.create();
      const host = mountCompilerHostInstance(
        this.owner,
        element,
        descriptor,
        selection.branch,
        this.onFallback,
        false, // Commit only after every sibling range validates.
      );
      if (!host) {
        this.cleanup();
        return false;
      }
      this.instances.push({ key: selection.key, host });
      if (!prepareHostConditionalBindings(selection.branch, host)) {
        this.cleanup();
        return false;
      }
      cursor += 1;
    }

    const trailingEnd = cursor + this.block.trailing;
    if (
      trailingEnd !== elements.length ||
      !this.mountStatic(elements.slice(cursor), descriptors.slice(cursor))
    ) {
      this.cleanup();
      return false;
    }
    this.staticSegments.push(elements.slice(cursor));
    if (!applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)) {
      this.cleanup();
      return false;
    }
    for (let index = 0; index < selections.length; index += 1) {
      const selection = selections[index];
      const instance = this.instances[index];
      if (selection.kind === "branch" && instance) {
        applyPreparedHostConditionalBindings(selection.branch, instance.host);
      }
    }
    this.unsubscribe = this.owner.subscribe(this.block.id, this.refresh);
    return true;
  }

  private anchorAfter(rangeIndex: number): ChildNode | null {
    for (let next = rangeIndex + 1; next < this.instances.length; next += 1) {
      const staticAnchor = this.staticSegments[next]?.[0];
      if (staticAnchor) return staticAnchor;
      const rangeAnchor = this.instances[next]?.host.element;
      if (rangeAnchor) return rangeAnchor;
    }
    return this.staticSegments[this.instances.length]?.[0] || null;
  }

  private reconcileRange(
    rangeIndex: number,
    selection: CompilerHostConditionalPreparedSelection,
  ): boolean {
    const previous = this.instances[rangeIndex];
    if (selection.kind === "empty") {
      previous?.host.scope?.cleanup();
      previous?.host.element.remove();
      this.instances[rangeIndex] = null;
      return true;
    }
    if (previous?.key === selection.key) {
      const descriptor = selection.branch.create();
      if (!previous.host.scope?.update(descriptor)) return false;
      applyHostConditionalBindings(selection.branch, previous.host);
      return true;
    }

    const descriptor = selection.branch.create();
    const element = createCompilerHostElement(this.root.ownerDocument, descriptor);
    const host = mountCompilerHostInstance(
      this.owner,
      element,
      descriptor,
      selection.branch,
      this.onFallback,
    );
    if (!host) return false;
    previous?.host.scope?.cleanup();
    if (previous) previous.host.element.replaceWith(element);
    else this.root.insertBefore(element, this.anchorAfter(rangeIndex));
    this.instances[rangeIndex] = { key: selection.key, host };
    return true;
  }

  private refresh = (afterCommit?: () => void) => {
    if (!this.active) {
      afterCommit?.();
      return;
    }
    const selections = this.readSelections();
    if (!selections || selections.length !== this.instances.length) {
      this.onFallback();
      afterCommit?.();
      return;
    }
    if (!applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)) {
      this.onFallback();
      afterCommit?.();
      return;
    }
    for (let index = this.instances.length - 1; index >= 0; index -= 1) {
      if (!this.reconcileRange(index, selections[index])) {
        this.onFallback();
        afterCommit?.();
        return;
      }
    }
    afterCommit?.();
  };

  private updateStaticScopes(
    descriptor: CompilerHostElement,
    selections: readonly CompilerHostConditionalPreparedSelection[],
  ): boolean {
    const descriptors = flattenCompilerHostElements(descriptor.children);
    let descriptorIndex = 0;
    let scopeIndex = 0;
    for (let rangeIndex = 0; rangeIndex < this.block.ranges.length; rangeIndex += 1) {
      const range = this.block.ranges[rangeIndex];
      for (let index = 0; index < range.before; index += 1) {
        const scope = this.staticScopes[scopeIndex++];
        const child = descriptors[descriptorIndex++];
        if (!scope || !child || !scope.update(child)) return false;
      }
      if (selections[rangeIndex].kind === "branch") descriptorIndex += 1;
    }
    for (let index = 0; index < this.block.trailing; index += 1) {
      const scope = this.staticScopes[scopeIndex++];
      const child = descriptors[descriptorIndex++];
      if (!scope || !child || !scope.update(child)) return false;
    }
    return scopeIndex === this.staticScopes.length && descriptorIndex === descriptors.length;
  }

  update(descriptor: CompilerHostElement): boolean {
    const block = descriptor.block;
    if (
      !this.active ||
      block?.kind !== "conditional-ranges" ||
      block.id !== this.block.id ||
      block.ranges.length !== this.block.ranges.length ||
      block.trailing !== this.block.trailing ||
      block.ranges.some((range, index) => range.before !== this.block.ranges[index].before)
    ) {
      return false;
    }
    this.host = descriptor;
    this.block = block;
    const selections = this.readSelections();
    if (
      !selections ||
      !this.updateStaticScopes(descriptor, selections) ||
      !applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)
    ) {
      return false;
    }
    for (let index = this.instances.length - 1; index >= 0; index -= 1) {
      if (!this.reconcileRange(index, selections[index])) return false;
    }
    return true;
  }

  cleanup(): void {
    if (!this.active) return;
    this.active = false;
    this.unsubscribe?.();
    for (const instance of this.instances) instance?.host.scope?.cleanup();
    for (const scope of this.staticScopes) scope.cleanup();
    this.instances.length = 0;
    this.staticSegments.length = 0;
    this.staticScopes.length = 0;
    this.staticValues.length = 0;
  }
}

interface NestedReadKeyedRange {
  items: unknown[];
  keys: KeyedRowKey[];
}

// Undefined means structural reconciliation is still required. Prove the entire
// key order before updating scopes, which may themselves contain nested blocks.
function reconcileStableNestedKeyedRows(
  range: CompilerKeyedRange,
  previous: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  rows: NestedReadKeyedRange,
): boolean | undefined {
  if (rows.keys.length !== previous.size) return undefined;
  let index = 0;
  for (const key of previous.keys()) {
    if (rows.keys[index++] !== key) return undefined;
  }
  index = 0;
  for (const existing of previous.values()) {
    const item = rows.items[index];
    const descriptor = range.create(item, index);
    if (!existing.scope?.update(descriptor)) return false;
    applyKeyedRowBindings(range, existing, item, index);
    existing.item = item;
    existing.index = index;
    index += 1;
  }
  return true;
}

class CompilerNestedKeyedRanges implements CompilerHostTreeScope {
  private readonly instances: Array<Map<KeyedRowKey, CompilerKeyedRowInstance>> = [];
  private readonly staticSegments: Element[][] = [];
  private readonly staticScopes: CompilerHostTreeScope[] = [];
  private readonly staticValues: unknown[] = [];
  private unsubscribe: (() => void) | undefined;
  private active = true;

  constructor(
    private readonly owner: Pick<ConditionalBlockOwner, "subscribe">,
    private readonly root: Element,
    private host: CompilerHostElement,
    private block: CompilerHostKeyedRanges,
    private readonly onFallback: () => void,
  ) {}

  private readRange(range: CompilerKeyedRange): NestedReadKeyedRange | null {
    const items = materializeIterable(range.items());
    const keys = items.map((item, index) => keyedRowIdentity(range.rowKey(item, index)));
    return new Set(keys).size === keys.length ? { items, keys } : null;
  }

  private readRanges(): NestedReadKeyedRange[] | null {
    const ranges: NestedReadKeyedRange[] = [];
    for (const range of this.block.ranges) {
      const rows = this.readRange(range);
      if (!rows) return null;
      ranges.push(rows);
    }
    return ranges;
  }

  private mountStatic(
    elements: readonly Element[],
    descriptors: readonly CompilerHostElement[],
  ): boolean {
    if (elements.length !== descriptors.length) return false;
    for (let index = 0; index < elements.length; index += 1) {
      const scope = mountCompilerHostTree(
        this.owner,
        elements[index],
        descriptors[index],
        this.onFallback,
      );
      if (!scope) return false;
      this.staticScopes.push(scope);
    }
    return true;
  }

  adopt(): boolean {
    if (!Number.isSafeInteger(this.block.trailing) || this.block.trailing < 0) return false;
    const rowsByRange = this.readRanges();
    if (!rowsByRange) return false;
    const elements = [...this.root.children];
    const descriptors = flattenCompilerHostElements(materializeCompilerHostChildren(this.host));
    if (elements.length !== descriptors.length) return false;
    const preparedBindings: CompilerPreparedKeyedRowBindingUpdates[][] = [];
    let cursor = 0;

    for (let rangeIndex = 0; rangeIndex < this.block.ranges.length; rangeIndex += 1) {
      const range = this.block.ranges[rangeIndex];
      const rows = rowsByRange[rangeIndex];
      if (!Number.isSafeInteger(range.before) || range.before < 0) {
        this.cleanup();
        return false;
      }
      const staticEnd = cursor + range.before;
      if (
        staticEnd > elements.length ||
        !this.mountStatic(elements.slice(cursor, staticEnd), descriptors.slice(cursor, staticEnd))
      ) {
        this.cleanup();
        return false;
      }
      this.staticSegments.push(elements.slice(cursor, staticEnd));
      cursor = staticEnd;

      const instances = new Map<KeyedRowKey, CompilerKeyedRowInstance>();
      this.instances.push(instances);
      const rangeBindingUpdates: CompilerPreparedKeyedRowBindingUpdates[] = [];
      for (let index = 0; index < rows.items.length; index += 1) {
        const element = elements[cursor + index];
        if (!element) {
          this.cleanup();
          return false;
        }
        const descriptor = range.create(rows.items[index], index);
        const scope = mountCompilerHostTree(this.owner, element, descriptor, this.onFallback);
        if (!scope) {
          this.cleanup();
          return false;
        }
        const instance: CompilerKeyedRowInstance = {
          key: rows.keys[index],
          element,
          scope,
          values: range.bindings.map(() => UNSET_KEYED_ROW_BINDING),
          item: rows.items[index],
          index,
          conditionalValues: new Map(),
        };
        let bindingUpdates: CompilerPreparedKeyedRowBindingUpdates | undefined;
        try {
          bindingUpdates = prepareKeyedRowBindingUpdates(range, instance, rows.items[index], index);
        } catch (error) {
          scope.cleanup();
          throw error;
        }
        if (!bindingUpdates) {
          scope.cleanup();
          this.cleanup();
          return false;
        }
        instances.set(rows.keys[index], instance);
        rangeBindingUpdates.push(bindingUpdates);
      }
      preparedBindings.push(rangeBindingUpdates);
      cursor += rows.items.length;
    }

    const trailingEnd = cursor + this.block.trailing;
    if (
      trailingEnd !== elements.length ||
      !this.mountStatic(elements.slice(cursor), descriptors.slice(cursor))
    ) {
      this.cleanup();
      return false;
    }
    this.staticSegments.push(elements.slice(cursor));
    if (!applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)) {
      this.cleanup();
      return false;
    }
    for (let rangeIndex = 0; rangeIndex < this.block.ranges.length; rangeIndex += 1) {
      const range = this.block.ranges[rangeIndex];
      let rowIndex = 0;
      for (const instance of this.instances[rangeIndex].values()) {
        applyPreparedKeyedRowBindingUpdates(
          range,
          instance,
          preparedBindings[rangeIndex][rowIndex],
        );
        rowIndex += 1;
      }
    }
    this.unsubscribe = this.owner.subscribe(this.block.id, this.refresh);
    return true;
  }

  private anchorAfter(rangeIndex: number): ChildNode | null {
    for (let next = rangeIndex + 1; next < this.instances.length; next += 1) {
      const staticAnchor = this.staticSegments[next]?.[0];
      if (staticAnchor) return staticAnchor;
      const rowAnchor = this.instances[next].values().next().value?.element;
      if (rowAnchor) return rowAnchor;
    }
    return this.staticSegments[this.instances.length]?.[0] || null;
  }

  private reconcileRange(rangeIndex: number, rows: NestedReadKeyedRange): boolean {
    const range = this.block.ranges[rangeIndex];
    const previous = this.instances[rangeIndex];
    const stable = reconcileStableNestedKeyedRows(range, previous, rows);
    if (stable !== undefined) return stable;
    const oldIndices = new Map<KeyedRowKey, number>();
    [...previous.keys()].forEach((key, index) => oldIndices.set(key, index));
    const nextKeys = new Set(rows.keys);
    for (const [key, instance] of previous) {
      if (nextKeys.has(key)) continue;
      instance.scope?.cleanup();
      instance.element.remove();
    }

    const sequence = rows.keys.map((key) => oldIndices.get(key) ?? -1);
    const stablePositions = longestIncreasingSubsequencePositions(sequence);
    const nextInstances: CompilerKeyedRowInstance[] = [];
    for (let index = 0; index < rows.items.length; index += 1) {
      const key = rows.keys[index];
      const existing = previous.get(key);
      if (existing) {
        const descriptor = range.create(rows.items[index], index);
        if (!existing.scope?.update(descriptor)) return false;
        applyKeyedRowBindings(range, existing, rows.items[index], index);
        existing.item = rows.items[index];
        existing.index = index;
        nextInstances.push(existing);
        continue;
      }
      const descriptor = range.create(rows.items[index], index);
      const element = createCompilerHostElement(this.root.ownerDocument, descriptor);
      const scope = mountCompilerHostTree(this.owner, element, descriptor, this.onFallback);
      if (!scope) return false;
      nextInstances.push({
        key,
        element,
        scope,
        values: readKeyedRowBindingValues(range, rows.items[index], index),
        item: rows.items[index],
        index,
        conditionalValues: new Map(),
      });
    }

    let anchor = this.anchorAfter(rangeIndex);
    for (let index = nextInstances.length - 1; index >= 0; index -= 1) {
      const instance = nextInstances[index];
      if (
        sequence[index] < 0 ||
        (!stablePositions[index] && instance.element.nextSibling !== anchor)
      ) {
        this.root.insertBefore(instance.element, anchor);
      }
      anchor = instance.element;
    }
    this.instances[rangeIndex] = keyedRowInstancesByKey(nextInstances);
    return true;
  }

  private refresh = (afterCommit?: () => void) => {
    if (!this.active) {
      afterCommit?.();
      return;
    }
    const rowsByRange = this.readRanges();
    if (!rowsByRange || rowsByRange.length !== this.instances.length) {
      this.onFallback();
      afterCommit?.();
      return;
    }
    if (!applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)) {
      this.onFallback();
      afterCommit?.();
      return;
    }
    const activeElement = this.root.ownerDocument.activeElement;
    const restoreFocus = Boolean(activeElement && this.root.contains(activeElement));
    for (let index = rowsByRange.length - 1; index >= 0; index -= 1) {
      if (!this.reconcileRange(index, rowsByRange[index])) {
        this.onFallback();
        afterCommit?.();
        return;
      }
    }
    if (
      restoreFocus &&
      activeElement?.isConnected &&
      activeElement.ownerDocument.activeElement !== activeElement &&
      "focus" in activeElement
    ) {
      (activeElement as HTMLElement).focus({ preventScroll: true });
    }
    afterCommit?.();
  };

  private updateStaticScopes(
    descriptor: CompilerHostElement,
    rowsByRange: readonly NestedReadKeyedRange[],
  ): boolean {
    const descriptors = flattenCompilerHostElements(materializeCompilerHostChildren(descriptor));
    let descriptorIndex = 0;
    let scopeIndex = 0;
    for (let rangeIndex = 0; rangeIndex < this.block.ranges.length; rangeIndex += 1) {
      const range = this.block.ranges[rangeIndex];
      for (let index = 0; index < range.before; index += 1) {
        const scope = this.staticScopes[scopeIndex++];
        const child = descriptors[descriptorIndex++];
        if (!scope || !child || !scope.update(child)) return false;
      }
      descriptorIndex += rowsByRange[rangeIndex].items.length;
    }
    for (let index = 0; index < this.block.trailing; index += 1) {
      const scope = this.staticScopes[scopeIndex++];
      const child = descriptors[descriptorIndex++];
      if (!scope || !child || !scope.update(child)) return false;
    }
    return scopeIndex === this.staticScopes.length && descriptorIndex === descriptors.length;
  }

  update(descriptor: CompilerHostElement): boolean {
    const block = descriptor.block;
    if (
      !this.active ||
      block?.kind !== "keyed-ranges" ||
      block.id !== this.block.id ||
      block.ranges.length !== this.block.ranges.length ||
      block.trailing !== this.block.trailing ||
      block.ranges.some((range, index) => range.before !== this.block.ranges[index].before)
    ) {
      return false;
    }
    this.host = descriptor;
    this.block = block;
    const rowsByRange = this.readRanges();
    if (
      !rowsByRange ||
      rowsByRange.length !== this.instances.length ||
      !this.updateStaticScopes(descriptor, rowsByRange) ||
      !applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)
    ) {
      return false;
    }
    for (let index = rowsByRange.length - 1; index >= 0; index -= 1) {
      if (!this.reconcileRange(index, rowsByRange[index])) return false;
    }
    return true;
  }

  cleanup(): void {
    if (!this.active) return;
    this.active = false;
    this.unsubscribe?.();
    for (const instances of this.instances) {
      for (const instance of instances.values()) instance.scope?.cleanup();
    }
    for (const scope of this.staticScopes) scope.cleanup();
    this.instances.length = 0;
    this.staticSegments.length = 0;
    this.staticScopes.length = 0;
    this.staticValues.length = 0;
  }
}

type NestedMixedRangeSnapshot =
  | { kind: "conditional"; selection: CompilerHostConditionalPreparedSelection }
  | { kind: "keyed"; rows: NestedReadKeyedRange };

type NestedMixedRangeInstance =
  | { kind: "conditional"; value: NestedConditionalRangeInstance | null }
  | { kind: "keyed"; value: Map<KeyedRowKey, CompilerKeyedRowInstance> };

class CompilerNestedMixedRanges implements CompilerHostTreeScope {
  private readonly instances: NestedMixedRangeInstance[] = [];
  private readonly staticSegments: Element[][] = [];
  private readonly staticScopes: CompilerHostTreeScope[] = [];
  private readonly staticValues: unknown[] = [];
  private unsubscribe: (() => void) | undefined;
  private active = true;

  constructor(
    private readonly owner: Pick<ConditionalBlockOwner, "subscribe">,
    private readonly root: Element,
    private host: CompilerHostElement,
    private block: CompilerHostMixedRanges,
    private readonly onFallback: () => void,
  ) {}

  private readSnapshots(): NestedMixedRangeSnapshot[] | null {
    const snapshots: NestedMixedRangeSnapshot[] = [];
    for (const range of this.block.ranges) {
      if (range.kind === "conditional") {
        const selection = hostConditionalSelection(range);
        if (selection.kind === "fallback") return null;
        snapshots.push({ kind: "conditional", selection });
        continue;
      }
      const items = materializeIterable(range.items());
      const keys = items.map((item, index) => keyedRowIdentity(range.rowKey(item, index)));
      if (new Set(keys).size !== keys.length) return null;
      snapshots.push({ kind: "keyed", rows: { items, keys } });
    }
    return snapshots;
  }

  private mountStatic(
    elements: readonly Element[],
    descriptors: readonly CompilerHostElement[],
  ): boolean {
    if (elements.length !== descriptors.length) return false;
    for (let index = 0; index < elements.length; index += 1) {
      const scope = mountCompilerHostTree(
        this.owner,
        elements[index],
        descriptors[index],
        this.onFallback,
      );
      if (!scope) return false;
      this.staticScopes.push(scope);
    }
    return true;
  }

  adopt(): boolean {
    if (!Number.isSafeInteger(this.block.trailing) || this.block.trailing < 0) return false;
    const snapshots = this.readSnapshots();
    if (!snapshots) return false;
    const elements = [...this.root.children];
    const descriptors = flattenCompilerHostElements(this.host.children);
    if (elements.length !== descriptors.length) return false;
    const preparedKeyedBindings: Array<
      readonly Readonly<CompilerPreparedKeyedRowBindingUpdates>[] | undefined
    > = [];
    let cursor = 0;

    for (let rangeIndex = 0; rangeIndex < this.block.ranges.length; rangeIndex += 1) {
      const range = this.block.ranges[rangeIndex];
      const snapshot = snapshots[rangeIndex];
      if (!Number.isSafeInteger(range.before) || range.before < 0 || range.kind !== snapshot.kind) {
        this.cleanup();
        return false;
      }
      const staticEnd = cursor + range.before;
      if (
        staticEnd > elements.length ||
        !this.mountStatic(elements.slice(cursor, staticEnd), descriptors.slice(cursor, staticEnd))
      ) {
        this.cleanup();
        return false;
      }
      this.staticSegments.push(elements.slice(cursor, staticEnd));
      cursor = staticEnd;

      if (range.kind === "conditional" && snapshot.kind === "conditional") {
        if (snapshot.selection.kind === "empty") {
          this.instances.push({ kind: "conditional", value: null });
          continue;
        }
        const element = elements[cursor];
        if (!element) {
          this.cleanup();
          return false;
        }
        const descriptor = snapshot.selection.branch.create();
        const host = mountCompilerHostInstance(
          this.owner,
          element,
          descriptor,
          snapshot.selection.branch,
          this.onFallback,
          false, // Commit only after every sibling range validates.
        );
        if (!host) {
          this.cleanup();
          return false;
        }
        this.instances.push({
          kind: "conditional",
          value: { key: snapshot.selection.key, host },
        });
        if (!prepareHostConditionalBindings(snapshot.selection.branch, host)) {
          this.cleanup();
          return false;
        }
        cursor += 1;
        continue;
      }

      if (range.kind !== "keyed" || snapshot.kind !== "keyed") {
        this.cleanup();
        return false;
      }
      const keyedInstances = new Map<KeyedRowKey, CompilerKeyedRowInstance>();
      this.instances.push({ kind: "keyed", value: keyedInstances });
      const keyedBindingUpdates: CompilerPreparedKeyedRowBindingUpdates[] = [];
      for (let index = 0; index < snapshot.rows.items.length; index += 1) {
        const element = elements[cursor + index];
        if (!element) {
          this.cleanup();
          return false;
        }
        const descriptor = range.create(snapshot.rows.items[index], index);
        const scope = mountCompilerHostTree(this.owner, element, descriptor, this.onFallback);
        if (!scope) {
          this.cleanup();
          return false;
        }
        const instance: CompilerKeyedRowInstance = {
          key: snapshot.rows.keys[index],
          element,
          scope,
          values: range.bindings.map(() => UNSET_KEYED_ROW_BINDING),
          item: snapshot.rows.items[index],
          index,
          conditionalValues: new Map(),
        };
        let bindingUpdates: CompilerPreparedKeyedRowBindingUpdates | undefined;
        try {
          bindingUpdates = prepareKeyedRowBindingUpdates(
            range,
            instance,
            snapshot.rows.items[index],
            index,
          );
        } catch (error) {
          scope.cleanup();
          throw error;
        }
        if (!bindingUpdates) {
          scope.cleanup();
          this.cleanup();
          return false;
        }
        keyedInstances.set(snapshot.rows.keys[index], instance);
        keyedBindingUpdates.push(bindingUpdates);
      }
      preparedKeyedBindings[rangeIndex] = keyedBindingUpdates;
      cursor += snapshot.rows.items.length;
    }

    const trailingEnd = cursor + this.block.trailing;
    if (
      trailingEnd !== elements.length ||
      !this.mountStatic(elements.slice(cursor), descriptors.slice(cursor))
    ) {
      this.cleanup();
      return false;
    }
    this.staticSegments.push(elements.slice(cursor));
    if (!applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)) {
      this.cleanup();
      return false;
    }
    for (let index = 0; index < snapshots.length; index += 1) {
      const snapshot = snapshots[index];
      const instance = this.instances[index];
      if (
        snapshot.kind === "conditional" &&
        snapshot.selection.kind === "branch" &&
        instance?.kind === "conditional" &&
        instance.value
      ) {
        applyPreparedHostConditionalBindings(snapshot.selection.branch, instance.value.host);
      } else if (snapshot.kind === "keyed" && instance?.kind === "keyed") {
        const range = this.block.ranges[index];
        const bindingUpdates = preparedKeyedBindings[index]!;
        if (range.kind !== "keyed") continue;
        let rowIndex = 0;
        for (const row of instance.value.values()) {
          applyPreparedKeyedRowBindingUpdates(range, row, bindingUpdates[rowIndex]);
          rowIndex += 1;
        }
      }
    }
    this.unsubscribe = this.owner.subscribe(this.block.id, this.refresh);
    return true;
  }

  private firstInstanceElement(instance: NestedMixedRangeInstance): Element | null {
    if (instance.kind === "conditional") return instance.value?.host.element || null;
    return instance.value.values().next().value?.element || null;
  }

  private anchorAfter(rangeIndex: number): ChildNode | null {
    for (let next = rangeIndex + 1; next < this.instances.length; next += 1) {
      const staticAnchor = this.staticSegments[next]?.[0];
      if (staticAnchor) return staticAnchor;
      const rangeAnchor = this.firstInstanceElement(this.instances[next]);
      if (rangeAnchor) return rangeAnchor;
    }
    return this.staticSegments[this.instances.length]?.[0] || null;
  }

  private reconcileConditional(
    rangeIndex: number,
    range: CompilerMixedRange & { kind: "conditional" },
    selection: CompilerHostConditionalPreparedSelection,
  ): boolean {
    const instance = this.instances[rangeIndex];
    if (instance.kind !== "conditional") return false;
    const previous = instance.value;
    if (selection.kind === "empty") {
      previous?.host.scope?.cleanup();
      previous?.host.element.remove();
      instance.value = null;
      return true;
    }
    if (previous?.key === selection.key) {
      const descriptor = selection.branch.create();
      if (!previous.host.scope?.update(descriptor)) return false;
      applyHostConditionalBindings(selection.branch, previous.host);
      return true;
    }
    const descriptor = selection.branch.create();
    const element = createCompilerHostElement(this.root.ownerDocument, descriptor);
    const host = mountCompilerHostInstance(
      this.owner,
      element,
      descriptor,
      selection.branch,
      this.onFallback,
    );
    if (!host) return false;
    previous?.host.scope?.cleanup();
    if (previous) previous.host.element.replaceWith(element);
    else this.root.insertBefore(element, this.anchorAfter(rangeIndex));
    instance.value = { key: selection.key, host };
    return true;
  }

  private reconcileKeyed(
    rangeIndex: number,
    range: CompilerMixedRange & { kind: "keyed" },
    rows: NestedReadKeyedRange,
  ): boolean {
    const instance = this.instances[rangeIndex];
    if (instance.kind !== "keyed") return false;
    const previous = instance.value;
    const stable = reconcileStableNestedKeyedRows(range, previous, rows);
    if (stable !== undefined) return stable;
    const oldIndices = new Map<KeyedRowKey, number>();
    [...previous.keys()].forEach((key, index) => oldIndices.set(key, index));
    const nextKeys = new Set(rows.keys);
    for (const [key, row] of previous) {
      if (nextKeys.has(key)) continue;
      row.scope?.cleanup();
      row.element.remove();
    }

    const sequence = rows.keys.map((key) => oldIndices.get(key) ?? -1);
    const stablePositions = longestIncreasingSubsequencePositions(sequence);
    const nextInstances: CompilerKeyedRowInstance[] = [];
    for (let index = 0; index < rows.items.length; index += 1) {
      const key = rows.keys[index];
      const existing = previous.get(key);
      if (existing) {
        const descriptor = range.create(rows.items[index], index);
        if (!existing.scope?.update(descriptor)) return false;
        applyKeyedRowBindings(range, existing, rows.items[index], index);
        existing.item = rows.items[index];
        existing.index = index;
        nextInstances.push(existing);
        continue;
      }
      const descriptor = range.create(rows.items[index], index);
      const element = createCompilerHostElement(this.root.ownerDocument, descriptor);
      const scope = mountCompilerHostTree(this.owner, element, descriptor, this.onFallback);
      if (!scope) return false;
      let values: unknown[];
      try {
        values = readKeyedRowBindingValues(range, rows.items[index], index);
      } catch (error) {
        scope.cleanup();
        throw error;
      }
      nextInstances.push({
        key,
        element,
        scope,
        values,
        item: rows.items[index],
        index,
        conditionalValues: new Map(),
      });
    }

    let anchor = this.anchorAfter(rangeIndex);
    for (let index = nextInstances.length - 1; index >= 0; index -= 1) {
      const row = nextInstances[index];
      if (sequence[index] < 0 || (!stablePositions[index] && row.element.nextSibling !== anchor)) {
        this.root.insertBefore(row.element, anchor);
      }
      anchor = row.element;
    }
    instance.value = keyedRowInstancesByKey(nextInstances);
    return true;
  }

  private reconcileRange(rangeIndex: number, snapshot: NestedMixedRangeSnapshot): boolean {
    const range = this.block.ranges[rangeIndex];
    if (range.kind !== snapshot.kind) return false;
    return range.kind === "conditional" && snapshot.kind === "conditional"
      ? this.reconcileConditional(rangeIndex, range, snapshot.selection)
      : range.kind === "keyed" && snapshot.kind === "keyed"
        ? this.reconcileKeyed(rangeIndex, range, snapshot.rows)
        : false;
  }

  private refresh = (afterCommit?: () => void) => {
    if (!this.active) {
      afterCommit?.();
      return;
    }
    const snapshots = this.readSnapshots();
    if (!snapshots || snapshots.length !== this.instances.length) {
      this.onFallback();
      afterCommit?.();
      return;
    }
    if (!applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)) {
      this.onFallback();
      afterCommit?.();
      return;
    }
    const activeElement = this.root.ownerDocument.activeElement;
    const restoreFocus = Boolean(activeElement && this.root.contains(activeElement));
    for (let index = snapshots.length - 1; index >= 0; index -= 1) {
      if (!this.reconcileRange(index, snapshots[index])) {
        this.onFallback();
        afterCommit?.();
        return;
      }
    }
    if (
      restoreFocus &&
      activeElement?.isConnected &&
      activeElement.ownerDocument.activeElement !== activeElement &&
      "focus" in activeElement
    ) {
      (activeElement as HTMLElement).focus({ preventScroll: true });
    }
    afterCommit?.();
  };

  private updateStaticScopes(
    descriptor: CompilerHostElement,
    snapshots: readonly NestedMixedRangeSnapshot[],
  ): boolean {
    const descriptors = flattenCompilerHostElements(descriptor.children);
    let descriptorIndex = 0;
    let scopeIndex = 0;
    for (let rangeIndex = 0; rangeIndex < this.block.ranges.length; rangeIndex += 1) {
      const range = this.block.ranges[rangeIndex];
      for (let index = 0; index < range.before; index += 1) {
        const scope = this.staticScopes[scopeIndex++];
        const child = descriptors[descriptorIndex++];
        if (!scope || !child || !scope.update(child)) return false;
      }
      const snapshot = snapshots[rangeIndex];
      if (snapshot.kind === "conditional") {
        if (snapshot.selection.kind === "branch") descriptorIndex += 1;
      } else {
        descriptorIndex += snapshot.rows.items.length;
      }
    }
    for (let index = 0; index < this.block.trailing; index += 1) {
      const scope = this.staticScopes[scopeIndex++];
      const child = descriptors[descriptorIndex++];
      if (!scope || !child || !scope.update(child)) return false;
    }
    return scopeIndex === this.staticScopes.length && descriptorIndex === descriptors.length;
  }

  update(descriptor: CompilerHostElement): boolean {
    const block = descriptor.block;
    if (
      !this.active ||
      block?.kind !== "mixed-ranges" ||
      block.id !== this.block.id ||
      block.ranges.length !== this.block.ranges.length ||
      block.trailing !== this.block.trailing ||
      block.ranges.some(
        (range, index) =>
          range.kind !== this.block.ranges[index].kind ||
          range.before !== this.block.ranges[index].before,
      )
    ) {
      return false;
    }
    this.host = descriptor;
    this.block = block;
    const snapshots = this.readSnapshots();
    if (
      !snapshots ||
      snapshots.length !== this.instances.length ||
      !this.updateStaticScopes(descriptor, snapshots) ||
      !applyStaticRangeBindings(this.block.bindings, this.staticSegments, this.staticValues)
    ) {
      return false;
    }
    for (let index = snapshots.length - 1; index >= 0; index -= 1) {
      if (!this.reconcileRange(index, snapshots[index])) return false;
    }
    return true;
  }

  cleanup(): void {
    if (!this.active) return;
    this.active = false;
    this.unsubscribe?.();
    for (const instance of this.instances) {
      if (instance.kind === "conditional") {
        instance.value?.host.scope?.cleanup();
      } else {
        for (const row of instance.value.values()) row.scope?.cleanup();
      }
    }
    for (const scope of this.staticScopes) scope.cleanup();
    this.instances.length = 0;
    this.staticSegments.length = 0;
    this.staticScopes.length = 0;
    this.staticValues.length = 0;
  }
}

function createHostConditionalBlockComponent(
  owner: Pick<CompilerRuntimeFeatureOwner, "subscribe" | "getDefinitionVersion">,
): React.ComponentType<CompilerHostConditionalBlockProps> {
  interface State {
    fallback: boolean;
  }

  class FarmHostConditionalBlock extends React.Component<CompilerHostConditionalBlockProps, State> {
    static displayName = "FarmCompiledHostConditional";

    state: State = { fallback: false };
    private root: Element | null = null;
    private mounted = false;
    private fallbackRequested = false;
    private fallbackVersion = 0;
    private propSyncQueued = false;
    private currentProps = this.props;
    declare private stop: (() => void) | undefined;
    declare private id: number | undefined;
    private readonly fallbackUnsubscribers = new Map<number, () => void>();
    private fallbackKeysWereUnsafe = false;
    private activeBranch: "truthy" | "falsy" | null = null;
    private instance: CompilerHostInstance | null = null;
    private definitionVersion = owner.getDefinitionVersion?.();

    private requestNestedFallback = () => {
      this.instance?.scope?.cleanup();
      this.activateFallback();
    };

    private refreshFallbackDescendant: CompilerBlockRefresh = (afterCommit) => {
      this.prepareFallbackUpdate();
      this.forceUpdate(afterCommit);
    };

    private subscribeFallbackDescendants(): void {
      const ids = new Set<number>();
      const selection = hostConditionalSelection(this.currentProps);
      if (selection.kind === "branch") {
        collectActiveCompilerHostBlockIds(selection.branch.create(), ids);
      }
      ids.delete(this.currentProps.id);
      reconcileCompilerFallbackSubscriptions(
        owner,
        this.fallbackUnsubscribers,
        ids,
        this.refreshFallbackDescendant,
      );
    }

    private hasUnsafeFallbackKeys(): boolean {
      try {
        const selection = hostConditionalSelection(this.currentProps);
        return (
          selection.kind === "branch" && hasUnsafeCompilerFallbackKeys(selection.branch.create())
        );
      } catch {
        return true;
      }
    }

    private prepareFallbackUpdate(): void {
      const unsafeKeys = this.hasUnsafeFallbackKeys();
      if (unsafeKeys || this.fallbackKeysWereUnsafe) this.fallbackVersion += 1;
      this.fallbackKeysWereUnsafe = unsafeKeys;
    }

    private captureRoot = (root: Element | null) => {
      this.root = root;
    };

    private adopt(): boolean {
      if (!this.root) return false;
      const selection = hostConditionalSelection(this.currentProps);
      if (selection.kind === "fallback") return false;
      if (selection.kind === "empty") {
        if (this.root.childNodes.length !== 0) return false;
        this.instance?.scope?.cleanup();
        this.activeBranch = null;
        this.instance = null;
        return true;
      }
      if (
        this.root.childNodes.length !== 1 ||
        this.root.firstElementChild === null ||
        this.root.firstElementChild !== this.root.firstChild
      ) {
        return false;
      }
      const descriptor = selection.branch.create();
      const element = this.root.firstElementChild;
      if (!matchesCompilerHostElement(element, descriptor)) return false;
      const instance = mountCompilerHostInstance(
        owner,
        element,
        descriptor,
        selection.branch,
        this.requestNestedFallback,
      );
      if (!instance) return false;
      this.instance?.scope?.cleanup();
      this.activeBranch = selection.key;
      this.instance = instance;
      return true;
    }

    private activateFallback(afterCommit?: () => void): void {
      if (!this.mounted || this.state.fallback || this.fallbackRequested) {
        afterCommit?.();
        return;
      }
      this.fallbackRequested = true;
      this.instance?.scope?.cleanup();
      this.instance = null;
      this.activeBranch = null;
      this.subscribeFallbackDescendants();
      this.fallbackKeysWereUnsafe = this.hasUnsafeFallbackKeys();
      // One key change on entry: the compiled path mutated the DOM behind
      // React's back, so the first fallback render must rebuild the subtree.
      this.fallbackVersion += 1;
      this.setState({ fallback: true }, afterCommit);
    }

    private reconcile(afterCommit?: () => void): void {
      if (!this.mounted || !this.root) {
        afterCommit?.();
        return;
      }
      if (this.state.fallback) {
        this.prepareFallbackUpdate();
        this.forceUpdate(afterCommit);
        return;
      }

      const selection = hostConditionalSelection(this.currentProps);
      if (selection.kind === "fallback") {
        this.activateFallback(afterCommit);
        return;
      }
      if (selection.kind === "empty") {
        this.instance?.scope?.cleanup();
        if (this.instance) this.instance.element.remove();
        this.activeBranch = null;
        this.instance = null;
        afterCommit?.();
        return;
      }
      if (this.activeBranch === selection.key && this.instance) {
        const descriptor = selection.branch.create();
        const scope = mountCompilerHostTree(
          owner,
          this.instance.element,
          descriptor,
          this.requestNestedFallback,
        );
        if (!scope) {
          this.activateFallback(afterCommit);
          return;
        }
        this.instance.scope?.cleanup();
        this.instance.scope = scope;
        applyHostConditionalBindings(selection.branch, this.instance);
        afterCommit?.();
        return;
      }

      const descriptor = selection.branch.create();
      const element = createCompilerHostElement(this.root.ownerDocument, descriptor);
      const instance = mountCompilerHostInstance(
        owner,
        element,
        descriptor,
        selection.branch,
        this.requestNestedFallback,
      );
      if (!instance) {
        this.activateFallback(afterCommit);
        return;
      }
      this.instance?.scope?.cleanup();
      this.root.replaceChildren(element);
      this.activeBranch = selection.key;
      this.instance = instance;
      afterCommit?.();
    }

    private refresh = (afterCommit?: () => void) => {
      this.reconcile(afterCommit);
    };

    private listen(): void {
      const id = this.currentProps.id;
      const stop = this.stop;
      if (this.id === id) return;
      stop?.();
      this.stop = owner.subscribe(id, this.refresh);
      this.id = id;
    }

    private schedulePropSync(): void {
      if (this.propSyncQueued) return;
      this.propSyncQueued = true;
      scheduleCompilerMicrotask(() => {
        this.propSyncQueued = false;
        if (this.mounted && !this.state.fallback) {
          this.listen();
          this.reconcile();
        }
      });
    }

    shouldComponentUpdate(nextProps: CompilerHostConditionalBlockProps, nextState: State): boolean {
      const definitionChanged = this.definitionVersion !== owner.getDefinitionVersion?.();
      this.currentProps = nextProps;
      if (this.state.fallback && nextState.fallback) this.prepareFallbackUpdate();
      if (nextState.fallback || this.state.fallback) return true;
      if (definitionChanged) return true;
      this.schedulePropSync();
      return false;
    }

    componentDidMount(): void {
      this.mounted = true;
      this.listen();
      // Replay must restore nested listeners even before the fallback state update commits.
      if (this.state.fallback || this.fallbackRequested) {
        this.subscribeFallbackDescendants();
        this.fallbackKeysWereUnsafe = this.hasUnsafeFallbackKeys();
      } else if (!this.adopt()) this.activateFallback();
    }

    componentDidUpdate(): void {
      this.listen();
      const nextDefinitionVersion = owner.getDefinitionVersion?.();
      const definitionChanged = this.definitionVersion !== nextDefinitionVersion;
      this.definitionVersion = nextDefinitionVersion;
      if (this.state.fallback) {
        this.subscribeFallbackDescendants();
      } else if (definitionChanged && !this.adopt()) {
        this.activateFallback();
      }
    }

    componentWillUnmount(): void {
      this.mounted = false;
      const stop = this.stop;
      stop?.();
      this.id = undefined;
      clearCompilerFallbackSubscriptions(this.fallbackUnsubscribers);
      this.fallbackKeysWereUnsafe = false;
      this.instance?.scope?.cleanup();
      // React 18 replays lifecycles without detaching refs; captureRoot owns ref cleanup.
      this.activeBranch = null;
      this.instance = null;
    }

    render(): React.ReactNode {
      const container = this.currentProps.render();
      if (!React.isValidElement(container) || typeof container.type !== "string") {
        throw new TypeError(
          `Compiled host conditional ${this.currentProps.id} must own one host container.`,
        );
      }
      return React.cloneElement(container, {
        key: this.state.fallback ? `react-${this.fallbackVersion}` : "compiled",
        ref: this.captureRoot,
      } as React.Attributes);
    }
  }

  return FarmHostConditionalBlock;
}

function createConditionalRangesBlockComponent(
  owner: Pick<CompilerRuntimeFeatureOwner, "subscribe" | "getDefinitionVersion">,
): React.ComponentType<CompilerConditionalRangesBlockProps> {
  interface State {
    fallback: boolean;
  }

  interface ConditionalRangeInstance {
    key: "truthy" | "falsy";
    host: CompilerHostInstance;
  }

  class FarmConditionalRangesBlock extends React.Component<
    CompilerConditionalRangesBlockProps,
    State
  > {
    static displayName = "FarmCompiledConditionalRanges";

    state: State = { fallback: false };
    private root: Element | null = null;
    private mounted = false;
    private fallbackRequested = false;
    private fallbackVersion = 0;
    private propFallbackQueued = false;
    private currentProps = this.props;
    declare private stop: (() => void) | undefined;
    declare private id: number | undefined;
    private readonly fallbackUnsubscribers = new Map<number, () => void>();
    private fallbackKeysWereUnsafe = false;
    private rangeInstances: Array<ConditionalRangeInstance | null> = [];
    private staticSegments: Element[][] = [];
    private readonly staticValues: unknown[] = [];
    private definitionVersion = owner.getDefinitionVersion?.();

    private requestNestedFallback = () => {
      for (const instance of this.rangeInstances) instance?.host.scope?.cleanup();
      this.activateFallback();
    };

    private refreshFallbackDescendant: CompilerBlockRefresh = (afterCommit) => {
      this.prepareFallbackUpdate();
      this.forceUpdate(afterCommit);
    };

    private subscribeFallbackDescendants(): void {
      const ids = new Set<number>();
      for (const range of this.currentProps.ranges) {
        const selection = hostConditionalSelection(range);
        if (selection.kind === "branch") {
          collectActiveCompilerHostBlockIds(selection.branch.create(), ids);
        }
      }
      ids.delete(this.currentProps.id);
      reconcileCompilerFallbackSubscriptions(
        owner,
        this.fallbackUnsubscribers,
        ids,
        this.refreshFallbackDescendant,
      );
    }

    private hasUnsafeFallbackKeys(): boolean {
      try {
        for (const range of this.currentProps.ranges) {
          const selection = hostConditionalSelection(range);
          if (
            selection.kind === "branch" &&
            hasUnsafeCompilerFallbackKeys(selection.branch.create())
          ) {
            return true;
          }
        }
        return false;
      } catch {
        return true;
      }
    }

    private prepareFallbackUpdate(): void {
      const unsafeKeys = this.hasUnsafeFallbackKeys();
      if (unsafeKeys || this.fallbackKeysWereUnsafe) this.fallbackVersion += 1;
      this.fallbackKeysWereUnsafe = unsafeKeys;
    }

    private captureRoot = (root: Element | null) => {
      this.root = root;
      this.currentProps.rootRef?.(root);
    };

    private readSelections(
      props: CompilerConditionalRangesBlockProps,
    ): CompilerHostConditionalPreparedSelection[] | null {
      const selections: CompilerHostConditionalPreparedSelection[] = [];
      for (const range of props.ranges) {
        const selection = hostConditionalSelection(range);
        if (selection.kind === "fallback") return null;
        selections.push(selection);
      }
      return selections;
    }

    private adopt(props: CompilerConditionalRangesBlockProps = this.currentProps): boolean {
      if (!this.root || !Number.isSafeInteger(props.trailing) || props.trailing < 0) return false;
      const selections = this.readSelections(props);
      if (!selections) return false;
      const elements = [...this.root.children];
      const staticSegments: Element[][] = [];
      const instances: Array<ConditionalRangeInstance | null> = [];
      const staticValues = this.staticValues.slice();
      const cleanupInstances = () => {
        for (const instance of instances) instance?.host.scope?.cleanup();
      };
      let cursor = 0;

      for (let rangeIndex = 0; rangeIndex < props.ranges.length; rangeIndex += 1) {
        const range = props.ranges[rangeIndex];
        if (!Number.isSafeInteger(range.before) || range.before < 0) {
          cleanupInstances();
          return false;
        }
        const staticEnd = cursor + range.before;
        if (staticEnd > elements.length) {
          cleanupInstances();
          return false;
        }
        staticSegments.push(elements.slice(cursor, staticEnd));
        cursor = staticEnd;

        const selection = selections[rangeIndex];
        if (selection.kind === "empty") {
          instances.push(null);
          continue;
        }
        const element = elements[cursor];
        if (!element) {
          cleanupInstances();
          return false;
        }
        const descriptor = selection.branch.create();
        if (!matchesCompilerHostElement(element, descriptor)) {
          cleanupInstances();
          return false;
        }
        const host = mountCompilerHostInstance(
          owner,
          element,
          descriptor,
          selection.branch,
          this.requestNestedFallback,
          false, // Commit only after every sibling range validates.
        );
        if (!host) {
          cleanupInstances();
          return false;
        }
        instances.push({
          key: selection.key,
          host,
        });
        try {
          if (!prepareHostConditionalBindings(selection.branch, host)) {
            cleanupInstances();
            return false;
          }
        } catch (error) {
          cleanupInstances();
          throw error;
        }
        cursor += 1;
      }

      if (cursor + props.trailing !== elements.length) {
        cleanupInstances();
        return false;
      }
      staticSegments.push(elements.slice(cursor));
      try {
        if (!applyStaticRangeBindings(props.bindings, staticSegments, staticValues)) {
          cleanupInstances();
          return false;
        }
        for (let index = 0; index < selections.length; index += 1) {
          const selection = selections[index];
          const instance = instances[index];
          if (selection.kind === "branch" && instance) {
            applyPreparedHostConditionalBindings(selection.branch, instance.host);
          }
        }
      } catch (error) {
        cleanupInstances();
        throw error;
      }
      for (const instance of this.rangeInstances) instance?.host.scope?.cleanup();
      this.staticSegments = staticSegments;
      this.rangeInstances = instances;
      this.staticValues.length = 0;
      this.staticValues.push(...staticValues);
      return true;
    }

    private anchorAfter(rangeIndex: number): ChildNode | null {
      for (let next = rangeIndex + 1; next < this.rangeInstances.length; next += 1) {
        const staticAnchor = this.staticSegments[next]?.[0];
        if (staticAnchor) return staticAnchor;
        const rangeAnchor = this.rangeInstances[next]?.host.element;
        if (rangeAnchor) return rangeAnchor;
      }
      return this.staticSegments[this.rangeInstances.length]?.[0] || null;
    }

    private reconcileRange(
      rangeIndex: number,
      selection: CompilerHostConditionalPreparedSelection,
    ): boolean {
      if (!this.root) return false;
      const previous = this.rangeInstances[rangeIndex];
      if (selection.kind === "empty") {
        previous?.host.scope?.cleanup();
        previous?.host.element.remove();
        this.rangeInstances[rangeIndex] = null;
        return true;
      }
      if (previous?.key === selection.key) {
        const descriptor = selection.branch.create();
        const scope = mountCompilerHostTree(
          owner,
          previous.host.element,
          descriptor,
          this.requestNestedFallback,
        );
        if (!scope) {
          this.requestNestedFallback();
          return false;
        }
        previous.host.scope?.cleanup();
        previous.host.scope = scope;
        applyHostConditionalBindings(selection.branch, previous.host);
        return true;
      }

      const descriptor = selection.branch.create();
      const element = createCompilerHostElement(this.root.ownerDocument, descriptor);
      const host = mountCompilerHostInstance(
        owner,
        element,
        descriptor,
        selection.branch,
        this.requestNestedFallback,
      );
      if (!host) {
        this.requestNestedFallback();
        return false;
      }
      previous?.host.scope?.cleanup();
      if (previous) previous.host.element.replaceWith(element);
      else this.root.insertBefore(element, this.anchorAfter(rangeIndex));
      this.rangeInstances[rangeIndex] = {
        key: selection.key,
        host,
      };
      return true;
    }

    private reconcile(afterCommit?: () => void): void {
      if (!this.mounted || !this.root) {
        afterCommit?.();
        return;
      }
      if (this.state.fallback) {
        this.prepareFallbackUpdate();
        this.forceUpdate(afterCommit);
        return;
      }
      if (this.currentProps.ranges.length !== this.rangeInstances.length) {
        this.activateFallback(afterCommit);
        return;
      }
      const selections = this.readSelections(this.currentProps);
      if (!selections) {
        this.activateFallback(afterCommit);
        return;
      }
      if (
        !applyStaticRangeBindings(
          this.currentProps.bindings,
          this.staticSegments,
          this.staticValues,
        )
      ) {
        this.activateFallback(afterCommit);
        return;
      }

      for (let rangeIndex = this.rangeInstances.length - 1; rangeIndex >= 0; rangeIndex -= 1) {
        if (!this.reconcileRange(rangeIndex, selections[rangeIndex])) {
          afterCommit?.();
          return;
        }
      }
      afterCommit?.();
    }

    private refresh = (afterCommit?: () => void) => {
      this.reconcile(afterCommit);
    };

    private listen(): void {
      const id = this.currentProps.id;
      const stop = this.stop;
      if (this.id === id) return;
      stop?.();
      this.stop = owner.subscribe(id, this.refresh);
      this.id = id;
    }

    private activateFallback(afterCommit?: () => void): void {
      if (!this.mounted || this.state.fallback || this.fallbackRequested) {
        afterCommit?.();
        return;
      }
      this.fallbackRequested = true;
      for (const instance of this.rangeInstances) instance?.host.scope?.cleanup();
      this.subscribeFallbackDescendants();
      this.fallbackKeysWereUnsafe = this.hasUnsafeFallbackKeys();
      this.setState({ fallback: true }, afterCommit);
    }

    private schedulePropFallback(): void {
      if (this.propFallbackQueued) return;
      this.propFallbackQueued = true;
      queueMicrotask(() => {
        this.propFallbackQueued = false;
        if (this.mounted && !this.state.fallback) {
          this.listen();
          this.activateFallback();
        }
      });
    }

    shouldComponentUpdate(
      nextProps: CompilerConditionalRangesBlockProps,
      nextState: State,
    ): boolean {
      const definitionChanged = this.definitionVersion !== owner.getDefinitionVersion?.();
      this.currentProps = nextProps;
      if (this.state.fallback && nextState.fallback) this.prepareFallbackUpdate();
      if (nextState.fallback || this.state.fallback) return true;
      if (definitionChanged) return true;
      this.schedulePropFallback();
      return false;
    }

    componentDidMount(): void {
      this.mounted = true;
      this.listen();
      // Replay must restore nested listeners even before the fallback state update commits.
      if (this.state.fallback || this.fallbackRequested) {
        this.subscribeFallbackDescendants();
        this.fallbackKeysWereUnsafe = this.hasUnsafeFallbackKeys();
      } else if (!this.adopt()) this.activateFallback();
    }

    componentDidUpdate(): void {
      this.listen();
      const nextDefinitionVersion = owner.getDefinitionVersion?.();
      const definitionChanged = this.definitionVersion !== nextDefinitionVersion;
      this.definitionVersion = nextDefinitionVersion;
      if (this.state.fallback) {
        this.subscribeFallbackDescendants();
      } else if (definitionChanged && !this.adopt()) {
        this.activateFallback();
      }
    }

    componentWillUnmount(): void {
      this.mounted = false;
      const stop = this.stop;
      stop?.();
      this.id = undefined;
      clearCompilerFallbackSubscriptions(this.fallbackUnsubscribers);
      this.fallbackKeysWereUnsafe = false;
      for (const instance of this.rangeInstances) instance?.host.scope?.cleanup();
      // Keep the attached root for React 18 replay; captureRoot clears real detachments.
      this.rangeInstances = [];
      this.staticSegments = [];
      this.staticValues.length = 0;
    }

    render(): React.ReactNode {
      const container = this.currentProps.render();
      if (!React.isValidElement(container) || typeof container.type !== "string") {
        throw new TypeError(
          `Compiled conditional ranges ${this.currentProps.id} must own one host container.`,
        );
      }
      return React.cloneElement(container, {
        key: this.state.fallback ? `react-${this.fallbackVersion}` : "compiled",
        ref: this.captureRoot,
      } as React.Attributes);
    }
  }

  return FarmConditionalRangesBlock;
}

/** Returns positions forming the LIS while ignoring newly inserted (-1) entries. */
function longestIncreasingSubsequencePositions(sequence: readonly number[]): Uint8Array {
  const tails: number[] = [];
  const previous = new Int32Array(sequence.length).fill(-1);

  for (let index = 0; index < sequence.length; index += 1) {
    if (sequence[index] < 0) continue;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sequence[tails[middle]] < sequence[index]) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1];
    tails[low] = index;
  }

  // positions[index] is 1 when that row is part of the stable subsequence.
  const positions = new Uint8Array(sequence.length);
  let cursor = tails.at(-1) ?? -1;
  while (cursor >= 0) {
    positions[cursor] = 1;
    cursor = previous[cursor];
  }
  return positions;
}

function reorderCompilerKeyedRows(
  root: Element,
  instances: readonly CompilerKeyedRowInstance[],
  sequence: readonly number[],
  anchor: ChildNode | null,
): void {
  const activeElement = compilerFocusedElement(root);
  const stablePositions = longestIncreasingSubsequencePositions(sequence);
  for (let index = instances.length - 1; index >= 0; index -= 1) {
    const instance = instances[index];
    if (sequence[index] < 0) {
      let start = index;
      while (start > 0 && sequence[start - 1] < 0) start -= 1;
      // Insert the new run directly, in order, ahead of the anchor.
      for (let itemIndex = start; itemIndex <= index; itemIndex += 1) {
        root.insertBefore(instances[itemIndex].element, anchor);
      }
      anchor = instances[start].element;
      index = start;
    } else {
      if (!stablePositions[index] && instance.element.nextSibling !== anchor) {
        root.insertBefore(instance.element, anchor);
      }
      anchor = instance.element;
    }
  }
  restoreCompilerFocus(activeElement);
}

const RESOLVED_COMPILER_MICROTASK = Promise.resolve();
// Compiled updates scheduled and not yet run. A compiled root restores controlled fields only once
// none remain, as React DOM restores them after it has flushed an event's updates.
let pendingCompilerMicrotasks = 0;

/**
 * Runs `callback` as a microtask, in the same queue and order as `queueMicrotask`. Every compiled
 * update schedules one, and in Chrome a reaction on an already-resolved promise skips the binding
 * and async-task bookkeeping `queueMicrotask` pays per call. A throw is rethrown through
 * `queueMicrotask` so it is reported as an uncaught error, not an unhandled rejection.
 */
function scheduleCompilerMicrotask(callback: () => void): void {
  pendingCompilerMicrotasks += 1;
  void RESOLVED_COMPILER_MICROTASK.then(() => {
    pendingCompilerMicrotasks -= 1;
    try {
      callback();
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  });
}

function compilerFocusedElement(root: Element): Element | null {
  const activeElement = root.ownerDocument.activeElement;
  return activeElement && root.contains(activeElement) ? activeElement : null;
}

function restoreCompilerFocus(activeElement: Element | null): void {
  if (
    activeElement?.isConnected &&
    activeElement.ownerDocument.activeElement !== activeElement &&
    "focus" in activeElement
  ) {
    (activeElement as HTMLElement).focus({ preventScroll: true });
  }
}

function reverseCompilerKeyedRows(root: Element, instances: CompilerKeyedRowInstance[]): void {
  const activeElement = compilerFocusedElement(root);
  let anchor = instances[0]?.element || null;
  for (let sourceIndex = 1; sourceIndex < instances.length; sourceIndex += 1) {
    const element = instances[sourceIndex].element;
    root.insertBefore(element, anchor);
    anchor = element;
  }
  instances.reverse();
  for (let index = 0; index < instances.length; index += 1) {
    instances[index].index = index;
  }
  restoreCompilerFocus(activeElement);
}

type RowConditionalRefresh = (item: unknown, index: number, afterCommit?: () => void) => void;

interface RowConditionalOwner {
  subscribe(key: KeyedRowKey, id: number, refresh: RowConditionalRefresh): () => void;
}

interface RowConditionalProps {
  owner: RowConditionalOwner;
  rowKey: KeyedRowKey;
  id: number;
  renderVersion: number;
  item: unknown;
  index: number;
  render(item: unknown, index: number): React.ReactNode;
}

interface RowConditionalState {
  renderVersion: number;
  item: unknown;
  index: number;
}

interface KeyedRowConditionalRuntime {
  readValues(
    props: Pick<CompilerKeyedRowsBlockProps, "conditionals">,
    item: unknown,
    index: number,
  ): ReadonlyMap<number, readonly unknown[]>;
  refresh(
    props: CompilerKeyedRowsBlockProps,
    instance: CompilerKeyedRowInstance,
    key: KeyedRowKey,
    item: unknown,
    index: number,
    changes: RowConditionalChange[],
  ): void;
  /** Owns conditional rendering and subscriptions only for features that need them. */
  create(context: KeyedRowConditionalContext): KeyedRowConditionalBlock;
}

interface KeyedRowConditionalContext {
  readonly state: { readonly fallback: boolean };
  readonly currentProps: CompilerKeyedRowsBlockProps;
  readonly renderVersion: number;
}

type KeyedRowConditionalRender = Parameters<CompilerKeyedRowsBlockProps["render"]>[1];

interface KeyedRowConditionalBlock {
  readonly listeners: RowConditionalListeners;
  readonly render: KeyedRowConditionalRender;
  prune(instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>): void;
  /** Refreshes changed boundaries synchronously, then calls afterCommit once. */
  notify(changes: readonly RowConditionalChange[], afterCommit?: () => void): void;
}

type RowConditionalListeners = Map<KeyedRowKey, Map<number, RowConditionalRefresh>>;

interface RowConditionalChange {
  key: KeyedRowKey;
  id: number;
  item: unknown;
  index: number;
}

interface KeyedRowHostRuntime {
  mount(
    element: Element,
    descriptor: CompilerHostElement,
    requestFallback: () => void,
  ): CompilerHostTreeScope | null;
  /**
   * Adds the row events named name that the mounted elements from the event target up to the
   * row root carry, in a branch or not. Their descriptors list them, so they have no path.
   */
  matchEvents(
    row: Element,
    target: Node,
    name: string,
    events: readonly CompilerKeyedRowEvent[],
    matches: KeyedRowEventMatch[],
  ): void;
}

interface KeyedRowEventMatch {
  descriptor: CompilerKeyedRowEvent;
  target: Element;
  /** Elements below the row root, so handlers run innermost first, as in React. */
  depth: number;
}

interface KeyedUpdateRuntime {
  commit(
    value: unknown,
    instances?: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  ): object | undefined;
  append(
    props: CompilerKeyedRowsBlockProps,
    dirtyState: ReadonlySet<number>,
    collectionToken: object | undefined,
    instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
    root: Element,
    reactOwnedRows: boolean,
  ): ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> | undefined;
  // Validates every retained row, then deletes the removed rows from the owned
  // input map in place and returns it.
  filter?(
    props: CompilerKeyedRowsBlockProps,
    dirtyState: ReadonlySet<number>,
    collectionToken: object | undefined,
    instances: Map<KeyedRowKey, CompilerKeyedRowInstance>,
    reactOwnedRows: boolean,
  ): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined;
  // Transfers a fresh runtime-owned native map after validating the full update.
  prepend?(
    props: CompilerKeyedRowsBlockProps,
    dirtyState: ReadonlySet<number>,
    collectionToken: object | undefined,
    instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
    root: Element,
    reactOwnedRows: boolean,
  ): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined;
  rollingWindow?(
    props: CompilerKeyedRowsBlockProps,
    dirtyState: ReadonlySet<number>,
    collectionToken: object | undefined,
    instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
    root: Element,
    reactOwnedRows: boolean,
  ): ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> | undefined;
  // Returns the owned input for binding-only updates, or a fresh owned native map.
  position?(
    props: CompilerKeyedRowsBlockProps,
    dirtyState: ReadonlySet<number>,
    collectionToken: object | undefined,
    instances: Map<KeyedRowKey, CompilerKeyedRowInstance>,
    root: Element,
    reactOwnedRows: boolean,
  ): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined;
  // Returns a runtime-owned native map containing only retained row instances:
  // reorders may remove rows, but never create or replace their root elements.
  reorder?(
    props: CompilerKeyedRowsBlockProps,
    dirtyState: ReadonlySet<number>,
    collectionToken: object | undefined,
    instances: Map<KeyedRowKey, CompilerKeyedRowInstance>,
    root: Element,
    reactOwnedRows: boolean,
  ): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined;
  reconcile(
    props: CompilerKeyedRowsBlockProps,
    dirtyState: ReadonlySet<number>,
    collectionToken: object | undefined,
    instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
    conditionals: KeyedRowConditionalRuntime | undefined,
  ):
    | {
        collectionToken: object | undefined;
        conditionalChanges: readonly {
          key: KeyedRowKey;
          id: number;
          item: unknown;
          index: number;
        }[];
        fallback: boolean;
      }
    | undefined;
}

const keyedUpdateRuntime: KeyedUpdateRuntime = {
  append: reconcileCompilerKeyedArrayAppend,
  commit: commitCompilerKeyedCollection,
  reconcile: reconcileCompilerKeyedMapUpdate,
};

// Compiler-proven append-only hints do not need the map-update fast path.
// Unhinted and rejected updates retain the complete keyed reconciliation path.
const keyedAppendOnlyUpdateRuntime: KeyedUpdateRuntime = {
  append: reconcileCompilerKeyedArrayAppend,
  commit: commitCompilerKeyedCollection,
  reconcile: () => undefined,
};

// These immutable compositions have no observable effects. Mark their creation
// as pure so unused feature chains can be removed by Rollup and Rolldown alike.
const keyedFilterUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedUpdateRuntime,
  filter: reconcileCompilerKeyedArrayFilter,
}))();

// Only selected when the compiler emits removal hints without map/append hints.
// Other updates continue through the existing full keyed reconciliation path.
const keyedFilterOnlyUpdateRuntime: KeyedUpdateRuntime = {
  append: () => undefined,
  commit: commitCompilerKeyedCollection,
  reconcile: () => undefined,
  filter: reconcileCompilerKeyedArrayFilter,
};

const keyedPrependUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedUpdateRuntime,
  prepend: reconcileCompilerKeyedArrayPrepend,
}))();

// Compiler-proven prepend-only hints omit map/append fast paths, not fallback.
const keyedPrependOnlyUpdateRuntime: KeyedUpdateRuntime = {
  append: () => undefined,
  commit: commitCompilerKeyedCollection,
  reconcile: () => undefined,
  prepend: reconcileCompilerKeyedArrayPrepend,
};

const keyedFilterPrependUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedFilterUpdateRuntime,
  prepend: reconcileCompilerKeyedArrayPrepend,
}))();

const keyedStructuralPrependUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedFilterPrependUpdateRuntime,
  prepend: reconcileCompilerKeyedArrayPrependWithStructural,
}))();

const keyedPositionUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedUpdateRuntime,
  position: reconcileCompilerKeyedArrayPosition,
}))();

const keyedBatchPositionUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedUpdateRuntime,
  position: reconcileCompilerKeyedArrayPositionWithBatch,
}))();

const keyedWindowPositionUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedUpdateRuntime,
  position: reconcileCompilerKeyedArrayPositionWithWindow,
}))();

const keyedReorderUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedUpdateRuntime,
  reorder: reconcileCompilerKeyedArrayReorder,
}))();

const keyedMapReorderUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedUpdateRuntime,
  reorder: reconcileCompilerKeyedArrayReorderWithMap,
}))();

const keyedCompleteUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedFilterPrependUpdateRuntime,
  rollingWindow: reconcileCompilerKeyedArrayRollingWindow,
}))();

const keyedEveryUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedCompleteUpdateRuntime,
  position: reconcileCompilerKeyedArrayPosition,
  reorder: reconcileCompilerKeyedArrayReorderWithMapAndStructural,
}))();

const keyedBatchEveryUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedEveryUpdateRuntime,
  position: reconcileCompilerKeyedArrayPositionWithBatch,
}))();

const keyedWindowEveryUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedEveryUpdateRuntime,
  position: reconcileCompilerKeyedArrayPositionWithWindow,
}))();

const keyedWindowEveryStructuralAppendUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedWindowEveryUpdateRuntime,
  append: reconcileCompilerKeyedArrayAppendWithStructural,
}))();

const keyedWindowEveryStructuralAppendMapUpdateRuntime: KeyedUpdateRuntime =
  /* @__PURE__ */ (() => ({
    ...keyedWindowEveryStructuralAppendUpdateRuntime,
    append: reconcileCompilerKeyedArrayAppendMapWithStructural,
    commit: commitCompilerKeyedCollectionWithItemSnapshot,
  }))();

const keyedCompleteCompatibilityUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedWindowEveryStructuralAppendMapUpdateRuntime,
  prepend: reconcileCompilerKeyedArrayPrependWithStructural,
}))();

const keyedCompleteStructuralPrependMapUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedCompleteCompatibilityUpdateRuntime,
  prepend: reconcileCompilerKeyedArrayPrependMapWithStructural,
}))();

const keyedMappedRollingWindowUpdateRuntime: KeyedUpdateRuntime = /* @__PURE__ */ (() => ({
  ...keyedCompleteStructuralPrependMapUpdateRuntime,
  rollingWindow: reconcileCompilerKeyedArrayMappedRollingWindow,
}))();

interface KeyedRowsRuntimeOptions {
  conditionals?: KeyedRowConditionalRuntime;
  hostBlocks?: KeyedRowHostRuntime;
  keyedUpdates?: KeyedUpdateRuntime;
  keyedTargets?: (props: CompilerKeyedRowsBlockProps) => KeyedTargetRuntime | undefined;
}

function reconcileCompilerKeyedMapUpdate(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  conditionals: KeyedRowConditionalRuntime | undefined,
): ReturnType<KeyedUpdateRuntime["reconcile"]> {
  const dependency = props.collectionDependency;
  if (dependency === undefined) return undefined;
  const dependencies = props.dependencies || props.structureDependencies || [];
  const relevantDirty = [...dirtyState].filter((index) => dependencies.includes(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== dependency) return undefined;

  const finalValue = props.items();
  const hintedIndices = compilerKeyedMapChangedIndices(finalValue, collectionToken);
  if (!hintedIndices || !Array.isArray(finalValue) || finalValue.length !== instances.size) {
    return undefined;
  }

  const changedIndices = [...new Set(hintedIndices)].sort((left, right) => left - right);
  const updates: Array<{
    key: KeyedRowKey;
    item: unknown;
    index: number;
    instance: CompilerKeyedRowInstance;
  }> = [];
  try {
    for (const index of changedIndices) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= finalValue.length) return undefined;
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      const instance = instances.get(key);
      if (!instance || instance.index !== index) return undefined;
      updates.push({ key, item, index, instance });
    }
  } catch {
    return undefined;
  }

  const conditionalChanges: Array<{
    key: KeyedRowKey;
    id: number;
    item: unknown;
    index: number;
  }> = [];
  for (const { key, item, index, instance } of updates) {
    if (props.hostBlocks) {
      const descriptor = props.create(item, index);
      if (!instance.scope?.update(descriptor)) {
        return { collectionToken, conditionalChanges: [], fallback: true };
      }
    }
    applyKeyedRowBindings(props, instance, item, index);
    conditionals?.refresh(props, instance, key, item, index, conditionalChanges);
    instance.item = item;
  }
  return {
    collectionToken: commitCompilerKeyedCollection(finalValue),
    conditionalChanges,
    fallback: false,
  };
}

function reconcileCompilerKeyedArrayMapReorder(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: Map<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
  preparedReorder?: CompilerPreparedKeyedArrayReorder,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.reorderIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }
  const finalValue = preparedReorder?.value ?? props.items();
  const update =
    preparedReorder?.update ||
    compilerKeyedArrayReorder(finalValue, collectionToken, instances.size);
  if (
    !update?.mapped ||
    !update.mappedItemSources ||
    update.structuralUpdate ||
    !Array.isArray(finalValue)
  ) {
    return undefined;
  }

  const previousInstances = [...instances.values()];
  const reverse = update.kind === CompilerKeyedArrayReorderKind.Reverse;
  const prepared = (() => {
    const changed: Array<{
      bindingUpdates: CompilerPreparedKeyedRowBindingUpdates;
      instance: CompilerKeyedRowInstance;
      item: unknown;
    }> = [];
    try {
      const instancesByItem =
        update.kind === CompilerKeyedArrayReorderKind.Permutation
          ? new Map<unknown, CompilerKeyedRowInstance>()
          : undefined;
      if (instancesByItem) {
        for (let sourceIndex = 0; sourceIndex < previousInstances.length; sourceIndex += 1) {
          const instance = previousInstances[sourceIndex];
          if (instance.index !== sourceIndex || instancesByItem.has(instance.item))
            return undefined;
          instancesByItem.set(instance.item, instance);
        }
      }

      const nextInstances: CompilerKeyedRowInstance[] = instancesByItem ? [] : previousInstances;
      const sequence: number[] | undefined = instancesByItem ? [] : undefined;
      for (let targetIndex = 0; targetIndex < finalValue.length; targetIndex += 1) {
        const item = finalValue[targetIndex];
        let instance: CompilerKeyedRowInstance | undefined;
        if (!instancesByItem) {
          const sourceIndex = reverse ? finalValue.length - targetIndex - 1 : targetIndex;
          instance = previousInstances[sourceIndex];
          if (!instance || instance.index !== sourceIndex) return undefined;
          if (Object.is(instance.item, item)) continue;
          if (
            !update.mappedItemSources.has(item) ||
            !Object.is(instance.item, update.mappedItemSources.get(item))
          ) {
            return undefined;
          }
        } else {
          const sourceItem = update.mappedItemSources.has(item)
            ? update.mappedItemSources.get(item)
            : item;
          instance = instancesByItem!.get(sourceItem);
          if (!instance) return undefined;
          instancesByItem!.delete(sourceItem);
          nextInstances.push(instance);
          sequence!.push(instance.index);
          if (Object.is(instance.item, item)) continue;
        }
        if (keyedRowIdentity(props.rowKey(item, targetIndex)) !== instance.key) return undefined;
        const bindingUpdates = prepareKeyedRowBindingUpdates(props, instance, item, targetIndex);
        if (!bindingUpdates) return undefined;
        changed.push({ bindingUpdates, instance, item });
      }
      if (instancesByItem?.size) return undefined;
      return { changed, nextInstances, sequence };
    } catch {
      return undefined;
    }
  })();
  if (!prepared) return undefined;

  if (prepared.sequence) {
    reorderCompilerKeyedRows(root, prepared.nextInstances, prepared.sequence, null);
  } else if (reverse) {
    reverseCompilerKeyedRows(root, prepared.nextInstances);
  }
  for (const { bindingUpdates, instance, item } of prepared.changed) {
    applyPreparedKeyedRowBindingUpdates(props, instance, bindingUpdates);
    instance.item = item;
  }
  for (let index = 0; index < prepared.nextInstances.length; index += 1) {
    prepared.nextInstances[index].index = index;
  }
  return reverse || prepared.sequence ? keyedRowInstancesByKey(prepared.nextInstances) : instances;
}

function reconcileCompilerKeyedArrayAppend(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): ReturnType<KeyedUpdateRuntime["append"]> {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    // Existing rows may read the collection itself (for example,
    // `rows.length`). Appending would need to refresh those rows too, so keep
    // the complete keyed reconciliation path for that shape.
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const startIndex = compilerKeyedArrayAppendStart(finalValue, collectionToken, instances.size);
  if (startIndex === undefined || !Array.isArray(finalValue)) return undefined;

  const appendedKeys = new Set<KeyedRowKey>();
  const appended: CompilerKeyedRowInstance[] = [];
  try {
    for (let index = startIndex; index < finalValue.length; index += 1) {
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      if (instances.has(key) || appendedKeys.has(key)) return undefined;
      appendedKeys.add(key);
      const instance: CompilerKeyedRowInstance = createKeyedRowInstance(
        props,
        root.ownerDocument,
        key,
        item,
        index,
      );
      appended.push(instance);
    }
  } catch {
    return undefined;
  }

  if (appended.length > 0) {
    const fragment = root.ownerDocument.createDocumentFragment();
    for (const instance of appended) fragment.append(instance.element);
    root.append(fragment);
  }
  // The block owns this map. Commit only after every new key, descriptor and
  // binding has been validated, so a rejected append leaves it untouched.
  const mutableInstances = instances as Map<KeyedRowKey, CompilerKeyedRowInstance>;
  for (const instance of appended) mutableInstances.set(instance.key, instance);
  COMPILER_KEYED_APPEND_DELTAS.set(mutableInstances, appended);
  return mutableInstances;
}

function reconcileCompilerKeyedArrayStructuralAppend(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.filterIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const update = compilerKeyedArrayStructuralAppendUpdate(
    finalValue,
    collectionToken,
    instances.size,
  );
  const structuralUpdate = update?.structuralUpdate;
  const survivorResult = update?.structuralSurvivors;
  if (
    !update ||
    !structuralUpdate ||
    !survivorResult ||
    structuralUpdate.mappedItemSources ||
    !Array.isArray(finalValue)
  ) {
    return undefined;
  }

  const previousInstances = [...instances.values()];
  const survivors: CompilerKeyedRowInstance[] = [];
  const knownKeys = new Set(instances.keys());
  const appended: CompilerKeyedRowInstance[] = [];
  try {
    for (let index = 0; index < survivorResult.indices.length; index += 1) {
      const sourceIndex = survivorResult.indices[index];
      const instance = previousInstances[sourceIndex];
      const item = finalValue[index];
      if (
        !instance ||
        instance.index !== sourceIndex ||
        !Object.is(instance.item, item) ||
        (!survivorResult.keysStable && keyedRowIdentity(props.rowKey(item, index)) !== instance.key)
      ) {
        return undefined;
      }
      survivors.push(instance);
    }
    for (let index = update.startIndex; index < finalValue.length; index += 1) {
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      // A new suffix row that reuses any committed key must take complete
      // reconciliation so React can preserve that row's existing identity.
      if (knownKeys.has(key)) return undefined;
      knownKeys.add(key);
      appended.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
    }
  } catch {
    return undefined;
  }

  const survivorSet = new Set(survivorResult.indices);
  for (let index = 0; index < previousInstances.length; index += 1) {
    if (survivorSet.has(index)) continue;
    previousInstances[index].scope?.cleanup();
    previousInstances[index].element.remove();
  }
  for (let index = 0; index < survivors.length; index += 1) survivors[index].index = index;
  if (appended.length > 0) {
    const fragment = root.ownerDocument.createDocumentFragment();
    for (const instance of appended) fragment.append(instance.element);
    root.append(fragment);
  }
  return keyedRowInstancesByKey([...survivors, ...appended]);
}

function reconcileCompilerKeyedArrayStructuralAppendMap(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.filterIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const update = compilerKeyedArrayStructuralAppendMapUpdate(
    finalValue,
    collectionToken,
    instances.size,
    true,
  );
  if (!update || !update.mappedItemSources || !Array.isArray(finalValue)) return undefined;

  const mappedItemSources = update.mappedSurvivorsValidated
    ? (update.mappedItemSources as ReadonlyMap<number, unknown>)
    : undefined;
  const mappedStructuralSources = update.mappedSurvivorsValidated
    ? undefined
    : (update.mappedItemSources as CompilerMappedItemSources);

  const previousInstances = [...instances.values()];
  const survivorRange = update.structuralSurvivorRange;
  const survivorIndices = update.structuralSurvivors;
  const survivorCount = survivorRange
    ? survivorRange.end - survivorRange.start
    : (survivorIndices?.length ?? 0);
  if (!survivorRange && !survivorIndices) return undefined;
  const changed: Array<{
    bindingUpdates: CompilerPreparedKeyedRowBindingUpdates;
    instance: CompilerKeyedRowInstance;
    item: unknown;
  }> = [];
  const appendedKeys = new Set<KeyedRowKey>();
  const appended: CompilerKeyedRowInstance[] = [];
  try {
    if (mappedStructuralSources) {
      for (let index = 0; index < survivorCount; index += 1) {
        const sourceIndex = survivorRange ? survivorRange.start + index : survivorIndices![index];
        const instance = previousInstances[sourceIndex];
        const item = finalValue[index];
        const sourceItem = mappedStructuralSources.has(item)
          ? mappedStructuralSources.get(item)
          : item;
        if (!instance || instance.index !== sourceIndex || !Object.is(instance.item, sourceItem)) {
          return undefined;
        }
      }
      for (let index = 0; index < survivorCount; index += 1) {
        const sourceIndex = survivorRange ? survivorRange.start + index : survivorIndices![index];
        const instance = previousInstances[sourceIndex];
        const item = finalValue[index];
        const sourceItem = mappedStructuralSources.has(item)
          ? mappedStructuralSources.get(item)
          : item;
        if (Object.is(item, sourceItem)) continue;
        if (keyedRowIdentity(props.rowKey(item, index)) !== instance.key) return undefined;
        const bindingUpdates = prepareKeyedRowBindingUpdates(props, instance, item, index);
        if (!bindingUpdates) return undefined;
        changed.push({ bindingUpdates, instance, item });
      }
    } else if (survivorIndices) {
      for (let index = 0; index < survivorCount; index += 1) {
        const sourceIndex = survivorIndices[index];
        const instance = previousInstances[sourceIndex];
        const item = finalValue[index];
        const expectedItem = mappedItemSources!.has(index) ? mappedItemSources!.get(index) : item;
        if (
          !instance ||
          instance.index !== sourceIndex ||
          !Object.is(instance.item, expectedItem)
        ) {
          return undefined;
        }
      }
    }
    for (const [index, sourceItem] of mappedItemSources || []) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= survivorCount) {
        return undefined;
      }
      const instance =
        previousInstances[survivorRange ? survivorRange.start + index : survivorIndices![index]];
      const item = finalValue[index];
      if (
        !instance ||
        !Object.is(instance.item, sourceItem) ||
        keyedRowIdentity(props.rowKey(item, index)) !== instance.key
      ) {
        return undefined;
      }
      const bindingUpdates = prepareKeyedRowBindingUpdates(props, instance, item, index);
      if (!bindingUpdates) return undefined;
      changed.push({ bindingUpdates, instance, item });
    }
    for (let index = update.startIndex; index < finalValue.length; index += 1) {
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      if (instances.has(key) || appendedKeys.has(key)) return undefined;
      appendedKeys.add(key);
      appended.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
    }
  } catch {
    return undefined;
  }

  const mutableInstances = instances as Map<KeyedRowKey, CompilerKeyedRowInstance>;
  if (survivorRange) {
    for (let index = 0; index < survivorRange.start; index += 1) {
      const instance = previousInstances[index];
      instance.scope?.cleanup();
      instance.element.remove();
      mutableInstances.delete(instance.key);
    }
    for (let index = survivorRange.end; index < previousInstances.length; index += 1) {
      const instance = previousInstances[index];
      instance.scope?.cleanup();
      instance.element.remove();
      mutableInstances.delete(instance.key);
    }
    for (let index = survivorRange.start; index < survivorRange.end; index += 1) {
      previousInstances[index].index = index - survivorRange.start;
    }
  } else {
    const survivorSet = new Set(survivorIndices);
    for (let index = 0; index < previousInstances.length; index += 1) {
      if (survivorSet.has(index)) continue;
      const instance = previousInstances[index];
      instance.scope?.cleanup();
      instance.element.remove();
      mutableInstances.delete(instance.key);
    }
    for (let index = 0; index < survivorIndices!.length; index += 1) {
      previousInstances[survivorIndices![index]].index = index;
    }
  }
  if (appended.length > 0) {
    const fragment = root.ownerDocument.createDocumentFragment();
    for (const instance of appended) {
      fragment.append(instance.element);
      mutableInstances.set(instance.key, instance);
    }
    root.append(fragment);
  }
  for (const { bindingUpdates, instance, item } of changed) {
    applyPreparedKeyedRowBindingUpdates(props, instance, bindingUpdates);
    instance.item = item;
  }
  return mutableInstances;
}

function reconcileCompilerKeyedArrayAppendWithStructural(
  ...args: Parameters<typeof reconcileCompilerKeyedArrayAppend>
): ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  return (
    reconcileCompilerKeyedArrayStructuralAppend(...args) ||
    reconcileCompilerKeyedArrayAppend(...args)
  );
}

function reconcileCompilerKeyedArrayAppendMapWithStructural(
  ...args: Parameters<typeof reconcileCompilerKeyedArrayAppend>
): ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  return (
    reconcileCompilerKeyedArrayStructuralAppendMap(...args) ||
    reconcileCompilerKeyedArrayStructuralAppend(...args) ||
    reconcileCompilerKeyedArrayAppend(...args)
  );
}

function reconcileCompilerKeyedArrayRollingWindow(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.filterIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const updates = compilerKeyedArrayRollingWindows(finalValue, collectionToken, instances.size);
  if (!updates || !Array.isArray(finalValue)) return undefined;
  const previousInstances = [...instances.values()];
  let retainedStart = 0;
  for (const update of updates) {
    retainedStart += Math.min(update.retainedStart, previousInstances.length - retainedStart);
  }
  const retainedLength = previousInstances.length - retainedStart;
  const survivors: CompilerKeyedRowInstance[] = [];
  try {
    for (let index = 0; index < retainedLength; index += 1) {
      const sourceIndex = retainedStart + index;
      const instance = previousInstances[sourceIndex];
      if (
        !instance ||
        instance.index !== sourceIndex ||
        !Object.is(instance.item, finalValue[index])
      ) {
        return undefined;
      }
      survivors.push(instance);
    }
  } catch {
    return undefined;
  }

  const knownKeys = new Set(instances.keys());
  const incoming: CompilerKeyedRowInstance[] = [];
  try {
    for (let index = retainedLength; index < finalValue.length; index += 1) {
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      // Reusing any key from the committed window must take the complete keyed
      // reconciliation path so React-owned row identity is never recreated.
      if (knownKeys.has(key)) return undefined;
      knownKeys.add(key);
      incoming.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
    }
  } catch {
    return undefined;
  }

  for (let index = 0; index < retainedStart; index += 1) {
    previousInstances[index].scope?.cleanup();
    previousInstances[index].element.remove();
  }
  for (let index = 0; index < survivors.length; index += 1) survivors[index].index = index;
  if (incoming.length > 0) {
    const fragment = root.ownerDocument.createDocumentFragment();
    for (const instance of incoming) fragment.append(instance.element);
    root.append(fragment);
  }
  return new Map([...survivors, ...incoming].map((instance) => [instance.key, instance]));
}

function reconcileCompilerKeyedArrayMappedRollingWindow(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.filterIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }
  const finalValue = props.items();
  const rollingWindow = compilerKeyedArrayMappedRollingWindows(
    finalValue,
    collectionToken,
    instances.size,
  );
  if (!rollingWindow || !Array.isArray(finalValue)) return undefined;
  const { mapped, updates } = rollingWindow;
  const previousInstances = [...instances.values()];
  let retainedStart = 0;
  for (const update of updates) {
    retainedStart += Math.min(update.retainedStart, previousInstances.length - retainedStart);
  }
  const retainedLength = previousInstances.length - retainedStart;
  const survivors: CompilerKeyedRowInstance[] = [];
  const changed: Array<{
    bindingUpdates: CompilerPreparedKeyedRowBindingUpdates;
    instance: CompilerKeyedRowInstance;
    item: unknown;
  }> = [];
  try {
    for (let index = 0; index < retainedLength; index += 1) {
      const sourceIndex = retainedStart + index;
      const instance = previousInstances[sourceIndex];
      const item = finalValue[index];
      if (!instance || instance.index !== sourceIndex) return undefined;
      survivors.push(instance);
      if (Object.is(item, instance.item)) continue;
      if (!mapped) return undefined;
      if (keyedRowIdentity(props.rowKey(item, index)) !== instance.key) return undefined;
      const bindingUpdates = prepareKeyedRowBindingUpdates(props, instance, item, index);
      if (!bindingUpdates) return undefined;
      changed.push({ bindingUpdates, instance, item });
    }
  } catch {
    return undefined;
  }

  const incomingKeys = new Set<KeyedRowKey>();
  const incoming: CompilerKeyedRowInstance[] = [];
  try {
    for (let index = retainedLength; index < finalValue.length; index += 1) {
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      // Reusing any key from the committed window must take the complete keyed
      // reconciliation path so React-owned row identity is never recreated.
      if (instances.has(key) || incomingKeys.has(key)) return undefined;
      incomingKeys.add(key);
      incoming.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
    }
  } catch {
    return undefined;
  }

  const mutableInstances = instances as Map<KeyedRowKey, CompilerKeyedRowInstance>;
  const removedKeys: KeyedRowKey[] = [];
  for (let index = 0; index < retainedStart; index += 1) {
    const instance = previousInstances[index];
    instance.scope?.cleanup();
    instance.element.remove();
    mutableInstances.delete(instance.key);
    removedKeys.push(instance.key);
  }
  for (let index = 0; index < survivors.length; index += 1) survivors[index].index = index;
  if (incoming.length > 0) {
    const fragment = root.ownerDocument.createDocumentFragment();
    for (const instance of incoming) {
      fragment.append(instance.element);
      mutableInstances.set(instance.key, instance);
    }
    root.append(fragment);
  }
  for (const { bindingUpdates, instance, item } of changed) {
    applyPreparedKeyedRowBindingUpdates(props, instance, bindingUpdates);
    instance.item = item;
  }
  COMPILER_KEYED_ROLLING_WINDOW_DELTAS.set(mutableInstances, {
    added: incoming,
    removedKeys,
  });
  return mutableInstances;
}

function reconcileCompilerKeyedArrayPosition(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: Map<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.positionIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const update = compilerKeyedArrayPosition(finalValue, collectionToken, instances.size);
  if (!update || !Array.isArray(finalValue)) return undefined;
  const previousInstances = [...instances.values()];
  const previous = previousInstances[update.position];

  if (update.kind === "remove") {
    const count = update.sourceLength - update.resultLength;
    const removed = previousInstances.slice(update.position, update.position + count);
    if (removed.some((instance, index) => instance.index !== update.position + index)) {
      return undefined;
    }
    for (const instance of removed) {
      instance.scope?.cleanup();
      instance.element.remove();
    }
    previousInstances.splice(update.position, count);
    for (let index = update.position; index < previousInstances.length; index += 1) {
      previousInstances[index].index = index;
    }
    return keyedRowInstancesByKey(previousInstances);
  }

  let item: unknown;
  let key: KeyedRowKey;
  try {
    item = finalValue[update.position];
    key = keyedRowIdentity(props.rowKey(item, update.position));
  } catch {
    return undefined;
  }

  if (update.kind === "insert") {
    if (instances.has(key)) return undefined;
    let inserted: CompilerKeyedRowInstance;
    try {
      inserted = createKeyedRowInstance(props, root.ownerDocument, key, item, update.position);
    } catch {
      return undefined;
    }
    root.insertBefore(inserted.element, previous?.element || null);
    previousInstances.splice(update.position, 0, inserted);
    for (let index = update.position + 1; index < previousInstances.length; index += 1) {
      previousInstances[index].index = index;
    }
    return keyedRowInstancesByKey(previousInstances);
  }

  if (!previous || previous.index !== update.position) return undefined;
  if (key === previous.key) {
    try {
      applyKeyedRowBindings(props, previous, item, update.position);
    } catch {
      return undefined;
    }
    previous.item = item;
    return instances;
  }
  if (instances.has(key)) return undefined;

  let replacement: CompilerKeyedRowInstance;
  try {
    replacement = createKeyedRowInstance(props, root.ownerDocument, key, item, update.position);
  } catch {
    return undefined;
  }
  previous.scope?.cleanup();
  previous.element.replaceWith(replacement.element);
  previousInstances[update.position] = replacement;
  return keyedRowInstancesByKey(previousInstances);
}

function reconcileCompilerKeyedArrayBatchInsert(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.positionIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const update = compilerKeyedArrayBatchInsert(finalValue, collectionToken, instances.size);
  if (!update || !Array.isArray(finalValue)) return undefined;
  const previousInstances = [...instances.values()];
  const insertCount = update.resultLength - update.sourceLength;
  for (let sourceIndex = 0; sourceIndex < update.sourceLength; sourceIndex += 1) {
    const instance = previousInstances[sourceIndex];
    const resultIndex = sourceIndex < update.position ? sourceIndex : sourceIndex + insertCount;
    if (
      !instance ||
      instance.index !== sourceIndex ||
      !Object.is(instance.item, finalValue[resultIndex])
    ) {
      return undefined;
    }
  }
  // The committed map stays unchanged until every incoming row is prepared.
  // Track only the new keys instead of copying the entire committed key set.
  const incomingKeys = new Set<KeyedRowKey>();
  const incoming: CompilerKeyedRowInstance[] = [];
  try {
    for (let offset = 0; offset < insertCount; offset += 1) {
      const index = update.position + offset;
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      if (instances.has(key) || incomingKeys.has(key)) return undefined;
      incomingKeys.add(key);
      incoming.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
    }
  } catch {
    return undefined;
  }

  const fragment = root.ownerDocument.createDocumentFragment();
  for (const instance of incoming) fragment.append(instance.element);
  root.insertBefore(fragment, previousInstances[update.position]?.element || null);
  previousInstances.splice(update.position, 0, ...incoming);
  for (let index = update.position + insertCount; index < previousInstances.length; index += 1) {
    previousInstances[index].index = index;
  }
  return keyedRowInstancesByKey(previousInstances);
}

type CompilerKeyedArrayDisjointWindow = [
  sourcePosition: number,
  currentPosition: number,
  removedCount: number,
  insertedCount: number,
];

function normalizeCompilerKeyedArrayDisjointWindows(
  updates: readonly CompilerKeyedArrayWindowReplaceHint[],
): CompilerKeyedArrayDisjointWindow[] | undefined {
  const windows: CompilerKeyedArrayDisjointWindow[] = [];
  for (const update of updates) {
    const updateEnd = update.position + update.removedCount;
    let sourcePosition = update.position;
    for (const window of windows) {
      const windowStart = window[1];
      const windowEnd = windowStart + window[3];
      const before = updateEnd <= windowStart;
      const after = window[3] === 0 ? update.position >= windowStart : update.position >= windowEnd;
      if (!before && !after) return undefined;
      if (after) sourcePosition -= window[3] - window[2];
    }

    const delta = update.insertedCount - update.removedCount;
    for (const window of windows) {
      if (updateEnd <= window[1]) window[1] += delta;
    }
    windows.push([sourcePosition, update.position, update.removedCount, update.insertedCount]);
  }

  windows.sort((left, right) => left[0] - right[0]);
  return windows;
}

type CompilerKeyedArrayWindowItems = [items: unknown[], keys: KeyedRowKey[]];

function readCompilerKeyedArrayWindowItems(
  props: CompilerKeyedRowsBlockProps,
  finalValue: readonly unknown[],
  resultPosition: number,
  insertedCount: number,
): CompilerKeyedArrayWindowItems | undefined {
  const items: unknown[] = [];
  const keys: KeyedRowKey[] = [];
  try {
    for (let offset = 0; offset < insertedCount; offset += 1) {
      const index = resultPosition + offset;
      const item = finalValue[index];
      items.push(item);
      keys.push(keyedRowIdentity(props.rowKey(item, index)));
    }
  } catch {
    return undefined;
  }
  return [items, keys];
}

type CompilerPreparedKeyedArrayWindow = [
  removed: CompilerKeyedRowInstance[],
  anchor: ChildNode | null,
  incomingItems: unknown[],
  incomingKeySet: ReadonlySet<KeyedRowKey>,
  nextWindow: CompilerKeyedRowInstance[],
  sequence: number[],
  preparedBindings: Array<Readonly<CompilerPreparedKeyedRowBindingUpdates> | undefined>,
];

function prepareCompilerKeyedArrayWindow(
  props: CompilerKeyedRowsBlockProps,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  previousInstances: readonly CompilerKeyedRowInstance[],
  root: Element,
  window: CompilerKeyedArrayDisjointWindow,
  incoming: CompilerKeyedArrayWindowItems,
  preparedIncomingKeys: Set<KeyedRowKey>,
): CompilerPreparedKeyedArrayWindow | undefined {
  const removedEnd = window[0] + window[2];
  const removed = previousInstances.slice(window[0], removedEnd);
  const anchor = previousInstances[removedEnd]?.element || null;
  if (
    removed.length !== window[2] ||
    removed.some(
      (instance, offset) =>
        instance.index !== window[0] + offset || instance.element.parentNode !== root,
    ) ||
    (anchor && anchor.parentNode !== root)
  ) {
    return undefined;
  }

  const incomingKeySet = new Set(incoming[1]);
  if (incomingKeySet.size !== incoming[1].length) return undefined;
  for (const key of incomingKeySet) {
    if (preparedIncomingKeys.has(key)) return undefined;
    preparedIncomingKeys.add(key);
  }

  const hasLocalReuse = removed.some((instance) => incomingKeySet.has(instance.key));
  const removedByKey = hasLocalReuse
    ? new Map(removed.map((instance, offset) => [instance.key, { instance, offset }] as const))
    : undefined;
  const nextWindow: CompilerKeyedRowInstance[] = [];
  const sequence: number[] = [];
  const preparedBindings: Array<Readonly<CompilerPreparedKeyedRowBindingUpdates> | undefined> = [];
  try {
    for (let offset = 0; offset < window[3]; offset += 1) {
      const index = window[1] + offset;
      const item = incoming[0][offset];
      const key = incoming[1][offset];
      const retained = removedByKey?.get(key);
      if (retained) {
        const bindingUpdates = prepareKeyedRowBindingUpdates(props, retained.instance, item, index);
        if (!bindingUpdates) return undefined;
        nextWindow.push(retained.instance);
        sequence.push(retained.offset);
        preparedBindings.push(bindingUpdates);
        continue;
      }
      // A key owned outside this exact source window would move a row across
      // a compiler-proven boundary. Complete reconciliation owns that case.
      if (instances.has(key)) return undefined;
      nextWindow.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
      sequence.push(-1);
      preparedBindings.push(undefined);
    }
  } catch {
    return undefined;
  }

  return [removed, anchor, incoming[0], incomingKeySet, nextWindow, sequence, preparedBindings];
}

function commitCompilerKeyedArrayWindow(
  props: CompilerKeyedRowsBlockProps,
  root: Element,
  prepared: CompilerPreparedKeyedArrayWindow,
): void {
  for (const instance of prepared[0]) {
    if (prepared[3].has(instance.key)) continue;
    instance.scope?.cleanup();
    instance.element.remove();
  }
  for (let offset = 0; offset < prepared[4].length; offset += 1) {
    const bindingUpdates = prepared[6][offset];
    if (!bindingUpdates) continue;
    const instance = prepared[4][offset];
    applyPreparedKeyedRowBindingUpdates(props, instance, bindingUpdates);
    instance.item = prepared[2][offset];
  }
  reorderCompilerKeyedRows(root, prepared[4], prepared[5], prepared[1]);
}

function reconcileCompilerKeyedArrayWindowReplace(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: Map<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.positionIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const updates = compilerKeyedArrayWindowReplacements(finalValue, collectionToken, instances.size);
  if (!updates || !Array.isArray(finalValue)) return undefined;
  const previousInstances = [...instances.values()];
  if (updates.length > 1) {
    if (updates.some((update) => update.insertedCount !== update.removedCount)) {
      const windows = normalizeCompilerKeyedArrayDisjointWindows(updates);
      if (!windows) return undefined;

      let sourceCursor = 0;
      let resultCursor = 0;
      const preparedIncomingKeys = new Set<KeyedRowKey>();
      const preparedWindows: CompilerPreparedKeyedArrayWindow[] = [];
      const nextInstances: CompilerKeyedRowInstance[] = [];
      for (const window of windows) {
        if (window[0] < sourceCursor) return undefined;
        while (sourceCursor < window[0]) {
          const instance = previousInstances[sourceCursor];
          if (
            !instance ||
            instance.index !== sourceCursor ||
            !Object.is(instance.item, finalValue[resultCursor])
          ) {
            return undefined;
          }
          nextInstances.push(instance);
          sourceCursor += 1;
          resultCursor += 1;
        }
        const incoming = readCompilerKeyedArrayWindowItems(
          props,
          finalValue,
          resultCursor,
          window[3],
        );
        if (!incoming) return undefined;
        window[1] = resultCursor;
        const prepared = prepareCompilerKeyedArrayWindow(
          props,
          instances,
          previousInstances,
          root,
          window,
          incoming,
          preparedIncomingKeys,
        );
        if (!prepared) return undefined;
        preparedWindows.push(prepared);
        nextInstances.push(...prepared[4]);
        sourceCursor += window[2];
        resultCursor += window[3];
      }
      while (sourceCursor < previousInstances.length) {
        const instance = previousInstances[sourceCursor];
        if (
          !instance ||
          instance.index !== sourceCursor ||
          !Object.is(instance.item, finalValue[resultCursor])
        ) {
          return undefined;
        }
        nextInstances.push(instance);
        sourceCursor += 1;
        resultCursor += 1;
      }
      if (resultCursor !== finalValue.length) return undefined;

      for (const prepared of preparedWindows) {
        commitCompilerKeyedArrayWindow(props, root, prepared);
      }
      for (let index = 0; index < nextInstances.length; index += 1) {
        nextInstances[index].index = index;
      }
      return keyedRowInstancesByKey(nextInstances);
    }

    // Length-preserving windows share source positions. Walk their ranges in
    // row order so overlaps are prepared once, without hashing every row index.
    // The validated chain is a fresh array; consuming it does not change the hints.
    updates.sort((left, right) => right.position - left.position);
    let window = updates.pop();
    const touchedInstances: CompilerKeyedRowInstance[] = [];

    for (let index = 0; index < previousInstances.length; index += 1) {
      while (window && index >= window.position + window.removedCount) {
        window = updates.pop();
      }
      const instance = previousInstances[index];
      if (!instance || instance.index !== index) return undefined;
      if (window && index >= window.position) {
        if (instance.element.parentNode !== root) return undefined;
        touchedInstances.push(instance);
      } else if (!Object.is(instance.item, finalValue[index])) {
        return undefined;
      }
    }

    const incomingKeys = new Set<KeyedRowKey>();
    let replacesRows = false;
    const prepared: Array<
      readonly [
        index: number,
        instance: CompilerKeyedRowInstance,
        item: unknown,
        updates: Readonly<CompilerPreparedKeyedRowBindingUpdates> | undefined,
        replacement: CompilerKeyedRowInstance | undefined,
      ]
    > = [];
    try {
      for (const instance of touchedInstances) {
        const index = instance.index;
        const item = finalValue[index];
        const key = keyedRowIdentity(props.rowKey(item, index));
        if (key !== instance.key) {
          // Fixed-length queued windows never shift positions, and React only
          // commits their final array. Intermediate identities were never
          // mounted, so only the final key must be new to the committed
          // rows and unique across the prepared replacements. The committed
          // map stays unchanged throughout preparation, so reuse its lookup.
          if (instances.has(key) || incomingKeys.has(key)) return undefined;
          incomingKeys.add(key);
          replacesRows = true;
          prepared.push([
            index,
            instance,
            item,
            undefined,
            createKeyedRowInstance(props, root.ownerDocument, key, item, index),
          ]);
          continue;
        }
        const bindingUpdates = prepareKeyedRowBindingUpdates(props, instance, item, index);
        if (!bindingUpdates) return undefined;
        prepared.push([index, instance, item, bindingUpdates, undefined]);
      }
    } catch {
      return undefined;
    }
    for (const [index, instance, item, bindingUpdates, replacement] of prepared) {
      if (replacement) {
        instance.scope?.cleanup();
        instance.element.replaceWith(replacement.element);
        previousInstances[index] = replacement;
      } else {
        applyPreparedKeyedRowBindingUpdates(props, instance, bindingUpdates!);
        instance.item = item;
      }
    }
    return replacesRows ? keyedRowInstancesByKey(previousInstances) : instances;
  }

  const update = updates[0];
  const removedEnd = update.position + update.removedCount;
  for (let sourceIndex = 0; sourceIndex < update.sourceLength; sourceIndex += 1) {
    const instance = previousInstances[sourceIndex];
    if (!instance || instance.index !== sourceIndex) return undefined;
    if (sourceIndex >= update.position && sourceIndex < removedEnd) continue;
    const resultIndex =
      sourceIndex < update.position
        ? sourceIndex
        : sourceIndex - update.removedCount + update.insertedCount;
    if (!Object.is(instance.item, finalValue[resultIndex])) return undefined;
  }

  const removed = previousInstances.slice(update.position, removedEnd);
  const anchor = previousInstances[removedEnd]?.element;
  if (
    removed.length !== update.removedCount ||
    removed.some((instance) => instance.element.parentNode !== root) ||
    (anchor && anchor.parentNode !== root)
  ) {
    return undefined;
  }

  const incoming = readCompilerKeyedArrayWindowItems(
    props,
    finalValue,
    update.position,
    update.insertedCount,
  );
  if (!incoming) return undefined;
  const incomingItems = incoming[0];
  const incomingKeys = incoming[1];

  if (
    update.insertedCount === update.removedCount &&
    incomingKeys.every((key, offset) => key === removed[offset].key)
  ) {
    const prepared: CompilerPreparedKeyedRowBindingUpdates[] = [];
    try {
      for (let offset = 0; offset < update.insertedCount; offset += 1) {
        const updates = prepareKeyedRowBindingUpdates(
          props,
          removed[offset],
          incomingItems[offset],
          update.position + offset,
        );
        if (!updates) return undefined;
        prepared.push(updates);
      }
    } catch {
      return undefined;
    }
    for (let offset = 0; offset < update.insertedCount; offset += 1) {
      applyPreparedKeyedRowBindingUpdates(props, removed[offset], prepared[offset]);
      removed[offset].item = incomingItems[offset];
    }
    return instances;
  }

  const prepared = prepareCompilerKeyedArrayWindow(
    props,
    instances,
    previousInstances,
    root,
    [update.position, update.position, update.removedCount, update.insertedCount],
    incoming,
    new Set(),
  );
  if (!prepared) return undefined;
  commitCompilerKeyedArrayWindow(props, root, prepared);
  previousInstances.splice(update.position, update.removedCount, ...prepared[4]);
  for (let index = update.position; index < previousInstances.length; index += 1) {
    previousInstances[index].index = index;
  }
  return keyedRowInstancesByKey(previousInstances);
}

function reconcileCompilerKeyedArrayPositionWithBatch(
  ...args: Parameters<typeof reconcileCompilerKeyedArrayPosition>
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  return (
    reconcileCompilerKeyedArrayBatchInsert(...args) || reconcileCompilerKeyedArrayPosition(...args)
  );
}

function reconcileCompilerKeyedArrayPositionWithWindow(
  ...args: Parameters<typeof reconcileCompilerKeyedArrayPosition>
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  return (
    reconcileCompilerKeyedArrayWindowReplace(...args) ||
    reconcileCompilerKeyedArrayBatchInsert(...args) ||
    reconcileCompilerKeyedArrayPosition(...args)
  );
}

function reconcileCompilerKeyedArrayStructuralReorder(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
  preparedReorder?: CompilerPreparedKeyedArrayReorder,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.filterIndexIndependent ||
    !props.reorderIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = preparedReorder?.value ?? props.items();
  const update =
    preparedReorder?.update ||
    compilerKeyedArrayReorder(finalValue, collectionToken, instances.size);
  if (!update?.structuralUpdate || !Array.isArray(finalValue)) return undefined;
  const survivorResult = compilerKeyedArrayFilterSurvivorsFromUpdate(
    update.structuralUpdate,
    collectionToken,
    instances.size,
    finalValue.length,
  );
  if (!survivorResult) return undefined;

  const previousInstances = [...instances.values()];
  const mappedItemSources = update.mappedItemSources;
  const prepared = (() => {
    try {
      const survivors: CompilerKeyedRowInstance[] = [];
      let previousSourceIndex = -1;
      for (const sourceIndex of survivorResult.indices) {
        const instance = previousInstances[sourceIndex];
        if (sourceIndex <= previousSourceIndex || !instance || instance.index !== sourceIndex) {
          return undefined;
        }
        previousSourceIndex = sourceIndex;
        survivors.push(instance);
      }

      const prepareChangedInstance = (
        instance: CompilerKeyedRowInstance,
        item: unknown,
        targetIndex: number,
      ) => {
        if (Object.is(instance.item, item)) return undefined;
        const bindingUpdates = prepareKeyedRowBindingUpdates(props, instance, item, targetIndex);
        if (!bindingUpdates) throw new TypeError();
        return { bindingUpdates, instance, item };
      };
      let preservesSurvivorOrder = true;
      const directChanges: Array<{
        bindingUpdates: CompilerPreparedKeyedRowBindingUpdates;
        instance: CompilerKeyedRowInstance;
        item: unknown;
      }> = [];
      if (update.kind !== CompilerKeyedArrayReorderKind.Permutation) {
        const positionalInstances =
          update.kind === CompilerKeyedArrayReorderKind.Reverse
            ? [...survivors].reverse()
            : survivors;
        const sequence =
          update.kind === CompilerKeyedArrayReorderKind.Reverse
            ? positionalInstances.map((instance) => instance.index)
            : undefined;
        for (let targetIndex = 0; targetIndex < finalValue.length; targetIndex += 1) {
          const item = finalValue[targetIndex];
          const instance = positionalInstances[targetIndex];
          if (keyedRowIdentity(props.rowKey(item, targetIndex)) !== instance.key) return undefined;
          const changed = prepareChangedInstance(instance, item, targetIndex);
          if (changed) directChanges.push(changed);
        }
        return { changed: directChanges, nextInstances: positionalInstances, sequence };
      }

      for (let targetIndex = 0; targetIndex < finalValue.length; targetIndex += 1) {
        const item = finalValue[targetIndex];
        const instance = survivors[targetIndex];
        const sourceItem = mappedItemSources?.has(item) ? mappedItemSources.get(item) : item;
        if (!Object.is(instance.item, sourceItem)) {
          preservesSurvivorOrder = false;
          break;
        }
        if (keyedRowIdentity(props.rowKey(item, targetIndex)) !== instance.key) return undefined;
        const changed = prepareChangedInstance(instance, item, targetIndex);
        if (changed) directChanges.push(changed);
      }
      if (preservesSurvivorOrder) {
        return { changed: directChanges, nextInstances: survivors, sequence: undefined };
      }

      const survivorInstances = new Map<unknown, CompilerKeyedRowInstance>();
      for (const instance of survivors) {
        if (survivorInstances.has(instance.item)) return undefined;
        survivorInstances.set(instance.item, instance);
      }

      const nextInstances: CompilerKeyedRowInstance[] = [];
      const sequence: number[] = [];
      const changed: typeof directChanges = [];
      for (let targetIndex = 0; targetIndex < finalValue.length; targetIndex += 1) {
        const item = finalValue[targetIndex];
        const sourceItem = mappedItemSources?.has(item) ? mappedItemSources.get(item) : item;
        const instance = survivorInstances.get(sourceItem);
        if (
          !instance ||
          !Object.is(instance.item, sourceItem) ||
          keyedRowIdentity(props.rowKey(item, targetIndex)) !== instance.key
        ) {
          return undefined;
        }
        survivorInstances.delete(sourceItem);
        nextInstances.push(instance);
        sequence.push(instance.index);
        const changedInstance = prepareChangedInstance(instance, item, targetIndex);
        if (changedInstance) changed.push(changedInstance);
      }
      if (survivorInstances.size > 0) return undefined;
      return { changed, nextInstances, sequence };
    } catch {
      return undefined;
    }
  })();
  if (!prepared) return undefined;

  let survivorCursor = 0;
  for (let sourceIndex = 0; sourceIndex < previousInstances.length; sourceIndex += 1) {
    if (survivorResult.indices[survivorCursor] === sourceIndex) {
      survivorCursor += 1;
      continue;
    }
    const instance = previousInstances[sourceIndex];
    instance.scope?.cleanup();
    instance.element.remove();
  }
  if (prepared.sequence) {
    reorderCompilerKeyedRows(root, prepared.nextInstances, prepared.sequence, null);
  }
  for (const { bindingUpdates, instance, item } of prepared.changed) {
    applyPreparedKeyedRowBindingUpdates(props, instance, bindingUpdates);
    instance.item = item;
  }
  for (let index = 0; index < prepared.nextInstances.length; index += 1) {
    prepared.nextInstances[index].index = index;
  }
  return keyedRowInstancesByKey(prepared.nextInstances);
}

function reconcileCompilerKeyedArrayReorder(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: Map<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
  preparedReorder?: CompilerPreparedKeyedArrayReorder,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.reorderIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = preparedReorder?.value ?? props.items();
  const update =
    preparedReorder?.update ||
    compilerKeyedArrayReorder(finalValue, collectionToken, instances.size);
  if (!update || update.mapped || update.structuralUpdate || !Array.isArray(finalValue)) {
    return undefined;
  }

  const previousInstances = [...instances.values()];
  if (update.kind === CompilerKeyedArrayReorderKind.Permutation) {
    const instancesByItem = new Map<unknown, CompilerKeyedRowInstance>();
    try {
      for (let sourceIndex = 0; sourceIndex < previousInstances.length; sourceIndex += 1) {
        const instance = previousInstances[sourceIndex];
        if (instance.index !== sourceIndex || instancesByItem.has(instance.item)) return undefined;
        instancesByItem.set(instance.item, instance);
      }

      const nextInstances: CompilerKeyedRowInstance[] = [];
      const sequence: number[] = [];
      for (let targetIndex = 0; targetIndex < finalValue.length; targetIndex += 1) {
        const item = finalValue[targetIndex];
        const instance = instancesByItem.get(item);
        if (!instance || !Object.is(instance.item, item)) return undefined;
        instancesByItem.delete(item);
        nextInstances.push(instance);
        sequence.push(instance.index);
      }
      if (instancesByItem.size > 0) return undefined;

      reorderCompilerKeyedRows(root, nextInstances, sequence, null);
      for (let index = 0; index < nextInstances.length; index += 1) {
        nextInstances[index].index = index;
      }
      return keyedRowInstancesByKey(nextInstances);
    } catch {
      return undefined;
    }
  }

  try {
    for (let targetIndex = 0; targetIndex < previousInstances.length; targetIndex += 1) {
      const sourceIndex =
        update.kind === CompilerKeyedArrayReorderKind.Reverse
          ? previousInstances.length - targetIndex - 1
          : targetIndex;
      const instance = previousInstances[sourceIndex];
      if (instance.index !== sourceIndex || !Object.is(instance.item, finalValue[targetIndex])) {
        return undefined;
      }
    }
  } catch {
    return undefined;
  }

  if (update.kind === undefined) return instances;

  // A reverse has a one-row LIS. Keep the first committed row in place and
  // move every following row before the previous anchor, which performs the
  // minimum n - 1 connected DOM moves without rescanning keys or descriptors.
  reverseCompilerKeyedRows(root, previousInstances);
  return keyedRowInstancesByKey(previousInstances);
}

interface CompilerPreparedKeyedArrayReorder {
  readonly update: CompilerKeyedArrayReorderHint | undefined;
  readonly value: unknown;
}

function prepareCompilerKeyedArrayReorder(
  args: Parameters<typeof reconcileCompilerKeyedArrayReorder>,
): CompilerPreparedKeyedArrayReorder | undefined {
  const [props, dirtyState, collectionToken, instances, , reactOwnedRows] = args;
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.reorderIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const value = props.items();
  return {
    update: compilerKeyedArrayReorder(value, collectionToken, instances.size),
    value,
  };
}

function reconcileCompilerKeyedArrayReorderWithMap(
  ...args: Parameters<typeof reconcileCompilerKeyedArrayReorder>
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  const prepared = prepareCompilerKeyedArrayReorder(args);
  if (!prepared) return undefined;
  const reconcile = prepared.update?.mapped
    ? reconcileCompilerKeyedArrayMapReorder
    : reconcileCompilerKeyedArrayReorder;
  return reconcile(args[0], args[1], args[2], args[3], args[4], args[5], prepared);
}

function reconcileCompilerKeyedArrayReorderWithMapAndStructural(
  ...args: Parameters<typeof reconcileCompilerKeyedArrayReorder>
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  const prepared = prepareCompilerKeyedArrayReorder(args);
  if (!prepared) return undefined;
  const reconcile = prepared.update?.structuralUpdate
    ? reconcileCompilerKeyedArrayStructuralReorder
    : prepared.update?.mapped
      ? reconcileCompilerKeyedArrayMapReorder
      : reconcileCompilerKeyedArrayReorder;
  return reconcile(args[0], args[1], args[2], args[3], args[4], args[5], prepared);
}

function reconcileCompilerKeyedArrayPrepend(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.prependIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const prefixLength = compilerKeyedArrayPrependLength(finalValue, collectionToken, instances.size);
  if (prefixLength === undefined || !Array.isArray(finalValue)) return undefined;
  const previousInstances = [...instances.values()];
  for (let index = 0; index < previousInstances.length; index += 1) {
    const instance = previousInstances[index];
    if (instance.index !== index || !Object.is(instance.item, finalValue[prefixLength + index])) {
      return undefined;
    }
  }

  // Check committed rows in place; only the incoming prefix needs its own key set.
  const incomingKeys = new Set<KeyedRowKey>();
  const prepended: CompilerKeyedRowInstance[] = [];
  try {
    for (let index = 0; index < prefixLength; index += 1) {
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      if (instances.has(key) || incomingKeys.has(key)) return undefined;
      incomingKeys.add(key);
      prepended.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
    }
  } catch {
    return undefined;
  }

  if (prepended.length > 0) {
    const fragment = root.ownerDocument.createDocumentFragment();
    for (const instance of prepended) fragment.append(instance.element);
    root.insertBefore(fragment, root.firstChild);
  }
  for (let index = 0; index < previousInstances.length; index += 1) {
    previousInstances[index].index = prefixLength + index;
  }
  return keyedRowInstancesByKey([...prepended, ...previousInstances]);
}

function reconcileCompilerKeyedArrayStructuralPrepend(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.filterIndexIndependent ||
    !props.prependIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const update = compilerKeyedArrayStructuralPrependUpdate(
    finalValue,
    collectionToken,
    instances.size,
  );
  const structuralUpdate = update?.structuralUpdate;
  const survivorResult = update?.structuralSurvivors;
  if (
    !update ||
    !structuralUpdate ||
    !survivorResult ||
    structuralUpdate.mappedItemSources ||
    !Array.isArray(finalValue)
  ) {
    return undefined;
  }

  const previousInstances = [...instances.values()];
  const survivors: CompilerKeyedRowInstance[] = [];
  const knownKeys = new Set(instances.keys());
  const prepended: CompilerKeyedRowInstance[] = [];
  try {
    for (let index = 0; index < survivorResult.indices.length; index += 1) {
      const sourceIndex = survivorResult.indices[index];
      const instance = previousInstances[sourceIndex];
      const item = finalValue[update.prefixLength + index];
      if (
        !instance ||
        instance.index !== sourceIndex ||
        !Object.is(instance.item, item) ||
        (!survivorResult.keysStable &&
          keyedRowIdentity(props.rowKey(item, update.prefixLength + index)) !== instance.key)
      ) {
        return undefined;
      }
      survivors.push(instance);
    }
    for (let index = 0; index < update.prefixLength; index += 1) {
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      // A new prefix row that reuses any committed key must take complete
      // reconciliation so React can preserve that row's existing identity.
      if (knownKeys.has(key)) return undefined;
      knownKeys.add(key);
      prepended.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
    }
  } catch {
    return undefined;
  }

  const survivorSet = new Set(survivorResult.indices);
  for (let index = 0; index < previousInstances.length; index += 1) {
    if (survivorSet.has(index)) continue;
    previousInstances[index].scope?.cleanup();
    previousInstances[index].element.remove();
  }
  if (prepended.length > 0) {
    const fragment = root.ownerDocument.createDocumentFragment();
    for (const instance of prepended) fragment.append(instance.element);
    root.insertBefore(fragment, survivors[0]?.element || root.firstChild);
  }
  for (let index = 0; index < survivors.length; index += 1) {
    survivors[index].index = update.prefixLength + index;
  }
  return keyedRowInstancesByKey([...prepended, ...survivors]);
}

function reconcileCompilerKeyedArrayStructuralPrependMap(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
  root: Element,
  reactOwnedRows: boolean,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.filterIndexIndependent ||
    !props.prependIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const update = compilerKeyedArrayStructuralPrependMapUpdate(
    finalValue,
    collectionToken,
    instances.size,
    true,
  );
  if (!update || !update.mappedItemSources || !Array.isArray(finalValue)) return undefined;

  const mappedItemSources = update.mappedSurvivorsValidated
    ? (update.mappedItemSources as ReadonlyMap<number, unknown>)
    : undefined;
  const mappedStructuralSources = update.mappedSurvivorsValidated
    ? undefined
    : (update.mappedItemSources as CompilerMappedItemSources);
  const previousInstances = [...instances.values()];
  const survivorRange = update.structuralSurvivorRange;
  const survivorIndices = update.structuralSurvivors;
  const survivorCount = survivorRange
    ? survivorRange.end - survivorRange.start
    : (survivorIndices?.length ?? 0);
  if (!survivorRange && !survivorIndices) return undefined;
  const changed: Array<{
    bindingUpdates: CompilerPreparedKeyedRowBindingUpdates;
    instance: CompilerKeyedRowInstance;
    item: unknown;
  }> = [];
  const knownKeys = new Set(instances.keys());
  const prepended: CompilerKeyedRowInstance[] = [];
  try {
    if (mappedStructuralSources) {
      for (let index = 0; index < survivorCount; index += 1) {
        const sourceIndex = survivorRange ? survivorRange.start + index : survivorIndices![index];
        const instance = previousInstances[sourceIndex];
        const item = finalValue[update.prefixLength + index];
        const sourceItem = mappedStructuralSources.has(item)
          ? mappedStructuralSources.get(item)
          : item;
        if (!instance || instance.index !== sourceIndex || !Object.is(instance.item, sourceItem)) {
          return undefined;
        }
      }
      for (let index = 0; index < survivorCount; index += 1) {
        const sourceIndex = survivorRange ? survivorRange.start + index : survivorIndices![index];
        const instance = previousInstances[sourceIndex];
        const item = finalValue[update.prefixLength + index];
        const sourceItem = mappedStructuralSources.has(item)
          ? mappedStructuralSources.get(item)
          : item;
        if (Object.is(item, sourceItem)) continue;
        if (keyedRowIdentity(props.rowKey(item, update.prefixLength + index)) !== instance.key) {
          return undefined;
        }
        const bindingUpdates = prepareKeyedRowBindingUpdates(
          props,
          instance,
          item,
          update.prefixLength + index,
        );
        if (!bindingUpdates) return undefined;
        changed.push({ bindingUpdates, instance, item });
      }
    } else if (survivorIndices) {
      for (let index = 0; index < survivorCount; index += 1) {
        const sourceIndex = survivorIndices[index];
        const instance = previousInstances[sourceIndex];
        const item = finalValue[update.prefixLength + index];
        const expectedItem = mappedItemSources!.has(index) ? mappedItemSources!.get(index) : item;
        if (
          !instance ||
          instance.index !== sourceIndex ||
          !Object.is(instance.item, expectedItem)
        ) {
          return undefined;
        }
      }
    }
    for (const [index, sourceItem] of mappedItemSources || []) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= survivorCount) {
        return undefined;
      }
      const instance =
        previousInstances[survivorRange ? survivorRange.start + index : survivorIndices![index]];
      const finalIndex = update.prefixLength + index;
      const item = finalValue[finalIndex];
      if (
        !instance ||
        !Object.is(instance.item, sourceItem) ||
        keyedRowIdentity(props.rowKey(item, finalIndex)) !== instance.key
      ) {
        return undefined;
      }
      const bindingUpdates = prepareKeyedRowBindingUpdates(props, instance, item, finalIndex);
      if (!bindingUpdates) return undefined;
      changed.push({ bindingUpdates, instance, item });
    }
    for (let index = 0; index < update.prefixLength; index += 1) {
      const item = finalValue[index];
      const key = keyedRowIdentity(props.rowKey(item, index));
      // Reusing a committed key may require React to move an existing row.
      if (knownKeys.has(key)) return undefined;
      knownKeys.add(key);
      prepended.push(createKeyedRowInstance(props, root.ownerDocument, key, item, index));
    }
  } catch {
    return undefined;
  }

  if (survivorRange) {
    for (let index = 0; index < survivorRange.start; index += 1) {
      previousInstances[index].scope?.cleanup();
      previousInstances[index].element.remove();
    }
    for (let index = survivorRange.end; index < previousInstances.length; index += 1) {
      previousInstances[index].scope?.cleanup();
      previousInstances[index].element.remove();
    }
  } else {
    const survivorSet = new Set(survivorIndices);
    for (let index = 0; index < previousInstances.length; index += 1) {
      if (survivorSet.has(index)) continue;
      previousInstances[index].scope?.cleanup();
      previousInstances[index].element.remove();
    }
  }
  const survivors = survivorRange
    ? previousInstances.slice(survivorRange.start, survivorRange.end)
    : survivorIndices!.map((index) => previousInstances[index]);
  if (prepended.length > 0) {
    const fragment = root.ownerDocument.createDocumentFragment();
    for (const instance of prepended) fragment.append(instance.element);
    root.insertBefore(fragment, survivors[0]?.element || root.firstChild);
  }
  for (let index = 0; index < survivors.length; index += 1) {
    survivors[index].index = update.prefixLength + index;
  }
  for (const { bindingUpdates, instance, item } of changed) {
    applyPreparedKeyedRowBindingUpdates(props, instance, bindingUpdates);
    instance.item = item;
  }
  return keyedRowInstancesByKey([...prepended, ...survivors]);
}

function reconcileCompilerKeyedArrayPrependWithStructural(
  ...args: Parameters<typeof reconcileCompilerKeyedArrayPrepend>
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  return (
    reconcileCompilerKeyedArrayStructuralPrepend(...args) ||
    reconcileCompilerKeyedArrayPrepend(...args)
  );
}

function reconcileCompilerKeyedArrayPrependMapWithStructural(
  ...args: Parameters<typeof reconcileCompilerKeyedArrayPrepend>
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  return (
    reconcileCompilerKeyedArrayStructuralPrependMap(...args) ||
    reconcileCompilerKeyedArrayStructuralPrepend(...args) ||
    reconcileCompilerKeyedArrayPrepend(...args)
  );
}

function reconcileCompilerKeyedArrayFilter(
  props: CompilerKeyedRowsBlockProps,
  dirtyState: ReadonlySet<number>,
  collectionToken: object | undefined,
  instances: Map<KeyedRowKey, CompilerKeyedRowInstance>,
  reactOwnedRows: boolean,
): Map<KeyedRowKey, CompilerKeyedRowInstance> | undefined {
  if (
    reactOwnedRows ||
    props.hostBlocks ||
    (props.conditionals?.length || 0) > 0 ||
    !props.filterIndexIndependent ||
    props.collectionDependency === undefined
  ) {
    return undefined;
  }
  const collectionDependency = props.collectionDependency;
  if (props.bindings.some((binding) => binding.dependencies?.includes(collectionDependency))) {
    return undefined;
  }
  const dependencies = props.dependencies || props.structureDependencies;
  const relevantDirty = (dependencies || []).filter((index) => dirtyState.has(index));
  if (relevantDirty.length !== 1 || relevantDirty[0] !== collectionDependency) {
    return undefined;
  }

  const finalValue = props.items();
  const survivorResult = compilerKeyedArrayFilterSurvivors(
    finalValue,
    collectionToken,
    instances.size,
  );
  if (!survivorResult || !Array.isArray(finalValue)) return undefined;
  const { indices: survivorIndices, keysStable } = survivorResult;
  // Filter keeps source order, so survivors are walked alongside the rows.
  const removed: CompilerKeyedRowInstance[] = [];
  let cursor = 0;
  let sourceIndex = 0;
  try {
    for (const instance of instances.values()) {
      if (survivorIndices[cursor] !== sourceIndex) {
        removed.push(instance);
      } else {
        const item = finalValue[cursor];
        if (
          instance.index !== sourceIndex ||
          !Object.is(instance.item, item) ||
          (!keysStable && keyedRowIdentity(props.rowKey(item, cursor)) !== instance.key)
        ) {
          return undefined;
        }
        cursor += 1;
      }
      sourceIndex += 1;
    }
  } catch {
    return undefined;
  }
  if (cursor !== survivorIndices.length) return undefined;

  for (const instance of removed) {
    instance.scope?.cleanup();
    instance.element.remove();
    instances.delete(instance.key);
  }
  let index = 0;
  for (const instance of instances.values()) instance.index = index++;
  return instances;
}

const renderKeyedRowConditional: KeyedRowConditionalRender = (item, index, _id, render) =>
  render(item, index);

function createKeyedRowConditionalRuntime(): KeyedRowConditionalRuntime {
  class FarmKeyedRowConditional extends React.Component<RowConditionalProps, RowConditionalState> {
    static displayName = "FarmCompiledKeyedRowConditional";

    state: RowConditionalState = {
      renderVersion: this.props.renderVersion,
      item: this.props.item,
      index: this.props.index,
    };
    private unsubscribe: (() => void) | undefined;

    static getDerivedStateFromProps(
      props: RowConditionalProps,
      state: RowConditionalState,
    ): Partial<RowConditionalState> | null {
      if (props.renderVersion === state.renderVersion) return null;
      return {
        renderVersion: props.renderVersion,
        item: props.item,
        index: props.index,
      };
    }

    private refresh: RowConditionalRefresh = (item, index, afterCommit) => {
      this.setState({ item, index }, afterCommit);
    };

    private subscribe(): void {
      this.unsubscribe = this.props.owner.subscribe(this.props.rowKey, this.props.id, this.refresh);
    }

    componentDidMount(): void {
      this.subscribe();
    }

    componentDidUpdate(previous: RowConditionalProps): void {
      if (
        previous.owner === this.props.owner &&
        previous.rowKey === this.props.rowKey &&
        previous.id === this.props.id
      ) {
        return;
      }
      this.unsubscribe?.();
      this.subscribe();
    }

    componentWillUnmount(): void {
      this.unsubscribe?.();
    }

    render(): React.ReactNode {
      return this.props.render(this.state.item, this.state.index);
    }
  }

  class ConditionalBlock implements KeyedRowConditionalBlock {
    readonly listeners: RowConditionalListeners = new Map();
    private readonly owner: RowConditionalOwner = {
      subscribe: (key, id, refresh) => {
        let row = this.listeners.get(key);
        if (!row) {
          row = new Map();
          this.listeners.set(key, row);
        }
        row.set(id, refresh);
        return () => {
          const current = this.listeners.get(key);
          if (current?.get(id) !== refresh) return;
          current.delete(id);
          if (current.size === 0) this.listeners.delete(key);
        };
      },
    };

    constructor(private readonly context: KeyedRowConditionalContext) {}

    readonly render: KeyedRowConditionalRender = (item, index, id, render) => {
      if (this.context.state.fallback) return render(item, index);
      const rowKey = keyedRowIdentity(this.context.currentProps.rowKey(item, index));
      return React.createElement(FarmKeyedRowConditional, {
        key: `${rowKey}:${id}`,
        owner: this.owner,
        rowKey,
        id,
        renderVersion: this.context.renderVersion,
        item,
        index,
        render,
      });
    };

    prune(instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>): void {
      if (this.listeners.size === 0) return;
      for (const key of this.listeners.keys()) {
        if (!instances.has(key)) this.listeners.delete(key);
      }
    }

    notify(changes: readonly RowConditionalChange[], afterCommit?: () => void): void {
      let pending = changes.length;
      const committed = () => {
        pending -= 1;
        if (pending === 0) afterCommit?.();
      };
      // The normal row bindings are patched synchronously. Flush the
      // React-owned conditional boundaries in the same turn as well so React
      // 18 cannot expose a transient row where text and branch disagree.
      flushSync(() => {
        for (const change of changes) {
          const refresh = this.listeners.get(change.key)?.get(change.id);
          if (refresh) refresh(change.item, change.index, committed);
          else committed();
        }
      });
    }
  }

  return {
    create: (context) => new ConditionalBlock(context),
    readValues: readKeyedRowConditionalValues,
    refresh(props, instance, key, item, index, changes) {
      const values = readKeyedRowConditionalValues(props, item, index);
      for (const [id, next] of values) {
        if (keyedRowConditionalChanged(instance.conditionalValues.get(id), next)) {
          changes.push({ key, id, item, index });
        }
      }
      instance.conditionalValues = values;
    },
  };
}

function createKeyedRowHostRuntime(): KeyedRowHostRuntime {
  const owner: Pick<ConditionalBlockOwner, "subscribe"> = {
    subscribe: () => () => {},
  };
  return {
    mount: (element, descriptor, requestFallback) =>
      mountCompilerHostTree(owner, element, descriptor, requestFallback),
    matchEvents(row, target, name, events, matches) {
      const elements: Element[] = [];
      let element = target.nodeType === 1 ? (target as Element) : target.parentElement;
      while (element) {
        elements.push(element);
        element = element === row ? null : element.parentElement;
      }
      elements.forEach((element, index) => {
        for (const id of compilerHostElementEvents.get(element) || []) {
          const descriptor = events[id];
          if (descriptor?.name === name && descriptor.path === undefined) {
            matches.push({ descriptor, target: element, depth: elements.length - 1 - index });
          }
        }
      });
    },
  };
}

function createKeyedRowsBlockComponentCore(
  owner: Pick<CompilerRuntimeFeatureOwner, "subscribe" | "getDefinitionVersion">,
  options: KeyedRowsRuntimeOptions = {},
): React.ComponentType<CompilerKeyedRowsBlockProps> {
  interface State {
    fallback: boolean;
  }

  class FarmKeyedRowsBlock extends React.Component<CompilerKeyedRowsBlockProps, State> {
    static displayName = "FarmCompiledKeyedRows";

    // Host-block rows have no React-owned mode, so rows whose events the container cannot run
    // here (onChange under React DOM) are rendered by React from the start.
    state: State = {
      fallback: Boolean(
        this.props.hostBlocks && this.props.events?.length && !this.props.delegateEvents,
      ),
    };
    private root: Element | null = null;
    private mounted = false;
    private fallbackRequested = false;
    private fallbackVersion = 0;
    private fallbackKeysWereUnsafe = false;
    private propSyncQueued = false;
    currentProps = this.props;
    private definitionVersion = owner.getDefinitionVersion?.();
    declare private stop: (() => void) | undefined;
    declare private id: number | undefined;
    private instances = new Map<KeyedRowKey, CompilerKeyedRowInstance>();
    private reactElements: readonly Element[] = [];
    private keyedTargets = options.keyedTargets?.(this.props);
    private collectionToken: object | undefined;
    renderVersion = 0;
    private readonly eventHandlers = new Map<
      KeyedRowKey,
      Map<number, React.EventHandler<React.SyntheticEvent>>
    >();
    private readonly conditionals = options.conditionals?.create(this);
    private instancesByElement = new WeakMap<Element, CompilerKeyedRowInstance>();
    // False after a rebuild without delegated events left surviving rows unindexed.
    private elementIndexComplete = true;

    private captureRoot = (root: Element | null) => {
      this.root = root;
      this.currentProps.rootRef?.(root);
    };

    private requestHostScopeFallback = () => {
      this.activateFallback();
    };

    private readRows(props: CompilerKeyedRowsBlockProps): {
      items: unknown[];
      keys: KeyedRowKey[];
      keySet?: Set<KeyedRowKey>;
      /** Set when the keys are the committed keys followed by new ones. */
      appended?: boolean;
      /**
       * Set when the keys are the committed keys reordered among these
       * ascending positions only, such as a swap. A moved row's committed
       * position is also a moved position; `sources` holds its index here.
       */
      moved?: { positions: number[]; sources: number[] };
    } | null {
      const items = materializeIterable(props.items());
      const keys: KeyedRowKey[] = [];
      const committedSize = this.instances.size;
      let prefix = 0;
      // A same-length update keeps comparing past the first difference, so a
      // few moved rows can be recognized without a set of every key.
      let tracking = true;
      let moved: number[] | undefined;
      let displaced: KeyedRowKey[] | undefined;
      const committed = this.instances.keys();
      for (let index = 0; index < items.length; index += 1) {
        const key = keyedRowIdentity(props.rowKey(items[index], index));
        keys.push(key);
        if (!tracking || index >= committedSize) continue;
        const committedKey = committed.next().value as KeyedRowKey;
        if (committedKey === key) {
          if (prefix === index) prefix += 1;
          continue;
        }
        if (items.length !== committedSize || (moved && moved.length === KEYED_ROWS_MAX_MOVED)) {
          tracking = false;
          moved = displaced = undefined;
          continue;
        }
        (moved ??= []).push(index);
        (displaced ??= []).push(committedKey);
      }
      // The committed keys are unique, so the same sequence needs no recheck.
      if (prefix === committedSize && keys.length === committedSize) return { items, keys };
      if (moved && displaced) {
        // Every other position holds its committed key, so the keys are the
        // committed (unique) keys in a new order exactly when the moved
        // positions hold the displaced keys, each once.
        const pending = new Map<KeyedRowKey, number>();
        for (let index = 0; index < moved.length; index += 1) pending.set(displaced[index], index);
        const sources: number[] = [];
        for (const position of moved) {
          const source = pending.get(keys[position]);
          if (source === undefined) break;
          pending.delete(keys[position]);
          sources.push(source);
        }
        if (sources.length === moved.length)
          return { items, keys, moved: { positions: moved, sources } };
      }
      if (prefix === committedSize && committedSize > 0) {
        // Only the new tail needs checking, against itself and the committed rows.
        const tail = new Set<KeyedRowKey>();
        for (let index = committedSize; index < keys.length; index += 1) {
          const key = keys[index];
          if (this.instances.has(key) || tail.has(key)) return null;
          tail.add(key);
        }
        return { items, keys, appended: true };
      }
      const keySet = new Set(keys);
      return keySet.size === keys.length ? { items, keys, keySet } : null;
    }

    private rowEvent = (
      item: unknown,
      index: number,
      eventId: number,
    ): React.EventHandler<React.SyntheticEvent> => {
      if (this.state.fallback) {
        return (event) => this.currentProps.events?.[eventId]?.invoke(item, index, event);
      }
      if (this.usesDelegatedEvents()) {
        // The container's delegated listener runs the handler. React still checks
        // that controlled value/checked fields carry onChange, so give change
        // events one shared no-op instead of none; other events stay unset.
        return (
          this.currentProps.events?.[eventId]?.name === "onChange"
            ? delegatedRowChangePlaceholder
            : undefined
        ) as React.EventHandler<React.SyntheticEvent>;
      }
      const key = keyedRowIdentity(this.currentProps.rowKey(item, index));
      let handlers = this.eventHandlers.get(key);
      if (!handlers) {
        handlers = new Map();
        this.eventHandlers.set(key, handlers);
      }
      const existing = handlers.get(eventId);
      if (existing) return existing;
      const handler: React.EventHandler<React.SyntheticEvent> = (event) => {
        const instance = this.instances.get(key);
        const descriptor = this.currentProps.events?.[eventId];
        if (!instance || !descriptor) return;
        return descriptor.invoke(instance.item, instance.index, event);
      };
      handlers.set(eventId, handler);
      return handler;
    };

    private usesDelegatedEvents(props: CompilerKeyedRowsBlockProps = this.currentProps): boolean {
      return Boolean(
        props.delegateEvents &&
        props.events?.length &&
        // Host-block rows find an event without a path through the element that mounted it.
        (props.hostBlocks || props.events.every((event) => event.path !== undefined)),
      );
    }

    private rebuildElementIndex(
      instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance>,
    ): void {
      this.instancesByElement = new WeakMap();
      this.elementIndexComplete = this.usesDelegatedEvents();
      // Ordinary row callbacks resolve through this.instances, not the DOM index.
      if (!this.elementIndexComplete) return;
      for (const instance of instances.values()) {
        this.instancesByElement.set(instance.element, instance);
      }
    }

    private eventRowInstance(event: React.SyntheticEvent): CompilerKeyedRowInstance | undefined {
      if (!this.root) return undefined;
      const target = event.target as Node | null;
      if (!target) return undefined;
      let element =
        target.nodeType === 1 ? (target as Element) : (target.parentElement as Element | null);
      while (element && element.parentElement !== this.root) element = element.parentElement;
      return element?.parentElement === this.root
        ? this.instancesByElement.get(element)
        : undefined;
    }

    private invokeDelegatedEvent(
      descriptor: CompilerKeyedRowEvent,
      instance: CompilerKeyedRowInstance,
      event: React.SyntheticEvent,
      currentTarget: Element,
    ): void {
      const ownCurrentTarget = Object.getOwnPropertyDescriptor(event, "currentTarget");
      try {
        Object.defineProperty(event, "currentTarget", {
          configurable: true,
          value: currentTarget,
        });
        descriptor.invoke(instance.item, instance.index, event);
      } finally {
        if (ownCurrentTarget) Object.defineProperty(event, "currentTarget", ownCurrentTarget);
        else Reflect.deleteProperty(event, "currentTarget");
      }
    }

    private dispatchDelegatedEvent = (name: string, event: React.SyntheticEvent): void => {
      const instance = this.eventRowInstance(event);
      const eventTarget = event.target as Node | null;
      if (!instance || !eventTarget) return;
      const capture = name.endsWith("Capture");
      const descriptors = this.currentProps.events || [];
      const matches: KeyedRowEventMatch[] = [];
      // Snapshot all matching targets before invoking a handler: a handler can
      // replace the DOM or update the descriptors for the next event.
      for (let index = 0, length = descriptors.length; index < length; index += 1) {
        if (!(index in descriptors)) continue;
        const descriptor = descriptors[index];
        if (descriptor.name !== name || descriptor.path === undefined) continue;
        const target = findCompilerHostTarget(instance.element, descriptor.path);
        if (target && (target === eventTarget || target.contains(eventTarget))) {
          matches.push({ descriptor, target, depth: descriptor.path.length });
        }
      }
      if (this.currentProps.hostBlocks) {
        options.hostBlocks?.matchEvents(instance.element, eventTarget, name, descriptors, matches);
      }
      matches.sort((left, right) =>
        capture ? left.depth - right.depth : right.depth - left.depth,
      );

      for (const match of matches) {
        this.invokeDelegatedEvent(match.descriptor, instance, event, match.target);
        if (event.isPropagationStopped()) break;
      }
    };

    private delegatedContainerProps(container: React.ReactElement): Record<string, unknown> {
      if (this.state.fallback || !this.usesDelegatedEvents()) return {};
      const props = container.props as Record<string, unknown>;
      return Object.fromEntries(
        [...new Set((this.currentProps.events || []).map((event) => event.name))].map((name) => {
          const existing = props[name] as React.EventHandler<React.SyntheticEvent> | undefined;
          const capture = name.endsWith("Capture");
          const handler: React.EventHandler<React.SyntheticEvent> = (event) => {
            if (capture) existing?.(event);
            if (!event.isPropagationStopped()) this.dispatchDelegatedEvent(name, event);
            if (!capture && !event.isPropagationStopped()) existing?.(event);
          };
          return [name, handler];
        }),
      );
    }

    private hasReactOwnedRows(props: CompilerKeyedRowsBlockProps = this.currentProps): boolean {
      return Boolean(
        props.conditionals?.length || (props.events?.length && !this.usesDelegatedEvents(props)),
      );
    }

    private cleanupHostScopes(
      instances: ReadonlyMap<KeyedRowKey, CompilerKeyedRowInstance> = this.instances,
    ): void {
      for (const instance of instances.values()) instance.scope?.cleanup();
    }

    private mountRowHostScope(
      element: Element,
      descriptor: CompilerHostElement,
      props: CompilerKeyedRowsBlockProps = this.currentProps,
    ): CompilerHostTreeScope | null | undefined {
      if (!props.hostBlocks) return undefined;
      return options.hostBlocks?.mount(element, descriptor, this.requestHostScopeFallback) || null;
    }

    private readConditionalValues(
      props: CompilerKeyedRowsBlockProps,
      item: unknown,
      index: number,
    ): ReadonlyMap<number, readonly unknown[]> {
      return (
        options.conditionals?.readValues(props, item, index) || EMPTY_KEYED_ROW_CONDITIONAL_VALUES
      );
    }

    // Call only after committing this.instances: it is the authoritative live-key set.
    private pruneEventHandlers(): void {
      if (this.eventHandlers.size === 0) return;
      for (const key of this.eventHandlers.keys()) {
        if (!this.instances.has(key)) this.eventHandlers.delete(key);
      }
    }

    private commitCurrentCollection(dirtyState?: ReadonlySet<number>): void {
      this.collectionToken = options.keyedUpdates?.commit(
        this.currentProps.items(),
        this.instances,
      );
      this.keyedTargets?.commit(this.currentProps, dirtyState);
    }

    private adopt(): boolean {
      if (!this.root) return false;
      if (this.keyedTargets && !this.keyedTargets.hasSafeTargets(this.currentProps)) return false;
      const rows = this.readRows(this.currentProps);
      const elements = [...this.root.children];
      if (!rows || rows.items.length !== elements.length) return false;
      const reactOwnedRows = this.hasReactOwnedRows();
      const opaqueConditionalPaths = new Set(
        (this.currentProps.conditionals || []).map((conditional) => conditional.path.join(".")),
      );
      const instances = new Map<KeyedRowKey, CompilerKeyedRowInstance>();
      for (let index = 0; index < rows.items.length; index += 1) {
        const descriptor = this.currentProps.create(rows.items[index], index);
        if (
          reactOwnedRows &&
          !matchesCompilerHostElement(elements[index], descriptor, opaqueConditionalPaths)
        ) {
          this.cleanupHostScopes(instances);
          return false;
        }
        const scope = this.mountRowHostScope(elements[index], descriptor);
        if (this.currentProps.hostBlocks && !scope) {
          this.cleanupHostScopes(instances);
          return false;
        }
        const instance: CompilerKeyedRowInstance = {
          key: rows.keys[index],
          element: elements[index],
          scope: scope || undefined,
          values: reactOwnedRows
            ? this.currentProps.bindings.map(() => UNSET_KEYED_ROW_BINDING)
            : readKeyedRowBindingValues(this.currentProps, rows.items[index], index),
          item: rows.items[index],
          index,
          conditionalValues: this.readConditionalValues(
            this.currentProps,
            rows.items[index],
            index,
          ),
        };
        instances.set(rows.keys[index], instance);
      }
      if (reactOwnedRows) {
        for (const instance of instances.values()) {
          // React compares the next row against its previous virtual props, not
          // against DOM values patched by Farm between commits. Reapply every
          // binding only after every row passes structural validation so a
          // failed adoption cannot mutate an earlier row before React fallback.
          applyKeyedRowBindings(this.currentProps, instance, instance.item, instance.index);
        }
      }
      this.cleanupHostScopes();
      this.instances = instances;
      this.reactElements = elements;
      this.rebuildElementIndex(instances);
      this.pruneEventHandlers();
      this.conditionals?.prune(this.instances);
      this.commitCurrentCollection();
      return true;
    }

    private hasUnsafeFallbackKeys(): boolean {
      try {
        return this.readRows(this.currentProps) === null;
      } catch {
        return true;
      }
    }

    private activateFallback(afterCommit?: () => void): void {
      if (!this.mounted || this.state.fallback || this.fallbackRequested) {
        afterCommit?.();
        return;
      }
      this.fallbackRequested = true;
      this.fallbackKeysWereUnsafe = this.hasUnsafeFallbackKeys();
      // One key change on entry: the compiled path mutated the DOM behind
      // React's back, so the first fallback render must rebuild the subtree.
      this.cleanupHostScopes();
      this.fallbackVersion += 1;
      this.setState({ fallback: true }, afterCommit);
    }

    private synchronizeReactOwnedRows(afterCommit?: () => void): void {
      this.forceUpdate(() => {
        if (!this.mounted) {
          afterCommit?.();
          return;
        }
        if (!this.adopt()) {
          this.activateFallback(afterCommit);
          return;
        }
        afterCommit?.();
      });
    }

    private notifyConditionalChanges(
      changes: readonly RowConditionalChange[],
      afterCommit?: () => void,
    ): void {
      // Changes are only reported when the conditional runtime is present.
      if (changes.length === 0) afterCommit?.();
      else this.conditionals!.notify(changes, afterCommit);
    }

    private refreshDirtyBindings(
      dirtyState: ReadonlySet<number>,
      afterCommit?: () => void,
    ): boolean {
      if (
        !this.mounted ||
        !this.root ||
        this.state.fallback ||
        this.hasReactOwnedRows() ||
        this.currentProps.hostBlocks ||
        !this.currentProps.structureDependencies ||
        this.currentProps.structureDependencies.some((dependency) => dirtyState.has(dependency)) ||
        this.currentProps.bindings.some((binding) => binding.dependencies === undefined)
      ) {
        return false;
      }

      const affectedBindingIndices: number[] = [];
      for (
        let bindingIndex = 0;
        bindingIndex < this.currentProps.bindings.length;
        bindingIndex += 1
      ) {
        const dependencies = this.currentProps.bindings[bindingIndex].dependencies || [];
        if (dependencies.some((dependency) => dirtyState.has(dependency))) {
          affectedBindingIndices.push(bindingIndex);
        }
      }

      const targetsPrepared = this.keyedTargets?.prepare(this.currentProps, affectedBindingIndices);
      if (targetsPrepared === false) {
        this.activateFallback(afterCommit);
        return true;
      }

      let preparedBindingUpdates: CompilerPreparedKeyedRowBindingCommit[] | undefined;
      for (const bindingIndex of affectedBindingIndices) {
        const selection = this.keyedTargets?.select(
          this.currentProps,
          bindingIndex,
          dirtyState,
          this.instances.keys(),
          this.instances.size,
        );
        const selectedKeys = selection?.keys || this.instances.keys();
        const selectedCount = selection?.count ?? this.instances.size;

        const prepare = affectedBindingIndices.length > 1 || selectedCount > 1;
        if (prepare) preparedBindingUpdates ||= [];
        for (const key of selectedKeys) {
          const instance = this.instances.get(key);
          if (!instance) continue;
          if (!prepare) {
            applyKeyedRowBinding(
              this.currentProps,
              instance,
              instance.item,
              instance.index,
              bindingIndex,
            );
            continue;
          }
          const update = prepareKeyedRowBindingUpdate(
            this.currentProps,
            instance,
            instance.item,
            instance.index,
            bindingIndex,
          );
          if (update === undefined) {
            this.activateFallback(afterCommit);
            return true;
          }
          if (update) preparedBindingUpdates!.push([instance, update]);
        }
      }

      if (preparedBindingUpdates) {
        for (const [instance, [bindingIndex, target, value]] of preparedBindingUpdates) {
          commitKeyedRowBinding(
            this.currentProps.bindings[bindingIndex],
            instance,
            bindingIndex,
            value,
            target,
          );
        }
      }
      this.keyedTargets?.commitPrepared(affectedBindingIndices);
      afterCommit?.();
      return true;
    }

    private reconcileStableRows(
      rows: { items: unknown[]; keys: KeyedRowKey[] },
      afterCommit?: () => void,
      dirtyState?: ReadonlySet<number>,
    ): boolean {
      if (rows.keys.length !== this.instances.size) return false;
      let index = 0;
      for (const key of this.instances.keys()) {
        if (rows.keys[index] !== key) return false;
        index += 1;
      }

      // Keys match the committed order, so instances line up with rows.
      const conditionalChanges = this.patchOrderedRows(
        rows,
        [...this.instances.values()],
        afterCommit,
      );
      if (!conditionalChanges) return true;
      this.commitCurrentCollection(dirtyState);
      this.notifyConditionalChanges(conditionalChanges, afterCommit);
      return true;
    }

    // Rereads and patches every row as React would rerender it. `ordered` holds
    // the existing instance for each row. Returns undefined after activating
    // the fallback.
    private patchOrderedRows(
      rows: { items: unknown[]; keys: KeyedRowKey[] },
      ordered: CompilerKeyedRowInstance[],
      afterCommit?: () => void,
    ): RowConditionalChange[] | undefined {
      // Host scopes can replace binding targets during their update, so only
      // static row structures can safely resolve the whole row set up front.
      const shouldPrepareBindings =
        rows.items.length > 1 &&
        this.currentProps.bindings.length > 0 &&
        !this.currentProps.hostBlocks;
      const preparedBindings = shouldPrepareBindings
        ? prepareKeyedRowBindingSetUpdates(this.currentProps, this.instances, rows, ordered)
        : undefined;
      if (shouldPrepareBindings && !preparedBindings) {
        this.activateFallback(afterCommit);
        return undefined;
      }

      const conditionalChanges: RowConditionalChange[] = [];
      for (let index = 0; index < rows.items.length; index += 1) {
        const key = rows.keys[index];
        const existing = ordered[index];
        if (this.currentProps.hostBlocks) {
          const descriptor = this.currentProps.create(rows.items[index], index);
          if (!existing.scope?.update(descriptor)) {
            this.activateFallback(afterCommit);
            return undefined;
          }
        }
        const bindingUpdates = preparedBindings?.[index];
        if (bindingUpdates) {
          applyPreparedKeyedRowBindingUpdates(this.currentProps, existing, bindingUpdates);
        } else {
          applyKeyedRowBindings(this.currentProps, existing, rows.items[index], index);
        }
        options.conditionals?.refresh(
          this.currentProps,
          existing,
          key,
          rows.items[index],
          index,
          conditionalChanges,
        );
        existing.item = rows.items[index];
        existing.index = index;
      }
      return conditionalChanges;
    }

    // The same rows in a new order that differs only at the ascending `moved`
    // positions: patch every row, then move only moved rows outside a stable
    // subsequence. A moved row may stay put only when every position between
    // its committed and final place also moved; otherwise an unmoved row lies
    // between them and the order would be wrong. Inserting the rest from the
    // last position down puts each before its final next sibling.
    private reconcileMovedRows(
      rows: { items: unknown[]; keys: KeyedRowKey[] },
      moved: readonly number[],
      sources: readonly number[],
      afterCommit?: () => void,
      dirtyState?: ReadonlySet<number>,
    ): void {
      const ordered = [...this.instances.values()];
      for (const position of moved) ordered[position] = this.instances.get(rows.keys[position])!;
      const conditionalChanges = this.patchOrderedRows(rows, ordered, afterCommit);
      if (!conditionalChanges) return;
      // Moved positions are ascending and distinct, so every position between
      // two of them moved exactly when their index distance is their distance.
      const sequence = sources.map((source, index) =>
        Math.abs(moved[source] - moved[index]) === Math.abs(source - index) ? source : -1,
      );
      const stays = longestIncreasingSubsequencePositions(sequence);
      const root = this.root!;
      const activeElement = compilerFocusedElement(root);
      for (let index = moved.length - 1; index >= 0; index -= 1) {
        if (stays[index]) continue;
        const position = moved[index];
        const element = ordered[position].element;
        const anchor = position + 1 < ordered.length ? ordered[position + 1].element : null;
        if (element.nextSibling !== anchor) root.insertBefore(element, anchor);
      }
      restoreCompilerFocus(activeElement);
      // The same elements stay mounted, so the element index and handlers
      // are unchanged; only the key order moves.
      this.instances = keyedRowInstancesByKey(ordered);
      this.commitCurrentCollection(dirtyState);
      this.notifyConditionalChanges(conditionalChanges, afterCommit);
    }

    // Keys are the committed keys plus new ones: patch every existing row like
    // the complete path does, then create and append only the new rows.
    private reconcileAppendedRows(
      rows: { items: unknown[]; keys: KeyedRowKey[] },
      afterCommit?: () => void,
      dirtyState?: ReadonlySet<number>,
    ): void {
      const root = this.root!;
      let index = 0;
      for (const existing of this.instances.values()) {
        applyKeyedRowBindings(this.currentProps, existing, rows.items[index], index);
        existing.item = rows.items[index];
        existing.index = index;
        index += 1;
      }
      // Build every new row before touching the DOM or the committed map.
      const appended: CompilerKeyedRowInstance[] = [];
      for (; index < rows.items.length; index += 1) {
        appended.push(
          createKeyedRowInstance(
            this.currentProps,
            root.ownerDocument,
            rows.keys[index],
            rows.items[index],
            index,
          ),
        );
      }
      const indexElements = this.elementIndexComplete && this.usesDelegatedEvents();
      for (const instance of appended) {
        root.appendChild(instance.element);
        this.instances.set(instance.key, instance);
        if (indexElements) this.instancesByElement.set(instance.element, instance);
      }
      if (!indexElements) this.rebuildElementIndex(this.instances);
      this.commitCurrentCollection(dirtyState);
      afterCommit?.();
    }

    private reconcileRemovals(
      rows: { items: unknown[]; keys: KeyedRowKey[] },
      afterCommit?: () => void,
      dirtyState?: ReadonlySet<number>,
    ): boolean {
      if (this.hasReactOwnedRows() || rows.keys.length >= this.instances.size) return false;
      const removed: CompilerKeyedRowInstance[] = [];
      let nextIndex = 0;
      for (const [key, instance] of this.instances) {
        if (key === rows.keys[nextIndex]) nextIndex += 1;
        else removed.push(instance);
      }
      if (nextIndex !== rows.keys.length) return false;
      // Validate every singleton target before removing rows. Direct singleton
      // updates cache a missing target and cannot recover on a later refresh.
      const shouldPrepareBindings =
        this.currentProps.bindings.length > 0 && !this.currentProps.hostBlocks;
      if (
        shouldPrepareBindings &&
        rows.items.length === 1 &&
        this.currentProps.bindings.some(
          (binding) =>
            !findCompilerHostTarget(this.instances.get(rows.keys[0])!.element, binding.path),
        )
      ) {
        this.activateFallback(afterCommit);
        return true;
      }
      const preparedBindings = shouldPrepareBindings
        ? prepareKeyedRowBindingSetUpdates(this.currentProps, this.instances, rows)
        : undefined;
      if (shouldPrepareBindings && !preparedBindings) {
        this.activateFallback(afterCommit);
        return true;
      }
      const conditionalChanges: Array<{
        key: KeyedRowKey;
        id: number;
        item: unknown;
        index: number;
      }> = [];
      for (let index = 0; index < rows.items.length; index += 1) {
        const key = rows.keys[index];
        const existing = this.instances.get(key);
        if (!existing) return false;
        if (this.currentProps.hostBlocks) {
          const descriptor = this.currentProps.create(rows.items[index], index);
          if (!existing.scope?.update(descriptor)) {
            this.activateFallback(afterCommit);
            return true;
          }
        }
        const bindingUpdates = preparedBindings?.[index];
        if (bindingUpdates) {
          applyPreparedKeyedRowBindingUpdates(this.currentProps, existing, bindingUpdates);
        } else {
          applyKeyedRowBindings(this.currentProps, existing, rows.items[index], index);
        }
        options.conditionals?.refresh(
          this.currentProps,
          existing,
          key,
          rows.items[index],
          index,
          conditionalChanges,
        );
        existing.item = rows.items[index];
        existing.index = index;
      }

      for (const instance of removed) {
        instance.scope?.cleanup();
        instance.element.remove();
        this.instances.delete(instance.key);
        this.eventHandlers.delete(instance.key);
        this.conditionals?.listeners.delete(instance.key);
      }
      this.commitCurrentCollection(dirtyState);
      this.notifyConditionalChanges(conditionalChanges, afterCommit);
      return true;
    }

    private reconcile(afterCommit?: () => void, dirtyState?: ReadonlySet<number>): void {
      if (!this.mounted || !this.root) {
        afterCommit?.();
        return;
      }
      if (this.state.fallback) {
        // React owns the container while in fallback; keep the key stable so
        // updates reconcile in place instead of remounting the subtree (which
        // would wipe uncontrolled inputs, focus, and scroll). The exception
        // is duplicate runtime keys: React's reconciliation of a keyed list
        // with duplicates is unreliable, so any render touched by them (this
        // one, or the previously committed one) still remounts.
        const unsafeKeys = this.hasUnsafeFallbackKeys();
        if (unsafeKeys || this.fallbackKeysWereUnsafe) this.fallbackVersion += 1;
        this.fallbackKeysWereUnsafe = unsafeKeys;
        this.forceUpdate(afterCommit);
        return;
      }

      if (this.keyedTargets && !this.keyedTargets.hasSafeTargets(this.currentProps, dirtyState)) {
        this.activateFallback(afterCommit);
        return;
      }

      const rows = this.readRows(this.currentProps);
      if (!rows) {
        this.activateFallback(afterCommit);
        return;
      }

      if (this.hasReactOwnedRows()) {
        const previousKeys = [...this.instances.keys()];
        if (
          rows.keys.length !== previousKeys.length ||
          rows.keys.some((key, index) => key !== previousKeys[index])
        ) {
          this.synchronizeReactOwnedRows(afterCommit);
          return;
        }
      }

      if (rows.items.length === 0) {
        this.cleanupHostScopes();
        this.root.replaceChildren();
        this.instances = new Map();
        this.instancesByElement = new WeakMap();
        this.elementIndexComplete = true;
        this.eventHandlers.clear();
        this.conditionals?.listeners.clear();
        this.commitCurrentCollection(dirtyState);
        afterCommit?.();
        return;
      }

      if (this.reconcileStableRows(rows, afterCommit, dirtyState)) return;
      if (rows.moved && !this.currentProps.hostBlocks) {
        this.reconcileMovedRows(
          rows,
          rows.moved.positions,
          rows.moved.sources,
          afterCommit,
          dirtyState,
        );
        return;
      }
      if (this.reconcileRemovals(rows, afterCommit, dirtyState)) return;
      if (rows.appended && !this.currentProps.hostBlocks) {
        this.reconcileAppendedRows(rows, afterCommit, dirtyState);
        return;
      }

      const nextKeys = rows.keySet ?? new Set(rows.keys);
      const hasSurvivingRows = rows.keys.some((key) => this.instances.has(key));
      const preparedBindings =
        nextKeys.size < this.instances.size &&
        this.currentProps.bindings.length > 0 &&
        !this.currentProps.hostBlocks &&
        rows.keys.every((key) => this.instances.has(key))
          ? prepareKeyedRowBindingSetUpdates(this.currentProps, this.instances, rows)
          : null;
      if (preparedBindings === undefined) {
        this.activateFallback(afterCommit);
        return;
      }
      const oldIndices = new Map<KeyedRowKey, number>();
      if (hasSurvivingRows) {
        let oldIndex = 0;
        for (const key of this.instances.keys()) oldIndices.set(key, oldIndex++);
      }
      // A complete replacement removes scope-free rows in bulk below. Retain
      // cleanup for host-capable runtimes even if the current props changed.
      if (hasSurvivingRows || options.hostBlocks) {
        for (const [key, instance] of this.instances) {
          if (!nextKeys.has(key)) {
            instance.scope?.cleanup();
            if (hasSurvivingRows) instance.element.remove();
          }
        }
      }

      // Only a reorder of surviving rows reads old positions.
      const sequence = hasSurvivingRows ? rows.keys.map((key) => oldIndices.get(key) ?? -1) : [];
      const nextInstances: CompilerKeyedRowInstance[] = [];
      const conditionalChanges: Array<{
        key: KeyedRowKey;
        id: number;
        item: unknown;
        index: number;
      }> = [];
      for (let index = 0; index < rows.items.length; index += 1) {
        const key = rows.keys[index];
        const existing = this.instances.get(key);
        if (existing) {
          if (this.currentProps.hostBlocks) {
            const descriptor = this.currentProps.create(rows.items[index], index);
            if (!existing.scope?.update(descriptor)) {
              this.activateFallback(afterCommit);
              return;
            }
          }
          if (preparedBindings) {
            applyPreparedKeyedRowBindingUpdates(
              this.currentProps,
              existing,
              preparedBindings[index],
            );
          } else {
            applyKeyedRowBindings(this.currentProps, existing, rows.items[index], index);
          }
          options.conditionals?.refresh(
            this.currentProps,
            existing,
            key,
            rows.items[index],
            index,
            conditionalChanges,
          );
          existing.item = rows.items[index];
          existing.index = index;
          nextInstances.push(existing);
          continue;
        }
        if (!this.currentProps.hostBlocks) {
          const instance = createKeyedRowInstance(
            this.currentProps,
            this.root.ownerDocument,
            key,
            rows.items[index],
            index,
          );
          instance.conditionalValues = this.readConditionalValues(
            this.currentProps,
            rows.items[index],
            index,
          );
          nextInstances.push(instance);
          continue;
        }
        const descriptor = this.currentProps.create(rows.items[index], index);
        const element = createCompilerHostElement(this.root.ownerDocument, descriptor);
        const scope = this.mountRowHostScope(element, descriptor);
        if (!scope) {
          for (const instance of nextInstances) {
            if (!this.instances.has(instance.key)) instance.scope?.cleanup();
          }
          this.activateFallback(afterCommit);
          return;
        }
        nextInstances.push({
          key,
          element,
          scope: scope || undefined,
          values: readKeyedRowBindingValues(this.currentProps, rows.items[index], index),
          item: rows.items[index],
          index,
          conditionalValues: this.readConditionalValues(
            this.currentProps,
            rows.items[index],
            index,
          ),
        });
      }

      if (!hasSurvivingRows) {
        // Like React's own commit: insert each new row directly.
        this.root.replaceChildren();
        for (const instance of nextInstances) this.root.appendChild(instance.element);
      } else {
        reorderCompilerKeyedRows(this.root, nextInstances, sequence, null);
      }
      this.instances = keyedRowInstancesByKey(nextInstances);
      if (hasSurvivingRows && this.elementIndexComplete && this.usesDelegatedEvents()) {
        // Surviving rows keep their elements and index entries; removed rows
        // are no longer under the root, so only new rows need entries.
        for (let index = 0; index < nextInstances.length; index += 1) {
          if (sequence[index] < 0) {
            this.instancesByElement.set(nextInstances[index].element, nextInstances[index]);
          }
        }
      } else {
        this.rebuildElementIndex(this.instances);
      }
      this.pruneEventHandlers();
      this.conditionals?.prune(this.instances);
      this.commitCurrentCollection(dirtyState);
      this.notifyConditionalChanges(conditionalChanges, afterCommit);
    }

    private refresh: CompilerBlockRefresh = (afterCommit, dirtyState) => {
      if (dirtyState && options.keyedUpdates && this.mounted && this.root && !this.state.fallback) {
        const result = options.keyedUpdates.reconcile(
          this.currentProps,
          dirtyState,
          this.collectionToken,
          this.instances,
          options.conditionals,
        );
        if (result) {
          if (result.fallback) this.activateFallback(afterCommit);
          else {
            this.collectionToken = result.collectionToken;
            this.notifyConditionalChanges(result.conditionalChanges, afterCommit);
          }
          return;
        }
        const appendedInstances = options.keyedUpdates.append(
          this.currentProps,
          dirtyState,
          this.collectionToken,
          this.instances,
          this.root,
          this.hasReactOwnedRows(),
        );
        if (appendedInstances) {
          const appended = COMPILER_KEYED_APPEND_DELTAS.get(appendedInstances);
          COMPILER_KEYED_APPEND_DELTAS.delete(appendedInstances);
          this.instances =
            appendedInstances instanceof Map ? appendedInstances : new Map(appendedInstances);
          if (appended && this.elementIndexComplete) {
            for (const instance of appended) {
              this.instancesByElement.set(instance.element, instance);
            }
          } else {
            // Structural append paths and event-ownership changes still need
            // the complete index; only a validated plain append supplies a delta.
            this.rebuildElementIndex(this.instances);
          }
          this.commitCurrentCollection(dirtyState);
          afterCommit?.();
          return;
        }
        const positionedInstances = options.keyedUpdates.position?.(
          this.currentProps,
          dirtyState,
          this.collectionToken,
          this.instances,
          this.root,
          this.hasReactOwnedRows(),
        );
        if (positionedInstances) {
          // Position refreshes return the original map only when row instances,
          // order, and elements are unchanged; their item/binding data is current.
          if (positionedInstances !== this.instances) {
            this.instances = positionedInstances;
            this.rebuildElementIndex(this.instances);
            this.pruneEventHandlers();
            this.conditionals?.prune(this.instances);
          }
          this.commitCurrentCollection(dirtyState);
          afterCommit?.();
          return;
        }
        const reorderedInstances = options.keyedUpdates.reorder?.(
          this.currentProps,
          dirtyState,
          this.collectionToken,
          this.instances,
          this.root,
          this.hasReactOwnedRows(),
        );
        if (reorderedInstances) {
          const removedRows = reorderedInstances.size < this.instances.size;
          // Reorder preparation returns an owned map (or the current one for
          // unchanged order), just like append and rolling-window updates.
          this.instances = reorderedInstances;
          if (removedRows) {
            // Pure reorders keep the same element -> instance associations;
            // those instances already hold their current item and index.
            this.rebuildElementIndex(this.instances);
            this.pruneEventHandlers();
            this.conditionals?.prune(this.instances);
          }
          this.commitCurrentCollection(dirtyState);
          afterCommit?.();
          return;
        }
        const rollingWindowInstances = options.keyedUpdates.rollingWindow?.(
          this.currentProps,
          dirtyState,
          this.collectionToken,
          this.instances,
          this.root,
          this.hasReactOwnedRows(),
        );
        if (rollingWindowInstances) {
          const delta = COMPILER_KEYED_ROLLING_WINDOW_DELTAS.get(rollingWindowInstances);
          this.instances =
            rollingWindowInstances instanceof Map
              ? rollingWindowInstances
              : new Map(rollingWindowInstances);
          if (delta) {
            COMPILER_KEYED_ROLLING_WINDOW_DELTAS.delete(rollingWindowInstances);
            if (this.usesDelegatedEvents()) {
              for (const instance of delta.added) {
                this.instancesByElement.set(instance.element, instance);
              }
            }
            for (const key of delta.removedKeys) {
              this.eventHandlers.delete(key);
              this.conditionals?.listeners.delete(key);
            }
          } else {
            this.rebuildElementIndex(this.instances);
            this.pruneEventHandlers();
            this.conditionals?.prune(this.instances);
          }
          this.commitCurrentCollection(dirtyState);
          afterCommit?.();
          return;
        }
        const filteredInstances = options.keyedUpdates.filter?.(
          this.currentProps,
          dirtyState,
          this.collectionToken,
          this.instances,
          this.hasReactOwnedRows(),
        );
        if (filteredInstances) {
          this.instances = filteredInstances;
          // Removed rows leave the root; survivors keep their elements and entries.
          if (!this.elementIndexComplete) this.rebuildElementIndex(this.instances);
          this.pruneEventHandlers();
          this.conditionals?.prune(this.instances);
          this.commitCurrentCollection(dirtyState);
          afterCommit?.();
          return;
        }
        const prependedInstances = options.keyedUpdates.prepend?.(
          this.currentProps,
          dirtyState,
          this.collectionToken,
          this.instances,
          this.root,
          this.hasReactOwnedRows(),
        );
        if (prependedInstances) {
          this.instances = prependedInstances;
          this.rebuildElementIndex(this.instances);
          this.commitCurrentCollection(dirtyState);
          afterCommit?.();
          return;
        }
      }
      if (dirtyState && this.refreshDirtyBindings(dirtyState, afterCommit)) return;
      this.reconcile(afterCommit, dirtyState);
    };

    private listen(): void {
      const id = this.currentProps.id;
      const stop = this.stop;
      if (this.id === id) return;
      stop?.();
      this.stop = owner.subscribe(id, this.refresh);
      this.id = id;
    }

    private schedulePropSync(): void {
      if (this.propSyncQueued) return;
      this.propSyncQueued = true;
      scheduleCompilerMicrotask(() => {
        this.propSyncQueued = false;
        if (this.mounted && !this.state.fallback) {
          this.listen();
          this.reconcile();
        }
      });
    }

    shouldComponentUpdate(nextProps: CompilerKeyedRowsBlockProps, nextState: State): boolean {
      const wasReactOwned = this.hasReactOwnedRows(this.currentProps);
      const willBeReactOwned = this.hasReactOwnedRows(nextProps);
      const definitionChanged = this.definitionVersion !== owner.getDefinitionVersion?.();
      this.currentProps = nextProps;
      this.keyedTargets ||= options.keyedTargets?.(nextProps);
      if (this.state.fallback && nextState.fallback) {
        const unsafeKeys = this.hasUnsafeFallbackKeys();
        if (unsafeKeys || this.fallbackKeysWereUnsafe) this.fallbackVersion += 1;
        this.fallbackKeysWereUnsafe = unsafeKeys;
      }
      if (nextState.fallback || this.state.fallback) return true;
      if (definitionChanged || wasReactOwned || willBeReactOwned) {
        const elements = this.root?.children;
        if (
          elements &&
          (elements.length !== this.reactElements.length ||
            this.reactElements.some((element, index) => element !== elements[index]))
        ) {
          // React still owns the child fibers from its last render, not rows
          // inserted, removed, or reordered by the compiler since adoption.
          // Reset only that stale host container before handing it back to React.
          this.fallbackVersion += 1;
        }
        // Parent prop updates and Fast Refresh definitions must pass through
        // React so event locations, static row markup, and proxy identities
        // cannot remain tied to an older render definition.
        this.eventHandlers.clear();
        return true;
      }
      this.schedulePropSync();
      return false;
    }

    componentDidUpdate(previousProps: CompilerKeyedRowsBlockProps): void {
      this.listen();
      const nextDefinitionVersion = owner.getDefinitionVersion?.();
      const definitionChanged = this.definitionVersion !== nextDefinitionVersion;
      this.definitionVersion = nextDefinitionVersion;
      if (
        this.state.fallback ||
        previousProps === this.props ||
        (!definitionChanged &&
          !this.hasReactOwnedRows(previousProps) &&
          !this.hasReactOwnedRows(this.props)) ||
        this.adopt()
      ) {
        return;
      }
      this.activateFallback();
    }

    componentDidMount(): void {
      this.mounted = true;
      this.listen();
      if (!this.state.fallback && !this.adopt()) this.activateFallback();
    }

    componentWillUnmount(): void {
      this.mounted = false;
      const stop = this.stop;
      stop?.();
      this.id = undefined;
      // React 18 StrictMode replays mount lifecycles without detaching host refs.
      // captureRoot clears the element on a real unmount; retain it for replay adoption.
      this.cleanupHostScopes();
      this.instances.clear();
      this.reactElements = [];
      this.keyedTargets?.clear();
      this.instancesByElement = new WeakMap();
      this.elementIndexComplete = true;
      this.eventHandlers.clear();
      this.conditionals?.listeners.clear();
    }

    render(): React.ReactNode {
      this.renderVersion += 1;
      const container = this.currentProps.render(
        this.rowEvent,
        this.conditionals?.render || renderKeyedRowConditional,
      );
      if (!React.isValidElement(container) || typeof container.type !== "string") {
        throw new TypeError(
          `Compiled keyed rows ${this.currentProps.id} must own one host container.`,
        );
      }
      return React.cloneElement(container, {
        ...this.delegatedContainerProps(container),
        key: `${this.state.fallback ? "react" : "compiled"}-${this.fallbackVersion}`,
        ref: this.captureRoot,
      } as React.Attributes);
    }
  }

  return FarmKeyedRowsBlock;
}

function createKeyedRowsBlockComponent(
  owner: Pick<CompilerRuntimeFeatureOwner, "subscribe" | "getDefinitionVersion">,
  options: KeyedRowsRuntimeOptions = {},
): React.ComponentType<CompilerKeyedRowsBlockProps> {
  return createKeyedRowsBlockComponentCore(owner, {
    ...options,
    keyedTargets: createKeyedTargetRuntime,
  });
}

/**
 * Runs a delegated event on one keyed row: every descriptor whose element contains the target,
 * innermost first (outermost first for capture), each seeing its own element as currentTarget,
 * until a handler stops propagation.
 */
function dispatchKeyedRowEvent(
  descriptors: readonly CompilerKeyedRowEvent[],
  instance: CompilerKeyedRowInstance,
  name: string,
  event: React.SyntheticEvent,
): void {
  const target = event.target as Node;
  const capture = name.endsWith("Capture");
  const matches: { descriptor: CompilerKeyedRowEvent; host: Element }[] = [];
  for (const descriptor of descriptors) {
    if (descriptor.name !== name || descriptor.path === undefined) continue;
    const host = findCompilerHostTarget(instance.element, descriptor.path);
    if (host && (host === target || host.contains(target))) matches.push({ descriptor, host });
  }
  matches.sort((left, right) =>
    capture
      ? left.descriptor.path!.length - right.descriptor.path!.length
      : right.descriptor.path!.length - left.descriptor.path!.length,
  );
  for (const { descriptor, host } of matches) {
    const own = Object.getOwnPropertyDescriptor(event, "currentTarget");
    try {
      Object.defineProperty(event, "currentTarget", { configurable: true, value: host });
      descriptor.invoke(instance.item, instance.index, event);
    } finally {
      if (own) Object.defineProperty(event, "currentTarget", own);
      else Reflect.deleteProperty(event, "currentTarget");
    }
    if (event.isPropagationStopped()) break;
  }
}

function createKeyedRangesBlockComponent(
  owner: Pick<CompilerRuntimeFeatureOwner, "subscribe" | "getDefinitionVersion">,
): React.ComponentType<CompilerKeyedRangesBlockProps> {
  interface State {
    fallback: boolean;
  }

  interface ReadRange {
    items: unknown[];
    keys: KeyedRowKey[];
  }

  class FarmKeyedRangesBlock extends React.Component<CompilerKeyedRangesBlockProps, State> {
    static displayName = "FarmCompiledKeyedRanges";

    // Rows whose events the container runs only without React DOM (onChange) are rendered by
    // React here, from the start, with their own handlers.
    state: State = {
      fallback: Boolean(this.props.delegateEventsWithoutReact && !this.props.delegateEvents),
    };
    private root: Element | null = null;
    private mounted = false;
    private fallbackRequested = false;
    private fallbackVersion = 0;
    private fallbackKeysWereUnsafe = false;
    private propFallbackQueued = false;
    private currentProps = this.props;
    declare private stop: (() => void) | undefined;
    declare private id: number | undefined;
    private rangeInstances: Array<Map<KeyedRowKey, CompilerKeyedRowInstance>> = [];
    private staticSegments: Element[][] = [];
    private readonly staticValues: unknown[] = [];
    private definitionVersion = owner.getDefinitionVersion?.();

    private captureRoot = (root: Element | null) => {
      this.root = root;
      this.currentProps.rootRef?.(root);
    };

    private readRange(range: CompilerKeyedRange): ReadRange | null {
      const items = materializeIterable(range.items());
      const keys = items.map((item, index) => keyedRowIdentity(range.rowKey(item, index)));
      if (new Set(keys).size !== keys.length) return null;
      return { items, keys };
    }

    private readRanges(props: CompilerKeyedRangesBlockProps): ReadRange[] | null {
      const ranges: ReadRange[] = [];
      for (const range of props.ranges) {
        const rows = this.readRange(range);
        if (!rows) return null;
        ranges.push(rows);
      }
      return ranges;
    }

    private hasUnsafeFallbackKeys(): boolean {
      try {
        return this.readRanges(this.currentProps) === null;
      } catch {
        return true;
      }
    }

    private adopt(props: CompilerKeyedRangesBlockProps = this.currentProps): boolean {
      if (!this.root || !Number.isSafeInteger(props.trailing) || props.trailing < 0) return false;
      const rowsByRange = this.readRanges(props);
      if (!rowsByRange) return false;
      const elements = [...this.root.children];
      const staticSegments: Element[][] = [];
      const instancesByRange: Array<Map<KeyedRowKey, CompilerKeyedRowInstance>> = [];
      const staticValues = this.staticValues.slice();
      let cursor = 0;

      for (let rangeIndex = 0; rangeIndex < props.ranges.length; rangeIndex += 1) {
        const range = props.ranges[rangeIndex];
        const rows = rowsByRange[rangeIndex];
        if (!Number.isSafeInteger(range.before) || range.before < 0) return false;
        const staticEnd = cursor + range.before;
        if (staticEnd > elements.length) return false;
        staticSegments.push(elements.slice(cursor, staticEnd));
        cursor = staticEnd;

        const rowEnd = cursor + rows.items.length;
        if (rowEnd > elements.length) return false;
        const instances = new Map<KeyedRowKey, CompilerKeyedRowInstance>();
        for (let index = 0; index < rows.items.length; index += 1) {
          const element = elements[cursor + index];
          if (!matchesCompilerHostElement(element, range.create(rows.items[index], index))) {
            return false;
          }
          instances.set(rows.keys[index], {
            key: rows.keys[index],
            element,
            values: readKeyedRowBindingValues(range, rows.items[index], index),
            item: rows.items[index],
            index,
            conditionalValues: new Map(),
          });
        }
        instancesByRange.push(instances);
        cursor = rowEnd;
      }

      if (cursor + props.trailing !== elements.length) return false;
      staticSegments.push(elements.slice(cursor));
      if (!applyStaticRangeBindings(props.bindings, staticSegments, staticValues)) return false;
      this.staticSegments = staticSegments;
      this.rangeInstances = instancesByRange;
      this.staticValues.length = 0;
      this.staticValues.push(...staticValues);
      return true;
    }

    private anchorAfter(rangeIndex: number): ChildNode | null {
      for (let next = rangeIndex + 1; next < this.rangeInstances.length; next += 1) {
        const staticAnchor = this.staticSegments[next]?.[0];
        if (staticAnchor) return staticAnchor;
        const rowAnchor = this.rangeInstances[next].values().next().value?.element;
        if (rowAnchor) return rowAnchor;
      }
      return this.staticSegments[this.rangeInstances.length]?.[0] || null;
    }

    private reconcileRange(rangeIndex: number, rows: ReadRange): void {
      if (!this.root) return;
      const range = this.currentProps.ranges[rangeIndex];
      const previous = this.rangeInstances[rangeIndex];
      const oldIndices = new Map<KeyedRowKey, number>();
      [...previous.keys()].forEach((key, index) => oldIndices.set(key, index));
      const nextKeys = new Set(rows.keys);
      for (const [key, instance] of previous) {
        if (!nextKeys.has(key)) instance.element.remove();
      }

      const sequence = rows.keys.map((key) => oldIndices.get(key) ?? -1);
      const stablePositions = longestIncreasingSubsequencePositions(sequence);
      const nextInstances: CompilerKeyedRowInstance[] = [];
      for (let index = 0; index < rows.items.length; index += 1) {
        const key = rows.keys[index];
        const existing = previous.get(key);
        if (existing) {
          applyKeyedRowBindings(range, existing, rows.items[index], index);
          existing.item = rows.items[index];
          existing.index = index;
          nextInstances.push(existing);
          continue;
        }
        nextInstances.push(
          createKeyedRowInstance(range, this.root.ownerDocument, key, rows.items[index], index),
        );
      }

      let anchor = this.anchorAfter(rangeIndex);
      for (let index = nextInstances.length - 1; index >= 0; index -= 1) {
        const instance = nextInstances[index];
        if (sequence[index] < 0) {
          this.root.insertBefore(instance.element, anchor);
        } else if (!stablePositions[index] && instance.element.nextSibling !== anchor) {
          this.root.insertBefore(instance.element, anchor);
        }
        anchor = instance.element;
      }
      this.rangeInstances[rangeIndex] = new Map(
        nextInstances.map((instance) => [instance.key, instance]),
      );
    }

    private reconcile(afterCommit?: () => void): void {
      if (!this.mounted || !this.root) {
        afterCommit?.();
        return;
      }
      if (this.state.fallback) {
        // React can reconcile a permanently fallen-back range in place while
        // its keys remain unique. Duplicate keys are ambiguous, so remount the
        // render that introduces them and the first safe render after them.
        const unsafeKeys = this.hasUnsafeFallbackKeys();
        if (unsafeKeys || this.fallbackKeysWereUnsafe) this.fallbackVersion += 1;
        this.fallbackKeysWereUnsafe = unsafeKeys;
        this.forceUpdate(afterCommit);
        return;
      }
      const rowsByRange = this.readRanges(this.currentProps);
      if (!rowsByRange || rowsByRange.length !== this.rangeInstances.length) {
        this.activateFallback(afterCommit);
        return;
      }
      if (
        !applyStaticRangeBindings(
          this.currentProps.bindings,
          this.staticSegments,
          this.staticValues,
        )
      ) {
        this.activateFallback(afterCommit);
        return;
      }

      const activeElement = this.root.ownerDocument.activeElement;
      const restoreFocus = Boolean(activeElement && this.root.contains(activeElement));
      for (let rangeIndex = rowsByRange.length - 1; rangeIndex >= 0; rangeIndex -= 1) {
        this.reconcileRange(rangeIndex, rowsByRange[rangeIndex]);
      }
      if (
        restoreFocus &&
        activeElement?.isConnected &&
        activeElement.ownerDocument.activeElement !== activeElement &&
        "focus" in activeElement
      ) {
        (activeElement as HTMLElement).focus({ preventScroll: true });
      }
      afterCommit?.();
    }

    private refresh = (afterCommit?: () => void) => {
      this.reconcile(afterCommit);
    };

    private listen(): void {
      const id = this.currentProps.id;
      const stop = this.stop;
      if (this.id === id) return;
      stop?.();
      this.stop = owner.subscribe(id, this.refresh);
      this.id = id;
    }

    private activateFallback(afterCommit?: () => void): void {
      if (!this.mounted || this.state.fallback || this.fallbackRequested) {
        afterCommit?.();
        return;
      }
      this.fallbackRequested = true;
      this.fallbackKeysWereUnsafe = this.hasUnsafeFallbackKeys();
      this.setState({ fallback: true }, afterCommit);
    }

    private schedulePropFallback(): void {
      if (this.propFallbackQueued) return;
      this.propFallbackQueued = true;
      queueMicrotask(() => {
        this.propFallbackQueued = false;
        if (this.mounted && !this.state.fallback) {
          this.listen();
          this.activateFallback();
        }
      });
    }

    shouldComponentUpdate(nextProps: CompilerKeyedRangesBlockProps, nextState: State): boolean {
      const definitionChanged = this.definitionVersion !== owner.getDefinitionVersion?.();
      this.currentProps = nextProps;
      if (this.state.fallback && nextState.fallback) {
        const unsafeKeys = this.hasUnsafeFallbackKeys();
        if (unsafeKeys || this.fallbackKeysWereUnsafe) this.fallbackVersion += 1;
        this.fallbackKeysWereUnsafe = unsafeKeys;
      }
      if (nextState.fallback || this.state.fallback) return true;
      if (definitionChanged) return true;
      // Parent props can change static siblings that are deliberately outside
      // the range descriptors. Remount this one container through React instead
      // of retaining stale markup.
      this.schedulePropFallback();
      return false;
    }

    componentDidMount(): void {
      this.mounted = true;
      this.listen();
      if (!this.state.fallback && !this.adopt()) this.activateFallback();
    }

    componentDidUpdate(): void {
      this.listen();
      const nextDefinitionVersion = owner.getDefinitionVersion?.();
      const definitionChanged = this.definitionVersion !== nextDefinitionVersion;
      this.definitionVersion = nextDefinitionVersion;
      if (!this.state.fallback && definitionChanged && !this.adopt()) this.activateFallback();
    }

    componentWillUnmount(): void {
      this.mounted = false;
      const stop = this.stop;
      stop?.();
      this.id = undefined;
      // Keep the attached root for React 18 replay; captureRoot clears real detachments.
      this.rangeInstances = [];
      this.staticSegments = [];
      this.staticValues.length = 0;
    }

    // React renders rows with their handlers only while it owns them (fallback). Otherwise the
    // container dispatches each event to the row the runtime knows, with its current item.
    private rowEvent: CompilerKeyedRangeRowEvent = (item, index, eventId, rangeIndex) =>
      this.state.fallback || !this.currentProps.delegateEvents
        ? (event) =>
            this.currentProps.ranges[rangeIndex]?.events?.[eventId]?.invoke(item, index, event)
        : undefined;

    private dispatchRowEvent(name: string, event: React.SyntheticEvent): void {
      const target = event.target as Node | null;
      if (!this.root || !target) return;
      let element = target.nodeType === 1 ? (target as Element) : target.parentElement;
      while (element && element.parentElement !== this.root) element = element.parentElement;
      if (!element) return;
      for (let rangeIndex = 0; rangeIndex < this.rangeInstances.length; rangeIndex += 1) {
        for (const instance of this.rangeInstances[rangeIndex].values()) {
          if (instance.element !== element) continue;
          dispatchKeyedRowEvent(
            this.currentProps.ranges[rangeIndex].events || [],
            instance,
            name,
            event,
          );
          return;
        }
      }
    }

    render(): React.ReactNode {
      const container = this.currentProps.render(this.rowEvent);
      if (!React.isValidElement(container) || typeof container.type !== "string") {
        throw new TypeError(
          `Compiled keyed ranges ${this.currentProps.id} must own one host container.`,
        );
      }
      const delegated: Record<string, React.EventHandler<React.SyntheticEvent>> = {};
      if (this.currentProps.delegateEvents && !this.state.fallback) {
        for (const range of this.currentProps.ranges) {
          for (const { name } of range.events || []) {
            delegated[name] = (event) => {
              if (!event.isPropagationStopped()) this.dispatchRowEvent(name, event);
            };
          }
        }
      }
      return React.cloneElement(container, {
        ...delegated,
        key: this.state.fallback ? `react-${this.fallbackVersion}` : "compiled",
        ref: this.captureRoot,
      } as React.Attributes);
    }
  }

  return FarmKeyedRangesBlock;
}

function createMixedRangesBlockComponent(
  owner: Pick<CompilerRuntimeFeatureOwner, "subscribe" | "getDefinitionVersion">,
): React.ComponentType<CompilerMixedRangesBlockProps> {
  interface State {
    fallback: boolean;
  }

  class FarmMixedRangesBlock extends React.Component<CompilerMixedRangesBlockProps, State> {
    static displayName = "FarmCompiledMixedRanges";

    state: State = { fallback: false };
    private root: Element | null = null;
    private mounted = false;
    private fallbackRequested = false;
    private fallbackVersion = 0;
    private fallbackKeysWereUnsafe = false;
    private propFallbackQueued = false;
    private currentProps = this.props;
    private controller: CompilerNestedMixedRanges | null = null;
    private readonly fallbackUnsubscribers = new Map<number, () => void>();
    private definitionVersion = owner.getDefinitionVersion?.();

    private captureRoot = (root: Element | null) => {
      this.root = root;
      this.currentProps.rootRef?.(root);
    };

    private clearFallbackSubscriptions(): void {
      clearCompilerFallbackSubscriptions(this.fallbackUnsubscribers);
    }

    private refreshFallbackBlock: CompilerBlockRefresh = (afterCommit) => {
      if (!this.mounted || !this.state.fallback) {
        afterCommit?.();
        return;
      }
      const nextDescriptor = this.currentProps.create();
      this.prepareFallbackUpdate(nextDescriptor);
      this.forceUpdate(afterCommit);
    };

    private readFallbackBlockIds(descriptor: CompilerHostElement): Set<number> {
      const ids = new Set<number>();
      collectActiveCompilerHostBlockIds(descriptor, ids);
      return ids;
    }

    private prepareFallbackUpdate(descriptor: CompilerHostElement): void {
      const unsafeKeys = hasUnsafeCompilerFallbackKeys(descriptor);
      if (unsafeKeys || this.fallbackKeysWereUnsafe) this.fallbackVersion += 1;
      this.fallbackKeysWereUnsafe = unsafeKeys;
    }

    private subscribeFallbackBlocks(): void {
      const descriptor = this.currentProps.create();
      const ids = this.readFallbackBlockIds(descriptor);
      reconcileCompilerFallbackSubscriptions(
        owner,
        this.fallbackUnsubscribers,
        ids,
        this.refreshFallbackBlock,
      );
    }

    private adopt(): boolean {
      if (!this.root) return false;
      const descriptor = this.currentProps.create();
      const block = descriptor.block;
      if (block?.kind !== "mixed-ranges" || block.id !== this.currentProps.id) return false;
      const controller = new CompilerNestedMixedRanges(
        owner,
        this.root,
        descriptor,
        block,
        this.activateFallback,
      );
      try {
        if (!controller.adopt()) {
          controller.cleanup();
          return false;
        }
      } catch (error) {
        controller.cleanup();
        throw error;
      }
      const previous = this.controller;
      this.controller = controller;
      previous?.cleanup();
      return true;
    }

    private activateFallback = (afterCommit?: () => void): void => {
      if (!this.mounted || this.state.fallback || this.fallbackRequested) {
        afterCommit?.();
        return;
      }
      this.fallbackRequested = true;
      this.controller?.cleanup();
      this.controller = null;
      this.fallbackKeysWereUnsafe = hasUnsafeCompilerFallbackKeys(this.currentProps.create());
      this.fallbackVersion += 1;
      this.setState({ fallback: true }, () => {
        this.subscribeFallbackBlocks();
        afterCommit?.();
      });
    };

    private schedulePropFallback(): void {
      if (this.propFallbackQueued) return;
      this.propFallbackQueued = true;
      queueMicrotask(() => {
        this.propFallbackQueued = false;
        if (this.mounted && !this.state.fallback) this.activateFallback();
      });
    }

    shouldComponentUpdate(nextProps: CompilerMixedRangesBlockProps, nextState: State): boolean {
      const definitionChanged = this.definitionVersion !== owner.getDefinitionVersion?.();
      this.currentProps = nextProps;
      if (this.state.fallback && nextState.fallback) {
        this.prepareFallbackUpdate(this.currentProps.create());
      }
      if (nextState.fallback || this.state.fallback) return true;
      if (definitionChanged) return true;
      this.schedulePropFallback();
      return false;
    }

    componentDidMount(): void {
      this.mounted = true;
      if (this.state.fallback || this.fallbackRequested) {
        this.fallbackKeysWereUnsafe = hasUnsafeCompilerFallbackKeys(this.currentProps.create());
        this.subscribeFallbackBlocks();
      } else if (!this.adopt()) this.activateFallback();
    }

    componentDidUpdate(): void {
      const nextDefinitionVersion = owner.getDefinitionVersion?.();
      const definitionChanged = this.definitionVersion !== nextDefinitionVersion;
      this.definitionVersion = nextDefinitionVersion;
      if (this.state.fallback) {
        this.subscribeFallbackBlocks();
      } else if (definitionChanged && !this.adopt()) {
        this.activateFallback();
      }
    }

    componentWillUnmount(): void {
      this.mounted = false;
      this.controller?.cleanup();
      this.controller = null;
      this.clearFallbackSubscriptions();
      this.fallbackKeysWereUnsafe = false;
      // Keep the attached root for React 18 replay; captureRoot clears real detachments.
    }

    render(): React.ReactNode {
      const container = this.currentProps.render();
      if (!React.isValidElement(container) || typeof container.type !== "string") {
        throw new TypeError(
          `Compiled mixed ranges ${this.currentProps.id} must own one host container.`,
        );
      }
      return React.cloneElement(container, {
        key: this.state.fallback ? `react-${this.fallbackVersion}` : "compiled",
        ref: this.captureRoot,
      } as React.Attributes);
    }
  }

  return FarmMixedRangesBlock;
}

function createComponentBlockComponent(
  owner: Pick<ConditionalBlockOwner, "subscribe">,
): React.ComponentType<CompilerComponentBlockProps> {
  class FarmComponentBlock extends React.Component<CompilerComponentBlockProps> {
    static displayName = "FarmCompiledComponentIsland";

    private unsubscribe: (() => void) | undefined;

    private refresh = (afterCommit?: () => void) => {
      this.forceUpdate(afterCommit);
    };

    private subscribe(): void {
      this.unsubscribe = owner.subscribe(this.props.id, this.refresh);
    }

    componentDidMount(): void {
      this.subscribe();
    }

    componentDidUpdate(previous: CompilerComponentBlockProps): void {
      if (previous.id === this.props.id) return;
      this.unsubscribe?.();
      this.subscribe();
    }

    componentWillUnmount(): void {
      this.unsubscribe?.();
    }

    render(): React.ReactNode {
      return this.props.render();
    }
  }

  return FarmComponentBlock;
}

export const conditionalRuntimeFeature: CompilerRuntimeFeature = {
  name: "conditional",
  create: (owner) => ({
    Conditional: createConditionalBlockComponent(owner),
  }),
};

export const hostConditionalRuntimeFeature: CompilerRuntimeFeature = {
  name: "host-conditional",
  create: (owner) => ({
    HostConditional: createHostConditionalBlockComponent(owner),
  }),
};

export const conditionalRangesRuntimeFeature: CompilerRuntimeFeature = {
  name: "conditional-ranges",
  create: (owner) => ({
    ConditionalRanges: createConditionalRangesBlockComponent(owner),
  }),
};

export const keyedListRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-list",
  create: (owner) => ({
    KeyedList: createKeyedListBlockComponent(owner),
  }),
};

export const keyedRowsRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner),
  }),
};

export const keyedRowsPlainRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:plain",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner),
  }),
};

export const keyedRowsIdentityRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:identity",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedTargets: createKeyedIdentityTargetRuntime,
    }),
  }),
};

export const keyedRowsMembershipRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:membership",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedTargets: createKeyedMembershipTargetRuntime,
    }),
  }),
};

export const keyedRowsMapLookupRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:map-lookup",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedTargets: createKeyedMapLookupTargetRuntime,
    }),
  }),
};

export const keyedRowsHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedUpdateRuntime,
    }),
  }),
};

export const keyedRowsAppendOnlyRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:append-only",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedUpdates: keyedAppendOnlyUpdateRuntime,
    }),
  }),
};

export const keyedRowsPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsPlainPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:plain-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedUpdates: keyedPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsBatchPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:batch-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedBatchPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsWindowPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:window-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedWindowPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsReorderHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:reorder-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedReorderUpdateRuntime,
    }),
  }),
};

export const keyedRowsPlainReorderHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:plain-reorder-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedUpdates: keyedReorderUpdateRuntime,
    }),
  }),
};

export const keyedRowsPlainMapReorderHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:plain-map-reorder-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedUpdates: keyedMapReorderUpdateRuntime,
    }),
  }),
};

export const keyedRowsMapReorderHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:map-reorder-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedMapReorderUpdateRuntime,
    }),
  }),
};

export const keyedRowsAllHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:all-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedCompleteUpdateRuntime,
    }),
  }),
};

export const keyedRowsMappedRollingWindowHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:mapped-rolling-window-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedMappedRollingWindowUpdateRuntime,
    }),
  }),
};

export const keyedRowsEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsBatchEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:batch-every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedBatchEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsWindowEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:window-every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedWindowEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsFilterHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:filter-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedFilterUpdateRuntime,
    }),
  }),
};

export const keyedRowsFilterOnlyRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:filter-only",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedUpdates: keyedFilterOnlyUpdateRuntime,
    }),
  }),
};

export const keyedRowsIdentityFilterHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:identity-filter-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedTargets: createKeyedIdentityTargetRuntime,
      keyedUpdates: keyedFilterUpdateRuntime,
    }),
  }),
};

export const keyedRowsIdentityFilterOnlyRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:identity-filter-only",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedTargets: createKeyedIdentityTargetRuntime,
      keyedUpdates: keyedFilterOnlyUpdateRuntime,
    }),
  }),
};

export const keyedRowsStructuralAppendHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:structural-append-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedWindowEveryStructuralAppendUpdateRuntime,
    }),
  }),
};

export const keyedRowsStructuralAppendMapHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:structural-append-map-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedWindowEveryStructuralAppendMapUpdateRuntime,
    }),
  }),
};

export const keyedRowsStructuralPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:structural-prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedCompleteCompatibilityUpdateRuntime,
    }),
  }),
};

export const keyedRowsStructuralPrependMapHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:structural-prepend-map-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedCompleteStructuralPrependMapUpdateRuntime,
    }),
  }),
};

export const keyedRowsPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedPrependUpdateRuntime,
    }),
  }),
};

export const keyedRowsPrependOnlyRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:prepend-only",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponentCore(owner, {
      keyedUpdates: keyedPrependOnlyUpdateRuntime,
    }),
  }),
};

export const keyedRowsFilterPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:filter-prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      keyedUpdates: keyedStructuralPrependUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
    }),
  }),
};

export const keyedRowsConditionalHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalBatchPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:batch-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedBatchPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalWindowPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:window-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedWindowPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalReorderHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:reorder-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedReorderUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalAllHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:all-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedCompleteUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalMappedRollingWindowHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:mapped-rolling-window-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedMappedRollingWindowUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalBatchEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:batch-every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedBatchEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalWindowEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:window-every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedWindowEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalFilterHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:filter-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedFilterUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalStructuralAppendHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:structural-append-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedWindowEveryStructuralAppendUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalStructuralAppendMapHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:structural-append-map-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedWindowEveryStructuralAppendMapUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalStructuralPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:structural-prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedCompleteCompatibilityUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalStructuralPrependMapHintedRuntimeFeature: CompilerRuntimeFeature =
  {
    name: "keyed-rows:conditional:structural-prepend-map-hinted",
    create: (owner) => ({
      KeyedRows: createKeyedRowsBlockComponent(owner, {
        conditionals: createKeyedRowConditionalRuntime(),
        keyedUpdates: keyedCompleteStructuralPrependMapUpdateRuntime,
      }),
    }),
  };

export const keyedRowsConditionalPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedPrependUpdateRuntime,
    }),
  }),
};

export const keyedRowsConditionalFilterPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:conditional:filter-prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      keyedUpdates: keyedFilterPrependUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
    }),
  }),
};

export const keyedRowsHostHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostBatchPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:batch-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedBatchPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostWindowPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:window-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedWindowPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostReorderHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:reorder-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedReorderUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostAllHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:all-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedCompleteUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostMappedRollingWindowHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:mapped-rolling-window-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedMappedRollingWindowUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostBatchEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:batch-every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedBatchEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostWindowEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:window-every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedWindowEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostFilterHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:filter-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedFilterUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostStructuralAppendHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:structural-append-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedWindowEveryStructuralAppendUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostStructuralAppendMapHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:structural-append-map-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedWindowEveryStructuralAppendMapUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostStructuralPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:structural-prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedCompleteCompatibilityUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostStructuralPrependMapHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:structural-prepend-map-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedCompleteStructuralPrependMapUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedPrependUpdateRuntime,
    }),
  }),
};

export const keyedRowsHostFilterPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:host:filter-prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedFilterPrependUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
    }),
  }),
};

export const keyedRowsCompleteHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompletePositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteBatchPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:batch-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedBatchPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteWindowPositionHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:window-position-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedWindowPositionUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteReorderHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:reorder-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedReorderUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteAllHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:all-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedCompleteUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteMappedRollingWindowHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:mapped-rolling-window-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedMappedRollingWindowUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteBatchEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:batch-every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedBatchEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteWindowEveryHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:window-every-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedWindowEveryUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteFilterHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:filter-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedFilterUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteStructuralAppendHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:structural-append-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedWindowEveryStructuralAppendUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteStructuralAppendMapHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:structural-append-map-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedWindowEveryStructuralAppendMapUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteStructuralPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:structural-prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedCompleteCompatibilityUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteStructuralPrependMapHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:structural-prepend-map-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedCompleteStructuralPrependMapUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompletePrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedPrependUpdateRuntime,
    }),
  }),
};

export const keyedRowsCompleteFilterPrependHintedRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:filter-prepend-hinted",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedFilterPrependUpdateRuntime,
    }),
  }),
};

const keyedRowsCompleteCompatibilityRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-rows:complete:compatibility",
  create: (owner) => ({
    KeyedRows: createKeyedRowsBlockComponent(owner, {
      conditionals: createKeyedRowConditionalRuntime(),
      hostBlocks: createKeyedRowHostRuntime(),
      keyedUpdates: keyedCompleteStructuralPrependMapUpdateRuntime,
    }),
  }),
};

export const keyedRangesRuntimeFeature: CompilerRuntimeFeature = {
  name: "keyed-ranges",
  create: (owner) => ({
    KeyedRanges: createKeyedRangesBlockComponent(owner),
  }),
};

export const mixedRangesRuntimeFeature: CompilerRuntimeFeature = {
  name: "mixed-ranges",
  create: (owner) => ({
    MixedRanges: createMixedRangesBlockComponent(owner),
  }),
};

/**
 * Runs effects whose dependencies changed, after their previous cleanups, as React does: layout
 * effects first. Without an effect list, runs every cleanup, as on unmount.
 */
const compilerEffectStates = /* @__PURE__ */ new WeakMap<
  object,
  Array<CompilerEffectState | undefined>
>();

function runCompilerEffects(component: object, effects?: CompilerEffectList): void {
  let states = compilerEffectStates.get(component);
  if (!effects) {
    const mounted = states?.splice(0) ?? [];
    for (const layout of [true, false]) {
      for (const state of mounted) if (state?.layout === layout) state.cleanup?.();
    }
    return;
  }
  if (!states) compilerEffectStates.set(component, (states = []));
  const changed: number[] = [];
  for (let index = 0; index < effects.length; index += 1) {
    const dependencies = effects[index][1];
    const previous = states[index];
    if (
      !previous ||
      !dependencies ||
      !previous.dependencies ||
      dependencies.length !== previous.dependencies.length ||
      dependencies.some((value, position) => !Object.is(value, previous.dependencies![position]))
    ) {
      changed.push(index);
    }
  }
  for (const layout of [true, false]) {
    const phase = changed.filter((index) => Boolean(effects[index][2]) === layout);
    for (const index of phase) states[index]?.cleanup?.();
    for (const index of phase) {
      const cleanup = effects[index][0]();
      states[index] = {
        dependencies: effects[index][1],
        cleanup: typeof cleanup === "function" ? (cleanup as () => void) : undefined,
        layout,
      };
    }
  }
}

export const effectsRuntimeFeature: CompilerRuntimeFeature = {
  name: "effects",
  create: () => ({ effects: runCompilerEffects }),
};

export const componentRuntimeFeature: CompilerRuntimeFeature = {
  name: "component",
  create: (owner) => ({
    Component: createComponentBlockComponent(owner),
  }),
};

/**
 * Tree-shakable runtime target emitted by the AOT transform.
 *
 * React owns initial placement, SSR, hydration, props, and event semantics.
 * Compiler cells own local updates and precomputed DOM paths. Structural
 * helpers are installed only when the compiler emitted that boundary kind.
 */
export function createCompiledComponentWithFeatures<Props>(
  definition: CompiledComponentDefinition<Props>,
  runtimeFeatures: readonly CompilerRuntimeFeature[],
): React.ComponentType<Props> {
  const stateSignature = definition.stateSignature || String(definition.initialize.length);
  const runtimeSignature = [...new Set(runtimeFeatures.map((feature) => feature.name))]
    .sort()
    .join(",");
  if (definition.hmrId) {
    const registry = getCompilerHmrRegistry();
    const existing = registry.get(definition.hmrId);
    if (
      existing?.stateSignature === stateSignature &&
      existing.runtimeSignature === runtimeSignature
    ) {
      existing.definition.current = definition as CompiledComponentDefinition<unknown>;
      existing.component.displayName = `FarmCompiled(${definition.displayName})`;
      for (const refresh of existing.refreshListeners) refresh();
      return existing.component as React.ComponentType<Props>;
    }
  }

  const definitionReference: CompiledDefinitionReference<Props> = {
    current: definition,
  };
  const refreshListeners = new Set<() => void>();
  const component = createCompiledComponentRuntime(
    definitionReference,
    runtimeFeatures,
    refreshListeners,
  );

  if (definition.hmrId) {
    getCompilerHmrRegistry().set(definition.hmrId, {
      component: component as React.ComponentType<unknown>,
      definition: definitionReference as CompiledDefinitionReference<unknown>,
      refreshListeners,
      stateSignature,
      runtimeSignature,
    });
  }

  return component;
}

/**
 * Compiler target when import.meta.hot is absent. The refresh-capable entry
 * remains available for development and existing hand-authored definitions.
 * Keeping that choice at the call site makes its registry tree-shakable.
 * @internal
 */
export function createCompiledComponentWithoutRefresh<Props>(
  definition: CompiledComponentDefinition<Props>,
  runtimeFeatures: readonly CompilerRuntimeFeature[],
): React.ComponentType<Props> {
  return createCompiledComponentRuntime({ current: definition }, runtimeFeatures);
}

function createCompiledComponentRuntime<Props>(
  definitionReference: CompiledDefinitionReference<Props>,
  runtimeFeatures: readonly CompilerRuntimeFeature[],
  refreshListeners?: Set<() => void>,
): React.ComponentType<Props> {
  class FarmCompiledComponent extends React.Component<Props, Record<string, never>, boolean> {
    private root: Element | null = null;
    private mounted = false;
    private flushQueued = false;
    private bindingError: unknown;
    private hasBindingError = false;
    private inputSelection: InputSelectionSnapshot | null = null;
    private readonly dirtyState = new Set<number>();
    private indexedDefinition: CompiledComponentDefinition<Props> | null = null;
    private staticBindingsByDependency: CompilerBinding<Props>[][] = [];
    private blockBindingsByDependency: CompilerConditionalBlockBinding[][] = [];
    private readonly blockBindings = new Map<number, CompilerConditionalBlockBinding>();
    private trackedBindingsByDependency: Set<CompilerBinding<Props>>[] = [];
    private readonly trackedDependenciesByBinding = new Map<CompilerBinding<Props>, Set<number>>();
    private readonly bindingValues = new Map<CompilerBinding<Props>, unknown>();
    private readonly textNodes = new Map<Element, readonly Node[]>();
    private activeBinding: CompilerBinding<Props> | null = null;
    private activeDependencies: Set<number> | null = null;
    private readonly cells: RuntimeCell[];
    private readonly propCellOffset: number;
    private renderedDefinition: CompiledComponentDefinition<Props> | null = null;
    private renderedElement: React.ReactElement | null = null;
    private readonly blockRefreshListeners = new Map<number, CompilerBlockRefresh>();
    private readonly blockRoots = new Map<number, Element>();
    private readonly blockRootElements = new Set<Element>();
    private readonly bindingTargets = new Map<number, Element>();
    private readonly bindingTargetRefs = new Map<number, React.RefCallback<Element>>();
    private readonly blockRuntime: CompilerBlockRuntime;

    constructor(props: Props) {
      super(props);
      const initialState = definitionReference.current.initialize(props);
      const initialProps = definitionReference.current.readProps?.(props) || [];
      this.propCellOffset = initialState.length;
      this.cells = [...initialState, ...initialProps].map((initialValue, index) => {
        let value = initialValue;
        // Updates since the last flush. An updater runs when it is set, as React's do before
        // the end of an event, so it reads the event's target before React DOM restores a
        // controlled field; get() keeps returning the committed value until the flush.
        let pending = false;
        let pendingValue: unknown;
        let pendingError: { error: unknown } | undefined;
        return {
          get: () => {
            if (this.activeBinding && this.activeDependencies) {
              this.activeDependencies.add(index);
            }
            return value;
          },
          set: (next) => {
            // After a failed updater, later updates are dropped and the flush rethrows.
            if (!pendingError) {
              const base = pending ? pendingValue : value;
              try {
                pendingValue = typeof next === "function" ? next(base) : next;
              } catch (error) {
                pendingValue = base;
                pendingError = { error };
              }
              pending = true;
            }
            this.scheduleBindingFlush(index);
          },
          replace: (next) => {
            pendingValue = next;
            pending = true;
          },
          flush: () => {
            if (!pending) return false;
            const previous = value;
            value = pendingValue;
            pending = false;
            pendingValue = undefined;
            if (pendingError) {
              const { error } = pendingError;
              pendingError = undefined;
              throw error;
            }
            return !Object.is(previous, value);
          },
        };
      });
      const featureOwner: CompilerRuntimeFeatureOwner = {
        setRoot: (id, root, expectedRoot) => this.setBlockRoot(id, root, expectedRoot),
        subscribe: (id, refresh) => this.subscribeToBlock(id, refresh),
        getDefinitionVersion: () => definitionReference.current,
      };
      const blockRuntime: Partial<CompilerBlockRuntime> = {
        target: (id, ref) => this.bindingTarget(id, ref),
      };
      for (const feature of runtimeFeatures) {
        Object.assign(blockRuntime, feature.create(featureOwner));
      }
      this.blockRuntime = blockRuntime as CompilerBlockRuntime;
    }

    private canReuseRenderedElement(
      currentDefinition: CompiledComponentDefinition<Props>,
      propValues: readonly unknown[] | null,
    ): boolean {
      // The committed root ref publishes the definition and element together.
      return (
        this.mounted &&
        propValues !== null &&
        propValues.every(isCompilerPrimitive) &&
        this.renderedDefinition === currentDefinition &&
        !(
          isDispatchingFieldEvent() &&
          hasPropControlledField(currentDefinition, this.propCellOffset)
        )
      );
    }

    private renderCellsForProps(propValues: readonly unknown[] | null): {
      cells: readonly CompilerCell[];
      commit(): void;
    } {
      if (!propValues) return { cells: this.cells, commit: () => undefined };
      // A full React render must see its own prop snapshot, including inside
      // nested block render callbacks. The view switches to committed cells
      // only when its root ref is attached, so an abandoned render cannot
      // publish values or replace the reusable element.
      let committed = false;
      const cells: CompilerCell[] = this.cells.slice(0, this.propCellOffset);
      for (let propIndex = 0; propIndex < propValues.length; propIndex += 1) {
        const cell = this.cells[this.propCellOffset + propIndex];
        if (!cell) continue;
        cells.push({
          get: () => (committed ? cell.get() : propValues[propIndex]),
          set: (next) => cell.set(next),
        });
      }
      return {
        cells,
        commit: () => {
          committed = true;
        },
      };
    }

    private tracksBinding(
      binding: Exclude<CompilerBinding<Props>, CompilerConditionalBlockBinding>,
    ): boolean {
      return definitionReference.current.reactivity === "hybrid" && binding.tracking === "dynamic";
    }

    private ensureBindingIndex(): void {
      const currentDefinition = definitionReference.current;
      if (this.indexedDefinition === currentDefinition) return;

      this.indexedDefinition = currentDefinition;
      this.staticBindingsByDependency = Array.from({ length: this.cells.length }, () => []);
      this.blockBindingsByDependency = Array.from({ length: this.cells.length }, () => []);
      this.trackedBindingsByDependency = Array.from(
        { length: this.cells.length },
        () => new Set<CompilerBinding<Props>>(),
      );
      this.blockBindings.clear();
      this.trackedDependenciesByBinding.clear();
      this.bindingValues.clear();

      for (const binding of currentDefinition.bindings) {
        if (binding.kind === "block") this.blockBindings.set(binding.id, binding);
        for (const dependency of binding.dependencies) {
          if (dependency < 0 || dependency >= this.cells.length) continue;
          if (binding.kind === "block") {
            this.blockBindingsByDependency[dependency].push(binding);
          } else if (!this.tracksBinding(binding)) {
            this.staticBindingsByDependency[dependency].push(binding);
          }
        }
      }
    }

    private updateTrackedDependencies(
      binding: CompilerBinding<Props>,
      nextDependencies: Set<number>,
    ): void {
      const previousDependencies = this.trackedDependenciesByBinding.get(binding);
      if (previousDependencies) {
        for (const dependency of previousDependencies) {
          if (!nextDependencies.has(dependency)) {
            this.trackedBindingsByDependency[dependency]?.delete(binding);
          }
        }
      }
      for (const dependency of nextDependencies) {
        if (!previousDependencies?.has(dependency)) {
          this.trackedBindingsByDependency[dependency]?.add(binding);
        }
      }
      this.trackedDependenciesByBinding.set(binding, nextDependencies);
    }

    private readBinding(binding: Exclude<CompilerBinding<Props>, CompilerConditionalBlockBinding>) {
      if (!this.tracksBinding(binding)) return binding.read(this.props, this.cells);

      const previousBinding = this.activeBinding;
      const previousDependencies = this.activeDependencies;
      const nextDependencies = new Set<number>();
      this.activeBinding = binding;
      this.activeDependencies = nextDependencies;
      try {
        return binding.read(this.props, this.cells);
      } finally {
        this.activeBinding = previousBinding;
        this.activeDependencies = previousDependencies;
        this.updateTrackedDependencies(binding, nextDependencies);
      }
    }

    private bindingValue(
      binding: Exclude<CompilerBinding<Props>, CompilerConditionalBlockBinding>,
      value: unknown,
    ): unknown {
      return binding.kind === "text" ? renderTextValue(value) : value;
    }

    private primeHybridBindings(): void {
      if (definitionReference.current.reactivity !== "hybrid") return;
      for (const binding of definitionReference.current.bindings) {
        if (binding.kind === "block") continue;
        if (!this.tracksBinding(binding)) continue;
        const value = this.readBinding(binding);
        this.bindingValues.set(binding, this.bindingValue(binding, value));
      }
    }

    private refreshDefinition = () => {
      if (this.mounted) this.forceUpdate();
    };

    private bindingTarget(id: number, ref?: { current: unknown }): React.RefCallback<Element> {
      const existing = this.bindingTargetRefs.get(id);
      if (existing) return existing;
      const capture: React.RefCallback<Element> = (element) => {
        if (element) {
          this.bindingTargets.set(id, element);
        } else {
          this.bindingTargets.delete(id);
        }
        if (ref) ref.current = element;
      };
      this.bindingTargetRefs.set(id, capture);
      return capture;
    }

    private captureInputSelection(): void {
      const active = this.root?.ownerDocument.activeElement;
      if (
        !isSelectableTextControl(active) ||
        !this.root?.contains(active) ||
        active.selectionStart === null ||
        active.selectionEnd === null
      ) {
        return;
      }
      this.inputSelection = {
        element: active,
        start: active.selectionStart,
        end: active.selectionEnd,
        direction: active.selectionDirection || "none",
      };
    }

    /**
     * Runs once compiled DOM updates have committed: restores the focused field's selection, then
     * runs the effects.
     */
    private afterCommit(snapshot: InputSelectionSnapshot | null): void {
      if (
        snapshot &&
        snapshot.element.isConnected &&
        snapshot.element.ownerDocument.activeElement === snapshot.element
      ) {
        snapshot.element.setSelectionRange(snapshot.start, snapshot.end, snapshot.direction);
      }
      if (this.mounted) {
        this.blockRuntime.effects?.(
          this,
          definitionReference.current.effects?.(this.props, this.cells),
        );
      }
    }

    private setBlockRoot(id: number, root: Element | null, expectedRoot?: Element | null): void {
      const previous = this.blockRoots.get(id);
      if (!root && expectedRoot !== undefined && previous !== expectedRoot) return;
      if (previous) this.blockRootElements.delete(previous);
      if (root) {
        this.blockRoots.set(id, root);
        this.blockRootElements.add(root);
      } else {
        this.blockRoots.delete(id);
      }
    }

    private subscribeToBlock(id: number, refresh: CompilerBlockRefresh): () => void {
      this.blockRefreshListeners.set(id, refresh);
      return () => {
        if (this.blockRefreshListeners.get(id) === refresh) {
          this.blockRefreshListeners.delete(id);
        }
      };
    }

    private scheduleBindingFlush(index: number): void {
      this.dirtyState.add(index);
      this.captureInputSelection();
      if (!this.mounted || this.flushQueued) return;
      this.flushQueued = true;
      scheduleCompilerMicrotask(() => {
        this.flushQueued = false;
        this.flushBindingUpdates();
      });
    }

    /** Returns true when it committed an update, after which it has run the effects. */
    private flushBindingUpdates(): true | undefined {
      const inputSelection = this.inputSelection;
      this.inputSelection = null;
      if (!this.mounted) return;
      const dirty = new Set<number>();
      for (const index of this.dirtyState) {
        if (this.cells[index]?.flush()) dirty.add(index);
      }
      this.dirtyState.clear();
      if (dirty.size === 0) return;
      try {
        this.ensureBindingIndex();
        const affectedBlockIds = new Set<number>();
        const affectedBindings = new Set<CompilerBinding<Props>>();

        for (const dependency of dirty) {
          for (const binding of this.blockBindingsByDependency[dependency] || []) {
            affectedBlockIds.add(binding.id);
          }
          for (const binding of this.staticBindingsByDependency[dependency] || []) {
            affectedBindings.add(binding);
          }
          if (definitionReference.current.reactivity === "hybrid") {
            for (const binding of this.trackedBindingsByDependency[dependency] || []) {
              affectedBindings.add(binding);
            }
          }
        }

        const blockRefreshes: CompilerBlockRefresh[] = [];
        for (const id of affectedBlockIds) {
          const binding = this.blockBindings.get(id);
          const refresh = this.blockRefreshListeners.get(id);
          if (!binding || !refresh) continue;
          let parent = binding.parent;
          while (parent !== undefined) {
            if (affectedBlockIds.has(parent) && this.blockRefreshListeners.has(parent)) break;
            parent = this.blockBindings.get(parent)?.parent;
          }
          if (parent === undefined) blockRefreshes.push(refresh);
        }

        for (const binding of affectedBindings) {
          this.applyBinding(binding);
        }

        let pendingBlockCommits = blockRefreshes.length;
        for (const refresh of blockRefreshes) {
          refresh(() => {
            pendingBlockCommits -= 1;
            if (pendingBlockCommits === 0) this.afterCommit(inputSelection);
          }, dirty);
        }
        if (blockRefreshes.length === 0) this.afterCommit(inputSelection);
      } catch (error) {
        this.bindingError = error;
        this.hasBindingError = true;
        this.forceUpdate();
      }
      return true;
    }

    private applyBinding(binding: CompilerBinding<Props>, force = false): void {
      if (!this.root || binding.kind === "block") return;
      const target =
        binding.target === undefined
          ? findBindingTarget(this.root, binding.path, this.blockRootElements)
          : binding.path.length === 0
            ? this.root
            : this.bindingTargets.get(binding.target) || null;
      if (!target) return;
      const value = this.readBinding(binding);
      const comparableValue = this.bindingValue(binding, value);
      if (!force && this.bindingValues.has(binding)) {
        if (Object.is(this.bindingValues.get(binding), comparableValue)) return;
      }
      if (binding.kind === "text") {
        // Keep React's committed children for the next full reconciliation.
        // Direct writes may replace HostText nodes still owned by its fibers.
        if (!this.textNodes.has(target)) {
          this.textNodes.set(target, [...target.childNodes]);
          // The direct text node is compiler-owned; never edit a saved React node.
          target.textContent = comparableValue as string;
        } else {
          updateTextContent(target, comparableValue as string);
        }
      } else if (binding.kind === "style") {
        updateStyle(target, binding.name, value);
      } else {
        updateAttribute(target, binding.name, value);
      }
      this.bindingValues.set(binding, comparableValue);
    }

    componentDidMount(): void {
      this.mounted = true;
      refreshListeners?.add(this.refreshDefinition);
      // React replays this lifecycle when Activity/Suspense reappears. Publish
      // the current committed props before rebuilding dependency tracking, and
      // drain state queued while hidden through the ordinary update path.
      this.componentDidUpdate();
    }

    getSnapshotBeforeUpdate(): boolean {
      const currentDefinition = definitionReference.current;
      const propValues = currentDefinition.readProps?.(this.props) || null;
      if (this.canReuseRenderedElement(currentDefinition, propValues)) return true;
      // Restore only at commit: a suspended or abandoned render must not
      // roll back the visible DOM. React can now reconcile its own nodes.
      this.textNodes.forEach((children, target) => {
        target.textContent = "";
        for (const child of children) target.appendChild(child);
      });
      this.textNodes.clear();
      this.bindingValues.clear();
      return false;
    }

    componentDidUpdate(
      previousProps?: Readonly<Props>,
      _previousState?: Readonly<Record<string, never>>,
      reusedRenderedElement?: boolean,
    ): void {
      const propValues = definitionReference.current.readProps?.(this.props) || null;
      if (propValues) {
        if (reusedRenderedElement) this.captureInputSelection();
        for (let propIndex = 0; propIndex < propValues.length; propIndex += 1) {
          const cellIndex = this.propCellOffset + propIndex;
          const cell = this.cells[cellIndex];
          if (!cell) continue;
          cell.replace(propValues[propIndex]);
          if (reusedRenderedElement) {
            this.dirtyState.add(cellIndex);
          } else {
            // React already reconciled a full render using the pending prop
            // snapshot. Commit the cell without scheduling duplicate work.
            cell.flush();
          }
        }
      }

      if (!reusedRenderedElement) {
        this.ensureBindingIndex();
        this.primeHybridBindings();
      }
      // Hand-authored definitions without prop cells retain their prop update
      // behavior. Initial/replayed mounts do not force redundant DOM writes.
      if (!propValues && previousProps) {
        for (const binding of definitionReference.current.bindings) {
          this.applyBinding(binding, true);
        }
      }
      if (!(this.dirtyState.size && this.flushBindingUpdates())) this.afterCommit(null);
    }

    componentWillUnmount(): void {
      // Hiding also calls this lifecycle; React cleans up effects when it hides a component too,
      // and the next mount runs them again.
      this.blockRuntime.effects?.(this);
      this.mounted = false;
      this.inputSelection = null;
      this.blockRefreshListeners.clear();
      // React 18 StrictMode replays lifecycles without detaching host refs.
      // Root, conditional-block, and binding-target refs clear DOM references on real unmounts.
      this.bindingTargetRefs.clear();
      this.indexedDefinition = null;
      this.staticBindingsByDependency = [];
      this.blockBindingsByDependency = [];
      this.blockBindings.clear();
      this.trackedBindingsByDependency = [];
      this.trackedDependenciesByBinding.clear();
      this.bindingValues.clear();
      // Hiding also calls this lifecycle: pending state and React-owned text
      // snapshots belong to the retained component, not its active effects.
      // Reconciliation clears snapshots; real unmount releases host refs and
      // the global refresh listener, allowing this instance to be collected.
      this.activeBinding = null;
      this.activeDependencies = null;
      refreshListeners?.delete(this.refreshDefinition);
    }

    render(): React.ReactNode {
      if (this.hasBindingError) throw this.bindingError;
      const currentDefinition = definitionReference.current;
      const propValues = currentDefinition.readProps?.(this.props) || null;
      if (this.canReuseRenderedElement(currentDefinition, propValues)) {
        return this.renderedElement;
      }
      // A hidden Activity/Suspense tree renders before it reappears, and React
      // 19.3 commits it without getSnapshotBeforeUpdate. Hand React its text
      // nodes back now, while the tree is still hidden.
      if (!this.mounted) this.getSnapshotBeforeUpdate();

      const renderCells = this.renderCellsForProps(propValues);
      const element = currentDefinition.render(this.props, renderCells.cells, this.blockRuntime);
      if (!React.isValidElement(element)) {
        throw new TypeError(
          `Compiled component ${currentDefinition.displayName} must return one host element.`,
        );
      }
      let renderedElement: React.ReactElement;
      const captureCommittedRoot = (root: Element | null) => {
        this.root = root;
        if (root) {
          renderCells.commit();
          this.renderedDefinition = currentDefinition;
          this.renderedElement = renderedElement;
        }
      };
      if (
        element.type === this.blockRuntime.KeyedRanges ||
        element.type === this.blockRuntime.ConditionalRanges ||
        element.type === this.blockRuntime.MixedRanges ||
        element.type === this.blockRuntime.KeyedRows
      ) {
        renderedElement = React.cloneElement(
          element as React.ReactElement<
            | CompilerKeyedRangesBlockProps
            | CompilerConditionalRangesBlockProps
            | CompilerMixedRangesBlockProps
            | CompilerKeyedRowsBlockProps
          >,
          { rootRef: captureCommittedRoot },
        );
      } else if (typeof element.type !== "string") {
        throw new TypeError(
          `Compiled component ${currentDefinition.displayName} must return one host element.`,
        );
      } else {
        renderedElement = React.cloneElement(element, {
          ref: captureCommittedRoot,
        } as React.Attributes);
      }
      return renderedElement;
    }
  }

  (FarmCompiledComponent as React.ComponentType<Props>).displayName =
    `FarmCompiled(${definitionReference.current.displayName})`;
  return FarmCompiledComponent as React.ComponentType<Props>;
}

const COMPLETE_RUNTIME_FEATURES: readonly CompilerRuntimeFeature[] = [
  conditionalRuntimeFeature,
  hostConditionalRuntimeFeature,
  conditionalRangesRuntimeFeature,
  keyedListRuntimeFeature,
  keyedRowsCompleteCompatibilityRuntimeFeature,
  keyedRangesRuntimeFeature,
  mixedRangesRuntimeFeature,
  componentRuntimeFeature,
  effectsRuntimeFeature,
];

/**
 * Compatibility entry for hand-authored runtime definitions.
 * Compiler output uses createCompiledComponentWithFeatures so unused structural
 * runtimes can be removed from production bundles.
 */
export function createCompiledComponent<Props>(
  definition: CompiledComponentDefinition<Props>,
): React.ComponentType<Props> {
  return createCompiledComponentWithFeatures(definition, COMPLETE_RUNTIME_FEATURES);
}

// ---------------------------------------------------------------------------------------------
// createCompiledRoot(): mount a fully compiled tree without loading React DOM.
// ---------------------------------------------------------------------------------------------

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const REACT_PORTAL_TYPE = Symbol.for("react.portal");
const REACT_MEMO_TYPE = Symbol.for("react.memo");
const REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");

/** React event props the compiled mount attaches natively, by the native event they listen to. */
const COMPILED_ROOT_EVENTS: Readonly<Record<string, string>> = {
  onClick: "click",
  onDoubleClick: "dblclick",
  onContextMenu: "contextmenu",
  onMouseDown: "mousedown",
  onMouseUp: "mouseup",
  onMouseMove: "mousemove",
  onMouseOver: "mouseover",
  onMouseOut: "mouseout",
  onMouseEnter: "mouseenter",
  onMouseLeave: "mouseleave",
  onPointerDown: "pointerdown",
  onPointerUp: "pointerup",
  onPointerMove: "pointermove",
  onPointerOver: "pointerover",
  onPointerOut: "pointerout",
  onPointerEnter: "pointerenter",
  onPointerLeave: "pointerleave",
  onPointerCancel: "pointercancel",
  onKeyDown: "keydown",
  onKeyUp: "keyup",
  onInput: "input",
  onSubmit: "submit",
  onReset: "reset",
  // React's onFocus and onBlur bubble, like focusin and focusout.
  onFocus: "focusin",
  onBlur: "focusout",
};
/** Camel-cased HTML props whose React output is the plain lower-cased attribute. */
const COMPILED_ROOT_CAMEL_ATTRIBUTES = new Set([
  "className",
  "htmlFor",
  "tabIndex",
  "readOnly",
  "maxLength",
  "minLength",
  "colSpan",
  "rowSpan",
  "autoComplete",
  "inputMode",
  "enterKeyHint",
]);

class CompiledRootUnsupported extends Error {}

/**
 * Renders a function component outside React. A hook call reaches React's current dispatcher,
 * which is set here to one that rejects every hook, so the root goes to React DOM without React
 * reporting an invalid hook call. React 19 and 18 keep that dispatcher in different internals;
 * when neither is found, a hook call still fails and the root still goes to React DOM.
 */
function renderWithoutHooks(name: string, render: () => unknown): unknown {
  const internals = React as unknown as {
    __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: { H?: unknown };
    __SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED?: {
      ReactCurrentDispatcher?: { current?: unknown };
    };
  };
  const react19 = internals.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const react18 =
    internals.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED?.ReactCurrentDispatcher;
  const rejectHooks = new Proxy(
    {},
    {
      get() {
        throw new CompiledRootUnsupported(`${name}, which calls hooks`);
      },
    },
  );
  const previous = react19 ? react19.H : react18?.current;
  if (react19) react19.H = rejectHooks;
  else if (react18) react18.current = rejectHooks;
  try {
    return render();
  } catch (error) {
    if (error instanceof CompiledRootUnsupported) throw error;
    throw new CompiledRootUnsupported(`${name}: ${error}`);
  } finally {
    if (react19) react19.H = previous;
    else if (react18) react18.current = previous;
  }
}

/**
 * The compiler runtime's own components: their updates patch the DOM directly, and their React
 * re-render paths (fallback, error, refresh) hand the root over to React DOM. Every runtime
 * class carries a FarmCompiled displayName, so this check adds nothing to bundles that do not
 * use createCompiledRoot().
 */
function isFarmCompilerClass(type: unknown): boolean {
  if (typeof type !== "function" || !type.prototype?.isReactComponent) return false;
  const displayName = (type as { displayName?: unknown }).displayName;
  return typeof displayName === "string" && displayName.startsWith("FarmCompiled");
}

/**
 * Runtime components whose normal updates patch the DOM without React: compiled components, and
 * keyed rows without React-owned rows (the rule FarmKeyedRowsBlock.hasReactOwnedRows applies).
 * Other runtime blocks re-render through React (forceUpdate) as part of normal updates, so a
 * tree containing them is left to React DOM from the start rather than handed over later.
 */
function compiledRootUpdatesWithoutReact(displayName: string, props: unknown): boolean {
  if (displayName.startsWith("FarmCompiled(")) return true;
  // Keyed ranges own their rows and static-sibling bindings; React renders them again only on
  // fallback paths (duplicate keys, failed adoption) or when a parent re-renders through React,
  // which a compiled parent in this root never does. Their rows carry no React-owned events.
  if (displayName === "FarmCompiledKeyedRanges") return true;
  if (displayName !== "FarmCompiledKeyedRows") return false;
  const rows = props as {
    conditionals?: readonly unknown[];
    events?: ReadonlyArray<{ path?: unknown }>;
    delegateEvents?: boolean;
    delegateEventsWithoutReact?: boolean;
    hostBlocks?: boolean;
  };
  const delegated = Boolean(
    (rows.delegateEvents || rows.delegateEventsWithoutReact) &&
    rows.events?.length &&
    (rows.hostBlocks || rows.events.every((event) => event.path !== undefined)),
  );
  return !rows.conditionals?.length && (!rows.events?.length || delegated);
}

interface CompiledRootMount {
  fragment: DocumentFragment;
  /** Refs and componentDidMount, in React's commit order (children before parents). */
  effects: Array<() => void>;
  /** Mounted compiler components, children before parents. */
  instances: React.Component[];
}

/**
 * Whether a field event is being dispatched. React DOM restores a controlled field from its
 * element's props at the end of one, after it renders the updates the handlers made, such as a
 * store write in onChange. A component that reused its element would keep the field's old value
 * in those props, and React would put that value back.
 */
function isDispatchingFieldEvent(): boolean {
  if (typeof window === "undefined") return false;
  const event = (window as Window & { event?: Event }).event;
  return event?.type === "input" || event?.type === "change" || event?.type === "click";
}

/** Whether a controlled field's value or checked state comes from the component's props. */
function hasPropControlledField<Props>(
  definition: CompiledComponentDefinition<Props>,
  propCellOffset: number,
): boolean {
  return definition.bindings.some(
    (binding) =>
      binding.kind === "attribute" &&
      (binding.name === "value" || binding.name === "checked") &&
      binding.dependencies.some((dependency) => dependency >= propCellOffset),
  );
}

/** Puts a controlled field back to the value compiled code last gave it, as React DOM does. */
function restoreCompilerControlledField(element: Element): void {
  if (compilerControlledValues.has(element)) {
    const value = compilerControlledValues.get(element);
    if (isSelectElement(element)) {
      updateSelectValue(element, value);
    } else if (isInputElement(element) || isTextAreaElement(element)) {
      // React compares a number input loosely, so "1." stays while its value is 1.
      const changed =
        element.type === "number" && typeof value === "number"
          ? (value === 0 && element.value === "") || Number(element.value) !== value
          : element.value !== String(value);
      if (changed) element.value = String(value);
    }
  }
  if (isInputElement(element) && compilerControlledChecked.has(element)) {
    element.checked = Boolean(compilerControlledChecked.get(element));
    // Checking a radio unchecks the others in its group, so React restores those too.
    if (element.type === "radio" && element.name) {
      for (const radio of (element.getRootNode() as ParentNode).querySelectorAll(
        'input[type="radio"]',
      )) {
        const other = radio as HTMLInputElement;
        if (
          other !== element &&
          other.name === element.name &&
          other.form === element.form &&
          compilerControlledChecked.has(other)
        ) {
          other.checked = Boolean(compilerControlledChecked.get(other));
        }
      }
    }
  }
}

function restoreControlledFieldOnceSettled(element: Element): void {
  // Wait for the event's compiled updates: a field whose state took the edit is then current, and
  // is not written again.
  queueMicrotask(() =>
    pendingCompilerMicrotasks > 0
      ? restoreControlledFieldOnceSettled(element)
      : restoreCompilerControlledField(element),
  );
}

function scheduleControlledFieldRestore(event: Event): void {
  const target = event.target;
  // Restore after the event this root runs onChange on: restoring a checkbox after its click,
  // before its change event, would hide the new state from the handler.
  if (
    target instanceof Element &&
    event.type === compiledRootChangeEvent(target) &&
    (compilerControlledValues.has(target) || compilerControlledChecked.has(target))
  ) {
    restoreControlledFieldOnceSettled(target);
  }
}

// The native events this root runs onChange on (compiledRootChangeEvent).
const COMPILED_ROOT_CONTROLLED_FIELD_EVENTS = ["input", "change"];

function toCompiledRootEvent(nativeEvent: Event, currentTarget: Element, type: string): unknown {
  let propagationStopped = false;
  const own: Record<PropertyKey, unknown> = {
    nativeEvent,
    currentTarget,
    type,
    stopPropagation() {
      propagationStopped = true;
      nativeEvent.stopPropagation();
      // The root's own listener will not see the event now, so restore the field from here.
      scheduleControlledFieldRestore(nativeEvent);
    },
    isPropagationStopped: () => propagationStopped,
    isDefaultPrevented: () => nativeEvent.defaultPrevented,
    persist() {},
  };
  return new Proxy(own, {
    get(target, key) {
      if (key in target) return target[key];
      const value = (nativeEvent as unknown as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? (value as Function).bind(nativeEvent) : value;
    },
  });
}

function compiledRootChangeEvent(element: Element): string {
  if (element instanceof HTMLSelectElement) return "change";
  if (element instanceof HTMLInputElement) {
    return element.type === "checkbox" || element.type === "radio" || element.type === "file"
      ? "change"
      : "input";
  }
  return element instanceof HTMLTextAreaElement ? "input" : "";
}

function setCompiledRootEvent(element: Element, name: string, handler: unknown): void {
  if (handler === null || handler === undefined) return;
  if (typeof handler !== "function") throw new CompiledRootUnsupported(`${name} value`);
  const capture = name.endsWith("Capture");
  const reactName = capture ? name.slice(0, -"Capture".length) : name;
  if (reactName === "onChange" && !compiledRootChangeEvent(element)) {
    // A container's onChange (delegated keyed rows) runs for the controls inside it, on the
    // native event React's onChange follows for each kind of control.
    for (const type of ["input", "change"]) {
      element.addEventListener(
        type,
        (event) => {
          const target = event.target;
          if (target instanceof Element && compiledRootChangeEvent(target) === type) {
            (handler as (event: unknown) => void)(toCompiledRootEvent(event, element, "change"));
          }
        },
        capture,
      );
    }
    return;
  }
  const nativeType =
    reactName === "onChange" ? compiledRootChangeEvent(element) : COMPILED_ROOT_EVENTS[reactName];
  if (!nativeType) throw new CompiledRootUnsupported(`the ${name} event`);
  const reactType =
    reactName === "onFocus"
      ? "focus"
      : reactName === "onBlur"
        ? "blur"
        : reactName === "onChange"
          ? "change"
          : nativeType;
  element.addEventListener(
    nativeType,
    (event) =>
      (handler as (event: unknown) => void)(toCompiledRootEvent(event, element, reactType)),
    capture,
  );
}

function setCompiledRootProp(element: Element, name: string, value: unknown): void {
  if (name === "children" || name === "key" || name === "ref") return;
  if (name === "suppressHydrationWarning" || name === "suppressContentEditableWarning") return;
  if (/^on[A-Z]/.test(name)) return setCompiledRootEvent(element, name, value);
  if (name === "style") {
    if (value === null || value === undefined) return;
    if (typeof value !== "object") throw new CompiledRootUnsupported("a non-object style");
    for (const [property, styleValue] of Object.entries(value as Record<string, unknown>)) {
      updateStyle(element, property, styleValue);
    }
    return;
  }
  if (name === "dangerouslySetInnerHTML") {
    const html = (value as { __html?: unknown } | null | undefined)?.__html;
    if (html !== null && html !== undefined) element.innerHTML = String(html);
    return;
  }
  if (value !== null && value !== undefined && typeof value === "object") {
    throw new CompiledRootUnsupported(`an object ${name} value`);
  }
  if (typeof value === "function" || typeof value === "symbol") {
    throw new CompiledRootUnsupported(`a ${typeof value} ${name} value`);
  }
  const svg = element.namespaceURI === SVG_NAMESPACE;
  if (/[A-Z]/.test(name) && (svg || !COMPILED_ROOT_CAMEL_ATTRIBUTES.has(name))) {
    // React renames or special-cases these (autoFocus, defaultValue, spellCheck, SVG
    // presentation attributes, ...): leave them to React DOM.
    if (!(svg && (name === "className" || name === "viewBox"))) {
      throw new CompiledRootUnsupported(`the ${name} prop`);
    }
  }
  updateAttribute(element, name, value);
  initializeFieldDefault(element, name, value);
}

function mountCompiledRootNode(
  node: unknown,
  parent: ParentNode,
  namespace: string | null,
  mount: CompiledRootMount,
  updater: object,
): void {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (typeof node === "string" || typeof node === "number" || typeof node === "bigint") {
    parent.appendChild(document.createTextNode(String(node)));
    return;
  }
  if (Array.isArray(node) || (typeof node === "object" && Symbol.iterator in node)) {
    for (const child of node as Iterable<unknown>) {
      mountCompiledRootNode(child, parent, namespace, mount, updater);
    }
    return;
  }
  if (!React.isValidElement(node)) {
    throw new CompiledRootUnsupported(
      (node as { $$typeof?: unknown })?.$$typeof === REACT_PORTAL_TYPE ? "a portal" : "a child",
    );
  }
  const { type } = node;
  const props = node.props as Record<string, unknown>;
  if (type === React.Fragment || type === React.StrictMode) {
    return mountCompiledRootNode(props.children, parent, namespace, mount, updater);
  }
  if (typeof type === "string") {
    const elementNamespace = type === "svg" ? SVG_NAMESPACE : namespace;
    const element = elementNamespace
      ? document.createElementNS(elementNamespace, type)
      : document.createElement(type);
    // React applies type before value, and a <select> value after its options exist.
    if (props.type !== undefined) setCompiledRootProp(element, "type", props.type);
    for (const name in props) {
      if (name === "type" || (name === "value" && type === "select")) continue;
      setCompiledRootProp(element, name, props[name]);
    }
    if (props.dangerouslySetInnerHTML === undefined) {
      mountCompiledRootNode(
        props.children,
        element,
        type === "foreignObject" ? null : elementNamespace,
        mount,
        updater,
      );
    }
    if (type === "select" && props.value !== undefined) {
      setCompiledRootProp(element, "value", props.value);
    }
    parent.appendChild(element);
    const ref = props.ref ?? (node as { ref?: unknown }).ref;
    if (typeof ref === "function") mount.effects.push(() => ref(element));
    else if (ref && typeof ref === "object") {
      mount.effects.push(() => {
        (ref as { current: unknown }).current = element;
      });
    }
    return;
  }
  if (isFarmCompilerClass(type)) {
    const displayName = (type as unknown as { displayName: string }).displayName;
    if (!compiledRootUpdatesWithoutReact(displayName, props)) {
      throw new CompiledRootUnsupported(`${displayName}, which updates through React`);
    }
    const Component = type as unknown as new (props: unknown) => React.Component & {
      componentDidMount?(): void;
    };
    // This root maps onChange to native events itself (setCompiledRootEvent), so rows that are
    // React-owned only for onChange can use the delegated row path here.
    const instanceProps = (props as { delegateEventsWithoutReact?: boolean })
      .delegateEventsWithoutReact
      ? { ...props, delegateEvents: true }
      : props;
    const instance = new Component(instanceProps);
    (instance as unknown as { props: unknown }).props = instanceProps;
    (instance as unknown as { updater: object }).updater = updater;
    const derived = (
      type as { getDerivedStateFromProps?: (props: unknown, state: unknown) => unknown }
    ).getDerivedStateFromProps;
    if (derived) {
      const next = derived(props, instance.state);
      if (next) (instance as { state: unknown }).state = { ...instance.state, ...next };
    }
    mountCompiledRootNode(instance.render(), parent, namespace, mount, updater);
    mount.instances.push(instance);
    if (instance.componentDidMount) mount.effects.push(() => instance.componentDidMount!());
    return;
  }
  if (typeof type === "function" && !type.prototype?.isReactComponent) {
    // Hook-free function components render once; one that calls a hook goes to React DOM.
    const rendered = renderWithoutHooks(type.name || "a function component", () =>
      (type as (props: unknown) => unknown)(props),
    );
    return mountCompiledRootNode(rendered, parent, namespace, mount, updater);
  }
  const typeTag = (type as { $$typeof?: unknown } | null)?.$$typeof;
  if (typeTag === REACT_MEMO_TYPE) {
    const inner = (type as unknown as { type: unknown }).type;
    return mountCompiledRootNode(
      React.createElement(inner as React.ElementType, props),
      parent,
      namespace,
      mount,
      updater,
    );
  }
  if (typeTag === REACT_FORWARD_REF_TYPE) {
    const rendered = renderWithoutHooks("a forwardRef component", () =>
      (type as unknown as { render(props: unknown, ref: unknown): unknown }).render(
        props,
        props.ref ?? null,
      ),
    );
    return mountCompiledRootNode(rendered, parent, namespace, mount, updater);
  }
  throw new CompiledRootUnsupported("a component React DOM must render");
}

export interface CompiledRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}

export interface CompiledRootOptions {
  /** Passed to React DOM's createRoot() if the root falls back to React DOM. */
  reactRootOptions?: unknown;
  /**
   * Called with the reason when the root uses React DOM instead. The default is silent, so an
   * app's visitors see nothing in their console; the compiler report lists uncompiled components.
   */
  onFallback?(reason: string): void;
}

interface CompiledRootReactDOM {
  createRoot(
    container: Element,
    options?: never,
  ): { render(element: React.ReactNode): void; unmount(): void };
}

/**
 * Experimental: a createRoot() that mounts a fully compiled tree without loading React DOM.
 *
 * It renders host elements, fragments, the compiler runtime's components and hook-free function
 * components into a detached fragment, then commits it, runs refs and componentDidMount, and
 * leaves updates to the compiled runtime. Anything else (hooks, context, Suspense, portals,
 * props React renames) loads React DOM on demand and lets it render the root instead, before
 * anything is shown. If a mounted compiler component later needs a React re-render (its
 * fallback, error and refresh paths), React DOM takes over and renders the root again: that
 * root's compiled state starts over. Pages with Fast Refresh installed use React DOM, which is
 * the only renderer Fast Refresh updates.
 */
export function createCompiledRoot(
  container: Element,
  options: CompiledRootOptions,
  // Supplied by @farm.js/react/compiled-root, so the runtime itself holds no dynamic import of
  // React DOM: apps that import React DOM statically see no ineffective-dynamic-import warning.
  loadReactDOM: () => Promise<CompiledRootReactDOM>,
): CompiledRoot {
  let mode: "idle" | "compiled" | "pending" | "react" = "idle";
  let element: React.ReactNode = null;
  let instances: React.Component[] = [];
  let reactRoot: { render(element: React.ReactNode): void; unmount(): void } | undefined;
  let unmounted = false;

  const stopCompiled = () => {
    for (const type of COMPILED_ROOT_CONTROLLED_FIELD_EVENTS) {
      container.removeEventListener(type, scheduleControlledFieldRestore);
    }
    // React unmounts parents before children.
    for (const instance of instances.slice().reverse()) {
      (instance as { componentWillUnmount?(): void }).componentWillUnmount?.();
    }
    instances = [];
  };

  const handOff = (reason?: string) => {
    if (mode === "pending" || mode === "react") return;
    if (reason) options.onFallback?.(reason);
    stopCompiled();
    mode = "pending";
    void loadReactDOM().then((client) => {
      if (unmounted) return;
      reactRoot = client.createRoot(container, options.reactRootOptions as never);
      mode = "react";
      reactRoot.render(element);
    });
  };

  const updater = {
    isMounted: () => mode === "compiled",
    enqueueSetState: () => handOff("a compiled component needs a React update"),
    enqueueReplaceState: () => handOff("a compiled component needs a React update"),
    enqueueForceUpdate: () => handOff("a compiled component needs a React update"),
  };

  return {
    render(next) {
      element = next;
      if (unmounted) return;
      if (mode === "react") return reactRoot!.render(next);
      if (mode === "pending") return;
      if (mode === "compiled") return handOff("render() was called again");
      // Fast Refresh applies edits only to React DOM roots, so a page that installed it (a
      // development server) uses React DOM, as it would without the compiled root.
      if (typeof (globalThis as { $RefreshReg$?: unknown }).$RefreshReg$ === "function") {
        return handOff();
      }
      const mount: CompiledRootMount = {
        fragment: document.createDocumentFragment(),
        effects: [],
        instances: [],
      };
      try {
        mountCompiledRootNode(next, mount.fragment, null, mount, updater);
      } catch (error) {
        if (!(error instanceof CompiledRootUnsupported)) throw error;
        return handOff(`it contains ${error.message}`);
      }
      container.replaceChildren(mount.fragment);
      instances = mount.instances;
      mode = "compiled";
      // React DOM restores a controlled field after an event that changes it; this root does
      // that here, after the event's handlers have run.
      for (const type of COMPILED_ROOT_CONTROLLED_FIELD_EVENTS) {
        container.addEventListener(type, scheduleControlledFieldRestore);
      }
      for (const effect of mount.effects) effect();
    },
    unmount() {
      unmounted = true;
      if (mode === "react") reactRoot!.unmount();
      else {
        stopCompiled();
        container.replaceChildren();
      }
    },
  };
}
