import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

it("looks for packages to pre-bundle in development only", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-prebundle-"));
  try {
    linkRscFixtureDependencies(root);
    for (const [file, source] of Object.entries({
      "src/app/button.tsx": '"use client";\nimport { on } from "client-lib";\nexport { on };\n',
      "node_modules/client-lib/package.json":
        '{"name":"client-lib","version":"1.0.0","type":"module","main":"index.js"}',
      "node_modules/client-lib/index.js": "export const on = 1;",
    })) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), source);
    }
    const optimizeDeps = async (command: "serve" | "build") => {
      const plugin = farmRsc().find(({ name }) => name === "@farm.js/plugin/rsc:config");
      const configHook = plugin!.config as (
        config: Record<string, unknown>,
        env: { command: "serve" | "build"; mode: string },
      ) => Promise<any>;
      const config = { root, experimental: { serverComponents: true } };
      const resolved = await configHook(config, { command, mode: "test" });
      return resolved.environments.client.optimizeDeps as { include: string[]; exclude: string[] };
    };

    expect((await optimizeDeps("serve")).include).toContain("client-lib");
    // A build pre-bundles nothing, so it doesn't read the app's packages to find out.
    const build = await optimizeDeps("build");
    expect(build.include).not.toContain("client-lib");
    expect(build.include).toContain("react-dom/client");
    expect(build.exclude).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
