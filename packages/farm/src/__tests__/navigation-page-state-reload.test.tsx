/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePageState, useRouter } from "../client/router";
import { readPageState, writeFallbackPageState } from "../client/router-runtime";

// A reload keeps the history entry's page state, which the server knows nothing about.

const renders: string[] = [];

function Panel() {
  const { pageState } = useRouter();
  const text = JSON.stringify([usePageState(), pageState]);
  renders.push(text);
  return <p>{text}</p>;
}

let container: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  renders.length = 0;
});

afterEach(() => {
  container.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

it("hydrates without the page state, then shows it", async () => {
  container.innerHTML = renderToString(<Panel />);
  expect(container.textContent).toBe("[null,null]");
  writeFallbackPageState("replace", { modal: "cart" });
  expect(readPageState()).toEqual({ modal: "cart" });

  const onRecoverableError = vi.fn();
  const root = await act(async () => hydrateRoot(container, <Panel />, { onRecoverableError }));
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(container.textContent).toBe('[{"modal":"cart"},{"modal":"cart"}]');
  await act(async () => root.unmount());
});

it("has the page state from the first render of a component that does not hydrate", async () => {
  writeFallbackPageState("replace", { modal: "cart" });
  const root = createRoot(container);
  await act(async () => root.render(<Panel />));
  expect(new Set(renders)).toEqual(new Set(['[{"modal":"cart"},{"modal":"cart"}]']));
  await act(async () => root.unmount());
});
