// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { collectFarmEntryStylesheets } from "../nitro/entry-stylesheets";
import { startProductionServer } from "./production-server";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

const BUTTON = `"use client";
import "./button.css";
export function Button() { return <button type="button">Button</button>; }`;

/** An app whose route files and button each import a stylesheet with one class. */
async function createApp(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-entry-stylesheets-"));
  roots.push(root);
  const styles = Object.fromEntries(
    ["root", "blog", "post", "about", "button"].map((name) => [
      `src/${name}.css`,
      `.from-${name} { color: red; }`,
    ]),
  );
  for (const [file, content] of Object.entries({ ...styles, "src/button.tsx": BUTTON, ...files })) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  }
  return root;
}

function routeFile(
  stylesheet: string,
  up: string,
  options: { hydrates: boolean; layout: boolean },
) {
  return `import "${up}${stylesheet}.css";
${options.hydrates ? `import { Button } from "${up}button";\n` : ""}export default function Route(${options.layout ? "{ children }" : ""}) {
  return <div>${options.hydrates ? "<Button />" : ""}${options.layout ? "{children}" : stylesheet}</div>;
}`;
}

/** Which of these hydrate: they render a client component. `blog/` sorts before `layout.tsx`. */
function blogApp(hydrates: { root?: boolean; blog?: boolean; post?: boolean }) {
  return createApp({
    "src/app/layout.tsx": routeFile("root", "../", {
      hydrates: hydrates.root === true,
      layout: true,
    }),
    "src/app/blog/layout.tsx": routeFile("blog", "../../", {
      hydrates: hydrates.blog === true,
      layout: true,
    }),
    "src/app/blog/post/page.tsx": routeFile("post", "../../../", {
      hydrates: hydrates.post === true,
      layout: false,
    }),
    "src/app/about/page.tsx": routeFile("about", "../../", { hydrates: false, layout: false }),
  });
}

describe("the stylesheets the client entry imports", () => {
  async function collect(
    hydrates: { root?: boolean; blog?: boolean; post?: boolean },
    pages = ["about", "blog/post"],
  ) {
    const root = await blogApp(hydrates);
    const file = (name: string) => path.join(root, "src/app", name);
    const names = {
      layouts: [
        // In the order the route files are found.
        {
          modulePath: file("blog/layout.tsx"),
          directory: "/blog",
          hydrates: hydrates.blog === true,
        },
        { modulePath: file("layout.tsx"), directory: "/", hydrates: hydrates.root === true },
      ],
      pages: pages.map((page) => ({
        modulePath: file(`${page}/page.tsx`),
        directory: `/${page}`,
        hydrates: page === "blog/post" && hydrates.post === true,
      })),
    };
    return collectFarmEntryStylesheets(names.layouts, names.pages, root, {
      reactServer: false,
    }).map((stylesheet) => path.basename(stylesheet, ".css"));
  }

  it("come from the root layout down to the pages", async () => {
    expect(await collect({})).toEqual(["root", "blog", "about", "post"]);
  });

  it("include a hydrating layout's, whole, ahead of the server-only ones inside it", async () => {
    expect(await collect({ root: true })).toEqual(["root", "button", "blog", "about", "post"]);
    expect(await collect({ blog: true })).toEqual(["root", "blog", "button", "about", "post"]);
  });

  it("leave a hydrating layout with only hydrating routes inside to its own chunk", async () => {
    expect(await collect({ blog: true, post: true })).toEqual(["root", "about"]);
  });

  it("include a hydrating root layout's in any case", async () => {
    expect(await collect({ root: true, blog: true, post: true }, ["blog/post"])).toEqual([
      "root",
      "button",
    ]);
  });
});

