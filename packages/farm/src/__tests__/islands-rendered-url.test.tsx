/**
 * @vitest-environment jsdom
 */
import "@farm.js/islx/react/server";
import { createIsland } from "@farm.js/islx/react";
import React, { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createFarmIsolatedClientBoundary,
  createFarmIsolatedHydrationRuntime,
} from "../client/isolated-boundary";
import { createFarmIsolatedHydrationRuntime as createIslandsRuntime } from "../client/islands-runtime";
import { rememberFarmRenderedUrl } from "../client/rendered-url";
import { usePathname, useSearchParams } from "../navigation";

// A layout that stays on the page keeps the HTML the server rendered for an earlier URL, and an
// island in it can hydrate after the page changed.

const SOURCE = "/src/address.tsx";

function Address() {
  return <p>{`${usePathname()} ${useSearchParams()}`}</p>;
}

const schedule = async ({ hydrate }: { hydrate(): Promise<void> }) => hydrate();

const runtimes = [
  {
    name: "isolated hydration",
    Island: createFarmIsolatedClientBoundary(React, Address, SOURCE, "default", "load"),
    start: () =>
      createFarmIsolatedHydrationRuntime({
        ReactRuntime: React,
        hydrateRoot,
        load: async () => ({ __farm_client_boundary_originals__: { default: Address } }),
        schedule,
      }),
  },
  {
    name: "islands mode",
    Island: createIsland(Address, SOURCE, "default", "load"),
    start: () => createIslandsRuntime({ load: async () => ({ default: Address }), schedule }),
  },
];

const forgetRenderedUrl = () => Reflect.deleteProperty(window, "__FARM_RENDERED_URL__");

/** Puts an island on the page as the server renders it for `url`. */
function addIsland(Island: React.ComponentType, url: string): Element {
  // The server has no remembered URL.
  const remembered = Reflect.get(window, "__FARM_RENDERED_URL__");
  forgetRenderedUrl();
  const shown = window.location.href;
  window.history.replaceState(null, "", url);
  const section = document.body.appendChild(document.createElement("section"));
  section.innerHTML = renderToString(<Island />);
  window.history.replaceState(null, "", shown);
  Reflect.set(window, "__FARM_RENDERED_URL__", remembered);
  return section;
}

let mismatches: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mismatches = vi.fn();
  vi.stubGlobal("reportError", mismatches);
});

afterEach(() => {
  document.body.replaceChildren();
  forgetRenderedUrl();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

it.each(runtimes)("$name: a kept island reads the URL it was rendered with", async (runtime) => {
  window.history.replaceState(null, "", "/shop/a?q=1");
  rememberFarmRenderedUrl();
  const layout = addIsland(runtime.Island, "/shop/a?q=1");
  // Two pages later, each of which brought an island of its own.
  window.history.replaceState(null, "", "/shop/b?q=2");
  rememberFarmRenderedUrl();
  window.history.replaceState(null, "", "/shop/c?q=3");
  rememberFarmRenderedUrl();
  const page = addIsland(runtime.Island, "/shop/c?q=3");
  expect(layout.querySelector("p")?.textContent).toBe("/shop/a q=1");

  const markup = [layout, page].map((section) => section.querySelector("p"));
  const runs = runtime.start();
  await act(async () => runs.hydrate(document));

  expect(mismatches).not.toHaveBeenCalled();
  for (const [index, section] of [layout, page].entries()) {
    expect(section.querySelector("p")).toBe(markup[index]);
    expect(section.textContent).toContain("/shop/c q=3");
  }
  await act(async () => {
    runs.dispose(layout);
    runs.dispose(page);
  });
});
