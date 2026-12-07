import { describe, expect, it } from "vitest";
import { extractStaticRouteModuleConfig } from "../routing/static-route-config";

describe("extractStaticRouteModuleConfig", () => {
  it("resolves plain pages without config keywords without falling back", () => {
    const result = extractStaticRouteModuleConfig(
      "/app/src/app/about/page.tsx",
      `export default function AboutPage() {
        return <main><h1>About</h1></main>;
      }`,
    );

    expect(result).toEqual({
      status: "resolved",
      config: {},
      hasStaticPathsExport: false,
    });
  });

  it("extracts literal runtime, regions, maxDuration, ssg, ppr, experimental_ppr, revalidate, and dynamic exports", () => {
    const result = extractStaticRouteModuleConfig(
      "/app/src/app/blog/page.tsx",
      `
      const DEFAULT_TTL = 60 as const;
      export const runtime = "edge" as const;
      export const regions = ["iad1", "sfo1"] as const;
      export const maxDuration = 30;
      export const ssg = true;
      export const ppr = false;
      export const experimental_ppr = true;
      export const revalidate = DEFAULT_TTL;
      export const dynamic = "force-static" satisfies string;
      export default function Blog() { return null; }
      `,
    );

    expect(result).toEqual({
      status: "resolved",
      config: {
        runtime: "edge",
        regions: ["iad1", "sfo1"],
        maxDuration: 30,
        ssg: true,
        ppr: false,
        experimental_ppr: true,
        revalidate: 60,
        dynamic: "force-static",
      },
      hasStaticPathsExport: false,
    });
  });

  it("extracts negative/boolean revalidate values and template literal strings", () => {
    const result = extractStaticRouteModuleConfig(
      "/app/src/app/news/page.ts",
      `
      export const runtime = \`nodejs\`;
      export const revalidate = false;
      export const regions = "fra1";
      `,
    );

    expect(result).toEqual({
      status: "resolved",
      config: {
        runtime: "nodejs",
        revalidate: false,
        regions: "fra1",
      },
      hasStaticPathsExport: false,
    });
  });

  it("marks hasStaticPathsExport when getStaticPaths or generateStaticParams is exported", () => {
    const withGetStaticPaths = extractStaticRouteModuleConfig(
      "/app/src/app/posts/[slug]/page.tsx",
      `
      export const ssg = true;
      export async function getStaticPaths() {
        return [{ slug: "hello" }];
      }
      export default function Post() { return null; }
      `,
    );
    expect(withGetStaticPaths).toEqual({
      status: "resolved",
      config: { ssg: true },
      hasStaticPathsExport: true,
    });

    const withGenerateStaticParams = extractStaticRouteModuleConfig(
      "/app/src/app/docs/[id]/page.tsx",
      `
      export const generateStaticParams = async () => [{ id: "1" }];
      export default function Doc() { return null; }
      `,
    );
    expect(withGenerateStaticParams).toEqual({
      status: "resolved",
      config: {},
      hasStaticPathsExport: true,
    });
  });

  it("extracts route config exports from markdown and mdx bodies while ignoring fenced blocks", () => {
    const mdx = extractStaticRouteModuleConfig(
      "/app/src/app/docs/intro/page.mdx",
      `---
title: Intro
---

export const ssg = true;
export const revalidate = 120;
export const dynamic = "force-static";

\`\`\`ts
export const dynamic = "force-dynamic";
\`\`\`

# Intro
`,
    );

    expect(mdx.status).toBe("resolved");
    if (mdx.status === "resolved") {
      expect(mdx.config.ssg).toBe(true);
      expect(mdx.config.revalidate).toBe(120);
      expect(mdx.config.dynamic).toBe("force-static");
      expect(mdx.hasStaticPathsExport).toBe(false);
    }
  });

  it("falls back for dynamic expressions, env reads, re-exports, CommonJS, and non-const exports", () => {
    const cases = [
      `export const revalidate = Number(process.env.TTL ?? 60);`,
      `export const runtime = getRuntime();`,
      `export { runtime } from "./shared-config";`,
      `export * from "./shared-config";`,
      `export let revalidate = 60; revalidate = 10;`,
      `module.exports = { runtime: "edge" };`,
      `export const regions = [...baseRegions];`,
      `export const runtime = \u0072untime;`,
    ];

    for (const source of cases) {
      expect(extractStaticRouteModuleConfig("/app/src/app/page.tsx", source)).toEqual({
        status: "fallback",
      });
    }
  });

  it("falls back for exports whose value only loading the module gives", () => {
    const sources = [
      // TypeScript import-equals, namespace and enum exports.
      "namespace P { export const v = 30 }\nexport import revalidate = P.v;\nexport default () => null;",
      "namespace P { export const list = () => [] }\nexport import getStaticPaths = P.list;\nexport default () => null;",
      "export namespace dynamic { export const mode = 1 }\nexport default () => null;",
      "export enum ssg { On }\nexport default () => null;",
      // A const read before its declaration throws when the module loads.
      "export const revalidate = X;\nconst X = 5;\nexport default () => null;",
    ];
    for (const source of sources) {
      expect(extractStaticRouteModuleConfig("/app/src/app/page.tsx", source), source).toEqual({
        status: "fallback",
      });
    }
  });

  it("reads export names spelled with escapes", () => {
    for (const [source, config] of [
      ['const x = 0;\nexport { x as "re\\x76alidate" };', { revalidate: 0 }],
      ['const x = "force-static";\nexport { x as "dyn\\\namic" };', { dynamic: "force-static" }],
      ['const x = "force-static";\nexport { x as "dyn\\amic" };', { dynamic: "force-static" }],
    ] as const) {
      expect(
        extractStaticRouteModuleConfig(
          "/app/src/app/page.ts",
          `${source}\nexport default () => null;`,
        ),
        source,
      ).toEqual({ status: "resolved", config, hasStaticPathsExport: false });
    }
  });

  it("reads a module's own undefined", () => {
    expect(
      extractStaticRouteModuleConfig(
        "/app/src/app/page.ts",
        "const undefined = 5;\nexport const revalidate = undefined;\nexport default () => null;",
      ),
    ).toEqual({ status: "resolved", config: { revalidate: 5 }, hasStaticPathsExport: false });
  });

  it("falls back for unsupported file extensions and syntax errors", () => {
    expect(
      extractStaticRouteModuleConfig("/app/src/app/page.vue", `<template><div/></template>`),
    ).toEqual({ status: "fallback" });

    expect(
      extractStaticRouteModuleConfig("/app/src/app/page.tsx", `export const runtime = (`),
    ).toEqual({ status: "fallback" });
  });
});
