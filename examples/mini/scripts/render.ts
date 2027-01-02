import { createApp } from "@farm.js/mini";
import { config } from "../src/site.ts";
import * as start from "../src/app/docs/start/page.tsx";

const app = createApp(config);
const response = await app.renderPage(start);
console.log(await response.text());
