// @vitest-environment jsdom

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { flushSync } from "svelte";
import { compile } from "svelte/compiler";
import { afterAll, describe, expect, it } from "vitest";
import { createElement, createRoot } from "../client";

const fixtureDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  ".page-props-fixture",
);

afterAll(async () => {
  await rm(fixtureDirectory, { recursive: true, force: true });
});

describe("svelte page props", () => {
  it("gives a page the objects it was rendered with, and updates them", async () => {
    await mkdir(fixtureDirectory, { recursive: true });
    const modulePath = path.join(fixtureDirectory, "page.js");
    const source = [
      "<script>",
      "  let { data, receive } = $props();",
      "</script>",
      "<button onclick={() => receive(data)}>{data.crops.join()}</button>",
    ].join("\n");
    const { js } = compile(source, { filename: "page.svelte", generate: "client" });
    await writeFile(modulePath, js.code);
    const Page = (await import(pathToFileURL(modulePath).href)).default;

    const received: unknown[] = [];
    const receive = (data: unknown) => received.push(data);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const first = { crops: ["wheat", "barley"] };
    root.render(createElement(Page, { data: first, receive }));
    flushSync();
    const button = container.querySelector("button")!;
    expect(button.textContent).toBe("wheat,barley");
    button.click();
    expect(received[0]).toBe(first);
    // structuredClone(), postMessage() and IndexedDB reject a proxy.
    expect(structuredClone(received[0])).toEqual(first);

    root.render(createElement(Page, { data: { crops: ["oats"] }, receive }));
    flushSync();
    expect(container.querySelector("button")).toBe(button);
    expect(button.textContent).toBe("oats");

    root.unmount();
    container.remove();
  });
});
