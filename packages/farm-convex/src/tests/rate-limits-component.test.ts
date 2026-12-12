import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as rateLimits from "../component/rateLimits.js";
import { createComponentContext, runHandler } from "./component-context.js";

import type { FunctionReference } from "convex/server";

const start = new Date("2026-12-11T12:00:00.000Z").getTime();

describe("rate limit rows", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
  });
  afterEach(() => vi.useRealTimers());

  it("deletes a key's row once its window ends", async () => {
    const { context, rows, scheduled } = createComponentContext();

    await runHandler(rateLimits.increment, context, { key: "203.0.113.7", windowMs: 60_000 });
    await runHandler(rateLimits.increment, context, { key: "203.0.113.7", windowMs: 60_000 });

    expect(rows("rateLimits")).toHaveLength(1);
    expect(scheduled).toHaveLength(1);
    const [expiry] = scheduled;
    expect(getFunctionName(expiry!.functionReference as FunctionReference<"mutation">)).toBe(
      "rateLimits:expire",
    );
    expect(expiry!.runAt).toBe(start + 60_000);

    vi.setSystemTime(expiry!.runAt);
    await runHandler(rateLimits.expire, context, expiry!.args);
    expect(rows("rateLimits")).toEqual([]);
  });

  it("checks a row renewed after its window ended again at the new reset", async () => {
    const { context, rows, scheduled } = createComponentContext();
    await runHandler(rateLimits.increment, context, { key: "203.0.113.7", windowMs: 60_000 });
    const [expiry] = scheduled;

    // The next request lands before the deletion runs and starts a new window.
    vi.setSystemTime(start + 60_000);
    await runHandler(rateLimits.increment, context, { key: "203.0.113.7", windowMs: 60_000 });
    vi.setSystemTime(start + 60_005);
    await runHandler(rateLimits.expire, context, expiry!.args);

    expect(rows("rateLimits")).toMatchObject([{ count: 1, resetAt: start + 120_000 }]);
    expect(scheduled.slice(1)).toEqual([
      { runAt: start + 120_000, functionReference: expiry!.functionReference, args: expiry!.args },
    ]);
  });

  it("keeps a long window until its original deadline across scheduled checks", async () => {
    const { context, rows, scheduled } = createComponentContext();
    const yearMs = 365 * 24 * 60 * 60 * 1000;
    const windowMs = 11 * yearMs;
    const counter = { count: 1, resetAt: start + windowMs };

    await expect(
      runHandler(rateLimits.increment, context, { key: "203.0.113.7", windowMs }),
    ).resolves.toEqual(counter);

    for (const year of [5, 10]) {
      const check = scheduled.shift()!;
      expect(check.runAt).toBe(start + year * yearMs);
      vi.setSystemTime(check.runAt);
      await runHandler(rateLimits.expire, context, check.args);
      expect(rows("rateLimits")).toMatchObject([counter]);
    }

    const expiry = scheduled.shift()!;
    expect(expiry.runAt).toBe(counter.resetAt);
    vi.setSystemTime(expiry.runAt);
    await runHandler(rateLimits.expire, context, expiry.args);
    expect(rows("rateLimits")).toEqual([]);
    expect(scheduled).toEqual([]);
  });

  it("does nothing for a row that is already gone", async () => {
    const { context, rows, scheduled } = createComponentContext();
    const other = { key: "203.0.113.8", count: 1, resetAt: start + 60_000 };
    const otherId = await context.db.insert("rateLimits", other);
    const id = "rateLimits:404";

    await context.db.delete(id);
    await expect(runHandler(rateLimits.expire, context, { id })).resolves.toBeNull();
    expect(rows("rateLimits")).toEqual([{ ...other, _id: otherId }]);
    expect(scheduled).toEqual([]);
  });
});
