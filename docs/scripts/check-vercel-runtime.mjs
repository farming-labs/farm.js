import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Text a reader sees without JavaScript, counted the way the agent-ready scanner counts it. */
function textLength(html) {
  return html
    .replace(/<(script|style|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#\d+|#x[\da-f]+|[a-z]+);/gi, "&")
    .replace(/\s+/g, " ")
    .trim().length;
}

// Run the real function outside the checkout. Otherwise Node can resolve a
// missing deployment dependency from the workspace and hide a cold-start crash.
if (process.argv[2] === "--function") {
  const { default: handler } = await import(pathToFileURL(process.argv[3]).href);
  for (const [pathname, content] of [
    ["/", "Farm"],
    ["/docs", 'id="nd-docs-layout"'],
    ["/docs/upgrading", "Upgrading"],
    ["/docs/renderers/react", 'id="aot-compiler"'],
    // The 0.1 docs are a second docs root whose pages live outside src/app. The sidebar renders
    // even when a page's compiled module is missing, so check the page body.
    ["/docs/0.1/routing", 'id="file-routes"'],
    ["/blog", "Farm"],
    ["/blog/0.1.0", "0.1"],
    ["/agents", "Copy agent prompt"],
    ["/r/button.json", "registry:ui"],
  ]) {
    const response = await handler.fetch(new Request(`https://farmjs.dev${pathname}`));
    assert.equal(response.status, 200, `${pathname} must render`);
    const html = await response.text();
    assert.ok(html.includes(content), `${pathname} must include ${content}`);
    if (pathname === "/") {
      // The agent-ready check's structure test wants text to be at least 5% of the HTML;
      // keep decorative markup (inline SVG, repeated utility lists) from crowding it out.
      const ratio = textLength(html) / html.length;
      assert.ok(ratio >= 0.055, `/ text is ${(ratio * 100).toFixed(2)}% of the HTML`);
    }
    if (pathname.startsWith("/docs")) {
      assert.ok(!html.includes("Page module missing"), `${pathname} must render its page module`);
    }
    if (pathname === "/docs/0.1/routing") {
      assert.ok(html.includes("Docs version: v0.1"), "0.1 pages must show the 0.1 version picker");
    }
    if (pathname === "/docs/renderers/react") {
      assert.ok(
        html.includes('id="experimental-aot-compiler"'),
        "existing compiler guide fragment links must keep working",
      );
    }
    console.log(`PASS ${pathname}`);
  }
  // No real signup or database write is needed to check the API boundary.
  const invalidSignup = await handler.fetch(
    new Request("https://farmjs.dev/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://farmjs.dev" },
      body: JSON.stringify({ email: "not-an-email" }),
    }),
  );
  assert.equal(invalidSignup.status, 400, "waitlist validation must remain available");
  console.log("PASS waitlist validation");
  process.exit(0);
}

assert.equal(
  await readFile(new URL("../.vercel/output/static/robots.txt", import.meta.url), "utf8"),
  await readFile(new URL("../public/robots.txt", import.meta.url), "utf8"),
  "/robots.txt must ship as a static file",
);
console.log("PASS static /robots.txt");

const functionRoot = fileURLToPath(
  new URL("../.vercel/output/functions/__nitro.func/", import.meta.url),
);
const config = JSON.parse(await readFile(path.join(functionRoot, ".vc-config.json"), "utf8"));
const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), "farm-docs-vercel-check-"));
try {
  const isolatedFunction = path.join(isolatedRoot, "function");
  await cp(functionRoot, isolatedFunction, { recursive: true, dereference: true });
  execFileSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "--function", path.join(isolatedFunction, config.handler)],
    {
      cwd: isolatedFunction,
      env: {
        ...process.env,
        NODE_ENV: "production",
        NODE_PATH: "",
        DATABASE_URL: "",
        WAITLIST_DATABASE_URL: "",
      },
      stdio: "inherit",
      timeout: 60_000,
    },
  );
} finally {
  await rm(isolatedRoot, { recursive: true, force: true });
}
