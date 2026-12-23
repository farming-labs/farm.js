import fs, {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectFarmServerStylesheets } from "../utils/client-component";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function app(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "farm-package-styles-")));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

/** The stylesheets the client entry imports for `src/app/page.tsx`, relative to the app. */
function pageStylesheets(root: string, reactServer = true): string[] {
  return collectFarmServerStylesheets([path.join(root, "src/app/page.tsx")], root, {
    reactServer,
  }).map((file) => path.relative(root, file).split(path.sep).join("/"));
}

/** A package like react-tweet: a server build, CSS modules, and a client component with its own. */
const tweets = (sideEffects?: string) => ({
  "node_modules/tweets/package.json": `{"name":"tweets","type":"module",${sideEffects ? `"sideEffects":${sideEffects},` : ""}"exports":{".":{"react-server":"./server.js","default":"./client.js"}}}`,
  ...Object.fromEntries(
    [
      "client.css",
      "tweet.module.css",
      "header.module.css",
      "copy.module.css",
      "quote.module.css",
    ].map((file) => [`node_modules/tweets/${file}`, ""]),
  ),
  "node_modules/tweets/server.js":
    'export * from "./tweet.js";\nexport { Quote } from "./quote.js";\n',
  "node_modules/tweets/client.js":
    '"use client";\nimport "./client.css";\nexport const Tweet = 1;\n',
  "node_modules/tweets/tweet.js":
    'import s from "./tweet.module.css";\nimport { Header } from "./header.js";\nimport { Copy } from "./copy.js";\nexport const Tweet = [s, Header, Copy];\n',
  "node_modules/tweets/header.js":
    'import s from "./header.module.css";\nexport const Header = s;\n',
  "node_modules/tweets/copy.js":
    '"use client";\nimport s from "./copy.module.css";\nexport const Copy = s;\n',
  "node_modules/tweets/quote.js": 'import s from "./quote.module.css";\nexport const Quote = s;\n',
});

describe("the stylesheets of a package's server components", () => {
  it("follows the imported names of a package that declares its side effects", () => {
    const root = app({
      ...tweets('["*.css"]'),
      "src/app/page.tsx": 'import { Tweet } from "tweets";\nexport default () => <Tweet />;\n',
    });
    // Not the quote's, which the page doesn't import, nor the copy button's: it comes with the
    // "use client" module.
    expect(pageStylesheets(root)).toEqual([
      "node_modules/tweets/tweet.module.css",
      "node_modules/tweets/header.module.css",
    ]);
  });

  it("follows a package that declares none from its entry, as the bundler keeps it", () => {
    const root = app({
      ...tweets(),
      "src/app/page.tsx": 'import { Tweet } from "tweets";\nexport default () => <Tweet />;\n',
    });
    expect(pageStylesheets(root)).toEqual([
      "node_modules/tweets/tweet.module.css",
      "node_modules/tweets/header.module.css",
      "node_modules/tweets/quote.module.css",
    ]);
  });

  it("reads the default build where no react-server build renders", () => {
    const root = app({
      ...tweets(),
      "src/app/page.tsx": 'import { Tweet } from "tweets";\nexport default () => <Tweet />;\n',
    });
    expect(pageStylesheets(root, false)).toEqual([]);
  });

  it("keeps the order of the imports, so the app's styles can override a package's", () => {
    const root = app({
      ...tweets("false"),
      "src/base.css": "",
      "src/app/page.css": "",
      "src/quotes.ts": 'export { Quote } from "tweets";\n',
      "src/app/page.tsx":
        'import "../base.css";\nimport { Quote } from "../quotes";\nimport "./page.css";\nexport default () => <Quote />;\n',
    });
    expect(pageStylesheets(root)).toEqual([
      "src/base.css",
      "node_modules/tweets/quote.module.css",
      "src/app/page.css",
    ]);
  });

  it("follows a package into another one", () => {
    const root = app({
      ...tweets("false"),
      "node_modules/feed/package.json": '{"name":"feed","type":"module","main":"./index.js"}',
      "node_modules/feed/feed.css": "",
      "node_modules/feed/index.js":
        'import "./feed.css";\nimport { Quote } from "tweets";\nexport const Feed = Quote;\n',
      "src/app/page.tsx": 'import { Feed } from "feed";\nexport default () => <Feed />;\n',
    });
    expect(pageStylesheets(root)).toEqual([
      "node_modules/feed/feed.css",
      "node_modules/tweets/quote.module.css",
    ]);
  });

  it("follows a linked workspace package written in TypeScript", () => {
    const root = app({
      "packages/ui/package.json": '{"name":"@acme/ui","exports":"./src/index.ts"}',
      "packages/ui/src/index.ts": 'export { Card } from "./card";\n',
      "packages/ui/src/card.tsx":
        'import s from "./card.module.css";\nexport const Card = () => <div className={s.card} />;\n',
      "src/app/page.tsx": 'import { Card } from "@acme/ui";\nexport default () => <Card />;\n',
    });
    mkdirSync(path.join(root, "node_modules/@acme"), { recursive: true });
    symlinkSync(
      path.join(root, "packages/ui"),
      path.join(root, "node_modules/@acme/ui"),
      "junction",
    );
    expect(pageStylesheets(root)).toEqual(["packages/ui/src/card.module.css"]);
  });

  it("adds nothing for type imports or packages without stylesheets", () => {
    const root = app({
      ...tweets(),
      "node_modules/plain/package.json": '{"name":"plain","main":"./index.js"}',
      "node_modules/plain/index.js": "export const plain = 1;\n",
      "src/app/page.tsx":
        'import type { Tweet } from "tweets";\nimport { plain } from "plain";\nexport default () => plain;\n',
    });
    expect(pageStylesheets(root)).toEqual([]);
  });

  it("does not read the modules of a package that ships no stylesheet", () => {
    const icons = Array.from({ length: 5 }, (_, index) => `icon-${index}`);
    const root = app({
      "node_modules/icons/package.json": '{"name":"icons","main":"./index.js"}',
      "node_modules/icons/index.js": icons
        .map((name) => `export * from "./${name}.js";`)
        .join("\n"),
      ...Object.fromEntries(
        icons.map((name) => [`node_modules/icons/${name}.js`, `export const a = "${name}";`]),
      ),
      "src/app/page.tsx": 'import { a } from "icons";\nexport default () => a;\n',
    });
    const read = vi.spyOn(fs, "readFileSync");
    expect(pageStylesheets(root)).toEqual([]);
    const modules = read.mock.calls
      .map(([file]) => String(file))
      .filter((file) => /icon-\d/.test(file));
    read.mockRestore();
    expect(modules).toEqual([]);
  });
});
