const path = require("node:path");
const { run, selectBuildProjects } = require("./build-packages");
const { collectTestableProjects, parseOptions, selectCompatible } = require("./test-packages");

const packages = path.resolve(__dirname, "../packages") + path.sep;

function installArgs(projects, shard) {
  const install = ["install", "--frozen-lockfile"];
  const selected = selectBuildProjects(projects, shard);
  // With a filtered install the Convex SDK can resolve React 19 types while
  // its provider is compiled against React 18. Preserve the workspace hoist.
  if (!selected || selected.some((project) => project.name === "@farm.js/convex")) return install;

  // Core fixtures import other packages by path. Keep the whole packages
  // directory linked, plus the example apps tests load outside the manifests.
  const apps = new Set([
    "farm-rsc-demo",
    "farm-server-components-example",
    "farm-simple-demo",
    "farm-example-mobile",
    "farm-react-compiler-dashboard-example",
    "farm-api-mcp-demo",
  ]);
  for (const { dir, name } of selected) {
    if (!dir.startsWith(packages)) apps.add(name);
  }
  // The docs quote route imports the agent example's handler directly.
  if (apps.has("farmjs-docs")) apps.add("farm-example-agent");

  const filters = ["--config.dedupe-peer-dependents=false", "--filter=.", "--filter=./packages/*"];
  for (const name of apps) {
    // On Windows pnpm.cmd needs a shell. Never pass shell syntax from a manifest.
    if (typeof name !== "string" || !/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name))
      throw new Error(`Invalid workspace package name: ${name}`);
    filters.push(`--filter=${name}...`);
  }
  return [...filters, ...install];
}

async function main() {
  const { shard } = parseOptions(process.argv.slice(2));
  const projects = selectCompatible(collectTestableProjects());
  const ok = await run("pnpm", installArgs(projects, shard), {
    shell: process.platform === "win32",
  });
  if (!ok) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { installArgs };
