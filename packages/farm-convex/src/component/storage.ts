import { v } from "convex/values";

import { mutation, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";

const CLEAR_BATCH_SIZE = 500;

function findItem(context: QueryCtx, key: string) {
  return context.db
    .query("storageItems")
    .withIndex("by_key", (index) => index.eq("key", key))
    .unique();
}

// Convex orders strings by UTF-8 bytes, so `${prefix}\uFFFF` sorts before a key whose next
// character is outside the BMP, such as an emoji. The keys with a prefix end instead before the
// prefix with its last code point incremented. An empty prefix, or one of only U+10FFFF, has no end.
function prefixRangeEnd(prefix: string): string | undefined {
  const codePoints = Array.from(prefix);
  while (codePoints.length > 0) {
    const last = codePoints.pop()!.codePointAt(0)!;
    if (last < 0x10ffff) {
      // No valid string contains a surrogate code point, so skip over them.
      return codePoints.join("") + String.fromCodePoint(last === 0xd7ff ? 0xe000 : last + 1);
    }
  }
  return undefined;
}

function queryItemsWithPrefix(context: QueryCtx, prefix: string) {
  const end = prefixRangeEnd(prefix);
  return context.db.query("storageItems").withIndex("by_key", (index) => {
    const start = index.gte("key", prefix);
    return end === undefined ? start : start.lt("key", end);
  });
}

export const getItem = query({
  args: { key: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (context, { key }) => {
    const item = await findItem(context, key);
    return item?.value ?? null;
  },
});

export const setItem = mutation({
  args: { key: v.string(), value: v.string() },
  returns: v.null(),
  handler: async (context, { key, value }) => {
    const item = await findItem(context, key);
    if (item) {
      await context.db.patch(item._id, { value });
      return null;
    }
    await context.db.insert("storageItems", { key, value });
    return null;
  },
});

export const removeItem = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (context, { key }) => {
    const item = await findItem(context, key);
    if (item) await context.db.delete(item._id);
    return null;
  },
});

export const listKeys = query({
  args: { prefix: v.string() },
  returns: v.array(v.string()),
  handler: async (context, { prefix }) => {
    const items = await queryItemsWithPrefix(context, prefix).collect();
    return items.map((item) => item.key);
  },
});

export const clearItems = mutation({
  args: { prefix: v.string() },
  returns: v.number(),
  handler: async (context, { prefix }) => {
    const items = await queryItemsWithPrefix(context, prefix).take(CLEAR_BATCH_SIZE);
    await Promise.all(items.map((item) => context.db.delete(item._id)));
    return items.length;
  },
});
