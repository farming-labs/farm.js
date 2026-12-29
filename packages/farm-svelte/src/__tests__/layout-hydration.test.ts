// @vitest-environment jsdom

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { flushSync } from "svelte";
import { compile } from "svelte/compiler";
import { afterAll, describe, expect, it } from "vitest";
import { FARM_LAYOUT_ELEMENT_CLIENT_SOURCE } from "../../../farm/src/document-layout-client";
import SvelteClient, { hydrateRoot } from "../client";
import SvelteServer, { renderToString } from "../server";

const fixtureDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  ".layout-hydration-fixture",
);

afterAll(async () => {
  await rm(fixtureDirectory, { recursive: true, force: true });
});

async function compileComponent(name: string, source: string, generate: "client" | "server") {
  await mkdir(fixtureDirectory, { recursive: true });
  const modulePath = path.join(fixtureDirectory, `${name}.${generate}.js`);
  await writeFile(modulePath, compile(source, { filename: `${name}.svelte`, generate }).js.code);
  return (await import(pathToFileURL(modulePath).href)).default;
}

// Evaluate the shared client source the way the generated entries do, with the
// renderer's compat runtime in scope as `React`.
function loadCreateLayoutElement() {
  return new Function(
    "React",
    `${FARM_LAYOUT_ELEMENT_CLIENT_SOURCE}\nreturn createFarmLayoutElement;`,
  )(SvelteClient);
}

const layoutSource = [
  "<script>",
  "  let { children } = $props();",
  "  let count = $state(0);",
  "</script>",
  '<header><button id="layout" onclick={() => count++}>layout {count}</button></header>',
  "<main>{@render children?.()}</main>",
].join("\n");

const pageSource = [
  "<script>",
  "  let count = $state(0);",
  "</script>",
  '<button id="page" onclick={() => count++}>page {count}</button>',
].join("\n");

const slotLayoutSource = [
  "<script>",
  "  let { children, team } = $props();",
  "  let count = $state(0);",
  "</script>",
  '<button id="slot-layout" onclick={() => count++}>layout {count}</button>',
  "<aside>{#if team}{@render team()}{:else}no team{/if}</aside>",
  "<main>{@render children?.()}</main>",
].join("\n");

const pageBoundaryProps = {
  id: "__farm_page__",
  "data-farm-segment": "page",
  "data-farm-client": "true",
  "data-farm-layout-client": "true",
  "data-farm-island": "page",
  "data-farm-island-strategy": "load",
};

describe("svelte layout hydration", () => {
  it("keeps the server markup of a hydrated layout that renders its children", async () => {
    const ServerLayout = await compileComponent("layout", layoutSource, "server");
    const ServerPage = await compileComponent("page", pageSource, "server");
    // The tree the server renderer builds for a page under a hydrated layout.
    const html = await renderToString(
      SvelteServer.createElement(
        "div",
        {
          "data-farm-layout-boundary": "true",
          "data-farm-layout-pattern": "/",
          style: { display: "contents" },
        },
        SvelteServer.createElement(ServerLayout, {
          children: SvelteServer.createElement(
            "div",
            pageBoundaryProps,
            SvelteServer.createElement(ServerPage, {}),
          ),
          params: {},
        }),
      ),
    );

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const serverHeader = container.querySelector("header");
    expect(serverHeader).toBeTruthy();

    const ClientLayout = await compileComponent("layout", layoutSource, "client");
    const ClientPage = await compileComponent("page", pageSource, "client");
    const createFarmLayoutElement = loadCreateLayoutElement();
    hydrateRoot(
      container,
      createFarmLayoutElement(
        ClientLayout,
        "/",
        SvelteClient.createElement(
          "div",
          pageBoundaryProps,
          SvelteClient.createElement(ClientPage, {}),
        ),
        {},
      ),
    );
    flushSync();

    expect(container.querySelector("header")).toBe(serverHeader);
    (container.querySelector("#layout") as HTMLButtonElement).click();
    (container.querySelector("#page") as HTMLButtonElement).click();
    flushSync();
    expect(container.querySelector("#layout")?.textContent).toBe("layout 1");
    expect(container.querySelector("#page")?.textContent).toBe("page 1");

    container.remove();
  });

  it("hydrates the element of a route slot and follows its changes", async () => {
    const ServerLayout = await compileComponent("slot-layout", slotLayoutSource, "server");
    const ServerPage = await compileComponent("slot-page", pageSource, "server");
    const slotProps = { id: "team-slot", "data-farm-route-slot": "team" };
    const container = document.createElement("div");
    container.innerHTML = await renderToString(
      SvelteServer.createElement(ServerLayout, {
        team: SvelteServer.createElement(
          "div",
          slotProps,
          SvelteServer.createElement(ServerPage, {}),
        ),
        children: "page",
      }),
    );
    document.body.append(container);
    const serverSlot = container.querySelector("#team-slot")!;
    const serverButton = container.querySelector("#page")!;
    expect(serverButton.textContent).toBe("page 0");

    // Core passes a slot as its HTML, with a ref that hydrates or renders what is in it.
    const refs: string[] = [];
    const slot = (name: string, html: string) =>
      SvelteClient.createElement("div", {
        ...slotProps,
        key: name,
        dangerouslySetInnerHTML: { __html: html },
        ref: (element: Element | null) =>
          refs.push(`${name} ${element ? (element.isConnected ? "shown" : "detached") : "hidden"}`),
      });
    const ClientLayout = await compileComponent("slot-layout", slotLayoutSource, "client");
    const layout = (team?: unknown) =>
      SvelteClient.createElement(ClientLayout, { ...(team ? { team } : {}), children: "page" });
    const first = slot("first", serverSlot.innerHTML);
    const root = hydrateRoot(container, layout(first));
    flushSync();
    expect(container.querySelector("#team-slot")).toBe(serverSlot);
    expect(container.querySelector("#page")).toBe(serverButton);
    expect(refs).toEqual(["first shown"]);

    (container.querySelector("#slot-layout") as HTMLButtonElement).click();
    // The same slot: Svelte leaves its content alone.
    serverButton.textContent = "changed by its own root";
    root.render(layout(first));
    flushSync();
    expect(container.querySelector("#page")).toBe(serverButton);
    expect(serverButton.textContent).toBe("changed by its own root");
    expect(refs).toEqual(["first shown"]);

    root.render(layout(slot("second", "<p>second</p>")));
    flushSync();
    expect(container.querySelector("aside")?.textContent).toBe("second");
    expect(serverSlot.isConnected).toBe(false);
    expect(refs.slice(1).sort()).toEqual(["first hidden", "second shown"]);

    root.render(layout());
    flushSync();
    expect(container.querySelector("aside")?.textContent).toBe("no team");
    expect(refs.at(-1)).toBe("second hidden");
    expect(container.querySelector("#slot-layout")?.textContent).toBe("layout 1");

    root.unmount();
    container.remove();
  });
});
