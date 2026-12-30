import type * as React from "react";
import { createFarmSearchParams, searchParamsToObject } from "../search-params";
import { followFarmNavigationControl, isFarmNavigationControl } from "./navigation-control";

type Runtime = Pick<typeof React, "Component" | "createElement">;

/** An `error.tsx` that runs in the browser. */
export interface FarmClientErrorPage {
  /** Its folder, as a layout's pattern names one. */
  pattern: string;
  load(): Promise<unknown>;
}

interface BoundaryProps {
  /** Loads the error page this boundary shows. Without it, the boundary follows redirect() and notFound(). */
  load?: FarmClientErrorPage["load"];
  /** No error page is above it, so a boundary without `load` shows a short message for an error. */
  last?: boolean;
  /** The page on screen. Another one starts without the error. */
  path: string;
  params: Record<string, string>;
  /** Puts the error page in the page's place. */
  wrap(page: React.ReactNode): React.ReactNode;
  children?: React.ReactNode;
}

interface BoundaryState {
  path: string;
  /** What was thrown, in an object of its own: the same string can be thrown twice. */
  failure: { error: unknown } | null;
  Page: React.ComponentType<any> | null;
  unavailable: boolean;
}

const failedBoundaries = new Set<object>();

/** Whether the page on screen threw and shows an error page or message. A refresh starts it over. */
export function hasFarmPageFailed(): boolean {
  return failedBoundaries.size > 0;
}

let boundary: { react: Runtime; Component: React.ComponentClass<BoundaryProps> } | undefined;

// The renderer can load after this module (islands mode), so the class is made with it.
function getPageBoundary(react: Runtime): React.ComponentClass<BoundaryProps> {
  if (boundary?.react === react) return boundary.Component;

  class FarmPageBoundary extends react.Component<BoundaryProps, BoundaryState> {
    state: BoundaryState = { path: this.props.path, failure: null, Page: null, unavailable: false };
    shown: BoundaryState["failure"] = null;

    static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState) {
      return props.path === state.path
        ? null
        : { path: props.path, failure: null, unavailable: false };
    }

    static getDerivedStateFromError(error: unknown) {
      return { failure: { error } };
    }

    componentDidUpdate() {
      const { failure, Page } = this.state;
      this.shown = Page && failure;
      if (!failure) failedBoundaries.delete(this);
    }

    componentWillUnmount() {
      failedBoundaries.delete(this);
    }

    componentDidCatch(error: unknown) {
      failedBoundaries.add(this);
      const { load } = this.props;
      if (!load && isFarmNavigationControl(error)) return void this.follow(error);
      // For error monitoring and the error overlay, as an error no boundary caught.
      globalThis.reportError?.(error);
      if (!load || this.state.Page) return;
      load().then(
        (Page) => this.setState({ Page: Page as BoundaryState["Page"], unavailable: !Page }),
        (reason) => {
          console.error("[Farm.js] The error page failed to load:", reason);
          this.setState({ unavailable: true });
        },
      );
    }

    async follow(error: unknown) {
      const { href: from } = window.location;
      const followed = followFarmNavigationControl(error);
      if (!followed) return this.setState({ unavailable: true });
      await followed;
      // The same page at another URL, which has no other path to start again for.
      if (window.location.href !== from) this.setState({ failure: null });
    }

    render() {
      const { failure, Page, unavailable } = this.state;
      if (!failure) return this.props.children;
      const { last, load, params, path, wrap } = this.props;
      const control = isFarmNavigationControl(failure.error);
      if (!load && control && !unavailable) return wrap(null);
      if (!load && last) return wrap(renderFailedPage(react));
      // An error page that fails itself, or does not load, leaves the error to the next one above.
      if (!load || control || unavailable || (this.shown && this.shown !== failure)) {
        throw failure.error;
      }
      if (!Page) return wrap(null);
      const search = searchParamsToObject(new URLSearchParams(window.location.search));
      return wrap(
        react.createElement(Page, {
          error: failure.error,
          reset: () => this.setState({ failure: null }),
          params,
          search,
          searchParams: createFarmSearchParams(search),
          path,
        }),
      );
    }
  }

  boundary = { react, Component: FarmPageBoundary };
  return FarmPageBoundary;
}

/** What `{ mode: "rsc" }` shows for a failed page without an error page, too. */
function renderFailedPage({ createElement }: Runtime): React.ReactNode {
  return createElement(
    "div",
    {
      lang: "en",
      role: "alert",
      style: { padding: "2rem", fontFamily: "system-ui, sans-serif" },
    },
    createElement("h1", null, "Something went wrong"),
    createElement(
      "button",
      { type: "button", onClick: () => window.location.reload() },
      "Try again",
    ),
  );
}

const folderDepth = (pattern: string) => pattern.split("/").filter(Boolean).length;

/**
 * Wraps a page in its error boundaries while its layouts are put around it, from the innermost out:
 * call it with each layout's pattern before that layout, then once without one. An error page
 * renders inside the layouts of its own folder and those above it, so it also replaces a deeper
 * layout that fails. A redirect() or notFound() keeps the layouts above what called it while
 * its target opens, and so does an error that no error page is there for.
 */
export function createFarmPageBoundaryWrapper(
  react: Runtime,
  options: Omit<BoundaryProps, "load" | "last" | "children"> & {
    errorPages?: readonly FarmClientErrorPage[];
  },
): (element: React.ReactNode, layoutPattern?: string) => React.ReactNode {
  const { errorPages = [], ...props } = options;
  const Boundary = getPageBoundary(react);
  // Nearest last.
  const pending = [...errorPages].sort((a, b) => folderDepth(a.pattern) - folderDepth(b.pattern));
  return (element, layoutPattern) => {
    const above = layoutPattern === undefined ? -1 : folderDepth(layoutPattern);
    while (pending.length > 0 && folderDepth(pending[pending.length - 1]!.pattern) >= above) {
      const { pattern, load } = pending.pop()!;
      element = react.createElement(Boundary, { ...props, key: pattern, load }, element);
    }
    const last = pending.length === 0;
    return react.createElement(Boundary, { ...props, key: "page", last }, element);
  };
}
