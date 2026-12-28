import type * as React from "react";
import { createFarmSearchParams, searchParamsToObject } from "../search-params";

type Runtime = Pick<typeof React, "Component" | "createElement">;

/** An `error.tsx` that runs in the browser. */
export interface FarmClientErrorPage {
  /** Its folder, as a layout's pattern names one. */
  pattern: string;
  load(): Promise<unknown>;
}

interface BoundaryProps {
  load: FarmClientErrorPage["load"];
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

let boundary: { react: Runtime; Component: React.ComponentClass<BoundaryProps> } | undefined;

// The renderer can load after this module (islands mode), so the class is made with it.
function getErrorPageBoundary(react: Runtime): React.ComponentClass<BoundaryProps> {
  if (boundary?.react === react) return boundary.Component;

  class FarmErrorPageBoundary extends react.Component<BoundaryProps, BoundaryState> {
    state: BoundaryState = { path: this.props.path, failure: null, Page: null, unavailable: false };
    shown: BoundaryState["failure"] = null;

    static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState) {
      return props.path === state.path ? null : { path: props.path, failure: null };
    }

    static getDerivedStateFromError(error: unknown) {
      return { failure: { error } };
    }

    componentDidUpdate() {
      const { failure, Page } = this.state;
      this.shown = Page && failure;
    }

    componentDidCatch(error: unknown) {
      // For error monitoring and the error overlay, as an error no boundary caught.
      globalThis.reportError?.(error);
      if (this.state.Page) return;
      this.props.load().then(
        (Page) => this.setState({ Page: Page as BoundaryState["Page"], unavailable: !Page }),
        (reason) => {
          console.error("[Farm.js] The error page failed to load:", reason);
          this.setState({ unavailable: true });
        },
      );
    }

    render() {
      const { failure, Page, unavailable } = this.state;
      if (!failure) return this.props.children;
      // An error page that fails itself, or does not load, leaves the error to the next one above.
      if (unavailable || (this.shown && this.shown !== failure)) throw failure.error;
      const { params, path, wrap } = this.props;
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

  boundary = { react, Component: FarmErrorPageBoundary };
  return FarmErrorPageBoundary;
}

const folderDepth = (pattern: string) => pattern.split("/").filter(Boolean).length;

/**
 * Wraps a page in its error pages while its layouts are put around it, from the innermost out: call
 * it with each layout's pattern before that layout, then once without one. An error page renders
 * inside the layouts of its own folder and those above it, so it also replaces a deeper layout
 * that fails.
 */
export function createFarmErrorPageWrapper(
  react: Runtime,
  options: Pick<BoundaryProps, "path" | "params" | "wrap"> & {
    errorPages: readonly FarmClientErrorPage[];
  },
): (element: React.ReactNode, layoutPattern?: string) => React.ReactNode {
  const { errorPages, ...props } = options;
  // Nearest last.
  const pending = [...errorPages].sort((a, b) => folderDepth(a.pattern) - folderDepth(b.pattern));
  return (element, layoutPattern) => {
    const above = layoutPattern === undefined ? -1 : folderDepth(layoutPattern);
    while (pending.length > 0 && folderDepth(pending[pending.length - 1]!.pattern) >= above) {
      const { pattern, load } = pending.pop()!;
      element = react.createElement(
        getErrorPageBoundary(react),
        { ...props, key: pattern, load },
        element,
      );
    }
    return element;
  };
}
