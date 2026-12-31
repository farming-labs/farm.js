// @vitest-environment node
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/** The client entry's types are written by hand, so its source can have more than they do. */
it("publishes types for every export of the client entry and its members", () => {
  const files = ["./src/client.ts", "./types/client.d.ts"].map((file) => path.resolve(file));
  const program = ts.createProgram(files, {
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ESNext,
  });
  const checker = program.getTypeChecker();
  const [source, published] = files.map((file) => {
    const module = checker.getSymbolAtLocation(program.getSourceFile(file)!)!;
    return new Map(
      checker
        .getExportsOfModule(module)
        .map((symbol) => [
          symbol.name,
          symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol,
        ]),
    );
  });
  const members = (symbol: ts.Symbol) => {
    // The router's own fields and steps are not for apps.
    if (symbol.name === "SPARouter" || !(symbol.flags & ts.SymbolFlags.Type)) return [];
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    return (type.isUnion() ? type.types : [type]).flatMap((part) =>
      part.getProperties().map((property) => `${symbol.name}.${property.name}`),
    );
  };
  expect(source.has("Link")).toBe(true);
  expect([...source.keys()].filter((name) => !published.has(name))).toEqual([]);
  expect(
    [...source].flatMap(([name, symbol]) => {
      const known = new Set(members(published.get(name)!));
      return members(symbol).filter((member) => !known.has(member));
    }),
  ).toEqual([]);
}, 60_000);

it("types what the docs use from the client entry", () => {
  const filename = path.resolve("client-published-exports.type-test.tsx").replace(/\\/g, "/");
  const source = `
import { createStore, enableLiveCacheInvalidation, Link, useRouter, useScrollRestoration, useServerQuery, useTheme } from "@farm.js/core/client";
import type { useServerQuery as sourceHook } from "./dist/server-query-client";
const dispose: () => void = enableLiveCacheInvalidation({ url: "/api/cache-events" });
// @ts-expect-error the stream's URL is required
enableLiveCacheInvalidation({});
const french = <Link href="/products" locale="fr">Produits</Link>;
// @ts-expect-error a locale is a string
const wrong = <Link href="/products" locale={1}>Produits</Link>;
const count: number = createStore({ count: 0 }).getSnapshot().count;
const hook: typeof sourceHook = useServerQuery;
export function Page() {
  const router = useRouter();
  const list = useScrollRestoration<HTMLDivElement>("list");
  const { theme } = useTheme();
  return <div ref={list} onClick={() => router.push("/products", { scroll: false })}>{theme}{french}{count}</div>;
}
`;
  const options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: process.cwd(),
    paths: { "@farm.js/core/client": ["./types/client.d.ts"] },
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) =>
    name === filename
      ? ts.createSourceFile(name, source, languageVersion, true)
      : getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram({ rootNames: [filename], options, host });
  expect(
    ts
      .getPreEmitDiagnostics(program)
      .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n")),
  ).toEqual([]);
}, 30_000);
