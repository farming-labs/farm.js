import type { FarmRendererServerModule } from "../renderer";
import { DEFAULT_NOT_FOUND_STYLES } from "./not-found-styles";

/**
 * The styles of the built-in not-found page, for the document's head. Rendered with the page, a
 * renderer may escape them or put its own comments in them: Svelte's hid all of them, and Vue's and
 * Preact's `&quot;` the rules for a theme.
 */
export const DEFAULT_NOT_FOUND_STYLE_TAG = `<style>${DEFAULT_NOT_FOUND_STYLES}</style>`;

/**
 * Farm.js's built-in not-found page as an element of the app's renderer, so that it renders inside
 * the layouts as an app's own does. Development and production both render this one.
 */
export function createDefaultNotFoundElement(
  renderer: Pick<FarmRendererServerModule, "createElement" | "markFunctionComponent">,
  homeHref: string,
): unknown {
  const DefaultNotFoundPage = () =>
    renderer.createElement(
      "main",
      {
        className: "farm-default-not-found",
        "aria-labelledby": "farm-default-not-found-title",
        "aria-describedby": "farm-default-not-found-description",
      },
      renderer.createElement(
        "div",
        { className: "farm-default-not-found__content" },
        renderer.createElement(
          "h1",
          { id: "farm-default-not-found-title", className: "farm-default-not-found__code" },
          "404",
        ),
        renderer.createElement(
          "p",
          {
            id: "farm-default-not-found-description",
            className: "farm-default-not-found__description",
          },
          "Not found",
        ),
        renderer.createElement(
          "a",
          { className: "farm-default-not-found__home", href: homeHref },
          "GO HOME",
        ),
      ),
    );
  // Vue and Svelte render a plain function as a component only once it is marked.
  const Page = renderer.markFunctionComponent?.(DefaultNotFoundPage) ?? DefaultNotFoundPage;
  return renderer.createElement(Page);
}
