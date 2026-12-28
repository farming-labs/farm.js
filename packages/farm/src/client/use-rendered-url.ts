import { useSyncExternalStore } from "react";
import { readFarmRenderedUrl } from "./rendered-url";

const subscribeNever = () => () => {};
const readNoRenderedUrl = () => null;

/**
 * Returns the URL the server used to render the HTML if it differs from the address bar
 * during hydration. This can happen after a rewrite or a URL change before an island
 * hydrates. Returns null otherwise, so hooks read the current URL.
 */
export function useRenderedUrl(): string | null {
  return useSyncExternalStore(subscribeNever, readNoRenderedUrl, readFarmRenderedUrl);
}
