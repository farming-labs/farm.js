// @vitest-environment jsdom

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { flushSync } from "svelte";
import { compile } from "svelte/compiler";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FarmClientStore } from "@farm.js/core/renderer-client";
import type { ServerQuery } from "@farm.js/core/server-query";
import { createReadable, createRouter, createServerQuery } from "../bindings";
import { createElement, createRoot, hydrateRoot } from "../client";

const fixtureDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  ".store-hydration-fixture",
);

afterAll(async () => {
  await rm(fixtureDirectory, { recursive: true, force: true });
});

async function compileComponent(name: string, source: string) {
  await mkdir(fixtureDirectory, { recursive: true });
  const modulePath = path.join(fixtureDirectory, `${name}.js`);
  await writeFile(modulePath, compile(source, { filename: `${name}.svelte` }).js.code);
  return (await import(pathToFileURL(modulePath).href)).default;
}

async function serverHtml(name: string, source: string, props: Record<string, unknown>) {
  await mkdir(fixtureDirectory, { recursive: true });
  const modulePath = path.join(fixtureDirectory, `${name}.server.js`);
  const { js } = compile(source, { filename: `${name}.svelte`, generate: "server" });
  await writeFile(modulePath, js.code);
  const Server = (await import(pathToFileURL(modulePath).href)).default;
  const { createElement: createServerElement, renderToString } = await import("../server");
  return renderToString(createServerElement(Server, props));
}

/**
 * A component that hydrates must render what the server did. A query started its read when the
 * component subscribed, so the first render said "loading" where the server's HTML was idle.
 */
describe("Farm stores while Svelte hydrates", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => container.remove());

  it("renders an idle query first, then loads it", async () => {
    const source = [
      "<script>",
      "  let { crop } = $props();",
      "</script>",
      "{#if $crop.pending}<p>loading</p>{:else if $crop.data}<b>{$crop.data.name}</b>{:else}<em>{$crop.status}</em>{/if}",
    ].join("\n");
    const idle = createReadable({
      getSnapshot: () => ({ pending: false, data: undefined, status: "idle" }),
      subscribe: () => () => {},
    });
    container.innerHTML = await serverHtml("crop", source, { crop: idle });
    const serverElement = container.querySelector("em");
    expect(serverElement?.textContent).toBe("idle");

    const Crop = await compileComponent("crop", source);
    const read = vi.fn(async () => ({ name: "wheat" }));
    const crop = createServerQuery(
      read as unknown as ServerQuery<void, { name: string }>,
      undefined,
    );
    const root = hydrateRoot(container, createElement(Crop, { crop }));

    expect(container.querySelector("em")).toBe(serverElement);
    await vi.waitFor(() => expect(container.querySelector("b")?.textContent).toBe("wheat"));
    expect(read).toHaveBeenCalledTimes(1);
    root.unmount();
  });

  it("renders the router without the page state a reload kept, then with it", async () => {
    const source = [
      "<script>",
      "  let { router } = $props();",
      "</script>",
      "<i class={$router.pageState ? 'open' : 'closed'}>{$router.pageState ? 'open' : 'closed'}</i>",
    ].join("\n");
    container.innerHTML = await serverHtml("cart", source, { router: createRouter() });
    expect(container.textContent).toBe("closed");
    const serverElement = container.querySelector("i");

    const Cart = await compileComponent("cart", source);
    createRouter().replaceState({ modal: "cart" });
    const root = hydrateRoot(container, createElement(Cart, { router: createRouter() }));
    expect(container.textContent).toBe("closed");
    await Promise.resolve();
    flushSync();
    expect(container.querySelector("i")).toBe(serverElement);
    expect(serverElement?.className).toBe("open");
    expect(serverElement?.textContent).toBe("open");
    root.unmount();
    window.history.replaceState(null, "");
  });

  it("starts from the server's snapshot and moves on once hydrated", async () => {
    const unsubscribe = vi.fn();
    const store: FarmClientStore<string> = {
      getSnapshot: () => "light",
      getServerSnapshot: () => "dark",
      subscribe: vi.fn(() => unsubscribe),
    };
    const source = "<script>\n  let { theme } = $props();\n</script>\n<i>{$theme}</i>";
    const Theme = await compileComponent("theme", source);
    container.innerHTML = await serverHtml("theme", source, {
      theme: createReadable({ getSnapshot: () => "dark", subscribe: () => () => {} }),
    });

    const root = hydrateRoot(container, createElement(Theme, { theme: createReadable(store) }));
    expect(container.textContent).toBe("dark");
    await Promise.resolve();
    flushSync();
    expect(container.textContent).toBe("light");
    root.unmount();
    flushSync();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    // A component with no server HTML starts from the current state.
    const clientRoot = createRoot(container);
    clientRoot.render(createElement(Theme, { theme: createReadable(store) }));
    expect(container.textContent).toBe("light");
    clientRoot.unmount();
  });
});
