/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from "vitest";
import {
  asArrayOf,
  asInteger,
  asJson,
  asString,
  useQueryState,
  useQueryStates,
} from "../query/client";
import { loadSearchParams } from "../query/server";

/** A parser with a default stands for a value that is always there, in its type and on screen. */
const status = asString.withDefault("all");
const parsers = { status, page: asInteger.withDefault(1), owner: asString };
const seen: unknown[] = [];

function Filters() {
  const [value, setValue] = useQueryState("status", status, { throttleMs: 1_000 });
  const [filters, setFilters] = useQueryStates(parsers, { throttleMs: 1_000 });
  expectTypeOf(value).toEqualTypeOf<string>();
  expectTypeOf(filters).toEqualTypeOf<{ status: string; page: number; owner: string | null }>();
  seen.push([value, filters.status, filters.page, filters.owner]);
  return (
    <>
      <input value={value} onChange={(event) => setValue(event.target.value)} />
      <button id="one" onClick={() => setValue(null)} />
      <button id="many" onClick={() => setFilters({ page: null, owner: null })} />
    </>
  );
}

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  seen.length = 0;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the default as soon as a value is removed, before the URL changes", async () => {
  window.history.replaceState(null, "", "/?status=open&page=3&owner=ada");
  await act(async () => root.render(<Filters />));
  expect(seen.at(-1)).toEqual(["open", "open", 3, "ada"]);

  await act(async () => container.querySelector<HTMLElement>("#one")!.click());
  expect(window.location.search).toBe("?status=open&page=3&owner=ada");
  expect(seen.at(-1)).toEqual(["all", "all", 3, "ada"]);
  await act(async () => container.querySelector<HTMLElement>("#many")!.click());
  expect(seen.at(-1)).toEqual(["all", "all", 1, null]);

  await act(async () => vi.advanceTimersByTime(1_000));
  expect(window.location.search).toBe("");
  expect(seen.at(-1)).toEqual(["all", "all", 1, null]);
  expect(seen.flat().slice(4)).not.toContain(undefined);
  // A controlled input that got null would stop following its value.
  expect(container.querySelector("input")!.value).toBe("all");
});

it("types what the server reads", async () => {
  const query = await loadSearchParams(Promise.resolve({ sort: "null" }), {
    ...parsers,
    tags: asArrayOf(asString).withDefault([]),
    sort: asJson<{ by: string }>().withDefault({ by: "name" }),
  });
  expectTypeOf(query.status).toEqualTypeOf<string>();
  expectTypeOf(query.owner).toEqualTypeOf<string | null>();
  expectTypeOf(query.tags).toEqualTypeOf<string[]>();
  expect(query).toEqual({ status: "all", page: 1, owner: null, tags: [], sort: { by: "name" } });
});
