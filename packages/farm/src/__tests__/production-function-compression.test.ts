// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const files: Record<string, string> = {
  "package.json": JSON.stringify({ private: true, type: "module" }),
  "farm.config.ts": `export default ${JSON.stringify({ srcDir: "src", images: { provider: "none" }, telemetry: false })};\n`,
  "src/app/layout.tsx": `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
  "src/app/page.tsx": `export default function Page() { return <main>${"a page from a function. ".repeat(80)}</main>; }\n`,
};

interface FunctionResult {
  statusCode: number;
  headers: Record<string, string>;
  /** Text, or bytes as base64: AWS Lambda says which, Stormkit puts bytes in `buffer`. */
  body?: string;
  buffer?: string;
  isBase64Encoded?: boolean;
}

// The built function runs in a process of its own, as it does on the platform.
const invokeSource = `
const { handler } = await import(process.argv[1]);
const result = await handler(JSON.parse(process.argv[2]), {});
process.stdout.write(JSON.stringify(result), () => process.exit(0));
`;

/** Decodes a result as the platform and then the browser do. */
function readPage(result: FunctionResult): string {
  const bytes =
    result.buffer !== undefined
      ? Buffer.from(result.buffer, "base64")
      : Buffer.from(result.body ?? "", result.isBase64Encoded ? "base64" : "utf8");
  const encoding = result.headers["content-encoding"];
  if (encoding === "br") return brotliDecompressSync(bytes).toString();
  if (encoding === "gzip") return gunzipSync(bytes).toString();
  return bytes.toString();
}

const presets = {
  "aws-lambda": {
    output: path.join(".farm", ".output", "server", "index.mjs"),
    event: (headers: Record<string, string>) => ({
      version: "2.0",
      rawPath: "/",
      rawQueryString: "",
      headers: { host: "example.lambda-url.us-east-1.on.aws", ...headers },
      requestContext: { http: { method: "GET", path: "/", sourceIp: "203.0.113.1" } },
      isBase64Encoded: false,
    }),
  },
  stormkit: {
    output: path.join(".farm", ".output", "server", "index.mjs"),
    event: (headers: Record<string, string>) => ({
      url: "https://example.stormkit.dev/",
      method: "GET",
      headers,
    }),
  },
};

describe.each(Object.entries(presets))("pages from a %s function", (preset, { event, output }) => {
  let root = "";

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(packageRoot, `.tmp-production-function-${preset}-`));
    await fs.mkdir(path.join(root, "node_modules", "@farm.js"), { recursive: true });
    // Junctions need no Windows privilege; the type is ignored on POSIX.
    await fs.symlink(packageRoot, path.join(root, "node_modules", "@farm.js", "core"), "junction");
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source.trim());
    }
    const userConfig = await loadConfig(root, undefined, "production");
    const config = await resolveConfig({ ...userConfig, root }, "production");
    await build(config, { root, preset });
  }, 180_000);

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it.each(["identity", "gzip", "gzip, deflate, br"])(
    "are readable for Accept-Encoding: %s",
    async (acceptEncoding) => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        "--input-type=module",
        "--eval",
        invokeSource,
        pathToFileURL(path.join(root, output)).href,
        JSON.stringify(event({ accept: "text/html", "accept-encoding": acceptEncoding })),
      ]);
      const result = JSON.parse(stdout) as FunctionResult;
      expect(result.statusCode).toBe(200);
      expect(readPage(result)).toContain("a page from a function.");
    },
  );
});
