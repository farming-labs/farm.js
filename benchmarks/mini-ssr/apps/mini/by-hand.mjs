import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Page from "./page-react.js";
import { metadata, serve, shell } from "./serve.mjs";

const [before, after] = shell
  .replace("{{farm:lang}}", "en")
  .replace("{{farm:title}}", metadata.title)
  .replace("{{farm:headHtml}}", "")
  .split("{{farm:bodyHtml}}");
serve(() => Buffer.from(before + renderToStaticMarkup(createElement(Page)) + after));
