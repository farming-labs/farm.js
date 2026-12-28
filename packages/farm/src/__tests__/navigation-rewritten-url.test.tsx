/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberFarmRenderedPage, rememberFarmRenderedUrl } from "../client/rendered-url";
import { useRouter } from "../client/router";
import { usePathname, useSearchParams } from "../navigation";

// A rewrite shows a page at another URL than the one the server rendered it at.

function Address() {
  const router = useRouter({ routes: ["/shops/[id]"] });
  return (
    <p>
      {[
        usePathname(),
        useSearchParams().toString(),
        router.pathname,
        router.params.id ?? "no id",
      ].join(" ")}
    </p>
  );
}

let container: HTMLElement;

/** A server and a page that remembered nothing have none. */
const forgetRenderedUrl = () => Reflect.deleteProperty(window, "__FARM_RENDERED_URL__");

/** What the server sends for `rendered`, hydrated while the address bar shows `shown`. */
async function hydrateAt(rendered: string, shown: string, remember: () => void) {
  forgetRenderedUrl();
  window.history.replaceState(null, "", rendered);
  container.innerHTML = renderToString(<Address />);
  const html = container.textContent;
  window.history.replaceState(null, "", shown);
  remember();
  const onRecoverableError = vi.fn();
  const root = await act(async () => hydrateRoot(container, <Address />, { onRecoverableError }));
  const result = { html, live: container.textContent, mismatches: onRecoverableError.mock.calls };
  await act(async () => root.unmount());
  return result;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  container.remove();
  forgetRenderedUrl();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

it("hydrates with what the server read, then moves on to the address bar's URL", async () => {
  for (const remember of [
    () => rememberFarmRenderedPage({ path: "/shops/7", search: { tab: ["a", "b"], q: "x y" } }),
    () => rememberFarmRenderedUrl("/shops/7?tab=a&tab=b&q=x+y"),
  ]) {
    const page = await hydrateAt("/shops/7?tab=a&tab=b&q=x+y", "/seven?tab=c", remember);
    expect(page).toEqual({
      html: "/shops/7 tab=a&tab=b&q=x+y /shops/7 7",
      live: "/seven tab=c /seven no id",
      mismatches: [],
    });
  }
});

it("hydrates with the URL of the page once its address changed before it hydrated", async () => {
  // Another component on the page wrote its query, or pushed page state with a URL.
  const page = await hydrateAt("/shops/7?tab=a", "/shops/7?tab=b", () => {
    window.history.replaceState(null, "", "/shops/7?tab=a");
    rememberFarmRenderedPage({ path: "/shops/7", search: { tab: "a" } });
    window.history.replaceState(null, "", "/shops/7?tab=b");
  });
  expect(page).toEqual({
    html: "/shops/7 tab=a /shops/7 7",
    live: "/shops/7 tab=b /shops/7 7",
    mismatches: [],
  });
});

it("reads the address bar for a page at its own URL, and for the page after a navigation", async () => {
  const same = await hydrateAt("/shops/7?tab=a", "/shops/7?tab=a", () =>
    // The search the page got can be parsed values, which say nothing about the URL.
    rememberFarmRenderedPage({ path: "/shops/7", search: { tab: "a", page: 1 } }),
  );
  expect(same).toMatchObject({ live: "/shops/7 tab=a /shops/7 7", mismatches: [] });

  const later = await hydrateAt("/shops/8", "/seven", () => {
    rememberFarmRenderedPage({ path: "/shops/7" });
    window.history.replaceState(null, "", "/shops/8");
    rememberFarmRenderedPage({ path: "/shops/8" }, "/shops/8");
  });
  expect(later).toMatchObject({ live: "/shops/8  /shops/8 8", mismatches: [] });
});
