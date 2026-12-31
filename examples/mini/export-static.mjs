import { mkdir, writeFile } from "node:fs/promises";
import { createFarmApp } from "@farm.js/mini/js";
import config from "./farm.config.mjs";
import * as start from "./src/app/docs/start/page.mjs";

const app = createFarmApp(config);
const body = await app.renderDocument(start);
const pages = [{ path: "/docs/start", kind: "html", body }];

const output = new URL("./.farm/", import.meta.url);
await mkdir(output, { recursive: true });
await writeFile(new URL("public.json", output), JSON.stringify(pages));
