const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { parse } = require("yaml");

test("npm publishing skips install scripts in jobs with id-token: write", () => {
  const workflow = path.resolve(__dirname, "../.github/workflows/publish.yml");
  const { jobs } = parse(fs.readFileSync(workflow, "utf8"));
  const installs = Object.values(jobs)
    .filter((job) => job.permissions?.["id-token"] === "write")
    .flatMap((job) => job.steps)
    .flatMap(({ run = "" }) => run.split("\n"))
    .flatMap((line) => line.split("#", 1)[0].split(/[;&|]/))
    .filter((command) => /^\s*pnpm\s+install(?:\s|$)/.test(command));

  assert.ok(installs.length > 0, "Expected a pnpm install step in the npm publishing job");
  for (const install of installs) {
    const args = install.trim().split(/\s+/);
    assert.ok(args.includes("--frozen-lockfile"), `Missing --frozen-lockfile in ${install}`);
    assert.ok(args.includes("--ignore-scripts"), `Missing --ignore-scripts in ${install}`);
  }
});
