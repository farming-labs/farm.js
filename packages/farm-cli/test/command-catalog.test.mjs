import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/farm.js", import.meta.url));

test("agents discover installed commands and options without loading the app", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "farm-command-catalog-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, "farm.config.ts"), 'throw new Error("config was loaded");');
  const run = (...args) =>
    execFileSync(process.execPath, [bin, "agent", "commands", ...args], { cwd, encoding: "utf8" });

  const { schemaVersion, cliVersion, commands } = JSON.parse(run("--json"));
  assert.equal(schemaVersion, 1);
  assert.match(cliVersion, /^\d+\./);
  const find = (name) => commands.find((command) => command.path.join(" ") === name);
  assert.ok(find("doctor").options.some((option) => option.long === "--json"));
  assert.ok(find("schema migrate").options.some((option) => option.long === "--apply"));
  assert.ok(find("add integration").aliases.includes("integrations"));
  assert.deepEqual(find("explain").arguments, [{ name: "path", required: true, variadic: false }]);
  assert.equal(find("agent check").arguments[0].required, false);
  assert.equal(find("dev").options.find((option) => option.short === "-H").value, "optional");
  assert.equal(find("dev").options.find((option) => option.short === "-p").value, "required");
  assert.ok(find("mcp connect").options.some((option) => option.long === "--bearer-token-env"));
  assert.ok(find("mcp mount").options.some((option) => option.long === "--fuse"));
  assert.match(run(), /farm schema migrate/);
});

test("the CLI reference command table covers the installed commands", () => {
  const catalog = execFileSync(process.execPath, [bin, "agent", "commands", "--json"], {
    encoding: "utf8",
  });
  const paths = JSON.parse(catalog).commands.map(({ path }) => `farm ${path.join(" ")}`);
  const leaves = paths.filter((path) => !paths.some((other) => other.startsWith(`${path} `)));

  const reference = readFileSync(
    new URL("../../../docs/src/app/docs/cli/page.md", import.meta.url),
    "utf8",
  );
  const section = reference.split("## Common commands")[1].split("\n## ")[0];
  const documented = Array.from(section.matchAll(/^\|\s*(farm [^|\n]+)\|/gm), ([, cell]) => {
    const example = cell.trim();
    return leaves.find((path) => example === path || example.startsWith(`${path} `)) ?? example;
  });
  assert.deepEqual(new Set(documented), new Set(leaves));
});
