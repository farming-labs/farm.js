import { mkdir, writeFile } from "node:fs/promises";
import { createApp } from "@farm.js/mini/rust";
import config from "./farm.config.mjs";
import * as start from "./src/app/docs/start/page.mjs";

const app = createApp(config);
const bytes = await app.renderDocument(start);
const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const pages = [{ path: "/docs/start", kind: "html", body }];

const output = new URL("./.farm/", import.meta.url);
await mkdir(output, { recursive: true });
await writeFile(new URL("public.json", output), JSON.stringify(pages));
