import { createApp } from "@farm.js/mini";
import { site } from "../src/site.ts";
import * as start from "../src/app/docs/start/page.tsx";

const app = createApp({ renderer: site.renderer, metadata: { url: site.metadata.url } });
const response = await app.renderPage(start);
console.log(await response.text());
