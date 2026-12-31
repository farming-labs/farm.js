// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { startDevServer } from "../server/create-server";

// In an app that installs @farm.js/core, Node loads it in development, so the
// __FARM_API_BASE_URL__ define never reached it and server code called this app instead of the
// configured API.
describe("api.baseURL in development", () => {
  it("is where server code of an app that installs Farm.js sends its requests", async () => {
    const packageRoot = process.cwd();
    const root = await fs.mkdtemp(path.join(packageRoot, ".tmp-dev-api-base-url-"));
    try {
      await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
      await fs.symlink(
        packageRoot,
        path.join(root, "node_modules", "@farm.js", "core"),
        "junction",
      );
      await fs.mkdir(path.join(root, "src", "app"), { recursive: true });
      await fs.writeFile(path.join(root, "package.json"), '{"type":"module"}');
      await fs.writeFile(path.join(root, "src", "app", "globals.css"), "");
      await fs.writeFile(
        path.join(root, "src", "app", "page.tsx"),
        `import { resolveFarmAPIRequestURL } from "@farm.js/core/api";
import { createAPIClient } from "@farm.js/core/api/client";

export default async function Page() {
  let requested = "";
  const client = createAPIClient({
    fetch: async (input) => {
      requested = input instanceof Request ? input.url : String(input);
      return Response.json({});
    },
  });
  await client.users.get();
  return <main>[{requested}][{String(resolveFarmAPIRequestURL("/api/users"))}]</main>;
}
`,
      );
      await fs.writeFile(
        path.join(root, "farm.config.ts"),
        `import { defineConfig } from "@farm.js/core";
export default defineConfig({
  telemetry: false,
  api: { baseURL: "https://api.example.com/v2" },
  // An installed core is external in dev SSR; a symlinked one is inlined.
  vite: { server: { host: "127.0.0.1", strictPort: false }, ssr: { external: ["@farm.js/core"] } },
});
`,
      );

      const dev = await startDevServer({ root }, 0);
      try {
        const address = dev.httpServer!.address();
        if (!address || typeof address === "string") {
          throw new Error("Dev server did not bind a TCP port");
        }
        const html = await (await fetch(`http://127.0.0.1:${address.port}/`)).text();
        const text = html.replace(/<!--.*?-->/g, "");
        const url = "https://api.example.com/v2/users";
        expect(text).toContain(`[${url}][${url}]`);
      } finally {
        await dev.close();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
