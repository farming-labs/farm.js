import { expect, test } from "./fixtures";

test.skip(
  process.env.FARM_SERVER_COMPONENTS_MODE === "islands" ||
    process.env.FARM_SERVER_COMPONENTS_SERVER === "dev",
  "the pages an RSC build prerenders",
);

// The build renders these one after another. The first one is also the first to use the client
// components of the layout, whose modules are not loaded yet.
test("every prerendered page links the stylesheet of its client components", async ({
  request,
}) => {
  const linked: Record<string, boolean> = {};
  const pages = ["/next/prerendered", "/static/a", "/static/b", "/static-action/form"];
  for (const page of pages) {
    const html = await (await request.get(page)).text();
    // What React writes when it reads a client component's module as it renders.
    linked[page] = /<link rel="stylesheet"[^>]+data-precedence="vite-rsc\/client-reference"/.test(
      html,
    );
  }
  expect(linked).toEqual(Object.fromEntries(pages.map((page) => [page, true])));
});
