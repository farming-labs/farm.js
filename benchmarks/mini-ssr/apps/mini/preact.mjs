import { createApp } from "@farm.js/mini/node";
import { createElement } from "preact";
import { renderToStaticMarkup } from "preact-render-to-string";
import Page from "./page-preact.js";
import { metadata, serve, shell } from "./serve.mjs";

const app = createApp({ shell, renderer: { createElement, renderToString: renderToStaticMarkup } });
const page = { metadata, default: Page };
serve(() => app.renderDocument(page));
