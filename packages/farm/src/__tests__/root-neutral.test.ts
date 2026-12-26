import { describe, expect, it } from "vitest";
import * as client from "../client";
import * as clientNeutral from "../client-neutral";
import * as root from "../index";
import * as rootNeutral from "../root-neutral";

/** Exports that need React: an entry without React throws for these, naming the bindings. */
const CLIENT_REACT_EXPORTS = [
  "Link",
  "useAction",
  "useBlocker",
  "useFetcher",
  "useMutation",
  "useNavigation",
  "usePageState",
  "useRouter",
  "useScrollRestoration",
  "useServerQuery",
  "useTheme",
];
const ROOT_REACT_EXPORTS = [
  ...CLIENT_REACT_EXPORTS,
  "DocsRoute",
  "FarmProvider",
  "ScalarAPIDocumentation",
  "usePathname",
  "useSearchParams",
  "useServerFn",
];
/** React's version has a hook, `store.use()`. */
const REACT_VARIANTS = ["createStore"];
/** Only `useFetcher()` throws it. */
const MISSING = ["FetcherInputError"];

type Exports = Record<string, unknown>;

describe.each<[string, Exports, Exports, string[]]>([
  ["@farm.js/core", root, rootNeutral, ROOT_REACT_EXPORTS],
  ["@farm.js/core/client", client, clientNeutral, CLIENT_REACT_EXPORTS],
])("%s without React", (_entry, original, neutral, reactExports) => {
  it("has the original's exports, so a new export must be added here too", () => {
    expect(Object.keys(neutral).sort()).toEqual(
      Object.keys(original)
        .filter((name) => !MISSING.includes(name))
        .sort(),
    );
  });

  it("has the same values as the original, except for React's", () => {
    // `build` is a small wrapper that each root entry declares, so the root doesn't load the build.
    const own = new Set([...reactExports, ...REACT_VARIANTS, "build"]);
    const different = Object.keys(neutral).filter(
      (name) => !own.has(name) && neutral[name] !== original[name],
    );
    expect(different).toEqual([]);
  });

  it.each(reactExports)("%s says that it is a React API", (name) => {
    expect(() => (neutral[name] as () => unknown)()).toThrow(
      /React (?:API|hook), and this app's renderer is not React/,
    );
  });
});
