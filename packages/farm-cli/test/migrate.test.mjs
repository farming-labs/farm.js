import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  createFrameworkMigrationPlan,
  generateFarmArtifacts,
  inspectFrameworkMigrations,
  migrateFarm,
} = require("../dist/index.js");
const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");

test("runs one-shot migration commands", async () => {
  const root = await createTempProject();

  try {
    await migrateFarm({
      root,
      commands: [nodeCommand("require('node:fs').writeFileSync('migrated.txt', 'ok')")],
    });

    assert.equal(await readFile(path.join(root, "migrated.txt"), "utf8"), "ok");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prints migration commands without running them in dry-run mode", async () => {
  const root = await createTempProject();

  try {
    await migrateFarm({
      root,
      dryRun: true,
      commands: [nodeCommand("require('node:fs').writeFileSync('dry-run.txt', 'nope')")],
    });

    await assert.rejects(() => readFile(path.join(root, "dry-run.txt"), "utf8"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("loads migration commands from farm.config", async () => {
  const root = await createTempProject();
  const command = nodeCommand(
    "require('node:fs').writeFileSync('configured.txt', process.env.FARM_MIGRATION_VALUE)",
  );

  try {
    await writeFile(
      path.join(root, "farm.config.mjs"),
      `export default {
  migrations: {
    commands: [
      {
        name: "configured migration",
        command: ${JSON.stringify(command)},
        env: {
          FARM_MIGRATION_VALUE: "configured",
        },
      },
    ],
  },
};
`,
      "utf8",
    );

    await migrateFarm({ root });

    assert.equal(await readFile(path.join(root, "configured.txt"), "utf8"), "configured");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("generates route and API types", async () => {
  const root = await createTempProject();

  try {
    await mkdir(path.join(root, "src", "app", "about"), { recursive: true });
    await mkdir(path.join(root, "src", "app", "api", "hello"), { recursive: true });
    await writeFile(
      path.join(root, "src", "app", "page.tsx"),
      "export default function Home() { return null; }\n",
      "utf8",
    );
    await writeFile(
      path.join(root, "src", "app", "about", "page.tsx"),
      "export default function About() { return null; }\n",
      "utf8",
    );
    await writeFile(
      path.join(root, "src", "app", "api", "hello", "route.ts"),
      "export const POST = async () => Response.json({ ok: true });\n",
      "utf8",
    );

    await generateFarmArtifacts({ root });

    const routeTypes = await readFile(path.join(root, "src", "farm.d.ts"), "utf8");
    const apiTypes = await readFile(path.join(root, "src", "lib", "api.generated.ts"), "utf8");

    assert.ok(routeTypes.includes('"/about"'));
    assert.ok(apiTypes.includes("hello: {"));
    assert.ok(apiTypes.includes("post: typeof POST_hello;"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("generates typed i18n declarations", async () => {
  const root = await createTempProject();

  try {
    await mkdir(path.join(root, "src", "app"), { recursive: true });
    await mkdir(path.join(root, "src", "messages"), { recursive: true });
    await writeFile(
      path.join(root, "farm.config.mjs"),
      `export default {
  i18n: {
    locales: ["en", "fr"],
    defaultLocale: "en",
    strict: true,
  },
};
`,
      "utf8",
    );
    await writeFile(
      path.join(root, "src", "app", "page.tsx"),
      "export default function Home() { return null; }\n",
      "utf8",
    );
    await writeFile(
      path.join(root, "src", "messages", "en.json"),
      JSON.stringify({
        home: {
          welcome: "Welcome, {name}!",
          items: "{count, plural, one {# item} other {# items}}",
        },
      }),
      "utf8",
    );
    await writeFile(
      path.join(root, "src", "messages", "fr.json"),
      JSON.stringify({
        home: {
          welcome: "Bienvenue, {name} !",
          items: "{count, plural, one {# article} other {# articles}}",
        },
      }),
      "utf8",
    );

    await generateFarmArtifacts({ root });

    const i18nTypes = await readFile(path.join(root, "src", "farm.d.ts"), "utf8");
    assert.ok(i18nTypes.includes('"fr": true'));
    assert.ok(i18nTypes.includes('"home.welcome": { "name": string }'));
    assert.ok(i18nTypes.includes('"home.items": { "count": number }'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runs farm migrate through the CLI", async () => {
  const root = await createTempProject();

  try {
    const { stdout } = await execFileAsync(process.execPath, [
      cliBin,
      "migrate",
      "--root",
      root,
      "--command",
      nodeCommand("require('node:fs').writeFileSync('cli.txt', 'cli-ok')"),
    ]);

    assert.match(stdout, /Ran 1 migration command successfully/);
    assert.equal(await readFile(path.join(root, "cli.txt"), "utf8"), "cli-ok");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("inspects framework migration sources", async () => {
  const root = await createTempProject({
    dependencies: {
      next: "latest",
      "@tanstack/react-router": "latest",
    },
  });

  try {
    await mkdir(path.join(root, "app"), { recursive: true });
    await mkdir(path.join(root, "src", "routes"), { recursive: true });

    const detections = await inspectFrameworkMigrations(root);

    assert.ok(detections.some((entry) => entry.source === "next"));
    assert.ok(detections.some((entry) => entry.source === "tanstack"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runs framework migration inspection through the CLI", async () => {
  const root = await createTempProject({
    dependencies: {
      next: "latest",
    },
  });

  try {
    await mkdir(path.join(root, "app"), { recursive: true });

    const { stdout } = await execFileAsync(process.execPath, [
      cliBin,
      "migrate",
      "inspect",
      "--root",
      root,
    ]);

    assert.match(stdout, /next: \d+% confidence/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prepares and applies a code-first Next app migration", async () => {
  const root = await createTempProject({
    scripts: {
      dev: "next dev",
      build: "next build",
      start: "next start",
    },
    dependencies: {
      next: "latest",
      react: "latest",
      "react-dom": "latest",
    },
  });

  try {
    await mkdir(path.join(root, "app", "about"), { recursive: true });
    await writeFile(
      path.join(root, "app", "about", "page.tsx"),
      `import FarmLink from "next/link";
import { redirect, usePathname } from "next/navigation";
import { cookies, headers } from "next/headers";

export default function AboutPage() {
  if (cookies().has("session")) redirect("/dashboard");
  const pathname = usePathname();
  headers().get("x-demo");
  return <FarmLink href="/">Home</FarmLink>;
}
`,
      "utf8",
    );

    const dryRunPlan = await createFrameworkMigrationPlan(root, "next");
    assert.ok(
      dryRunPlan.operations.some((operation) => operation.description.includes("Copy Next")),
    );
    await assert.rejects(() =>
      readFile(path.join(root, "src", "app", "about", "page.tsx"), "utf8"),
    );

    await migrateFarm({ root, source: "next", write: true });

    const page = await readFile(path.join(root, "src", "app", "about", "page.tsx"), "utf8");
    assert.match(page, /import \{ Link as FarmLink \} from "@farm.js\/core\/client";/);
    assert.match(page, /from "@farm.js\/core\/navigation";/);
    assert.match(page, /from "@farm.js\/core\/headers";/);
    assert.doesNotMatch(page, /from "next\//);
    const farmConfig = await readFile(path.join(root, "farm.config.ts"), "utf8");
    assert.match(farmConfig, /defineConfig/);
    assert.doesNotMatch(farmConfig, /defineFarmConfig/);
    assert.doesNotMatch(farmConfig, /srcDir/);

    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    assert.equal(packageJson.scripts.dev, "farm dev");
    assert.equal(packageJson.scripts.build, "farm build");
    assert.equal(packageJson.scripts.start, "node .farm/.output/server/index.mjs");
    assert.equal(packageJson.dependencies["@farm.js/core"], "latest");
    assert.equal(packageJson.devDependencies["@farm.js/cli"], "latest");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("copies a Next app's icons to public and its images and fonts to src/app", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  // Not valid UTF-8, so a copy through text would change it.
  const bytes = Buffer.from([0x89, 0x50, 0xff, 0xfe, 0x00, 0xc3, 0x28]);

  try {
    await mkdir(path.join(root, "app", "fonts"), { recursive: true });
    await mkdir(path.join(root, "app", "blog"), { recursive: true });
    await writeFile(
      path.join(root, "app", "page.tsx"),
      `import hero from "./hero.png";\n\nexport default () => <img src={hero.src} />;\n`,
    );
    const binaryFiles = {
      "app/favicon.ico": "public/favicon.ico",
      "app/icon.svg": "public/icon.svg",
      "app/apple-icon.png": "public/apple-icon.png",
      "app/hero.png": "src/app/hero.png",
      "app/opengraph-image.png": "src/app/opengraph-image.png",
      "app/fonts/geist.woff2": "src/app/fonts/geist.woff2",
      // Next.js reads icon.png here as the icon of /blog only.
      "app/blog/icon.png": "src/app/blog/icon.png",
    };
    for (const file of Object.keys(binaryFiles)) await writeFile(path.join(root, file), bytes);
    await writeFile(path.join(root, "app", ".DS_Store"), bytes);
    await writeFile(path.join(root, "app", "robots.txt"), "User-agent: *\n");
    await writeFile(path.join(root, "app", "manifest.json"), "{}\n");
    await mkdir(path.join(root, "public"));
    await writeFile(path.join(root, "public", "robots.txt"), "User-agent: mine\n");

    const plan = await createFrameworkMigrationPlan(root, "next");
    assert.deepEqual(
      plan.manual.filter((note) => /favicon|icon|hero|geist/.test(note)),
      [
        'Add icons: { icon: ["/favicon.ico","/icon.svg"], apple: "/apple-icon.png" } and manifest: "/manifest.json" to the metadata in src/app/layout; Farm.js serves these files from public/ but does not link them by itself.',
        "Review app/blog/icon.png; Farm.js does not read this file name in a route folder. Move it to public/ and name it in that route's metadata.",
      ],
    );

    await migrateFarm({ root, source: "next", write: true });

    for (const target of Object.values(binaryFiles)) {
      assert.deepEqual(await readFile(path.join(root, target)), bytes, target);
    }
    assert.equal(await readFile(path.join(root, "public", "manifest.json"), "utf8"), "{}\n");
    // A file that public/ already has stays as it is.
    assert.equal(
      await readFile(path.join(root, "public", "robots.txt"), "utf8"),
      "User-agent: mine\n",
    );
    for (const file of ["favicon.ico", "icon.svg", "robots.txt", "manifest.json", ".DS_Store"]) {
      assert.equal(existsSync(path.join(root, "src", "app", file)), false, file);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("points shadcn/ui at the stylesheet that a Next migration moves", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  const config = `{
  "style": "new-york",
  "tailwind": { "css": "app/globals.css", "baseColor": "neutral" },
  "aliases": { "components": "@/components", "utils": "@/lib/utils" }
}
`;

  try {
    await mkdir(path.join(root, "app"));
    await writeFile(path.join(root, "app", "page.tsx"), "export default () => null;\n");
    await writeFile(path.join(root, "components.json"), config);

    await migrateFarm({ root, source: "next", write: true });

    assert.equal(
      await readFile(path.join(root, "components.json"), "utf8"),
      config.replace("app/globals.css", "src/app/globals.css"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("copies only the icons of a Next app that already uses src/app", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });

  try {
    await mkdir(path.join(root, "src", "app"), { recursive: true });
    await writeFile(path.join(root, "src", "app", "favicon.ico"), "icon");
    await writeFile(path.join(root, "src", "app", "hero.png"), "hero");

    const plan = await createFrameworkMigrationPlan(root, "next");
    assert.deepEqual(
      plan.operations.filter(({ kind }) => kind === "copy-file").map((item) => item.description),
      ["Copy src/app/favicon.ico to public/favicon.ico"],
    );
    // Farm.js links public/favicon.ico by itself, and hero.png is in its place.
    assert.deepEqual(
      plan.manual.filter((note) => /favicon|hero/.test(note)),
      [],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rewrites Next imports in shared code outside the App Router", async () => {
  const root = await createTempProject({
    scripts: { dev: "next dev", build: "next build" },
    dependencies: { next: "latest", react: "latest", "react-dom": "latest" },
  });

  try {
    await mkdir(path.join(root, "app"), { recursive: true });
    await mkdir(path.join(root, "components"), { recursive: true });
    await mkdir(path.join(root, "content"), { recursive: true });
    await writeFile(
      path.join(root, "app", "page.tsx"),
      `import { Nav } from "@/components/nav";\nexport default function Home() {\n  return <Nav />;\n}\n`,
      "utf8",
    );
    await writeFile(
      path.join(root, "components", "nav.tsx"),
      `import Link from "next/link";\nimport Image from "next/image";\nimport { usePathname } from "next/navigation";\n\nexport function Nav() {\n  usePathname();\n  return <Link href="/"><Image alt="" src="/a.png" width={1} height={1} priority /></Link>;\n}\n`,
      "utf8",
    );
    // A docs page that shows Next.js code stays as written.
    const guide = '```tsx\nimport Link from "next/link";\n```\n';
    await writeFile(path.join(root, "content", "guide.mdx"), guide, "utf8");
    await writeFile(
      path.join(root, "tsconfig.json"),
      // Next's generated tsconfig: the "include" globs follow the "@/*" alias.
      `{\n  // Next's default alias\n  "compilerOptions": { "paths": { "@/*": ["./*"] } },\n  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx"],\n}\n`,
      "utf8",
    );
    await writeFile(path.join(root, "next.config.ts"), "export default {};\n", "utf8");

    const plan = await createFrameworkMigrationPlan(root, "next");
    assert.ok(
      plan.manual.some((note) => note.includes("components/nav.tsx; rename the priority prop")),
    );
    const config = plan.operations.find(({ path: file }) => file.endsWith("farm.config.ts"));
    assert.match(config.content, /alias: \{\s+"@": import\.meta\.dirname,\s+\},/);
    assert.ok(plan.manual.some((note) => note.includes("next.config.*")));

    await migrateFarm({ root, source: "next", write: true });

    const nav = await readFile(path.join(root, "components", "nav.tsx"), "utf8");
    assert.match(nav, /import \{ Link \} from "@farm.js\/core\/client";/);
    assert.match(nav, /from "@farm.js\/core\/navigation";/);
    assert.match(nav, /import Image from "@farm.js\/core\/image";/);
    assert.equal(await readFile(path.join(root, "content", "guide.mdx"), "utf8"), guide);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rewrites next/font/local to Farm.js's localFont", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  const kept = `import localFont from "next/font/local";

export const old = localFont({ src: "./old.woff2", adjustFontFallback: "Times New Roman" });
`;

  try {
    await mkdir(path.join(root, "app"));
    await mkdir(path.join(root, "lib"));
    await writeFile(
      path.join(root, "app", "layout.tsx"),
      `import localFont from "next/font/local";

const geistSans = localFont({
  src: "./fonts/geist.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
});
const brand = localFont({ src: "../public/brand.woff2", adjustFontFallback: false });

export default function Layout({ children }) {
  return <html className={geistSans.variable + brand.className}>{children}</html>;
}
`,
    );
    await writeFile(
      path.join(root, "lib", "fonts.ts"),
      `import loadFont from 'next/font/local'

export const serif = loadFont({
  src: [
    { path: 'serif/regular.woff2', weight: '400', style: 'normal' },
    { path: '../app/fonts/bold.woff2', weight: '700' },
  ],
  adjustFontFallback: false,
  display: 'swap',
})
`,
    );
    await writeFile(path.join(root, "lib", "old.ts"), kept);

    const plan = await createFrameworkMigrationPlan(root, "next");
    assert.deepEqual(
      plan.manual.filter((note) => note.includes("next/font")),
      ["Review lib/old.ts; it still imports next/font/local."],
    );
    await migrateFarm({ root, source: "next", write: true });

    assert.equal(
      await readFile(path.join(root, "src", "app", "layout.tsx"), "utf8"),
      `import { localFont } from "@farm.js/core/font";

const geistSans = localFont({
  family: "geistSans",
  src: "./fonts/geist.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
});
const brand = localFont({ family: "brand", src: "../../public/brand.woff2" });

export default function Layout({ children }) {
  return <html className={geistSans.variable + brand.className}>{children}</html>;
}
`,
    );
    // Next.js reads a src without a leading dot from the folder of the file.
    assert.equal(
      await readFile(path.join(root, "lib", "fonts.ts"), "utf8"),
      `import { localFont as loadFont } from "@farm.js/core/font"

export const serif = loadFont({
  family: "serif",
  src: [
    { path: './serif/regular.woff2', weight: '400', style: 'normal' },
    { path: '../src/app/fonts/bold.woff2', weight: '700' },
  ],
  display: 'swap',
})
`,
    );
    assert.equal(await readFile(path.join(root, "lib", "old.ts"), "utf8"), kept);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("leaves Next imports Farm does not export in place and names them", async () => {
  const root = await createTempProject({
    dependencies: { next: "latest", react: "latest", "react-dom": "latest" },
  });

  try {
    await mkdir(path.join(root, "app"), { recursive: true });
    const page = `import { useParams, usePathname } from "next/navigation";
import { redirect, RedirectType } from "next/navigation";
import {
  notFound,
  useRouter as useAppRouter,
  type FarmRedirectStatus,
} from "next/navigation";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { useSelectedLayoutSegment as useSegment } from "next/navigation";
import * as navigation from "next/navigation";
import { cookies, draftMode } from "next/headers";
import { headers } from "next/headers";
export { useSearchParams } from "next/navigation";
export * from "next/headers";
const loadImage = () => import("next/image");
const router = require("next/router");

export default function Page() {
  return null;
}
`;
    await writeFile(path.join(root, "app", "page.tsx"), page, "utf8");

    const plan = await createFrameworkMigrationPlan(root, "next");
    const notes = plan.manual.filter((note) => note.startsWith("Review page.tsx;"));
    for (const expected of [
      "it still imports next/navigation because @farm.js/core/navigation does not export useParams.",
      "it still imports next/navigation because @farm.js/core/navigation does not export RedirectType.",
      "it still imports next/navigation because @farm.js/core/navigation does not export ReadonlyURLSearchParams.",
      "it still imports next/navigation because @farm.js/core/navigation does not export useSelectedLayoutSegment.",
      "it still imports next/navigation because @farm.js/core/navigation does not export every name (*).",
      "it still imports next/headers because @farm.js/core/headers does not export draftMode.",
      "it still imports next/headers because @farm.js/core/headers does not export every name (*).",
      "it loads next/image with import(), which the migration does not rewrite.",
      "it loads next/router with require(), which the migration does not rewrite.",
    ]) {
      assert.ok(
        notes.some((note) => note.endsWith(expected)),
        `missing note: ${expected}\n${notes.join("\n")}`,
      );
    }
    assert.equal(notes.length, 9, notes.join("\n"));

    await migrateFarm({ root, source: "next", write: true });

    const migrated = await readFile(path.join(root, "src", "app", "page.tsx"), "utf8");
    // Supported imports move to Farm; the rest stay as written instead of breaking the build.
    for (const statement of [
      `import { useParams, usePathname } from "next/navigation";`,
      `import { redirect, RedirectType } from "next/navigation";`,
      `import type { ReadonlyURLSearchParams } from "next/navigation";`,
      `import { useSelectedLayoutSegment as useSegment } from "next/navigation";`,
      `import * as navigation from "next/navigation";`,
      `import { cookies, draftMode } from "next/headers";`,
      `export * from "next/headers";`,
      `const loadImage = () => import("next/image");`,
      `const router = require("next/router");`,
      `import {\n  notFound,\n  useRouter as useAppRouter,\n  type FarmRedirectStatus,\n} from "@farm.js/core/navigation";`,
      `import { headers } from "@farm.js/core/headers";`,
      `export { useSearchParams } from "@farm.js/core/navigation";`,
    ]) {
      assert.ok(migrated.includes(statement), `missing: ${statement}\n${migrated}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rewrites the next, next/cache, and next/image names that core shares", async () => {
  const ts = require("typescript");
  const sourceDir = path.resolve(testDir, "../../farm/src");
  // The names a module exports, through `export * from "./x"` as well.
  const exportedNames = async (entry) => {
    const file = ts.createSourceFile(
      entry,
      await readFile(path.join(sourceDir, entry), "utf8"),
      ts.ScriptTarget.Latest,
    );
    const names = [];
    for (const statement of file.statements) {
      if (ts.isExportAssignment(statement)) names.push("default");
      else if (ts.isExportDeclaration(statement) && statement.exportClause) {
        names.push(...statement.exportClause.elements.map((element) => element.name.text));
      } else if (ts.isExportDeclaration(statement)) {
        const target = statement.moduleSpecifier.text.replace("./", "");
        if (existsSync(path.join(sourceDir, `${target}.ts`))) {
          names.push(...(await exportedNames(`${target}.ts`)));
        }
      } else if (
        statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
        statement.name
      ) {
        names.push(statement.name.text);
      }
    }
    return names;
  };

  const root = await createTempProject({ dependencies: { next: "latest" } });
  try {
    await mkdir(path.join(root, "app"), { recursive: true });
    await writeFile(
      path.join(root, "next.config.ts"),
      `import type { NextConfig } from "next";\nexport default {} satisfies NextConfig;\n`,
      "utf8",
    );
    const imports = [
      ["next", "@farm.js/core", "index.ts", ["Metadata", "MetadataRoute", "Viewport"]],
      [
        "next/cache",
        "@farm.js/core/cache",
        "cache.ts",
        ["revalidatePath", "revalidateTag", "unstable_cache", "updateTag"],
      ],
      [
        "next/image",
        "@farm.js/core/image",
        "image.tsx",
        ["default", "ImageProps", "StaticImageData", "getImageProps"],
      ],
    ];
    const page = (rewritten) =>
      [
        ...imports.map(([from, to, , names]) => {
          const named = names.filter((name) => name !== "default").join(", ");
          return `import ${names.includes("default") ? "Image, " : ""}{ ${named} } from "${rewritten ? to : from}";`;
        }),
        // Names only Next.js has keep their import, and the plan names them.
        `import type { Metadata as M, ResolvingMetadata } from "next";`,
        `import { revalidateTag as tag, cacheLife } from "next/cache";`,
        `import NextAuth from "next-auth";`,
        `export default () => <Image fill src="/a.png" alt="a priority image" />;`,
        "",
      ].join("\n");
    await writeFile(path.join(root, "app", "page.tsx"), page(false), "utf8");

    for (const [, target, entry, names] of imports) {
      const exported = await exportedNames(entry);
      for (const name of names) assert.ok(exported.includes(name), `${target} exports ${name}`);
    }

    const plan = await createFrameworkMigrationPlan(root, "next");
    assert.deepEqual(plan.manual, [
      "Review page.tsx; it still imports next because @farm.js/core does not export ResolvingMetadata.",
      "Review page.tsx; it still imports next/cache because @farm.js/core/cache does not export cacheLife.",
      "Review next.config.* and move equivalent settings into farm.config.ts or Vite config.",
    ]);

    await migrateFarm({ root, source: "next", write: true });
    assert.equal(await readFile(path.join(root, "src", "app", "page.tsx"), "utf8"), page(true));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function writeProject(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content, "utf8");
  }
}

async function createNextProject(files) {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  await writeProject(root, files);
  return root;
}

test("keeps relative paths working in the files a Next migration moves", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  try {
    await writeProject(root, {
      "app/layout.tsx": `import "./globals.css";
import { Nav } from "../components/nav";
export { metadata } from '../lib/metadata';
const chart = () => import("../components/chart");
const data = require("../data.json");
const font = new URL("../fonts/inter.woff2?url", import.meta.url);
const api = new URL("../v1", base);
`,
      "app/(shop)/cart/page.tsx": `import { Provider } from "../../provider";
import { Button } from "../../../components";
import * as root from "../../..";
`,
      "app/globals.css": `@import "tailwindcss";
@import "../styles/base.css";
@source not "../legacy/**/*.tsx";
body { background: url(../public/bg.png); mask: url("./mask.svg"); }
`,
      "app/guide/page.mdx": `import { Note } from "../../components/note"

\`\`\`tsx
import { Nav } from "../components/nav";
\`\`\`
`,
      "components/nav.tsx": `import { useCart } from "../app/provider";
import { cn } from "./cn";
`,
      "middleware.ts": `import { auth } from "./lib/auth";
import { rules } from "./app/rules";
export function middleware() { return auth(rules); }
`,
    });
    await migrateFarm({ root, source: "next", write: true });

    const read = (name) => readFile(path.join(root, name), "utf8");
    assert.equal(
      await read("src/app/layout.tsx"),
      `import "./globals.css";
import { Nav } from "../../components/nav";
export { metadata } from '../../lib/metadata';
const chart = () => import("../../components/chart");
const data = require("../../data.json");
const font = new URL("../../fonts/inter.woff2?url", import.meta.url);
const api = new URL("../v1", base);
`,
    );
    assert.equal(
      await read("src/app/(shop)/cart/page.tsx"),
      `import { Provider } from "../../provider";
import { Button } from "../../../../components";
import * as root from "../../../..";
`,
    );
    assert.equal(
      await read("src/app/globals.css"),
      `@import "tailwindcss";
@import "../../styles/base.css";
@source not "../../legacy/**/*.tsx";
body { background: url(../../public/bg.png); mask: url("./mask.svg"); }
`,
    );
    assert.equal(
      await read("src/app/guide/page.mdx"),
      `import { Note } from "../../../components/note"

\`\`\`tsx
import { Nav } from "../components/nav";
\`\`\`
`,
    );
    // A shared file and the pages have to load the same copy of a module, or its state splits.
    assert.equal(
      await read("components/nav.tsx"),
      `import { useCart } from "../src/app/provider";
import { cn } from "./cn";
`,
    );
    assert.match(
      await read("src/app/middleware.ts"),
      /from "\.\.\/\.\.\/lib\/auth";\nimport \{ rules \} from "\.\/rules";/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("leaves relative paths alone in a Next app that already uses src/app", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  const page = `import Link from "next/link";\nimport { Nav } from "../components/nav";\n`;
  try {
    await writeProject(root, {
      "src/app/page.tsx": page,
      "src/components/nav.tsx": `import { useCart } from "../app/provider";\n`,
    });
    await migrateFarm({ root, source: "next", write: true });
    assert.match(
      await readFile(path.join(root, "src/app/page.tsx"), "utf8"),
      /from "\.\.\/components\/nav";/,
    );
    assert.equal(
      await readFile(path.join(root, "src/components/nav.tsx"), "utf8"),
      `import { useCart } from "../app/provider";\n`,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps relative imports working in TanStack pages and names what needs its router", async () => {
  const root = await createTempProject({ dependencies: { "@tanstack/react-router": "latest" } });
  try {
    await writeProject(root, {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import type { LinkProps } from "@tanstack/react-router";
import { Card } from "../components/card";
export const Route = createFileRoute("/")({ component: Home });
function Home() { return <Card />; }
`,
      "src/routes/posts.$postId.tsx": `import { createFileRoute, Link as A, useNavigate, type LinkProps } from "@tanstack/react-router";
import { getPost } from "../lib/posts";
import { Table } from "./posts/-components/table";
export const Route = createFileRoute("/posts/$postId")({ component: Post });
function Post() { return <Table />; }
`,
      "src/routes/posts/-components/table.tsx": `import { Link } from "@tanstack/react-router";\n`,
      "src/components/card.tsx": `import * as Router from "@tanstack/react-router";\n`,
      "src/lib/posts.ts": `import { createServerFn } from "@tanstack/react-start";\n`,
      "src/router.tsx": `import { createRouter } from "@tanstack/react-router";\n`,
    });
    const plan = await createFrameworkMigrationPlan(root, "tanstack");
    assert.deepEqual(
      plan.manual
        .map((note) => note.match(/^Review (\S+); it uses (.+ from @tanstack\/[\w-]+)/))
        .filter(Boolean)
        .map(([, file, names]) => `${file}: ${names}`)
        .sort(),
      [
        "src/components/card.tsx: every name (*) from @tanstack/react-router",
        "src/lib/posts.ts: createServerFn from @tanstack/react-start",
        "src/routes/posts.$postId.tsx: Link, useNavigate from @tanstack/react-router",
        "src/routes/posts/-components/table.tsx: Link from @tanstack/react-router",
      ],
    );

    await migrateFarm({ root, source: "tanstack", write: true });
    const read = (name) => readFile(path.join(root, "src/app", name), "utf8");
    assert.match(await read("page.tsx"), /from "\.\.\/components\/card";/);
    const post = await read("posts/[postId]/page.tsx");
    assert.match(post, /from "\.\.\/\.\.\/\.\.\/lib\/posts";/);
    assert.match(post, /from "\.\.\/\.\.\/\.\.\/routes\/posts\/-components\/table";/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("notes what Farm.js ignores behind a rewritten next/image or next/cache import", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  try {
    await mkdir(path.join(root, "app"), { recursive: true });
    const cases = {
      "image.tsx": [
        `import Img from "next/image";`,
        `<Img src="/a.png" onLoad={() => 1} priority />`,
      ],
      "image-expression.tsx": [`import Img from "next/image";`, `<Img\n  priority={first}\n/>`],
      "image-fine.tsx": [
        `import Img from "next/image";`,
        `<><Img src="/a.png" alt="a priority image" /> priority <Row priority /></>`,
      ],
      "pattern.ts": [
        `import { revalidatePath } from "next/cache";`,
        `revalidatePath("/blog/[slug]")`,
      ],
      "layout-type.ts": [
        `import { revalidatePath } from "next/cache";`,
        "revalidatePath(`/blog/${slug}`, 'layout')",
      ],
      "path-fine.ts": [
        `import { revalidatePath } from "next/cache";`,
        "revalidatePath(`/blog/${slug}`)",
      ],
    };
    for (const [name, [statement, code]] of Object.entries(cases)) {
      await writeFile(
        path.join(root, "app", name),
        `${statement}\nexport const value = () => ${code};\n`,
        "utf8",
      );
    }
    const plan = await createFrameworkMigrationPlan(root, "next");
    assert.deepEqual(plan.manual.map((note) => note.replace(/( to preload| takes).*/, "")).sort(), [
      "Review image-expression.tsx; rename the priority prop of <Img>",
      "Review image.tsx; rename the priority prop of <Img>",
      "Review layout-type.ts; revalidatePath() in Farm.js",
      "Review pattern.ts; revalidatePath() in Farm.js",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("names the files that set or delete cookies with cookies()", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  try {
    await mkdir(path.join(root, "app"), { recursive: true });
    const cases = {
      "direct.ts": ["cookies", `cookies().set("theme", "dark");`],
      "awaited.ts": ["cookies", `(await cookies()).delete("theme");`],
      "variable.ts": [
        "cookies",
        `const store = await cookies();\n  for (const name of store.getAll()) store.set(name);`,
      ],
      "promise.ts": [
        "cookies",
        `const jar = cookies();\n  (await jar)\n    .set("theme", "dark");`,
      ],
      "renamed.ts": ["headers, cookies as nextCookies", `nextCookies().set("theme", "dark");`],
      // The import stays on next/headers because of draftMode.
      "kept-import.ts": ["cookies, draftMode", `(await cookies()).set("theme", "dark");`],
      "read-fine.ts": [
        "cookies",
        `const theme = (await cookies()).get("theme");\n  const seen = new Map();\n  seen.set(theme?.value, theme);`,
      ],
      "value-fine.ts": [
        "cookies",
        `const items = cookies().getAll();\n  const store = new Set(items);\n  store.delete(items[0]);`,
      ],
      "headers-fine.ts": [
        "headers",
        `const cookies = () => new Map();\n  cookies().set("a", "b");`,
      ],
    };
    for (const [name, [names, code]] of Object.entries(cases)) {
      await writeFile(
        path.join(root, "app", name),
        `import { ${names} } from "next/headers";\n\nexport async function run() {\n  ${code}\n}\n`,
        "utf8",
      );
    }
    const plan = await createFrameworkMigrationPlan(root, "next");
    const notes = plan.manual.filter((note) => note.includes("sets or deletes a cookie"));
    assert.deepEqual(notes.map((note) => note.split(";")[0]).sort(), [
      "Review awaited.ts",
      "Review direct.ts",
      "Review kept-import.ts",
      "Review promise.ts",
      "Review renamed.ts",
      "Review variable.ts",
    ]);
    assert.match(
      notes[0],
      /cookies\(\) in Farm\.js only reads.*Set-Cookie.*context\.cookies\.set\(\)/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rewrites next/navigation and next/headers names exactly as core exports them", async () => {
  const ts = require("typescript");
  const migrateSource = await readFile(path.resolve(testDir, "../src/migrate.ts"), "utf8");
  for (const [moduleId, entry] of [
    ["next/navigation", "navigation.ts"],
    ["next/headers", "headers.ts"],
  ]) {
    const sourcePath = path.resolve(testDir, "../../farm/src", entry);
    const file = ts.createSourceFile(
      sourcePath,
      await readFile(sourcePath, "utf8"),
      ts.ScriptTarget.Latest,
    );
    const exported = new Set();
    for (const statement of file.statements) {
      if (ts.isExportDeclaration(statement)) {
        assert.ok(statement.exportClause, `${entry} uses export *; list its names in migrate.ts`);
        for (const element of statement.exportClause.elements) exported.add(element.name.text);
      } else if (
        statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            exported.add(declaration.name.text);
          }
        } else if (statement.name) {
          exported.add(statement.name.text);
        }
      }
    }
    const block = migrateSource.match(
      new RegExp(`"${moduleId}": \\{[\\s\\S]*?names: new Set\\(\\[([\\s\\S]*?)\\]\\)`),
    );
    assert.ok(block, `no allowlist for ${moduleId}`);
    const allowed = new Set(Array.from(block[1].matchAll(/"([^"]+)"/g), (match) => match[1]));
    assert.deepEqual([...allowed].sort(), [...exported].sort(), moduleId);

    // Every name core exports is rewritten.
    const root = await createTempProject({ dependencies: { next: "latest" } });
    try {
      await mkdir(path.join(root, "app"), { recursive: true });
      await writeFile(
        path.join(root, "app", "page.tsx"),
        `import { ${[...exported].join(", ")} } from "${moduleId}";\n`,
        "utf8",
      );
      const plan = await createFrameworkMigrationPlan(root, "next");
      assert.ok(!plan.manual.some((note) => note.includes(`imports ${moduleId}`)), moduleId);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("walks shared code without following symlinks or skipping nested build folders", async () => {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  const outside = await mkdtemp(path.join(os.tmpdir(), "farm-cli-migrate-outside-"));
  const nextImport = `import { usePathname } from "next/navigation";\nexport const a = usePathname;\n`;

  try {
    await mkdir(path.join(root, "app"), { recursive: true });
    await writeFile(path.join(root, "app", "page.tsx"), "export default () => null;\n", "utf8");
    await mkdir(path.join(root, "lib", "build"), { recursive: true });
    await writeFile(path.join(root, "lib", "build", "link.tsx"), nextImport, "utf8");
    await mkdir(path.join(root, "build"), { recursive: true });
    await writeFile(path.join(root, "build", "output.js"), nextImport, "utf8");
    await writeFile(path.join(outside, "shared.ts"), nextImport, "utf8");
    // A link back to a parent would loop forever (ELOOP), and one leaving the project must
    // not be written through.
    await symlink(root, path.join(root, "lib", "loop"), "junction");
    await symlink(outside, path.join(root, "lib", "outside"), "junction");

    await migrateFarm({ root, source: "next", write: true });

    assert.match(
      await readFile(path.join(root, "lib", "build", "link.tsx"), "utf8"),
      /from "@farm.js\/core\/navigation"/,
    );
    assert.equal(await readFile(path.join(root, "build", "output.js"), "utf8"), nextImport);
    assert.equal(await readFile(path.join(outside, "shared.ts"), "utf8"), nextImport);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("keeps the import paths of tsconfig.json working in the config it creates", async () => {
  const at = (target) => ({ "@/*": [target] });
  const dirname = "import.meta.dirname";
  for (const [compilerOptions, resolve] of [
    [{ paths: at("./src/*") }, ""],
    [{ paths: at("./*") }, `alias: { "@": ${dirname}, },`],
    [{ paths: { "~/*": ["./src/*"] } }, "tsconfigPaths: true,"],
    [
      { paths: { ...at("./*"), "@/ui/*": ["../ui/src/*"], "#lib": ["./lib/index.ts"] } },
      `alias: { "@/ui": path.resolve(${dirname}, "../ui/src"), "@": ${dirname}, }, tsconfigPaths: true,`,
    ],
    // `paths` start at baseUrl, which also resolves bare imports such as "components/nav".
    [{ baseUrl: "./src", paths: at("./*") }, "tsconfigPaths: true,"],
    [
      { baseUrl: "lib", paths: at("./*") },
      `alias: { "@": path.resolve(${dirname}, "lib"), }, tsconfigPaths: true,`,
    ],
  ]) {
    const root = await createNextProject({
      "app/page.tsx": "export default () => null;\n",
      "tsconfig.json": JSON.stringify({ compilerOptions }),
    });
    try {
      const plan = await createFrameworkMigrationPlan(root, "next");
      const { content } = plan.operations.find(({ path: file }) => file.endsWith("farm.config.ts"));
      const written = /resolve: \{\n([\s\S]*?)\n {4}\},/.exec(content)?.[1] ?? "";
      assert.equal(written.trim().replace(/\s+/g, " "), resolve);
      assert.equal(content.includes('import path from "node:path"'), resolve.includes("path.res"));
      assert.deepEqual(plan.manual, []);

      // A config that exists is not edited.
      await writeFile(path.join(root, "farm.config.ts"), "export default {};\n", "utf8");
      const { manual } = await createFrameworkMigrationPlan(root, "next");
      assert.equal(manual.length, resolve ? 1 : 0);
      if (resolve) assert.ok(manual[0].endsWith(resolve), manual[0]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("turns server components on for a Next app that has server actions", async () => {
  const page = "export default () => null;\n";
  const actions = '"use server";\nexport async function add() {}\n';
  const inline = "export default () => <form action={async () => {\n  'use server'\n}} />;\n";
  for (const [files, actionFile] of [
    [{ "app/page.tsx": page, "app/todos/actions.ts": actions }, "src/app/todos/actions.ts"],
    [{ "src/app/page.tsx": page, "src/lib/actions.ts": actions }, "src/lib/actions.ts"],
    [{ "app/page.tsx": inline }, "src/app/page.tsx"],
    // The words alone, in a string or a comment, are no server action.
    [{ "app/page.tsx": `// "use server"\nexport default () => <p>{"use server"}</p>;\n` }, null],
  ]) {
    const root = await createNextProject(files);
    try {
      const plan = await createFrameworkMigrationPlan(root, "next");
      const config = plan.operations.find(({ path: file }) => file.endsWith("farm.config.ts"));
      assert.equal(config.content.includes("  serverComponents: true,\n"), Boolean(actionFile));
      assert.equal(config.description.includes("serverComponents"), Boolean(actionFile));
      assert.deepEqual(plan.manual, []);

      // A config that exists is not edited.
      const configPath = path.join(root, "farm.config.ts");
      await writeFile(configPath, "export default {};\n", "utf8");
      const { manual } = await createFrameworkMigrationPlan(root, "next");
      assert.equal(manual.length, actionFile ? 1 : 0);
      if (actionFile) assert.ok(manual[0].includes(`farm.config.ts; ${actionFile} has`), manual[0]);

      await writeFile(
        configPath,
        'export default { serverComponents: { mode: "rsc" } };\n',
        "utf8",
      );
      assert.deepEqual((await createFrameworkMigrationPlan(root, "next")).manual, []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("adds Tailwind's Vite plugin when a project has none that Farm.js can load", async () => {
  const added = async (devDependencies, files = {}) => {
    const root = await createTempProject({ dependencies: { next: "latest" }, devDependencies });
    try {
      await writeProject(root, { "app/page.tsx": "export default () => null;\n", ...files });
      const { operations, manual } = await createFrameworkMigrationPlan(root, "next");
      const { content } = operations.find(({ kind }) => kind === "update-package");
      return { version: JSON.parse(content).devDependencies["@tailwindcss/vite"], manual };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  // What create-next-app 16.5 writes.
  const starter = { tailwindcss: "4.3.3", "@tailwindcss/turbopack": "4.3.3" };
  assert.equal((await added(starter)).version, "4.3.3");
  assert.equal(
    (await added({ tailwindcss: "^4", "@tailwindcss/postcss": "^4" })).version,
    undefined,
  );
  assert.equal(
    (await added({ tailwindcss: "^4", "@tailwindcss/vite": "^4.1.0" })).version,
    "^4.1.0",
  );
  assert.equal((await added({ tailwindcss: "catalog:" })).version, undefined);
  assert.equal((await added({})).version, undefined);

  const { version, manual } = await added(
    { tailwindcss: "^3.4.1" },
    { "tailwind.config.ts": 'export default { content: ["./app/**/*.tsx"] };\n' },
  );
  assert.equal(version, undefined);
  assert.equal(manual.length, 1);
  assert.match(manual[0], /^Add \.\/src\/app\/\*\* to content in tailwind\.config\.ts/);
});

test("lists every path of a jsconfig.json, which Vite does not read", async () => {
  const root = await createNextProject({
    "app/page.jsx": "export default () => null;\n",
    "jsconfig.json": JSON.stringify({
      compilerOptions: { paths: { "@/*": ["./*"], "lib/*": ["./lib/*"] } },
    }),
  });
  try {
    const plan = await createFrameworkMigrationPlan(root, "next");
    const { content } = plan.operations.find(({ path: file }) => file.endsWith("farm.config.ts"));
    assert.match(content, /"lib": path\.resolve\(import\.meta\.dirname, "lib"\)/);
    assert.match(content, /"@": import\.meta\.dirname/);
    assert.doesNotMatch(content, /tsconfigPaths/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("migrates a JavaScript Next app, whose .js files contain JSX", async () => {
  const layout = "export default ({ children }) => <html><body>{children}</body></html>;\n";
  const root = await createNextProject({
    "app/layout.js": layout,
    "app/page.js": "export default () => <main>hi</main>;\n",
    "app/api/size/route.js": "export const GET = (request) => Response.json(1 < 2);\n",
    "components/nav.js": "export const Nav = () => <nav />;\n",
    "lib/math.js": "export const less = (a, b) => a < b && b > a;\n",
  });
  try {
    const plan = await createFrameworkMigrationPlan(root, "next");
    const written = plan.operations.map(({ path: file }) =>
      path.relative(root, file).replaceAll("\\", "/"),
    );
    assert.deepEqual(written.filter((file) => file.startsWith("src/app/")).sort(), [
      "src/app/api/size/route.js",
      "src/app/layout.jsx",
      "src/app/page.jsx",
    ]);
    assert.deepEqual(plan.manual, [
      'Rename the .js files that contain JSX to .jsx, which Farm.js needs to compile it: git mv "components/nav.js" "components/nav.jsx"',
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  // Next also reads src/app. A rename there would leave two files for one route.
  const inPlace = await createNextProject({ "src/app/layout.js": layout });
  try {
    const plan = await createFrameworkMigrationPlan(inPlace, "next");
    assert.ok(!plan.operations.some(({ path: file }) => /layout\.[jt]sx$/.test(file)));
    assert.match(plan.manual[0], /git mv "src\/app\/layout\.js" "src\/app\/layout\.jsx"/);
  } finally {
    await rm(inPlace, { recursive: true, force: true });
  }
});

test("points aliases into Next's app folder at the copy in src/app", async () => {
  const root = await createNextProject({
    "tsconfig.json": JSON.stringify({
      compilerOptions: { paths: { "@/*": ["./*"], "routes/*": ["./app/*"] } },
    }),
    "app/globals.css": '@import "@/app/theme.css";\n@import "@/styles/base.css";\n',
    "app/theme.css": "",
    "app/layout.tsx":
      'import { Provider } from "@/app/provider";\nimport { Nav } from "@/components/nav";\nexport default ({ children }) => <Provider><Nav />{children}</Provider>;\n',
    "app/provider.tsx": "export const Provider = ({ children }) => children;\n",
    "app/page.tsx":
      'import { Provider } from "routes/provider";\nimport appRoot from "@/application";\nexport default () => <Provider>{appRoot}</Provider>;\n',
    "components/nav.tsx":
      'import { Provider } from "@/app/provider";\nexport const Nav = () => <Provider />;\n',
    "middleware.ts":
      'import { matcher } from "@/app/matcher";\nexport function middleware() { return matcher; }\n',
    "app/matcher.ts": "export const matcher = undefined;\n",
  });
  try {
    await migrateFarm({ root, source: "next", write: true });
    const read = (file) => readFile(path.join(root, file), "utf8");
    assert.equal(
      await read("src/app/globals.css"),
      '@import "@/src/app/theme.css";\n@import "@/styles/base.css";\n',
    );
    const layout = await read("src/app/layout.tsx");
    assert.match(layout, /from "@\/src\/app\/provider"/);
    assert.match(layout, /from "@\/components\/nav"/);
    const page = await read("src/app/page.tsx");
    // The alias names the old folder, so the copy is reached by its relative path.
    assert.match(page, /from "\.\/provider"/);
    assert.match(page, /from "@\/application"/);
    assert.match(await read("components/nav.tsx"), /from "@\/src\/app\/provider"/);
    assert.match(await read("src/app/middleware.ts"), /from "@\/src\/app\/matcher"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps a Next root layout instead of overwriting it with the stub", async () => {
  const root = await createTempProject({
    scripts: { dev: "next dev", build: "next build" },
    dependencies: { next: "latest", react: "latest", "react-dom": "latest" },
  });

  try {
    await mkdir(path.join(root, "app"), { recursive: true });
    await writeFile(
      path.join(root, "app", "layout.tsx"),
      `export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body className="app-shell">{children}</body>
    </html>
  );
}
`,
      "utf8",
    );

    await migrateFarm({ root, source: "next", write: true });

    const layout = await readFile(path.join(root, "src", "app", "layout.tsx"), "utf8");
    // The user's real layout must survive, not be replaced by the minimal stub.
    assert.match(layout, /app-shell/);
    assert.match(layout, /<html lang="en">/);
    assert.doesNotMatch(layout, /import type \{ LayoutProps \}/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("applies a simple TanStack file-route migration", async () => {
  const root = await createTempProject({
    scripts: {
      dev: "vite",
      build: "vite build",
    },
    dependencies: {
      "@tanstack/react-router": "latest",
      react: "latest",
      "react-dom": "latest",
    },
  });

  try {
    await mkdir(path.join(root, "src", "routes"), { recursive: true });
    await writeFile(
      path.join(root, "src", "routes", "posts.$postId.tsx"),
      `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/posts/$postId")({
  component: PostPage,
});

function PostPage() {
  return <h1>Post</h1>;
}
`,
      "utf8",
    );

    await migrateFarm({ root, source: "tanstack", write: true });

    const page = await readFile(
      path.join(root, "src", "app", "posts", "[postId]", "page.tsx"),
      "utf8",
    );
    assert.match(page, /export default PostPage;/);

    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    assert.equal(packageJson.scripts.dev, "farm dev");
    assert.equal(packageJson.scripts.build, "farm build");
    // TanStack starters have no start script; add the one new Farm projects use.
    assert.equal(packageJson.scripts.start, "node .farm/.output/server/index.mjs");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("puts each TanStack route file where its URL is", async () => {
  const root = await createTempProject({ dependencies: { "@tanstack/react-router": "latest" } });
  const page = (name = "Page") =>
    `import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/")({ component: ${name} });
function ${name}() { return null; }
`;
  const layout = page("Layout").replace("return null", "return <Outlet />");
  const server = `export const Route = createFileRoute("/")({
  server: { handlers: { GET: async () => Response.json([]) } },
});
`;
  // The file names of TanStack Start's own starter, and the other names its docs define.
  const routes = {
    "index.tsx": page(),
    "posts.tsx": layout,
    "posts.index.tsx": page("Posts"),
    "posts.$postId.tsx": page(),
    "posts_.$postId.deep.tsx": page(),
    "posts/-components/table.tsx": "export function Table() { return null; }",
    "_shell.tsx": layout,
    "_shell/_nested.tsx": layout,
    "_shell/_nested/route-a.tsx": page(),
    "_guard.tsx": "export const Route = createFileRoute('/_guard')({ loader: () => 1 });",
    "_guard/account.tsx": page(),
    "dashboard/route.tsx": page(),
    "settings.lazy.tsx": page("Settings"),
    "settings.tsx": "export const Route = createFileRoute('/settings')({ loader: () => 1 });",
    "files.$.tsx": page(),
    "api/users.ts": server,
    "api/users.$userId.ts": "createServerFileRoute().methods({ GET: () => new Response() });",
    "script[.]js.ts": server,
    // It answers requests and renders a page, so the page is kept.
    "search.tsx": server.replace("server:", "component: Search,\n  server:"),
  };
  try {
    for (const [name, content] of Object.entries(routes)) {
      const file = path.join(root, "src", "routes", name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content, "utf8");
    }

    const plan = await createFrameworkMigrationPlan(root, "tanstack");
    const converted = plan.operations
      .map((operation) => operation.description.match(/^Convert TanStack route to (.+)$/)?.[1])
      .filter(Boolean);
    assert.deepEqual(converted.sort(), [
      "src/app/account/page.tsx",
      "src/app/dashboard/page.tsx",
      "src/app/files/[...splat]/page.tsx",
      "src/app/page.tsx",
      "src/app/posts/[postId]/deep/page.tsx",
      "src/app/posts/[postId]/page.tsx",
      "src/app/posts/page.tsx",
      "src/app/route-a/page.tsx",
      "src/app/search/page.tsx",
      "src/app/settings/page.tsx",
    ]);

    const notes = plan.manual.filter((note) => note.startsWith("Review src/routes/"));
    for (const expected of [
      "posts.tsx; it is the layout of the routes under it. Move its component to src/app/posts/layout.tsx",
      "_shell.tsx; it is the layout of the routes under it. Move its component to src/app/(shell)/layout.tsx",
      "_shell/_nested.tsx; it is the layout of the routes under it. Move its component to src/app/(shell)/(nested)/layout.tsx",
      "_guard.tsx; it has no URL and no layout of its own.",
      "settings.tsx; src/routes/settings.lazy.tsx already became src/app/settings/page.tsx.",
      "api/users.ts; it is a server route. Export its handlers from src/app/api/users/route.ts.",
      "api/users.$userId.ts; it is a server route. Export its handlers from src/app/api/users/[userId]/route.ts.",
      "script[.]js.ts; it is a server route. Register its handlers with defineRoutes",
    ]) {
      assert.equal(
        notes.filter((note) => note.startsWith(`Review src/routes/${expected}`)).length,
        1,
        `${expected}\n${notes.join("\n")}`,
      );
    }

    // posts.tsx and posts.index.tsx used to land in the same file, and one was lost.
    await migrateFarm({ root, source: "tanstack", write: true });
    const posts = await readFile(path.join(root, "src", "app", "posts", "page.tsx"), "utf8");
    assert.match(posts, /export default Posts;/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("replaces a TanStack start script and keeps a custom one", async () => {
  for (const [start, expected] of [
    ["vinxi start", "node .farm/.output/server/index.mjs"],
    ["node .output/server/index.mjs", "node .farm/.output/server/index.mjs"],
    ["node server/custom.mjs", "node server/custom.mjs"],
  ]) {
    const root = await createTempProject({
      scripts: { dev: "vinxi dev", build: "vinxi build", start },
      dependencies: { "@tanstack/react-router": "latest" },
    });
    try {
      await mkdir(path.join(root, "src", "routes"), { recursive: true });
      await writeFile(
        path.join(root, "src", "routes", "index.tsx"),
        "export default function Home() { return null; }\n",
        "utf8",
      );
      await migrateFarm({ root, source: "tanstack", write: true });
      const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
      assert.equal(packageJson.scripts.start, expected, start);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

async function planNextMiddlewareFixture(files) {
  const root = await createTempProject({ dependencies: { next: "latest" } });
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content, "utf8");
  }
  return { root, plan: await createFrameworkMigrationPlan(root, "next") };
}

function plannedFile(root, plan, file) {
  return plan.operations.find((operation) => operation.path === path.join(root, file));
}

test("moves src/middleware.ts next to a src/app Next app into src/app", async () => {
  const { root, plan } = await planNextMiddlewareFixture({
    "src/app/page.tsx": "export default function Home() { return null; }\n",
    "src/middleware.ts": `export function middleware(request) {
  return Response.redirect(new URL("/login", request.url));
}

export const config = { matcher: ["/dashboard/:path*"] };
`,
  });
  try {
    const operation = plannedFile(root, plan, "src/app/middleware.ts");
    assert.ok(operation, "src/middleware.ts must move into the app directory");
    assert.equal(operation.skipped, false);
    assert.match(operation.content, /export function middleware\(request\)/);
    assert.deepEqual(
      plan.warnings.filter((warning) => warning.includes("matcher")),
      [],
    );

    await migrateFarm({ root, source: "next", write: true });
    assert.match(
      await readFile(path.join(root, "src", "app", "middleware.ts"), "utf8"),
      /matcher: \["\/dashboard\/:path\*"\]/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("moves a Next 16 proxy.ts and exposes its proxy export as middleware", async () => {
  const cases = [
    [
      "export function proxy(request) {\n  return Response.redirect(new URL('/login', request.url));\n}\n",
      /export function proxy\(request\)[\s\S]*export \{ proxy as middleware \};/,
    ],
    [
      "export const proxy = async (request) => undefined;\n",
      /export const proxy = [\s\S]*export \{ proxy as middleware \};/,
    ],
    [
      "export default async function proxy(request) {\n  return undefined;\n}\n",
      /^export async function proxy\(request\)[\s\S]*export \{ proxy as middleware \};/,
    ],
    [
      "export default function (request) {\n  return undefined;\n}\n",
      /^export function middleware\(request\)/,
    ],
    ["export default clerkMiddleware();\n", /^export const middleware = clerkMiddleware\(\);/],
    [
      "function check(request) {}\nexport { check as proxy };\n",
      /export \{ check as middleware \}/,
    ],
  ];
  for (const [file, location] of [
    ["proxy.ts", "app/page.tsx"],
    ["src/proxy.ts", "src/app/page.tsx"],
  ]) {
    for (const [source, expected] of cases) {
      const { root, plan } = await planNextMiddlewareFixture({
        [location]: "export default function Home() { return null; }\n",
        [file]: source,
      });
      try {
        const operation = plannedFile(root, plan, "src/app/middleware.ts");
        assert.ok(operation, `${file} must move into src/app/middleware.ts`);
        assert.match(operation.content, expected, source);
        assert.doesNotMatch(operation.content, /export default/, source);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  }
});

test("follows Next's middleware location and warns about the file Next ignores", async () => {
  const { root, plan } = await planNextMiddlewareFixture({
    "src/app/page.tsx": "export default function Home() { return null; }\n",
    "src/middleware.ts": "export function middleware() { return new Response('src'); }\n",
    "middleware.ts": "export function middleware() { return new Response('root'); }\n",
  });
  try {
    assert.match(plannedFile(root, plan, "src/app/middleware.ts").content, /'src'/);
    assert.ok(
      plan.warnings.some(
        (warning) =>
          warning.startsWith("middleware.ts was not migrated") &&
          warning.includes("src/middleware.ts"),
      ),
      plan.warnings.join("\n"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("warns when a migrated middleware matcher is a regex string", async () => {
  const { root, plan } = await planNextMiddlewareFixture({
    "app/page.tsx": "export default function Home() { return null; }\n",
    "middleware.ts": `export function middleware() {}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
    "/dashboard/:path*",
  ],
};
`,
  });
  try {
    const warnings = plan.warnings.filter((warning) => warning.includes("RegExp"));
    assert.equal(warnings.length, 2, plan.warnings.join("\n"));
    assert.ok(warnings[0].includes('"/((?!_next|[^?]*\\.(?:html?|css'), warnings[0]);
    assert.ok(warnings[1].includes('"/(api|trpc)(.*)"'), warnings[1]);
    assert.ok(warnings.every((warning) => warning.includes("will not run")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("warns when a migrated middleware matcher uses .* or an inline param", async () => {
  const { root, plan } = await planNextMiddlewareFixture({
    "app/page.tsx": "export default function Home() { return null; }\n",
    "middleware.ts": `export function middleware() {}

export const config = {
  matcher: ["/admin/.*", "/admin.+", "/user-:id", "/dash:path*", "/c++", "/admin*", "/*.json"],
};
`,
  });
  try {
    const warnings = plan.warnings.filter((warning) => warning.includes("RegExp"));
    assert.equal(warnings.length, 4, plan.warnings.join("\n"));
    for (const [index, matcher] of [
      "/admin/.*",
      "/admin.+",
      "/user-:id",
      "/dash:path*",
    ].entries()) {
      assert.ok(warnings[index].includes(`"${matcher}"`), warnings[index]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("warns that a TanStack pathless layout's beforeLoad check is not migrated", async () => {
  const root = await createTempProject({ dependencies: { "@tanstack/react-router": "latest" } });
  try {
    const routes = path.join(root, "src", "routes");
    await mkdir(path.join(routes, "_authed"), { recursive: true });
    await writeFile(
      path.join(routes, "_authed.tsx"),
      `export const Route = createFileRoute("/_authed")({
  beforeLoad: ({ context }) => {
    if (!context.user) throw redirect({ to: "/login" });
  },
});
`,
      "utf8",
    );
    await writeFile(
      path.join(routes, "_authed", "dashboard.tsx"),
      "export default function Dashboard() { return null; }\n",
      "utf8",
    );
    await writeFile(
      path.join(routes, "about.tsx"),
      "export default function About() { return null; }\n",
      "utf8",
    );

    const plan = await createFrameworkMigrationPlan(root, "tanstack");
    const warning = plan.warnings.find((entry) => entry.includes("beforeLoad"));
    assert.ok(warning, plan.warnings.join("\n"));
    assert.match(warning, /^src\/routes\/_authed\.tsx guards/);
    assert.match(warning, /not active for src\/app\/dashboard\/page\.tsx;/);
    assert.doesNotMatch(warning, /about/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function createTempProject(packageJson = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-migrate-"));
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ type: "module", dependencies: {}, ...packageJson }, null, 2),
    "utf8",
  );
  return root;
}

function nodeCommand(script) {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`;
}
