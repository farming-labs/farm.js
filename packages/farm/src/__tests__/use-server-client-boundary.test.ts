// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import { findUseServerDirective } from "../server-query-boundary";

/**
 * Without an engine for server actions, a client import of a `"use server"` module brought the
 * module's own code to the browser: queries and all, public to every visitor.
 */
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

const ACTIONS = `"use server";
export async function save(form) { return "insert into users " + form.get("name"); }
`;

/** Builds an app whose page has a client component, and returns the browser's scripts. */
async function buildClient(
  files: Record<string, string>,
  config: Record<string, unknown> = {},
): Promise<string> {
  const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-use-server-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  for (const [file, source] of Object.entries({
    "package.json": '{"name":"use-server","type":"module","private":true}',
    "src/actions.ts": ACTIONS,
    "src/app/layout.tsx":
      "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
    "src/app/page.tsx": `import { Form } from "../form";
export default function Page() { return <main><Form /></main>; }`,
    ...files,
  })) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  const resolved = await resolveConfig(
    { root, srcDir: "src", telemetry: false, images: { provider: "none" }, ...config } as any,
    "production",
  );
  await build(resolved, { root, preset: "node-server" });
  const output = path.join(root, ".farm", ".output", "public");
  const scripts = (await fs.readdir(output, { recursive: true })).filter((f) => f.endsWith(".js"));
  return (
    await Promise.all(scripts.map((file) => fs.readFile(path.join(output, file), "utf8")))
  ).join("\n");
}

const form = (imports: string, action: string) => `"use client";
import { useState } from "react";
${imports}
export function Form() {
  const [open, setOpen] = useState(false);
  return <form action={${action}}><input name="name" /><b onClick={() => setOpen(!open)}>form</b></form>;
}`;

describe('a "use server" module that client code imports', () => {
  it("fails the build of an app without server actions, before its code ships", async () => {
    await expect(
      buildClient({ "src/form.tsx": form('import { save } from "./actions";', "save") }),
    ).rejects.toThrow(/src\/actions\.ts:1:1 - error CLIENT_SERVER_FUNCTION: this "use server"/);
  }, 120_000);

  it("fails for a function with the directive in a client component", async () => {
    const source = form(
      'async function save() { "use server"; return "insert into users"; }',
      "save",
    );
    await expect(buildClient({ "src/form.tsx": source })).rejects.toThrow(
      /src\/form\.tsx:3:25 - error CLIENT_SERVER_FUNCTION: this "use server" function/,
    );
  }, 120_000);

  it("is no error when none of its code ships", async () => {
    const scripts = await buildClient({
      "src/lib.ts": `export * from "./actions";
export async function count() { "use server"; return "insert into users, too"; }
export const label = "from the barrel";`,
      "src/form.tsx": form('import { label } from "./lib";', "() => alert(label)"),
    });
    expect(scripts).toContain("from the barrel");
    expect(scripts).not.toContain("insert into users");
  }, 120_000);

  it("becomes a reference with server components on", async () => {
    const scripts = await buildClient(
      { "src/form.tsx": form('import { save } from "./actions";', "save") },
      { serverComponents: true },
    );
    expect(scripts).not.toContain("insert into users");
  }, 120_000);
});

// React renders such a form with an action that throws, so a click does nothing.
describe("a form on a server page with a server action", () => {
  const files = {
    "src/app/page.tsx": `import { save } from "../actions";
export default function Page() {
  async function remove() { "use server"; }
  return <main><form action={save} /><form action={remove} /></main>;
}`,
  };
  const warnings = async (config?: Record<string, unknown>) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await buildClient(files, config);
    return warn.mock.calls
      .flat()
      .map(String)
      .filter((text) => text.includes("Server actions are"));
  };

  it("gets one warning that names the setting in an app without server actions", async () => {
    expect(await warnings()).toEqual([
      expect.stringMatching(/such as those in src\/.+, does nothing\. Set serverComponents: true/),
    ]);
  }, 120_000);

  it("gets none with server components on", async () => {
    expect(await warnings({ serverComponents: true })).toEqual([]);
  }, 120_000);
});

describe("findUseServerDirective", () => {
  it("finds the directive of an app's module, and nothing else", () => {
    const commented = `// Actions\n${ACTIONS}`;
    expect(findUseServerDirective(commented, "/app/src/actions.ts")).toEqual({
      start: 11,
      inline: false,
    });
    const inline = 'export const save = async (form: FormData) => { "use server"; };';
    expect(findUseServerDirective(inline, "/app/src/form.tsx?v=1")).toEqual({
      start: inline.indexOf('"use server"'),
      inline: true,
    });
    expect(findUseServerDirective(ACTIONS, "/app/node_modules/lib/actions.js")).toBeNull();
    expect(findUseServerDirective(ACTIONS, "/app/src/guide.md")).toBeNull();
    const text = 'export const help = "add \\"use server\\" to the file";';
    expect(findUseServerDirective(text, "/app/src/help.ts")).toBeNull();
  });
});
