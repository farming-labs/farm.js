import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function pack(t) {
  const cwd = mkdtempSync(join(tmpdir(), "farm-mini-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, "node_modules", "@farm.js", "mini");
  const packArgs = ["pack", "--pack-destination", cwd];
  const pnpm = process.env.npm_execpath;
  execFileSync(pnpm ? process.execPath : "pnpm", pnpm ? [pnpm, ...packArgs] : packArgs, {
    cwd: new URL("../", import.meta.url),
  });
  const [tarball] = readdirSync(cwd);
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ type: "module" }));
  mkdirSync(dir, { recursive: true });
  execFileSync("tar", ["-xzf", tarball, "--strip-components", "1", "-C", dir], { cwd });
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.publishConfig.access, "public");
  assert.deepEqual(Object.keys(manifest.exports), [".", "./node"]);
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    assert.deepEqual(Object.keys(manifest[key] ?? {}), []);
  }
  // An addon only works on the platform it was compiled for, and the package ships none.
  const native = /blood|native|rust|\.node$/;
  assert.deepEqual(
    readdirSync(dir, { recursive: true }).filter((file) => native.test(file)),
    [],
  );
  t.diagnostic("Packed " + statSync(join(cwd, tarball)).size + " bytes.");
  const node = (...args) => execFileSync(process.execPath, args, { cwd, stdio: "inherit" });
  function compile(file, ...options) {
    copyFileSync(new URL(file, import.meta.url), join(cwd, file));
    const tsc = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));
    const common = ["--strict", "--module", "NodeNext", "--target", "ES2024", ...options, file];
    // An app checks our declarations with its own flags, so none of them may depend on this one.
    node(tsc, "--noEmit", ...common);
    node(tsc, "--exactOptionalPropertyTypes", ...common);
  }
  return { dir, node, compile };
}
