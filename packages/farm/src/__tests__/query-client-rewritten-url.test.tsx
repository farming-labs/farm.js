/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberFarmRenderedUrl } from "../client/rendered-url";
import { asInteger, asString, useQueryState, useQueryStates } from "../query/client";

// A rewrite can add a query that the address bar does not show: /shops/7 -> /shop?id=7&page=2.

const parsers = { id: asString, page: asInteger };

function Filters() {
  const [id, setId] = useQueryState("id", asString);
  const [both] = useQueryStates(parsers);
  return <button onClick={() => setId("8")}>{JSON.stringify([id, both.id, both.page])}</button>;
}

let container: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  container.remove();
  Reflect.deleteProperty(window, "__FARM_RENDERED_URL__");
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

it("hydrates with the query the server read, then moves on to the address bar's", async () => {
  window.history.replaceState(null, "", "/shop?id=7&page=2");
  container.innerHTML = renderToString(<Filters />);
  expect(container.textContent).toBe('["7","7",2]');
  window.history.replaceState(null, "", "/shops/7?page=3");
  rememberFarmRenderedUrl("/shop?id=7&page=2");

  const onRecoverableError = vi.fn();
  const root = await act(async () => hydrateRoot(container, <Filters />, { onRecoverableError }));
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(container.textContent).toBe("[null,null,3]");

  await act(async () => container.querySelector("button")!.click());
  expect(container.textContent).toBe('["8","8",3]');
  expect(window.location.pathname + window.location.search).toBe("/shops/7?page=3&id=8");
  await act(async () => root.unmount());
});
