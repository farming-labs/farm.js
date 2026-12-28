// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ViteDevServer } from "vite";
import { resolveConfig } from "../config";
import { RouteManager } from "../routing/route-manager";

let root: string;
const names = Array.from({ length: 12 }, (_, index) => `p${String(index).padStart(2, "0")}`);

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "farm-ssg-ahead-"));
  for (const name of names) {
    await mkdir(path.join(root, "src/app", name, "[slug]"), { recursive: true });
    await writeFile(
      path.join(root, "src/app", name, "[slug]/page.tsx"),
      `export const ssg = true;
export async function getStaticPaths() { return [{ slug: "a" }]; }
export default function Page() { return null; }
`,
    );
  }
  await mkdir(path.join(root, "src/app/plain"), { recursive: true });
  await writeFile(
    path.join(root, "src/app/plain/page.tsx"),
    "export const ssg = true;\nexport default function Page() { return null; }\n",
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function collect(broken?: string) {
  const events: string[] = [];
  const compiled = new Set<string>();
  const ran = new Set<string>();
  const name = (id: string) => path.relative(path.join(root, "src/app"), id).split(path.sep)[0]!;
  let running = 0;
  // Compiles start with a file read, so how far they are when a page runs depends on the machine.
  const compiles = (ready: () => boolean, what: string) =>
    vi.waitFor(() => expect(ready(), what).toBe(true), { timeout: 10_000, interval: 1 });
  const server = {
    config: { root },
    environments: {
      client: { pluginContainer: { buildStart: async () => {} } },
      ssr: {
        async transformRequest(id: string) {
          events.push(`compile ${name(id)}`);
          compiled.add(name(id));
          if (name(id) === broken) throw new Error(`cannot compile ${broken}`);
          return null;
        },
        runner: {
          async import(id: string) {
            expect(++running).toBe(1);
            // Only the first page runs before any page compiles ahead.
            const first = ran.size === 0;
            if (!first) await compiles(() => compiled.has(name(id)), `${name(id)} compiled`);
            events.push(`run ${name(id)}`);
            ran.add(name(id));
            if (!first && ran.size < names.length) {
              await compiles(
                () => [...compiled].some((page) => !ran.has(page)),
                `a page after ${name(id)} compiled`,
              );
            }
            running--;
            if (name(id) === broken) throw new Error(`cannot compile ${broken}`);
            return { ssg: true, getStaticPaths: async () => [{ slug: name(id) }] };
          },
        },
      },
    },
  };
  const manager = new RouteManager(
    await resolveConfig({ root }, "build"),
    server as unknown as ViteDevServer,
  );
  manager.enableStaticRouteConfigExtraction();
  await manager.discoverRoutes();
  return { ...(await manager.collectSSGPages()), events };
}

it("compiles the next static pages while each one runs, in order", async () => {
  const { ssg, events } = await collect();
  const ran = events.filter((event) => event.startsWith("run ")).map((event) => event.slice(4));
  expect([...ran].sort()).toEqual(names);
  for (const name of ran.slice(1)) {
    const compiled = events.indexOf(`compile ${name}`);
    expect(compiled).toBeGreaterThan(-1);
    expect(compiled).toBeLessThan(events.indexOf(`run ${name}`));
  }
  // The page whose config is all literals is neither compiled nor run.
  expect(events.some((event) => event.endsWith("plain"))).toBe(false);
  expect(ssg.map((page) => page.urlPath).sort()).toEqual(
    [...names.map((name) => `/${name}/${name}`), "/plain"].sort(),
  );
});

it("renders a page that does not compile on each request, as before", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { ssg, ssr } = await collect("p05");
  expect(ssg).toHaveLength(names.length);
  expect(ssr).toEqual(["/p05/[slug]"]);
});
