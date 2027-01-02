// @vitest-environment node

import { expect, it } from "vitest";
import { startBrowserApp } from "./browser-app";

const counter = (name: string, color: string, directory: string) => ({
  [`${directory}/src/components/${name}.tsx`]: `"use client";
import { useEffect, useState } from "react";
import styles from "./${name}.module.css";
export default function ${name}() {
  const [count, setCount] = useState(0);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <button className={styles.button} data-ready={ready} onClick={() => setCount(count + 1)}>
      ${name} {count}
    </button>
  );
}`,
  [`${directory}/src/components/${name}.module.css`]: `.button { color: ${color}; }`,
});

const FILES = {
  ...counter("Price", "rgb(1, 2, 3)", "layers/commerce"),
  ...counter("Menu", "rgb(4, 5, 6)", "node_modules/@company/admin"),
  "node_modules/@company/admin/package.json": '{ "name": "@company/admin", "type": "module" }',
  // A page of a layer uses its own component with a relative import.
  "layers/commerce/src/app/products/page.tsx": `import Price from "../../components/Price";
export default function Page() { return <main><h1>Products</h1><Price /></main>; }`,
  "src/app/layout.tsx": `import { Link } from "@farm.js/core";
export default function RootLayout({ children }) {
  return <html lang="en"><body><Link href="/products">Products</Link>{children}</body></html>;
}`,
  // Only the components of the layers need JavaScript on this page.
  "src/app/page.tsx": `import Price from "#layers/commerce/components/Price";
import Menu from "#layers/admin/components/Menu";
export default function Page() { return <main><h1>Home</h1><Price /><Menu /></main>; }`,
};

it.each([
  ["development", undefined],
  ["production", undefined],
  ["development", true],
  ["production", true],
] as const)(
  "components of layers work on a page of the app in %s (server components: %s)",
  async (mode, serverComponents) => {
    const app = await startBrowserApp(FILES, mode, serverComponents, {
      extends: ["./layers/commerce", "@company/admin"],
    });
    if (!app) return;
    const { tab, origin } = app;
    // A button is ready once the browser runs its component.
    const button = (name: string) => tab.locator('button[data-ready="true"]', { hasText: name });
    const color = (name: string) => button(name).evaluate((node) => getComputedStyle(node).color);

    await tab.goto(origin);
    await button("Price").click();
    await button("Menu").click();
    await expect.poll(() => button("Price").textContent(), { timeout: 10_000 }).toBe("Price 1");
    await expect.poll(() => button("Menu").textContent(), { timeout: 10_000 }).toBe("Menu 1");
    expect(await color("Price")).toBe("rgb(1, 2, 3)");
    expect(await color("Menu")).toBe("rgb(4, 5, 6)");

    await tab.getByRole("link", { name: "Products" }).click();
    await tab.getByRole("heading", { name: "Products" }).waitFor();
    await button("Price").click();
    await expect.poll(() => button("Price").textContent(), { timeout: 10_000 }).toBe("Price 1");
    expect(await color("Price")).toBe("rgb(1, 2, 3)");
  },
  60_000,
);
