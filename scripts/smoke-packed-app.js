/**
 * Generate an app from packed tarballs and prove it works as a user
 * would get it: install, type-check, build with the template's own target,
 * then build and serve a Node production server.
 *
 * Workspace links hide missing files in the published tarballs, templates that
 * pin versions the release does not publish, and generator code that only
 * works from source. Nothing here contacts npm for @farm.js packages.
 */
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { readPublicPackages } = require("./public-packages");

const repositoryRoot = path.resolve(__dirname, "..");
const renderers = ["react", "preact", "solid", "vue", "svelte"];
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function readSmokeOptions(args = []) {
  const { values } = parseArgs({
    args,
    options: {
      template: { type: "string", default: "basic" },
      renderer: { type: "string", default: "react" },
    },
    allowPositionals: false,
  });
  if (values.template !== "basic" && values.template !== "react-compiler") {
    throw new Error(`Unsupported smoke template: ${values.template}. Use basic or react-compiler.`);
  }
  if (!renderers.includes(values.renderer)) {
    throw new Error(`Unsupported smoke renderer: ${values.renderer}. Use ${renderers.join(", ")}.`);
  }
  if (values.renderer !== "react" && values.template !== "basic") {
    throw new Error(
      `The ${values.template} template is React-only; use --template basic with --renderer ${values.renderer}.`,
    );
  }
  return { template: values.template, renderer: values.renderer };
}

function compilerBrowserPath() {
  const executable =
    process.env.FARM_EXPERIMENT_BROWSER_PATH ||
    require("@playwright/test").chromium.executablePath();
  if (!fs.existsSync(executable) || !fs.statSync(executable).isFile()) {
    throw new Error(
      "Install Chromium with `pnpm exec playwright install chromium` or set FARM_EXPERIMENT_BROWSER_PATH to an installed Chromium executable.",
    );
  }
  return path.resolve(executable);
}

function packPackage(pkg, archiveDirectory) {
  const before = new Set(fs.readdirSync(archiveDirectory));
  execFileSync(pnpm, ["pack", "--pack-destination", archiveDirectory], {
    cwd: pkg.dir,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const archives = fs
    .readdirSync(archiveDirectory)
    .filter((file) => file.endsWith(".tgz") && !before.has(file));
  if (archives.length !== 1) {
    throw new Error(`Packing ${pkg.name} produced ${archives.length} archives; expected one.`);
  }
  return path.join(archiveDirectory, archives[0]);
}

function fileSpecifier(filePath) {
  return `file:${filePath.replaceAll(path.sep, "/")}`;
}

/** Every workspace package reachable from `names` through runtime dependencies. */
function collectFarmPackages(names, publicPackages) {
  const seen = new Set();
  const queue = [...names];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name) || !publicPackages.has(name)) continue;
    seen.add(name);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(publicPackages.get(name).dir, "package.json"), "utf8"),
    );
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      for (const dependency of Object.keys(manifest[field] || {})) {
        if (publicPackages.has(dependency)) queue.push(dependency);
      }
    }
  }
  return [...seen].sort();
}

/** Point every packed @farm.js package at its tarball, including transitive uses. */
function pinToArchives(manifest, archives) {
  const next = structuredClone(manifest);
  for (const field of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(next[field] || {})) {
      if (archives.has(name)) next[field][name] = fileSpecifier(archives.get(name));
    }
  }
  next.pnpm = {
    ...next.pnpm,
    overrides: {
      ...next.pnpm?.overrides,
      ...Object.fromEntries([...archives].map(([name, archive]) => [name, fileSpecifier(archive)])),
    },
  };
  return next;
}

function findServerEntry(appDirectory) {
  for (const candidate of [".output/server/index.mjs", ".farm/.output/server/index.mjs"]) {
    const entry = path.join(appDirectory, candidate);
    if (fs.existsSync(entry)) return entry;
  }
  throw new Error("The node-server build did not produce a server/index.mjs entry.");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForResponse(url, child, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`The production server exited with code ${child.exitCode}.`);
    }
    try {
      return await fetch(url);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`The production server did not answer ${url}.`, { cause: lastError });
}

