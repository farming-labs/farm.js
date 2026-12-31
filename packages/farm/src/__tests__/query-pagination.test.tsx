/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePagination } from "../query/client";
import { createPaginationMeta } from "../query/server";

type Pagination = { page: number; limit: number; offset: number };
let seen: Pagination | null = null;

function Probe() {
  const { page, limit, offset } = usePagination();
  seen = { page, limit, offset };
  return null;
}

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  seen = null;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

async function renderAt(search: string): Promise<Pagination> {
  window.history.replaceState(null, "", `/${search}`);
  await act(async () => root.render(<Probe />));
  if (!seen) throw new Error("usePagination did not render");
  return seen;
}

it.each(["?page=-3", "?page=0", "?page=abc", "?limit=0", "?limit=-5&page=2"])(
  "keeps page and limit at 1 or above for %s",
  async (search) => {
    const result = await renderAt(search);
    expect(result.page).toBeGreaterThanOrEqual(1);
    expect(result.limit).toBeGreaterThanOrEqual(1);
    expect(result.offset).toBeGreaterThanOrEqual(0);
  },
);

it.each(["?page=-3", "?page=0", "?page=abc", "?page=2", "?limit=-5&page=2"])(
  "matches createPaginationMeta for %s with the default limit",
  async (search) => {
    const result = await renderAt(search);
    const meta = await createPaginationMeta(Promise.resolve(new URLSearchParams(search)), {
      totalItems: 1_000,
    });
    expect(result.limit).toBe(meta.limit);
    expect({ page: result.page, offset: result.offset }).toEqual({
      page: meta.currentPage,
      offset: meta.offset,
    });
  },
);

it("keeps valid page and limit values", async () => {
  expect(await renderAt("?page=3&limit=20")).toEqual({ page: 3, limit: 20, offset: 40 });
});

it("falls back to page 1 when the offset would not be a safe integer", async () => {
  expect(await renderAt(`?page=${Number.MAX_SAFE_INTEGER}&limit=20`)).toEqual({
    page: 1,
    limit: 20,
    offset: 0,
  });
});
