import { createApp } from "@farm.js/mini/node";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Page from "./page-react.js";
import { metadata, serve, shell } from "./serve.mjs";

const app = createApp({ shell, renderer: { createElement, renderToString: renderToStaticMarkup } });
const page = { metadata, default: Page };
serve(() => app.renderDocument(page));
