// @vitest-environment jsdom

import React, { createContext, Suspense, useContext, useEffect, useLayoutEffect } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFarmLateContentWatcher,
  isFarmLateContentError,
} from "../client/late-content-context";

const Theme = createContext("none");

function Badge({ name }: { name: string }) {
  return <b id={name} className={useContext(Theme)} />;
}

/** A document whose slow content arrived, and that React's script did not show yet. */
function createDocument(content: string) {
  document.body.innerHTML =
    `<div id="root"><b id="shell" class="light"></b>` +
    `<!--$~--><template id="B:0"></template><i>loads</i><!--/$--></div>` +
    `<div hidden id="S:0">${content}</div>`;
  const root = document.getElementById("root")!;
  const place = document.getElementById("B:0")!;
  const start = place.previousSibling as Comment & { _reactRetry?: () => void };
  return {
    root,
    /** What React's script does, up to 0.3 s after the content arrived. */
    show() {
      const late = document.getElementById("S:0")!;
      late.remove();
      place.nextSibling!.remove();
      place.replaceWith(...late.childNodes);
      start.data = "$";
      if (start._reactRetry) requestAnimationFrame(start._reactRetry);
    },
    hydrates: () => vi.waitFor(() => expect(start._reactRetry).toBeTypeOf("function")),
  };
}

describe("createFarmLateContentWatcher", () => {
  let mounted: Root | undefined;
  afterEach(() => {
    mounted?.unmount();
    vi.restoreAllMocks();
  });

  function hydrate(container: Element, page: React.ReactNode, watches: boolean) {
    const errors: unknown[] = [];
    const watcher = createFarmLateContentWatcher();
    function Page() {
      useLayoutEffect(() => {
        if (watches) watcher.start();
      }, []);
      return page;
    }
    mounted = hydrateRoot(container, <Page />, {
      onRecoverableError(error) {
        if (!isFarmLateContentError(error)) errors.push(error);
      },
    });
    watcher.follow(mounted);
    return errors;
  }

  function Provider({ changes, children }: { changes: boolean; children: React.ReactNode }) {
    const [theme, setTheme] = React.useState("light");
    useEffect(() => {
      if (changes) setTheme("dark");
    }, [changes]);
    return <Theme.Provider value={theme}>{children}</Theme.Provider>;
  }

  const page = (changes: boolean) => (
    <Provider changes={changes}>
      <Badge name="shell" />
      <Suspense fallback={<i>loads</i>}>
        <Badge name="late" />
      </Suspense>
    </Provider>
  );

  it.each([
    { watches: true, theme: "dark" },
    // What React does by itself. Once this fails, the watcher has no use anymore.
    { watches: false, theme: "light" },
  ])(
    "gives content the value that changed before it showed ($watches)",
    async ({ watches, theme }) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { root, show, hydrates } = createDocument('<b id="late" class="light"></b>');
      const errors = hydrate(root, page(true), watches);
      await hydrates();
      await vi.waitFor(() => expect(document.getElementById("shell")!.className).toBe("dark"));
      show();
      const late = document.getElementById("late")!;
      await vi.waitFor(() => {
        const element = document.getElementById("late")!;
        expect(Object.keys(element).some((key) => key.startsWith("__reactProps"))).toBe(true);
      });
      expect(document.getElementById("late")!.className).toBe(theme);
      expect(document.getElementById("late") === late).toBe(!watches);
      expect(errors).toEqual([]);
    },
  );

  it("leaves content for React to hydrate when nothing changed", async () => {
    const { root, show, hydrates } = createDocument('<b id="late" class="light"></b>');
    const errors = hydrate(root, page(false), true);
    await hydrates();
    show();
    const late = document.getElementById("late")!;
    await vi.waitFor(() => {
      expect(Object.keys(late).some((key) => key.startsWith("__reactProps"))).toBe(true);
    });
    expect(document.getElementById("late")).toBe(late);
    expect(errors).toEqual([]);
  });
});
