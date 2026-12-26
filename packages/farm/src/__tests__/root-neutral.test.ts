import { expect, it } from "vitest";
import * as root from "../index";
import * as neutral from "../root-neutral";

/** Exports that need React: the entry without React throws for these, naming the bindings. */
const REACT_EXPORTS = [
  "DocsRoute",
  "FarmProvider",
  "Link",
  "ScalarAPIDocumentation",
  "useAction",
  "useBlocker",
  "useFetcher",
  "useMutation",
  "useNavigation",
  "usePageState",
  "usePathname",
  "useRouter",
  "useScrollRestoration",
  "useSearchParams",
  "useServerFn",
  "useServerQuery",
  "useTheme",
];
/** The root's version has a React hook, `store.use()`. */
const REACT_VARIANTS = ["createStore"];
/** Only `useFetcher()` throws it. */
const MISSING = ["FetcherInputError"];

const rootExports = root as Record<string, unknown>;
const neutralExports = neutral as Record<string, unknown>;

it("has the package root's exports, so a new root export must be added here too", () => {
  expect(Object.keys(neutral).sort()).toEqual(
    Object.keys(root)
      .filter((name) => !MISSING.includes(name))
      .sort(),
  );
});

it("has the same values as the package root, except for React's", () => {
  // `build` is a small wrapper that each entry declares, so the root doesn't load the build.
  const own = new Set([...REACT_EXPORTS, ...REACT_VARIANTS, "build"]);
  const different = Object.keys(neutral).filter(
    (name) => !own.has(name) && neutralExports[name] !== rootExports[name],
  );
  expect(different).toEqual([]);
});

it.each(REACT_EXPORTS)("%s says that it is a React API", (name) => {
  expect(() => (neutralExports[name] as () => unknown)()).toThrow(
    /React (?:API|hook), and this app's renderer is not React/,
  );
});