async function serveAndCheck(appDirectory, renderer) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [findServerEntry(appDirectory)], {
    cwd: appDirectory,
    env: { ...process.env, NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "inherit", "inherit"],
  });

  try {
    const response = await waitForResponse(`${origin}/`, child);
    const html = await response.text();
    if (response.status !== 200) {
      throw new Error(`GET / returned ${response.status}.`);
    }
    if (!/<div id="root"/.test(html)) {
      throw new Error("GET / did not return a Farm document with a hydration root.");
    }
    // The React starter's pages opt into `force-static`, so the build renders them once and the
    // server sends the files. The other renderers' starters render `/` on each request.
    if (renderer === "react") {
      const publicDirectory = path.join(
        path.dirname(findServerEntry(appDirectory)),
        "..",
        "public",
      );
      for (const page of ["index.html", "docs/index.html"]) {
        if (!fs.existsSync(path.join(publicDirectory, page))) {
          throw new Error(`The build did not prerender ${page}.`);
        }
      }
      if (response.headers.get("cache-control") !== "public, max-age=0, must-revalidate") {
        throw new Error(
          `GET / was not the prerendered file (Cache-Control: ${response.headers.get("cache-control")}).`,
        );
      }
    }

    const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) => match[1]);
    const moduleScript = scripts.find((src) => src.startsWith("/"));
    if (!moduleScript) throw new Error("GET / did not reference a client entry script.");
    const asset = await fetch(new URL(moduleScript, origin));
    if (asset.status !== 200) {
      throw new Error(`The client entry ${moduleScript} returned ${asset.status}.`);
    }
    console.log(`Served / and ${moduleScript} from the packed app on port ${port}.`);
  } finally {
    await stopServer(child);
  }
}

// The server writes V8's code cache into .output/server/.compile-cache as it exits, so the
// temporary app can only be removed once the process has gone: removing it while the cache is
// being flushed fails with ENOTEMPTY.
async function stopServer(child, timeoutMs = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  if ((await Promise.race([exited, timedOut])) === "timeout") {
    child.kill("SIGKILL");
    await exited;
  }
  clearTimeout(timer);
}

async function verifyCompilerStarter(appDirectory, browserPath) {
  const screenshot = path.parse(
    process.env.FARM_EXPERIMENT_SCREENSHOT ||
      path.join(os.tmpdir(), "farm-packed-react-compiler.png"),
  );
  for (const enabled of [true, false]) {
    console.log(`Building and checking the packed compiler starter (compiler: ${enabled})...`);
    execFileSync(pnpm, ["run", "experiment"], {
      cwd: appDirectory,
      stdio: "inherit",
      env: {
        ...process.env,
        FARM_REACT_COMPILER: String(enabled),
        FARM_EXPERIMENT_BROWSER_PATH: browserPath,
        FARM_EXPERIMENT_PORT: String(await freePort()),
        FARM_EXPERIMENT_SCREENSHOT: path.join(
          screenshot.dir,
          `${screenshot.name}-${enabled ? "on" : "off"}${screenshot.ext || ".png"}`,
        ),
      },
    });
  }
}

