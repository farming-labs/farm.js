const { spawn } = require("node:child_process");
const { once } = require("node:events");

function splitSuites(args) {
  const separator = args.indexOf("--parallel");
  const suites = [args.slice(0, separator), args.slice(separator + 1)];
  if (
    separator < 1 ||
    !suites[1].length ||
    suites.flat().some((name) => !/^test:e2e(?::[a-z0-9-]+)*$/.test(name))
  ) {
    throw new Error("Pass two groups of test:e2e scripts separated by --parallel.");
  }
  return suites;
}

async function runPlaywright(name) {
  const env = { ...process.env };
  if (name === "test:e2e:devtools:run" || name === "test:e2e:wasm:run") {
    env.FARM_VITE_BUILDER = "rolldown";
  }
  // Playwright empties its output directory on startup. The custom renderer runs
  // Playwright twice, so its config assigns separate development and production paths.
  const args = [name];
  if (name !== "test:e2e:custom-renderer:run") {
    args.push("--output", `test-results/${name.replaceAll(":", "-")}`);
  }
  const child = spawn("pnpm", args, { env, stdio: "inherit" });
  const [code, signal] = await once(child, "close");
  if (code !== 0) throw new Error(`pnpm ${name} failed (${signal ?? code}).`);
}

async function runSuites(args, run = runPlaywright) {
  const failures = [];
  await Promise.all(
    splitSuites(args).map(async (group) => {
      for (const name of group) {
        try {
          await run(name);
        } catch (error) {
          failures.push(error);
        }
      }
    }),
  );
  if (failures.length) throw new AggregateError(failures, "Browser suites failed.");
}

if (require.main === module) {
  runSuites(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { runSuites, splitSuites };
