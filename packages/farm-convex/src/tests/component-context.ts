import { compareValues } from "convex/values";

import type { Value } from "convex/values";

type Row = Record<string, Value> & { _id: string };
type Bound = { field: string; test: (comparison: number) => boolean; value: Value };

export type ScheduledCall = { runAt: number; functionReference: unknown; args: unknown };

/**
 * An in-memory stand-in for a component function's context: one index per query, ordered with
 * Convex's own `compareValues`, and a scheduler that records calls instead of running them.
 */
export function createComponentContext() {
  const tables = new Map<string, Row[]>();
  const scheduled: ScheduledCall[] = [];
  let nextId = 0;

  const table = (name: string) => {
    let rows = tables.get(name);
    if (!rows) tables.set(name, (rows = []));
    return rows;
  };
  const find = (id: string) => table(id.split(":")[0]!).find((row) => row._id === id);

  const db = {
    query(tableName: string) {
      return {
        withIndex(_index: string, build: (range: unknown) => unknown) {
          const bounds: Bound[] = [];
          const range = {
            eq: (field: string, value: Value) => add(field, value, (c) => c === 0),
            gt: (field: string, value: Value) => add(field, value, (c) => c > 0),
            gte: (field: string, value: Value) => add(field, value, (c) => c >= 0),
            lt: (field: string, value: Value) => add(field, value, (c) => c < 0),
            lte: (field: string, value: Value) => add(field, value, (c) => c <= 0),
          };
          function add(field: string, value: Value, test: Bound["test"]) {
            bounds.push({ field, value, test });
            return range;
          }
          build(range);
          const field = bounds[0]?.field;
          const matches = () =>
            table(tableName)
              .filter((row) =>
                bounds.every((bound) => bound.test(compareValues(row[bound.field]!, bound.value))),
              )
              .sort((a, b) => (field ? compareValues(a[field]!, b[field]!) : 0));
          return {
            unique: async () => matches()[0] ?? null,
            collect: async () => matches(),
            take: async (count: number) => matches().slice(0, count),
          };
        },
      };
    },
    async insert(tableName: string, document: Record<string, Value>) {
      const _id = `${tableName}:${nextId++}`;
      table(tableName).push({ ...document, _id });
      return _id;
    },
    async get(id: string) {
      return find(id) ?? null;
    },
    async patch(id: string, fields: Record<string, Value>) {
      Object.assign(find(id)!, fields);
    },
    async delete(id: string) {
      const rows = table(id.split(":")[0]!);
      const index = rows.findIndex((row) => row._id === id);
      if (index !== -1) rows.splice(index, 1);
    },
  };

  const scheduler = {
    async runAt(runAt: number, functionReference: unknown, args: unknown) {
      scheduled.push({ runAt, functionReference, args });
      return `_scheduled_functions:${nextId++}`;
    },
  };

  return { context: { db, scheduler }, rows: table, scheduled };
}

/** Runs a registered component function's handler against a stand-in context. */
export function runHandler<Result>(
  registered: unknown,
  context: unknown,
  args: unknown,
): Promise<Result> {
  return (
    registered as { _handler: (context: unknown, args: unknown) => Promise<Result> }
  )._handler(context, args);
}