async function runSmoke(args = process.argv.slice(2)) {
  const { template, renderer } = readSmokeOptions(args);
  // Fail before packing/installing anything if browser verification cannot run.
  const browserPath = template === "react-compiler" ? compilerBrowserPath() : undefined;
  const publicPackages = new Map(readPublicPackages(repositoryRoot).map((pkg) => [pkg.name, pkg]));
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "farm-packed-app-smoke-"));
  const archiveDirectory = path.join(temporaryRoot, "archives");
  const runnerDirectory = path.join(temporaryRoot, "runner");
  const appDirectory = path.join(temporaryRoot, "farm-smoke-app");
  fs.mkdirSync(archiveDirectory);
  fs.mkdirSync(runnerDirectory);

  try {
    const createApp = publicPackages.get("@farm.js/create-app");
    console.log(`Packing @farm.js/create-app@${createApp.version}...`);
    const generatorArchive = packPackage(createApp, archiveDirectory);
    fs.writeFileSync(
      path.join(runnerDirectory, "package.json"),
      `${JSON.stringify(
        {
          name: "farm-packed-app-runner",
          private: true,
          dependencies: { "@farm.js/create-app": fileSpecifier(generatorArchive) },
        },
        null,
        2,
      )}\n`,
    );
    execFileSync(pnpm, ["install", "--ignore-scripts", "--no-frozen-lockfile"], {
      cwd: runnerDirectory,
      stdio: "inherit",
    });

    console.log(`Generating the ${template} template (${renderer}) from the packed generator...`);
    execFileSync(
      process.execPath,
      [
        path.join(
          runnerDirectory,
          "node_modules",
          "@farm.js",
          "create-app",
          "bin",
          "create-farm-app.js",
        ),
        path.basename(appDirectory),
        "--template",
        template,
        "--renderer",
        renderer,
        "--typescript",
        "--skip-install",
      ],
      {
        cwd: temporaryRoot,
        stdio: "inherit",
        env: { ...process.env, npm_config_user_agent: "pnpm/8.12.1 npm/? node/v22.13.0" },
      },
    );

    const manifestPath = path.join(appDirectory, "package.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    const unpublished = declared.filter(
      (name) => name.startsWith("@farm.js/") && !publicPackages.has(name),
    );
    if (unpublished.length > 0) {
      throw new Error(`The template depends on non-workspace packages: ${unpublished.join(", ")}.`);
    }
    for (const name of declared.filter((dependency) => publicPackages.has(dependency))) {
      const range = manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
      const version = publicPackages.get(name).version;
      if (range !== version) {
        throw new Error(
          `The template pins ${name}@${range}, but the workspace releases ${version}.`,
        );
      }
    }

    const archives = new Map([["@farm.js/create-app", generatorArchive]]);
    for (const name of collectFarmPackages(declared, publicPackages)) {
      if (archives.has(name)) continue;
      console.log(`Packing ${name}@${publicPackages.get(name).version}...`);
      archives.set(name, packPackage(publicPackages.get(name), archiveDirectory));
    }
    fs.writeFileSync(
      manifestPath,
      `${JSON.stringify(pinToArchives(manifest, archives), null, 2)}\n`,
    );

    console.log("Installing the generated app from packed artifacts...");
    execFileSync(pnpm, ["install", "--no-frozen-lockfile"], {
      cwd: appDirectory,
      stdio: "inherit",
    });

    console.log("Type-checking the generated app...");
    execFileSync(pnpm, ["run", "type-check"], { cwd: appDirectory, stdio: "inherit" });

    if (template === "react-compiler") {
      await verifyCompilerStarter(appDirectory, browserPath);
    } else {
      console.log("Building with the template's configured target...");
      execFileSync(pnpm, ["run", "build"], { cwd: appDirectory, stdio: "inherit" });

      if (renderer === "react") {
        // A packed app gets stock Nitro. Make loading its server outlast the worker's
        // three-second connection window, as in production-prerender-workers.test.ts.
        fs.writeFileSync(
          path.join(appDirectory, "src", "instrumentation.ts"),
          'if (process.env.FARM_PRERENDER === "1") await new Promise((resolve) => setTimeout(resolve, 4_000));\nexport function register() {}\n',
          { flag: "wx" },
        );
      }
      console.log("Building and serving a Node production server...");
      execFileSync(pnpm, ["exec", "farm", "build", "--preset", "node-server"], {
        cwd: appDirectory,
        stdio: "inherit",
      });
      await serveAndCheck(appDirectory, renderer);
    }

    console.log(
      `Packed ${template} app smoke passed with ${renderer} (${archives.size} Farm packages).`,
    );
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

if (require.main === module) {
  runSmoke().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { collectFarmPackages, packPackage, pinToArchives, readSmokeOptions, runSmoke };
