import { v } from "convex/values";

import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import { rateLimitResultValidator } from "./validators";

export const increment = mutation({
  args: { key: v.string(), windowMs: v.number() },
  returns: rateLimitResultValidator,
  handler: async (context, { key, windowMs }) => {
    const now = Date.now();
    const existing = await context.db
      .query("rateLimits")
      .withIndex("by_key", (index) => index.eq("key", key))
      .unique();
    if (!existing) {
      const resetAt = now + windowMs;
      const id = await context.db.insert("rateLimits", { key, count: 1, resetAt });
      // Keys are usually client addresses, so most are never seen again: delete each row once its
      // window ends instead of keeping one per address forever.
      await context.scheduler.runAt(resetAt, internal.rateLimits.expire, { id });
      return { count: 1, resetAt };
    }
    if (existing.resetAt <= now) {
      const resetAt = now + windowMs;
      await context.db.patch(existing._id, { count: 1, resetAt });
      return { count: 1, resetAt };
    }
    const count = existing.count + 1;
    await context.db.patch(existing._id, { count });
    return { count, resetAt: existing.resetAt };
  },
});

export const read = query({
  args: { key: v.string(), now: v.number() },
  returns: v.union(rateLimitResultValidator, v.null()),
  handler: async (context, { key, now }) => {
    const existing = await context.db
      .query("rateLimits")
      .withIndex("by_key", (index) => index.eq("key", key))
      .unique();
    if (!existing || existing.resetAt <= now) return null;
    return { count: existing.count, resetAt: existing.resetAt };
  },
});

/** Deletes a row whose window has ended; a row renewed since then is checked again at its reset. */
export const expire = internalMutation({
  args: { id: v.id("rateLimits") },
  returns: v.null(),
  handler: async (context, { id }) => {
    const row = await context.db.get(id);
    if (!row) return null;
    if (row.resetAt <= Date.now()) {
      await context.db.delete(id);
      return null;
    }
    await context.scheduler.runAt(row.resetAt, internal.rateLimits.expire, { id });
    return null;
  },
});
