// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";

/**
 * A page fetched ahead (or visited) before a change does not show it. Each button adds an item on
 * the server; the list, which its link fetched with the page, has to show it.
 */
const files = (islands: boolean, items: string) => ({
  ...(islands
    ? {
        "src/actions/items.ts": `"use server";
import { redirect } from "@farm.js/core";
const add = () => { ${items} = (${items} ?? 0) + 1; };
export async function save() { add(); }
export async function saveAndLeave() { add(); redirect("/list"); }
export async function saveAndFail() { add(); throw new Error("expected"); }`,
      }
    : {}),
  "src/app/api/items/route.ts": `export const POST = async () => {
  ${items} = (${items} ?? 0) + 1;
  return Response.json({});
};`,
  "src/components/change.tsx": `"use client";
import { useRouter } from "@farm.js/core/navigation";
import { createApiClients } from "@farm.js/core/api/client";
import { apiRoutes } from "../lib/api.generated";
${islands ? `import { save, saveAndFail, saveAndLeave } from "../actions/items";` : ""}
const { apiClient } = createApiClients({ routes: apiRoutes });
export function Change() {
  const router = useRouter();
  const changes = {
    "call the API": async () => { await apiClient.items.post(); router.push("/list"); },
    "refresh the page": async () => {
      await fetch("/api/items", { method: "POST" });
      await router.refresh();
      router.push("/list");
    },
    ${
      islands
        ? `"call an action": async () => { await save(); router.push("/list"); },
    "follow a redirect": () => saveAndLeave(),
    "see it fail": () => saveAndFail().catch(() => router.push("/list")),`
        : ""
    }
  };
  return Object.entries(changes).map(([name, run]) =>
    <button key={name} onClick={() => void run()}>{name}</button>);
}`,
  "src/app/layout.tsx": `import { Link } from "@farm.js/core";
export default function RootLayout({ children }) {
  return <html lang="en"><body><Link href="/list">list</Link>{children}</body></html>;
}`,
  "src/app/page.tsx": `import { Change } from "../components/change";
export const dynamic = "force-dynamic";
export default async function Page() { return <main><Change /></main>; }`,
  "src/app/list/page.tsx": `export const dynamic = "force-dynamic";
export default async function Page() { return <output>{String(${items} ?? 0)}</output>; }`,
});

it.each([
  ["development", false],
  ["development", true],
  ["production", false],
  ["production", true],
] as const)(
  "shows what a change did on a page fetched before it (%s, islands: %s)",
  async (mode, islands) => {
    // The apps of `farm dev` run in this process, so each counts its own items.
    const items = `globalThis["items of ${mode} ${islands}"]`;
    const app = await startBrowserApp(files(islands, items), mode, islands);
    if (!app) return;
    const { tab, origin, documents } = app;
    const fetchesList = (request: { url(): string; resourceType(): string }) =>
      request.resourceType() === "fetch" && decodeURIComponent(request.url()).includes("/list");
    const changes = ["call the API", "refresh the page"];
    if (islands) changes.push("call an action", "follow a redirect", "see it fail");
    for (const [index, change] of changes.entries()) {
      // From here on, a fetch of the list is one of this page, not of the page before.
      await tab.goto(`${origin}/`, { waitUntil: "commit" });
      const fetchedAhead = tab.waitForEvent("requestfinished", { predicate: fetchesList });
      await tab.waitForLoadState("load");
      // A built app in islands mode fetches pages ahead once a link is hovered.
      await tab.getByRole("link", { name: "list" }).hover();
      await fetchedAhead;
      documents.length = 0;
      await tab.getByRole("button", { name: change }).click();
      await expect
        .poll(() => tab.locator("output").allInnerTexts(), { timeout: 10_000, message: change })
        .toHaveLength(1);
      expect([change, await tab.locator("output").innerText()]).toEqual([change, `${index + 1}`]);
      expect(documents).toEqual([]);
    }
  },
  120_000,
);
