// CI has already built every package. As in build-packages.js, one compiler can read
// the shared declarations once while checking each project's own tsconfig.
const fs = require("node:fs");
const path = require("node:path");
const { run } = require("./build-packages.js");
const { listWorkspaceProjectDirs } = require("./test-packages.js");

const tsc = require.resolve("typescript/bin/tsc");

function planTypeChecks(dirs) {
  const shared = [];
  const custom = [];
  for (const dir of dirs) {
    const { name, scripts } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    if (!scripts?.["type-check"]) continue;
    if (
      scripts["type-check"] === "tsc --noEmit" &&
      !scripts["pretype-check"] &&
      !scripts["posttype-check"] &&
      fs.existsSync(path.join(dir, "tsconfig.json")) &&
      require.resolve("typescript/bin/tsc", { paths: [dir] }) === tsc
    ) {
      shared.push(dir);
    } else {
      custom.push(name);
    }
  }
  return { shared, custom };
}

async function main() {
  const { shared, custom } = planTypeChecks(listWorkspaceProjectDirs());
  console.log(
    `Type checking ${shared.length} projects with tsc and ${custom.length} with their own scripts`,
  );
  const checks = [];
  if (shared.length) {
    checks.push(run(process.execPath, [tsc, "--build", "--force", "--noEmit", ...shared]));
  }
  if (custom.length) {
    const turbo = require.resolve("turbo/bin/turbo");
    const filters = custom.map((name) => `--filter=${name}`);
    checks.push(run(process.execPath, [turbo, "type-check", "--only", ...filters]));
  }
  if (!(await Promise.all(checks)).every(Boolean)) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { planTypeChecks };
