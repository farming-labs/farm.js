// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { findFarmPublicFavicon, renderFarmFallbackIconLink } from "../public-favicon";
import { RouteManager } from "../routing/route-manager";
import { ServerRenderer } from "../server/renderer";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "farm-favicon-"));
  await mkdir(path.join(root, "public"));
});

afterEach(() => rm(root, { recursive: true, force: true }));

it("finds the app's favicon in its public directory", async () => {
  expect(findFarmPublicFavicon(root)).toBeUndefined();
  expect(renderFarmFallbackIconLink({ root })).toBe('<link rel="icon" href="data:,">');

  await writeFile(path.join(root, "public", "favicon.ico"), "icon");
  // A folder of that name is not a favicon.
  await mkdir(path.join(root, "public", "favicon.svg"));
  expect(renderFarmFallbackIconLink({ root })).toBe('<link rel="icon" href="/favicon.ico">');

  await mkdir(path.join(root, "static"));
  await writeFile(path.join(root, "static", "favicon.png"), "icon");
  expect(findFarmPublicFavicon(root, { publicDir: "static" })).toBe("/favicon.png");
});

it("links the public favicon in development unless the page names an icon", async () => {
  await writeFile(path.join(root, "public", "favicon.ico"), "icon");
  const config = { root, srcDir: "src", outDir: ".farm", renderer: "react", security: {} } as any;
  const renderer = new ServerRenderer(config, new RouteManager(config)) as any;
  renderer.rendererRuntime = {};
  const link = '<link rel="icon" href="/favicon.ico">';

  expect(renderer.createFullHTML("<p>page</p>", false, "/")).toContain(link);
  const layout = (head: string) => `<html><head>${head}</head><body><p>page</p></body></html>`;
  expect(renderer.createFullHTML(layout(""), false, "/")).toContain(link);
  expect(
    renderer.createFullHTML(layout('<link rel="icon" href="/logo.svg">'), false, "/"),
  ).not.toContain(link);
});
