// @vitest-environment jsdom

import React, { act, use } from "react";
import { createRoot } from "react-dom/client";
import { renderToReadableStream } from "react-dom/server.edge";
import { beforeEach, describe, expect, it } from "vitest";
import { createFarmSearchParams, searchParamsToObject } from "../search-params";

/**
 * React keeps its notes on a promise that `use()` reads in `status`, `value` and `reason`. Anyone
 * can put keys of those names in a URL.
 */
const QUERIES = [
  "q=1&status=open",
  "q=1&status=pending",
  "q=1&status=fulfilled",
  "q=1&status=rejected",
  "q=1&status=",
  "q=1&status=open&status=closed",
  "q=1&value=2",
  "q=1&reason=2",
  "q=1&status=fulfilled&value=2&reason=3",
  "q=1&status=rejected&value=2&reason=3",
];

describe.each(QUERIES)("searchParams of ?%s", (query) => {
  const search = searchParamsToObject(new URLSearchParams(query));
  const text = JSON.stringify(search);
  let searchParams: ReturnType<typeof createFarmSearchParams<typeof search>>;
  let renders: number;
  beforeEach(() => {
    searchParams = createFarmSearchParams(search);
    renders = 0;
  });
  const expectQuery = () => {
    for (const key of ["q", "status", "value", "reason"]) {
      expect(searchParams[key], key).toEqual(search[key]);
    }
    // React's development build adds a note of its own.
    const { _debugInfo, ...shown } = { ...searchParams };
    expect(shown).toEqual(search);
  };

  function Read() {
    // An error instead of a render that never ends.
    if (++renders > 20) throw new Error("React reads it again and again");
    return <i>{JSON.stringify(use(searchParams))}</i>;
  }
  const page = (
    <p>
      <Read />
      <Read />
    </p>
  );

  it("reads with use() on the server", async () => {
    const html = await new Response(await renderToReadableStream(page)).text();
    const shown = new DOMParser().parseFromString(html, "text/html").body;
    expect(shown.textContent).toBe(text + text);
    expectQuery();
  });

  it("reads with use() in the browser", async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => root.render(page));
    expect(container.textContent).toBe(text + text);
    expectQuery();
    await act(async () => root.unmount());
  });

  it("reads with await, and by its keys", async () => {
    expectQuery();
    // The same function twice, as React does when it follows a promise.
    const noop = () => {};
    await searchParams.then(noop, noop);
    void searchParams.then(noop, noop);
    expectQuery();
    expect(await searchParams).toBe(search);
    expect(await Promise.all([searchParams, 1])).toEqual([search, 1]);
    expect(await searchParams.then((found) => found.q)).toBe("1");
    expectQuery();
  });

  it("is read-only", () => {
    for (const key of Object.keys(search)) {
      expect(() => Object.assign(searchParams, { [key]: "changed" }), key).toThrow(TypeError);
      expect(Reflect.deleteProperty(searchParams, key), key).toBe(false);
    }
    expectQuery();
  });
});
