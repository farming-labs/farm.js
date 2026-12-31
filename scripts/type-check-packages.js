// CI already built every package. Check packages and their consumers in parallel.
// Within each group, one compiler reads the shared declarations once.
const fs = require("node:fs");
const path = require("node:path");
const { run } = require("./build-packages.js");
const { listWorkspaceProjectDirs } = require("./test-packages.js");

const tsc = require.resolve("typescript/bin/tsc");
const packagesRoot = path.resolve(__dirname, "../packages") + path.sep;

function planTypeChecks(dirs) {
  const packages = [];
  const apps = [];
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
      if (dir.startsWith(packagesRoot)) packages.push(dir);
      else apps.push(dir);
    } else {
      custom.push(name);
    }
  }
  return { packages, apps, custom };
}

async function main() {
  const { packages, apps, custom } = planTypeChecks(listWorkspaceProjectDirs());
  console.log(
    `Type checking ${packages.length} packages and ${apps.length} apps with tsc and ${custom.length} projects with their own scripts`,
  );
  const checks = [];
  for (const group of [packages, apps]) {
    if (group.length)
      checks.push(run(process.execPath, [tsc, "--build", "--force", "--noEmit", ...group]));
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
