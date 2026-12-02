// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, expect, it } from "vitest";
import { generateFarmTypeArtifacts } from "../type-artifacts";

const temporaryRoots = new Set<string>();

afterEach(() => {
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
  temporaryRoots.clear();
});

it("types Polyroute routes in the generated client through the published declarations", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "farm-native-route-client-"));
  temporaryRoots.add(root);
  const write = (relativePath: string, content: string) => {
    const filePath = path.join(root, relativePath);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
    return filePath;
  };
  write("src/app/api/primes/route.rs", "// Rust\n");
  write("src/app/api/slug/route.go", "package main\n");
  write(
    "src/app/api/slug/route.d.go.ts",
    [
      'import type { TypedEndpoint } from "@farm.js/core/api";',
      "export declare const GET: TypedEndpoint<never, { text: string }, { slug: string }>;",
      "",
    ].join("\n"),
  );
  await generateFarmTypeArtifacts({
    root,
    srcDir: "src",
    polyroute: true,
    routes: false,
    env: false,
    images: false,
  });
  // TypeScript normalizes compiler filenames to forward slashes, including on Windows.
  const consumer = write(
    "src/lib/api.ts",
    `
import { createApiClients } from "@farm.js/core/client";
import { apiRoutes, type APIRouter } from "./api.generated";

const { api, apiClient } = createApiClients<APIRouter>({ routes: apiRoutes });

// An undeclared route serves every method and accepts any input.
apiClient.primes.get({ query: { limit: 10 } }).then((result) => {
  const anything: { primes: number } = result.data;
});
apiClient.primes.post({ body: [1, 2, 3] });
apiClient.primes.query();
api.primes.delete();

// A declared route has only its declared methods, typed.
apiClient.slug.get({ query: { text: "Hello Farm" } }).then((result) => {
  const slug: string | undefined = result.data?.slug;
  // @ts-expect-error the declared response is not any
  const wrong: number | undefined = result.data?.slug;
});
// @ts-expect-error the declared query is required
apiClient.slug.get();
// @ts-expect-error the declared query is typed
apiClient.slug.get({ query: { text: 1 } });
// @ts-expect-error the declaration has no POST
apiClient.slug.post();
`,
  ).replace(/\\/g, "/");

  const packageRoot = process.cwd();
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: {
      "@farm.js/core/client": [path.join(packageRoot, "types/client.d.ts")],
      "@farm.js/core/api": [path.join(packageRoot, "dist/api.d.ts")],
    },
  };
  const program = ts.createProgram({ rootNames: [consumer], options });
  const diagnostics = ts.formatDiagnosticsWithColorAndContext(ts.getPreEmitDiagnostics(program), {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => root,
    getNewLine: () => "\n",
  });
  expect(diagnostics).toBe("");
}, 60_000);
