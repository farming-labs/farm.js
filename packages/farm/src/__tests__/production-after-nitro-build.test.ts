// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "../build";
import { resolveConfig } from "../config";
import type { NitroBuildLifecyclePayload } from "../plugin";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function buildWithServerFile(preset: "node-server" | "vercel") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `farm-after-nitro-${preset}-`));
  await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
  await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
  await fs.writeFile(path.join(root, "package.json"), '{"type":"module","private":true}');
  await fs.mkdir(path.join(root, "src", "app", "api", "health"), { recursive: true });
  await fs.writeFile(
    path.join(root, "src", "app", "api", "health", "route.ts"),
    "export function GET() { return Response.json({ ok: true }); }",
  );

  const payloads: NitroBuildLifecyclePayload[] = [];
  const config = await resolveConfig(
    {
      root,
      srcDir: "src",
      renderer: false,
      images: { provider: "none" },
      telemetry: false,
      ...(preset === "vercel" ? { deploy: { target: "vercel" as const } } : {}),
      plugins: [
        {
          name: "test:server-file",
          async afterNitroBuild(payload) {
            payloads.push(payload);
            await fs.writeFile(path.join(payload.serverDir, "plugin-file.txt"), "shipped");
          },
        },
      ],
    },
    "production",
  );
  await build(config, { root, preset });
  return { root, outputDir: path.resolve(root, config.deploy.outputDir), payloads };
}

describe("afterNitroBuild serverDir", () => {
  it("points a node-server plugin at the server output", async () => {
    const { root, outputDir, payloads } = await buildWithServerFile("node-server");
    try {
      expect(payloads).toHaveLength(1);
      expect(payloads[0]?.serverDir).toBe(path.join(outputDir, "server"));
      expect(await fs.readFile(path.join(outputDir, "server", "plugin-file.txt"), "utf8")).toBe(
        "shipped",
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("points a Vercel plugin at the function, so nothing is left to move", async () => {
    const { root, outputDir, payloads } = await buildWithServerFile("vercel");
    try {
      const functionDir = path.join(outputDir, "functions", "__nitro.func");
      expect(payloads).toHaveLength(1);
      expect(payloads[0]?.serverDir).toBe(functionDir);
      expect(await fs.readFile(path.join(functionDir, "plugin-file.txt"), "utf8")).toBe("shipped");
      await expect(fs.stat(path.join(outputDir, "server"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