describe("a production build", () => {
  /** The classes of the route files, in the order each of these pages links their CSS. */
  async function readLinkedClasses(
    root: string,
    serverComponents = "",
    pathnames = ["/blog/post"],
  ): Promise<string[][]> {
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    // Junctions need no Windows privilege; the type is ignored on POSIX.
    await fs.symlink(packageRoot, path.join(root, "node_modules/@farm.js/core"), "junction");
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ private: true, type: "module" }),
    );
    await fs.writeFile(
      path.join(root, "farm.config.ts"),
      `export default { images: { provider: "none" }, ${serverComponents} };`,
    );
    const config = await resolveConfig(
      { ...(await loadConfig(root, undefined, "production")), root },
      "production",
    );
    await build(config, { root, preset: "node-server" });

    const production = await startProductionServer(path.join(root, ".farm/.output/server"));
    try {
      return await Promise.all(
        pathnames.map(async (pathname) => {
          const html = await (await fetch(`${production.origin}${pathname}`)).text();
          const hrefs = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(
            (match) => match[1],
          );
          const css = await Promise.all(
            hrefs.map(async (href) => (await fetch(`${production.origin}${href}`)).text()),
          );
          return [
            ...css
              .join("\n")
              .matchAll(/\.from-(globals|root|blog|post|slot|fallback|failed|missing)\b/g),
          ].map((match) => match[1]!);
        }),
      );
    } finally {
      await production.stop();
    }
  }

  it.each([
    ["with server-only layouts", {}, undefined],
    ["with a root layout that hydrates", { root: true }, undefined],
    ["with a nested layout that hydrates", { blog: true }, undefined],
    ["in islands mode", { root: true }, "serverComponents: true,"],
  ])(
    "links a layout's styles before those of the page inside it, %s",
    async (_name, hydrates, serverComponents) => {
      const root = await blogApp(hydrates);
      expect(await readLinkedClasses(root, serverComponents)).toEqual([["root", "blog", "post"]]);
    },
    180_000,
  );

  it.each([
    ["the default engine", undefined],
    ["islands mode", "serverComponents: true,"],
  ])(
    "links the styles of server-only slots, error pages and the not-found page in %s",
    async (_name, serverComponents) => {
      const root = await blogApp({});
      const names = ["slot", "fallback", "failed", "missing"];
      const page = (name: string, up: string) =>
        routeFile(name, up, { hydrates: false, layout: false });
      for (const [file, content] of Object.entries({
        ...Object.fromEntries(
          names.map((name) => [`src/${name}.css`, `.from-${name} { color: red; }`]),
        ),
        "src/app/blog/layout.tsx": `import "../../blog.css";
export default function Blog({ children, side }) { return <div>{children}{side}</div>; }`,
        "src/app/blog/@side/post/page.tsx": page("slot", "../../../../"),
        "src/app/blog/@side/default.tsx": page("fallback", "../../../"),
        "src/app/blog/error.tsx": page("failed", "../../"),
        "src/app/not-found.tsx": page("missing", "../"),
      })) {
        await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await fs.writeFile(path.join(root, file), content);
      }
      const classes = await readLinkedClasses(root, serverComponents, ["/blog/post", "/nowhere"]);
      for (const linked of classes) {
        // A page's own styles come last, so these don't override them.
        expect(linked.slice(0, 2)).toEqual(["root", "blog"]);
        expect(linked.slice(2, -1).sort()).toEqual([...names].sort());
        expect(linked.at(-1)).toBe("post");
      }
    },
    180_000,
  );

  // The client loads these layouts' modules only when the page hydrates, on the first interaction
  // here, so their styles must come with the document.
  it.each([
    ["root", "src/app/layout.tsx"],
    ["nested", "src/app/blog/layout.tsx"],
    ["grouped root", "src/app/(site)/layout.tsx"],
  ])(
    'links the styles of a "use client" %s layout in islands mode',
    async (_name, layout) => {
      const root = await blogApp({});
      await fs.writeFile(path.join(root, "src/app/globals.css"), ".from-globals { color: red; }");
      if (layout.includes("(site)")) {
        const app = path.join(root, "src/app");
        await fs.mkdir(path.join(app, "(site)"));
        for (const entry of ["layout.tsx", "blog", "about"]) {
          await fs.rename(path.join(app, entry), path.join(app, "(site)", entry));
        }
        for (const file of [
          "layout.tsx",
          "blog/layout.tsx",
          "blog/post/page.tsx",
          "about/page.tsx",
        ]) {
          const moved = path.join(app, "(site)", file);
          await fs.writeFile(
            moved,
            (await fs.readFile(moved, "utf8")).replace('import "', 'import "../'),
          );
        }
      }
      const file = path.join(root, layout);
      await fs.writeFile(file, `"use client";\n${await fs.readFile(file, "utf8")}`);
      expect(await readLinkedClasses(root, "serverComponents: true,")).toEqual([
        ["globals", "root", "blog", "post"],
      ]);
    },
    180_000,
  );
});
