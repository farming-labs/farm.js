/**
 * What browser code can import from `@farm.js/core`, by the browser-safe entry it comes from. The
 * root entry itself also loads the server and the build.
 */
const CLIENT_ROOT_EXPORTS = {
  "@farm.js/core/client": ["Link", "useRouter", "createAPIClient"],
  "@farm.js/core/navigation": [
    "usePathname",
    "useSearchParams",
    // A page that hydrates ships to the browser with its notFound()/redirect() calls.
    "getFarmRedirectError",
    "isFarmNotFoundError",
    "isFarmRedirectError",
    "notFound",
    "permanentRedirect",
    "redirect",
  ],
  "@farm.js/core/font": ["localFont", "remoteFont"],
};

/** The same for an app whose renderer isn't React: without `Link`, a React component. */
const CLIENT_ROOT_NEUTRAL_EXPORTS = {
  "@farm.js/core/api/client": ["createAPIClient"],
  "@farm.js/core/navigation": ["useRouter", ...CLIENT_ROOT_EXPORTS["@farm.js/core/navigation"]],
  "@farm.js/core/font": CLIENT_ROOT_EXPORTS["@farm.js/core/font"],
};

/** What that app's imports of `@farm.js/core` are an alias of (`farmRendererNeutralEntriesPlugin`). */
export const FARM_ROOT_NEUTRAL_ENTRY = "@farm.js/core/internal/root-neutral";

/** The browser's stand-in for `@farm.js/core`, which `createFarmClientRootModule` writes. */
export const FARM_CLIENT_ROOT_ID = "\0farm-client-exports";
/** The browser's stand-in for `FARM_ROOT_NEUTRAL_ENTRY`. */
export const FARM_CLIENT_ROOT_NEUTRAL_ID = "\0farm-client-exports-neutral";

/** The entries `createFarmClientRootModule` imports. */
export const FARM_CLIENT_ROOT_MODULES: readonly string[] = Object.keys(CLIENT_ROOT_EXPORTS);

function createReExports(exports: Record<string, readonly string[]>): string {
  return Object.entries(exports)
    .map(([source, names]) => `export { ${names.join(", ")} } from "${source}";`)
    .join("\n");
}

/** The source of `FARM_CLIENT_ROOT_ID`. */
export function createFarmClientRootModule(): string {
  return createReExports(CLIENT_ROOT_EXPORTS);
}

/** The stand-in for a browser import of the root entry, or null for any other import. */
export function resolveFarmClientRoot(id: string): string | null {
  if (id === "@farm.js/core") return FARM_CLIENT_ROOT_ID;
  return id === FARM_ROOT_NEUTRAL_ENTRY ? FARM_CLIENT_ROOT_NEUTRAL_ID : null;
}

/** The source of a stand-in, or null for any other module. */
export function loadFarmClientRoot(id: string): string | null {
  if (id === FARM_CLIENT_ROOT_ID) return createFarmClientRootModule();
  return id === FARM_CLIENT_ROOT_NEUTRAL_ID ? createReExports(CLIENT_ROOT_NEUTRAL_EXPORTS) : null;
}
