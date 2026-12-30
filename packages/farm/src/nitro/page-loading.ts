import {
  getRouteDirectoryDepth,
  routeBoundaryCoversDirectory,
  stripRouteGroups,
} from "../routing/route-groups";

/**
 * The loading file of a page, by the page's directory: the nearest one at or above it, as
 * `RouteManager.getMatchingLoading` finds it for a request in development.
 */
export function findFarmPageLoadingModule(
  directory: string,
  loadings: Iterable<{ pattern: string; modulePath: string }>,
): string | undefined {
  const urlDepth = (pattern: string) => stripRouteGroups(pattern).split("/").filter(Boolean).length;
  // The deepest URL wins; a group's file beats its parent's at the same URL.
  return [...loadings]
    .filter((loading) => routeBoundaryCoversDirectory(loading.pattern, directory))
    .sort(
      (a, b) =>
        urlDepth(b.pattern) - urlDepth(a.pattern) ||
        getRouteDirectoryDepth(b.pattern) - getRouteDirectoryDepth(a.pattern),
    )[0]?.modulePath;
}

/**
 * Client source that builds a page's element with its loading file around it, for an app whose
 * renderer is not React. The loaders of the client entry fill `farmPageLoadings`.
 */
export const FARM_PAGE_LOADING_CLIENT_SOURCE = `
// The server renders a page inside its loading file, so the browser builds the same tree.
const farmPageLoadings = new WeakMap();
function withFarmPageLoading([page, loading]) {
  if (page.default && loading.default) farmPageLoadings.set(page.default, loading.default);
  return page.default;
}
function createFarmPageElement(Component, props, path) {
  const page = React.createElement(Component, props);
  const Loading = farmPageLoadings.get(Component);
  return Loading
    ? React.createElement(
        React.Suspense,
        { fallback: React.createElement(Loading, { ...props, path: props.path || path }) },
        page,
      )
    : page;
}
`.trim();
