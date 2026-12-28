import { useSyncExternalStore } from "react";
import { readFarmRenderedUrl } from "./rendered-url";

const subscribeNever = () => () => {};
const readNoRenderedUrl = () => null;

/**
 * While a component hydrates, the URL the server rendered it with, if the address bar shows another
 * one: behind a rewrite, or once the page changed its URL before this component hydrated. A hook starts with it, so the first render matches the HTML, and moves on to the
 * address bar's in its effect. Null in any other render.
 */
export function useRenderedUrl(): string | null {
  return useSyncExternalStore(subscribeNever, readNoRenderedUrl, readFarmRenderedUrl);
}
