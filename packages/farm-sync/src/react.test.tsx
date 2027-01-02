// @vitest-environment jsdom

import React from "react";
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getSyncStore, startSyncRuntime } from "./client.js";
import { type LiveQueryOptions, useLiveQuery, useRow } from "./react.js";

type Row = { id: string; status: string };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  startSyncRuntime({
    path: "/_farm/sync",
    models: { tasks: { key: "id", access: "write" } },
  } as never);
  const store = getSyncStore("tasks");
  store.applyServerRows(
    [
      { id: "1", status: "open" },
      { id: "2", status: "done" },
      { id: "3", status: "open" },
    ],
    { full: true, cursor: null },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("useLiveQuery freshness", () => {
  it("recomputes when an inline predicate closes over changed state", async () => {
    let setFilter!: (value: string) => void;
    function List() {
      const [filter, set] = React.useState("open");
      setFilter = set;
      // The documented pattern: an inline predicate over component state.
      const tasks = useLiveQuery("tasks" as never, (row: Row) => row.status === filter);
      return <output>{(tasks.rows as Row[]).map((row) => row.id).join(",")}</output>;
    }

    await act(async () => root.render(<List />));
    expect(container.querySelector("output")?.textContent).toBe("1,3");

    // No row changed - only the state the predicate closes over.
    await act(async () => setFilter("done"));
    expect(container.querySelector("output")?.textContent).toBe("2");
  });

  it("recomputes when options change without a row change", async () => {
    let setLimit!: (value: number) => void;
    function List() {
      const [limit, set] = React.useState(1);
      setLimit = set;
      const tasks = useLiveQuery("tasks" as never, undefined, { limit });
      return <output>{tasks.rows.length}</output>;
    }

    await act(async () => root.render(<List />));
    expect(container.querySelector("output")?.textContent).toBe("1");

    await act(async () => setLimit(3));
    expect(container.querySelector("output")?.textContent).toBe("3");
  });
});

describe("useLiveQuery order", () => {
  type SortRow = { id: string; value?: string | Date | null };

  async function order(
    values: SortRow["value"][],
    orderBy: LiveQueryOptions<SortRow>["orderBy"],
    direction?: "asc" | "desc",
  ) {
    getSyncStore("tasks").applyServerRows(
      values.map((value, index) => ({ id: String(index), value })),
      { full: true, cursor: null },
    );
    function List() {
      const tasks = useLiveQuery<SortRow>("tasks" as never, undefined, { orderBy, direction });
      return <output>{tasks.rows.map((row) => row.id).join(",")}</output>;
    }
    await act(async () => root.render(<List />));
    return container.querySelector("output")?.textContent;
  }

  it("keeps the other rows in order when some have no value", async () => {
    const values = ["2026-03", "2026-01", null, "2026-05", "2026-02", undefined, "2026-04"];
    const orderBy = (row: SortRow) => row.value;

    expect(await order(values, orderBy)).toBe("1,4,0,6,3,2,5");
    expect(await order(values, orderBy, "desc")).toBe("2,5,3,6,0,4,1");

    const dates = values.map((value) => value && new Date(value));
    expect(await order(dates, orderBy)).toBe("1,4,0,6,3,2,5");
    expect(await order(dates, orderBy, "desc")).toBe("2,5,3,6,0,4,1");
  });

  it("keeps rows with the same date in their order in both directions", async () => {
    const values = ["2026-01-01", "2026-01-01", "2026-01-01"];
    const orderBy = (row: SortRow) => new Date(row.value as string);

    expect(await order(values, orderBy)).toBe("0,1,2");
    expect(await order(values, orderBy, "desc")).toBe("0,1,2");
  });
});

describe("useRow", () => {
  // The server has no rows. In the browser, another island or the page before can have loaded them.
  it("hydrates the server's HTML when the rows are already loaded", async () => {
    function Status() {
      const task = useRow("tasks" as never, "2") as Row | undefined;
      return <output>{task ? task.status : "none"}</output>;
    }
    await act(async () => root.unmount());
    container.innerHTML = "<output>none</output>";
    const serverElement = container.firstElementChild;
    const errors: unknown[] = [];

    await act(async () => {
      root = hydrateRoot(container, <Status />, {
        onRecoverableError: (error) => errors.push(error),
      });
    });

    expect(errors).toEqual([]);
    expect(container.firstElementChild).toBe(serverElement);
    expect(container.textContent).toBe("done");
  });
});
