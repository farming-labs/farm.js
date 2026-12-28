/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import { hookEventName } from "@farm.js/islx/client";
import { createFarmIsolatedHydrationRuntime } from "../client/islands-runtime";
import { redirect } from "../navigation-errors";

describe("the islands-mode hydrated marker", () => {
  it("marks an island as isolated hydration does, and clears it on failure and disposal", () => {
    const runtime = createFarmIsolatedHydrationRuntime({
      load: async () => ({}),
      schedule: async () => {},
    });
    const section = document.createElement("section");
    const island = document.createElement("f-island");
    island.setAttribute("src", "/counter.tsx");
    section.append(island);
    document.body.append(section);

    const emit = (name: string, detail?: object) =>
      document.dispatchEvent(
        new CustomEvent(hookEventName(name), { detail: { element: island, ...detail } }),
      );

    emit("hydrate");
    expect(island.getAttribute("data-farm-hydrated")).toBe("true");
    const error = new Error("render failed");
    const reportError = vi.fn();
    vi.stubGlobal("__FARM_CLIENT_RUNTIME__", { reportError });
    emit("islandError", { error });
    // A redirect() is no failure: its target opens.
    const navigate = vi.fn(async () => {});
    vi.stubGlobal("__FARM_SPA_ROUTER__", { navigate });
    try {
      redirect("/sign-in");
    } catch (error) {
      emit("islandError", { error });
    }
    expect(navigate.mock.calls).toEqual([["/sign-in", { replace: true }]]);
    vi.unstubAllGlobals();
    expect(island.hasAttribute("data-farm-hydrated")).toBe(false);
    // The client plugins' error hook and the dev error overlay hear of the failure.
    expect(reportError.mock.calls).toEqual([[error, "hydration"]]);

    emit("hydrate");
    runtime.dispose(section);
    expect(island.hasAttribute("data-farm-hydrated")).toBe(false);

    emit("hydrate");
    runtime.dispose(island);
    expect(island.hasAttribute("data-farm-hydrated")).toBe(false);
    section.remove();
  });
});
