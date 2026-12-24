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

/** The browser's stand-in for `@farm.js/core`, which `createFarmClientRootModule` writes. */
export const FARM_CLIENT_ROOT_ID = "\0farm-client-exports";

/** The entries `createFarmClientRootModule` imports. */
export const FARM_CLIENT_ROOT_MODULES: readonly string[] = Object.keys(CLIENT_ROOT_EXPORTS);

/** The source of `FARM_CLIENT_ROOT_ID`. */
export function createFarmClientRootModule(): string {
  return Object.entries(CLIENT_ROOT_EXPORTS)
    .map(([source, names]) => `export { ${names.join(", ")} } from "${source}";`)
    .join("\n");
}
