import { createElement as h, Fragment } from "react";

export const metadata = { title: "Run locally", description: "Start the development server." };

export default function Page({ links, requestId }) {
  return h(
    Fragment,
    null,
    h(
      "main",
      { "data-request": requestId },
      h(
        "article",
        null,
        h("h1", null, metadata.title),
        h(
          "ol",
          null,
          ["pnpm install", "pnpm dev"].map((step) => h("li", { key: step }, h("code", null, step))),
        ),
      ),
    ),
    links && h("a", { rel: "next", href: "/docs/start" }, "Start a blog"),
    links && h("script", { type: "module", src: "/reader.mjs" }),
  );
}
