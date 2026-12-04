// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toPosixPath } from "../utils";
import { farmPlugin } from "../vite";

// The source texts the islands analyses parse.
const parsed = vi.hoisted(() => [] as string[]);
vi.mock("rolldown/parseAst", async (importOriginal) => {
  const actual = await importOriginal<typeof import("rolldown/parseAst")>();
  return {
    ...actual,
    parseAst: (...args: Parameters<typeof actual.parseAst>) => {
      parsed.push(args[0]);
      return actual.parseAst(...args);
    },
  };
});

// The directory of the Farm install this code runs from: `src` here, `dist` once built. A workspace
// that links the package has Vite resolve Farm's modules to paths under it, with no `node_modules`
// segment. Ids are written as Vite writes them, with `/` on every platform.
const farmModuleDirectory = toPosixPath(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
);

const code =
  'import { jsx } from "react/jsx-runtime";\nexport const render = () => jsx("main", {});\n';

const roots: string[] = [];
afterEach(() => {
  parsed.length = 0;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function project(): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "farm-islands-core-modules-")),
  );
  roots.push(root);
  fs.mkdirSync(path.join(root, "src/app"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/app/page.tsx"),
    "export default function Page() { return <main>page</main>; }\n",
  );
  return root;
}

async function transformOnServer(root: string, id: string): Promise<unknown> {
  const plugin = farmPlugin({
    root,
    images: { provider: "none" },
    serverComponents: { mode: "islands" },
  } as any) as any;
  return plugin.transform.call({ warn() {}, error() {} }, code, id, { ssr: true });
}

describe("the islands transform of server modules", () => {
  it("analyses an app module's imports", async () => {
    const root = project();
    await transformOnServer(root, toPosixPath(path.join(root, "src/app/page.tsx")));
    expect(parsed).toContain(code);
  });

  it.each([
    ["a chunk", "chunk-runtime.mjs"],
    ["a nested entry", "internal/islands-server.mjs"],
    ["a module requested with a query", "chunk-runtime.mjs?v=8f2c1a"],
  ])(
    "leaves %s of Farm's own install alone, as it leaves an installed dependency's",
    async (_, file) => {
      const root = project();
      const id = `${farmModuleDirectory}/${file}`;
      expect(id).not.toContain("/node_modules/");
      const result = await transformOnServer(root, id);
      expect(parsed).not.toContain(code);
      expect(result ?? null).toBeNull();
    },
  );

  it("still analyses a module beside Farm's install whose path starts the same way", async () => {
    const root = project();
    await transformOnServer(root, `${farmModuleDirectory}-app/page.tsx`);
    expect(parsed).toContain(code);
  });
});
