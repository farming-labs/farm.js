import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function workspaceRendererVersion(rendererPackage) {
  const manifestPath = path.resolve(packageDir, "..", rendererPackage, "package.json");
  return JSON.parse(await readFile(manifestPath, "utf8")).version;
}

async function assertRendererNeutralStarter(generatedDir, packageJson) {
  assert.equal(packageJson.dependencies["@farming-labs/docs"], undefined);
  assert.equal(packageJson.dependencies["@farming-labs/farmjs"], undefined);
  assert.equal(packageJson.dependencies["@farming-labs/theme"], undefined);
  assert.equal(packageJson.dependencies.react, undefined);
  assert.equal(packageJson.dependencies["react-dom"], undefined);
  // GHSA-mrhx-c7xc-m3w5 is fixed in zod 4.6.6.
  const zod = packageJson.dependencies.zod
    .replace(/^[\^~]/, "")
    .split(".")
    .map(Number);
  assert.ok(zod[0] > 4 || (zod[0] === 4 && (zod[1] > 6 || (zod[1] === 6 && zod[2] >= 6))));
  await assert.rejects(readFile(path.join(generatedDir, "docs.config.ts"), "utf8"));
  await assert.rejects(readFile(path.join(generatedDir, "docs.json"), "utf8"));
  await assert.rejects(readFile(path.join(generatedDir, "src/app/docs/page.md"), "utf8"));
}

test("spaces the CLI banner and matches the website hero copy", async () => {
  const { showBanner } = await import("../dist/utils.mjs");
  const lines = [];
  const originalLog = console.log;
  console.log = (...values) => lines.push(values.join(" "));

  try {
    showBanner();
  } finally {
    console.log = originalLog;
  }

  assert.equal(lines[8], "");
  assert.match(lines[9], /Create Farm\.js App.*the framework for the web and agents/);
  assert.doesNotMatch(lines.join("\n"), /React (?:meta-)?framework/i);
});

test("prints the GitHub star link only to an interactive terminal", async () => {
  const { showStarInvitation } = await import("../dist/utils.mjs");
  const lines = [];
  const originalLog = console.log;
  console.log = (...values) => lines.push(values.join(" "));

  try {
    showStarInvitation(false);
    assert.deepEqual(lines, []);

    showStarInvitation(true);
  } finally {
    console.log = originalLog;
  }

  assert.match(
    lines.at(-1),
    /Enjoying Farm\.js\? Star it: https:\/\/github\.com\/farming-labs\/farm\.js$/,
  );
});

test("writes a valid package name when the target is a nested path", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-nested-"));

  try {
    const projectName = "apps/my-nested-app";
    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        projectName,
        "--template",
        "basic",
        "--typescript",
        "--skip-install",
      ],
      {
        cwd: tempDir,
        encoding: "utf8",
        env: { ...process.env, npm_config_user_agent: "pnpm/11.18.0 npm/? node/v22.0.0" },
      },
    );

    // The directory is created at the nested path...
    const generatedDir = path.join(tempDir, "apps", "my-nested-app");
    const packageJson = JSON.parse(await readFile(path.join(generatedDir, "package.json"), "utf8"));

    // ...but the manifest name is the final segment, which is a valid npm name.
    assert.equal(packageJson.name, "my-nested-app");
    assert.doesNotMatch(packageJson.name, /[\\/]/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("uses concise labels for CLI template choices", async () => {
  const source = await readFile(path.join(packageDir, "src/index.ts"), "utf8");

  assert.match(source, /title: "Basic starter"/);
  assert.match(source, /title: "React Compiler starter"/);
  assert.match(source, /title: "Auth starter"/);
  assert.match(source, /title: "Better Auth starter"/);
  assert.match(source, /title: "Stripe starter"/);
  assert.match(source, /title: "Supabase starter"/);
  assert.match(source, /title: "Trigger\.dev starter"/);
  assert.doesNotMatch(source, /title: "(?:Farm\.js|FARMJS)/);
});

test("lists every integration starter from the CLI", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(packageDir, "bin/create-farm-app.js"), "--list-templates"],
    { encoding: "utf8" },
  );

  for (const template of [
    "basic",
    "react-compiler",
    "auth",
    "better-auth",
    "ai",
    "auth0",
    "authjs",
    "autumn",
    "clerk",
    "jobs-inngest",
    "jobs-trigger",
    "polar",
    "resend",
    "stripe",
    "supabase",
    "unkey",
    "workos",
  ]) {
    assert.match(output, new RegExp(`\\b${template}\\b`));
  }
});

test("current docs match the renderers, flags, and templates the CLI accepts", async () => {
  const repoRoot = path.resolve(packageDir, "..", "..");
  const docsDir = path.join(repoRoot, "docs/src/app/docs");
  const sources = [path.join(repoRoot, "README.md"), path.join(repoRoot, "skills/farmjs/SKILL.md")];
  for (const entry of await readdir(docsDir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && /\.mdx?$/.test(entry.name)) {
      sources.push(path.join(entry.parentPath ?? entry.path, entry.name));
    }
  }

  for (const source of sources) {
    const relative = path.relative(repoRoot, source);
    const content = await readFile(source, "utf8");
    // `--typescript` is a deprecated no-op; current copy-paste commands should not teach it.
    assert.doesNotMatch(content, /create @farm\.js\/app[^\n]*--typescript/, relative);
    // Basic and Better Auth both ship every renderer (templates/_integrations/better-auth/*).
    assert.doesNotMatch(
      content,
      /available (?:with|for) the Basic starter;|The Basic starter can instead use/,
      relative,
    );
  }

  const readme = await readFile(path.join(packageDir, "README.md"), "utf8");
  const listed = execFileSync(
    process.execPath,
    [path.join(packageDir, "bin/create-farm-app.js"), "--list-templates"],
    { encoding: "utf8" },
  );
  const names = [...listed.matchAll(/^\S*\s{2,}([a-z][a-z0-9-]*)\s+\S/gm)].map((match) => match[1]);
  assert.ok(names.includes("react-compiler") && names.includes("stripe"), listed);
  for (const name of names) {
    assert.match(readme, new RegExp("`" + name + "`"), `README lists ${name}`);
  }
});

test("tracks the create-app list-templates command with the generator package identity", async () => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-telemetry-"));
  const events = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      events.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      response.writeHead(202, { "content-type": "application/json" });
      response.end('{"ok":true}');
    });
  });

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");

    const child = spawn(
      process.execPath,
      [path.join(packageDir, "bin/create-farm-app.js"), "--list-templates"],
      {
        env: {
          ...process.env,
          DO_NOT_TRACK: "0",
          FARM_TELEMETRY: "1",
          FARM_TELEMETRY_CONFIG_DIR: configDir,
          FARM_TELEMETRY_DISABLED: "0",
          FARM_TELEMETRY_ENDPOINT: `http://127.0.0.1:${address.port}/events`,
        },
        stdio: "pipe",
      },
    );
    const [exitCode] = await once(child, "close");

    assert.equal(exitCode, 0);
    assert.equal(events.length, 1);
    assert.equal(events[0].eventType, "command_invoked");
    assert.equal(events[0].source, "create-app");
    assert.equal(events[0].packageName, "@farm.js/create-app");
    assert.equal(events[0].command, "list-templates");
  } finally {
    server.close();
    await once(server, "close");
    await rm(configDir, { recursive: true, force: true });
  }
});

test("generates a buildable starter application", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-"));

  try {
    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "generated-app",
        "--template",
        "basic",
        "--skip-install",
      ],
      {
        cwd: tempDir,
        env: {
          ...process.env,
          npm_config_user_agent: "pnpm/10.15.0 npm/? node/v22.0.0",
        },
        stdio: "pipe",
      },
    );

    const templatePackage = JSON.parse(
      await readFile(path.join(packageDir, "templates/basic/package.json"), "utf8"),
    );
    const generatedPackage = JSON.parse(
      await readFile(path.join(tempDir, "generated-app/package.json"), "utf8"),
    );

    assert.equal(generatedPackage.name, "generated-app");
    assert.equal(generatedPackage.packageManager, "pnpm@10.15.0");
    assert.equal(
      generatedPackage.dependencies["@farm.js/core"],
      templatePackage.dependencies["@farm.js/core"],
    );
    assert.equal(
      generatedPackage.dependencies["@fontsource-variable/geist"],
      templatePackage.dependencies["@fontsource-variable/geist"],
    );
    assert.equal(
      generatedPackage.dependencies["@fontsource-variable/geist-mono"],
      templatePackage.dependencies["@fontsource-variable/geist-mono"],
    );
    assert.equal(
      generatedPackage.devDependencies["@farm.js/cli"],
      templatePackage.devDependencies["@farm.js/cli"],
    );
    assert.equal(
      generatedPackage.devDependencies.tailwindcss,
      templatePackage.devDependencies.tailwindcss,
    );
    assert.equal(generatedPackage.dependencies.react, templatePackage.dependencies.react);
    assert.equal(
      generatedPackage.dependencies["react-dom"],
      templatePackage.dependencies["react-dom"],
    );
    assert.equal(
      generatedPackage.devDependencies["@types/react"],
      templatePackage.devDependencies["@types/react"],
    );
    assert.equal(
      generatedPackage.devDependencies["@types/react-dom"],
      templatePackage.devDependencies["@types/react-dom"],
    );

    const generatedHomePage = await readFile(
      path.join(tempDir, "generated-app/src/app/page.tsx"),
      "utf8",
    );
    assert.doesNotMatch(generatedHomePage, /from "@farm\.js\/core\/version"/);
    assert.match(generatedHomePage, /Edit <code>page\.tsx<\/code> to begin/);
    assert.match(generatedHomePage, /<code>page\.tsx<\/code>/);
    assert.match(generatedHomePage, /Farm\.js \/ Basic starter/);
    assert.match(generatedHomePage, /className="command-list"/);
    assert.match(generatedHomePage, /className="resource-links"/);
    assert.doesNotMatch(generatedHomePage, /<header/);
    assert.doesNotMatch(generatedHomePage, /hero-description/);
    assert.doesNotMatch(generatedHomePage, /from "farm\//);

    const generatedResourceLinks = await readFile(
      path.join(tempDir, "generated-app/src/components/resource-links.tsx"),
      "utf8",
    );
    assert.match(generatedResourceLinks, /function DocsIcon\(\)/);
    assert.match(generatedResourceLinks, /function GitHubIcon\(\)/);
    assert.match(generatedResourceLinks, /function ResourceSeparator\(\)/);
    assert.match(generatedResourceLinks, /className="resource-separator"/);
    assert.match(generatedResourceLinks, /aria-hidden="true"/);
    assert.match(generatedResourceLinks, /href="https:\/\/farmjs\.dev"/);
    assert.doesNotMatch(generatedResourceLinks, /https:\/\/farm\.js\.dev/);
    assert.doesNotMatch(generatedResourceLinks, /Docs ↗|GitHub ↗/);

    const generatedStyles = await readFile(
      path.join(tempDir, "generated-app/src/app/globals.css"),
      "utf8",
    );
    assert.match(generatedStyles, /@fontsource-variable\/geist\/wght\.css/);
    assert.match(generatedStyles, /@fontsource-variable\/geist-mono\/wght\.css/);
    assert.match(generatedStyles, /--paper: #000000/);
    assert.match(generatedStyles, /\.hero-section \{[^}]*min-height: 100vh/s);
    assert.match(generatedStyles, /align-items: center/);
    assert.match(generatedStyles, /justify-content: flex-start/);
    assert.match(generatedStyles, /\.resource-icon/);
    assert.doesNotMatch(generatedStyles, /background-image:/);

    const generatedLayout = await readFile(
      path.join(tempDir, "generated-app/src/app/layout.tsx"),
      "utf8",
    );
    assert.match(generatedLayout, /url: "\/favicon\.svg"/);
    assert.match(generatedLayout, /type: "image\/svg\+xml"/);

    const generatedFavicon = await readFile(
      path.join(tempDir, "generated-app/public/favicon.svg"),
      "utf8",
    );
    assert.match(generatedFavicon, /<title id="title">Farming Labs<\/title>/);

    const generatedConfig = await readFile(
      path.join(tempDir, "generated-app/farm.config.ts"),
      "utf8",
    );
    assert.doesNotMatch(generatedConfig, /srcDir/);
    assert.match(generatedConfig, /theme:\s*\{\s*default: "dark"/s);
    assert.match(generatedConfig, /import \{ devtools \} from "@farm\.js\/devtools"/);
    assert.match(generatedConfig, /plugins: \[devtools\(\)\]/);
    assert.equal(
      generatedPackage.devDependencies["@farm.js/devtools"],
      templatePackage.devDependencies["@farm.js/devtools"],
    );
    assert.ok(generatedPackage.devDependencies["@farm.js/devtools"]);

    const generatedTsconfig = JSON.parse(
      await readFile(path.join(tempDir, "generated-app/tsconfig.json"), "utf8"),
    );
    assert.deepEqual(generatedTsconfig.compilerOptions.paths, {
      "@/*": ["./src/*"],
    });

    const generatedGitignore = await readFile(
      path.join(tempDir, "generated-app/.gitignore"),
      "utf8",
    );
    assert.match(generatedGitignore, /^\.env$/m);
    assert.match(generatedGitignore, /^\.netlify\/?$/m);
    assert.match(generatedGitignore, /^\.env\.local$/m);
    assert.match(generatedGitignore, /^\*\.sqlite$/m);
    assert.match(generatedGitignore, /^\*\.sqlite-\*$/m);

    const templatePnpmWorkspace = await readFile(
      path.join(packageDir, "templates/basic/pnpm-workspace.yaml"),
      "utf8",
    );
    const generatedPnpmWorkspace = await readFile(
      path.join(tempDir, "generated-app/pnpm-workspace.yaml"),
      "utf8",
    );
    assert.equal(generatedPnpmWorkspace, templatePnpmWorkspace);
    assert.match(generatedPnpmWorkspace, /^packages:\n  - "\."$/m);
    assert.match(generatedPnpmWorkspace, /^allowBuilds:$/m);
    assert.match(generatedPnpmWorkspace, /^  "@prisma\/client": true$/m);
    // `farm add integration better-auth` installs this driver, whose binding a script fetches.
    assert.match(generatedPnpmWorkspace, /^  better-sqlite3: true$/m);
    assert.match(generatedPnpmWorkspace, /^  esbuild: true$/m);
    assert.match(generatedPnpmWorkspace, /^  sharp: true$/m);
    assert.match(generatedPnpmWorkspace, /^  vue-demi: true$/m);
    assert.match(generatedPnpmWorkspace, /^minimumReleaseAgeExclude:$/m);
    assert.match(generatedPnpmWorkspace, /^  - "@farm\.js\/\*"$/m);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("generates the React Compiler starter with the shared dark starter UI", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-react-compiler-"));

  try {
    const output = execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "compiler-app",
        "--template",
        "react-compiler",
        "--typescript",
        "--skip-install",
      ],
      {
        cwd: tempDir,
        encoding: "utf8",
        env: {
          ...process.env,
          npm_config_user_agent: "pnpm/11.18.0 npm/? node/v22.0.0",
        },
      },
    );

    assert.doesNotMatch(output, /Star it:/);

    const templateDir = path.join(packageDir, "templates/react-compiler");
    const basicTemplateDir = path.join(packageDir, "templates/basic");
    const generatedDir = path.join(tempDir, "compiler-app");
    const templatePackage = JSON.parse(
      await readFile(path.join(templateDir, "package.json"), "utf8"),
    );
    const generatedPackage = JSON.parse(
      await readFile(path.join(generatedDir, "package.json"), "utf8"),
    );

    assert.equal(generatedPackage.name, "compiler-app");
    assert.equal(generatedPackage.packageManager, "pnpm@11.18.0");
    assert.equal(
      generatedPackage.dependencies["@farm.js/core"],
      templatePackage.dependencies["@farm.js/core"],
    );
    assert.equal(
      generatedPackage.dependencies["@farm.js/react"],
      templatePackage.dependencies["@farm.js/react"],
    );
    assert.equal(
      generatedPackage.devDependencies["@farm.js/cli"],
      templatePackage.devDependencies["@farm.js/cli"],
    );
    assert.equal(
      generatedPackage.scripts.experiment,
      "pnpm run build && node scripts/verify-experiment.mjs",
    );
    assert.equal(generatedPackage.scripts["experiment:heavy"], undefined);
    assert.equal(generatedPackage.devDependencies.tailwindcss, "^4.0.0");

    const config = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
    assert.match(config, /from "@farm\.js\/react"/);
    assert.match(config, /react\(\{\s*compiler: compilerEnabled/s);
    assert.match(config, /FARM_REACT_COMPILER_ENABLED/);
    assert.match(config, /theme:\s*\{\s*default: "dark"/s);

    const page = await readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8");
    assert.match(page, /className="landing-main"/);
    assert.match(page, /Farm\.js \/ React Compiler starter/);
    assert.doesNotMatch(page, /Experimental/);
    assert.doesNotMatch(page, />Opt-in<\/span>/);
    assert.match(page, /The compiler handles the rest\./);
    assert.match(page, /data-compiler-status/);
    assert.match(page, /publicEnv\.FARM_REACT_COMPILER_ENABLED/);
    assert.match(page, /<CompilerComparison \/>/);
    assert.match(page, /<ResourceLinks className="resource-links" \/>/);

    const comparison = await readFile(
      path.join(generatedDir, "src/components/compiler-comparison.tsx"),
      "utf8",
    );
    assert.match(comparison, /export function CompiledCounter/);
    assert.match(comparison, /"use no compiler"/);
    assert.match(comparison, /data-path="compiled"/);
    assert.match(comparison, /data-path="react"/);

    assert.equal(
      await readFile(path.join(templateDir, "src/components/resource-links.tsx"), "utf8"),
      await readFile(path.join(basicTemplateDir, "src/components/resource-links.tsx"), "utf8"),
    );

    for (const relativePath of [
      "src/app/globals.css",
      "src/app/page.tsx",
      "src/components/compiler-comparison.tsx",
      "src/components/resource-links.tsx",
    ]) {
      assert.equal(
        await readFile(path.join(generatedDir, relativePath), "utf8"),
        await readFile(path.join(templateDir, relativePath), "utf8"),
      );
    }

    assert.match(
      await readFile(path.join(generatedDir, "README.md"), "utf8"),
      /^# Farm\.js React Compiler Starter/m,
    );
    await readFile(path.join(generatedDir, "scripts/verify-experiment.mjs"), "utf8");
    assert.match(await readFile(path.join(generatedDir, ".gitignore"), "utf8"), /^\.farm\/$/m);

    const generatedWorkspace = await readFile(
      path.join(generatedDir, "pnpm-workspace.yaml"),
      "utf8",
    );
    assert.match(generatedWorkspace, /^  better-sqlite3: true$/m);
    assert.match(generatedWorkspace, /^minimumReleaseAgeExclude:$/m);
    assert.match(generatedWorkspace, /^  - "@farm\.js\/\*"$/m);

    assert.match(output, /React AOT compiler is opt-in/);
    assert.match(output, /pnpm experiment/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("generates a Solid starter while keeping React as the default renderer", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-solid-"));

  try {
    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "solid-app",
        "--template",
        "basic",
        "--renderer",
        "solid",
        "--typescript",
        "--skip-install",
      ],
      { cwd: tempDir, stdio: "pipe" },
    );

    const generatedDir = path.join(tempDir, "solid-app");
    const packageJson = JSON.parse(await readFile(path.join(generatedDir, "package.json"), "utf8"));
    const config = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
    const page = await readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8");
    const apiRoute = await readFile(
      path.join(generatedDir, "src/app/api/greeting/route.ts"),
      "utf8",
    );
    const apiClient = await readFile(path.join(generatedDir, "src/lib/api.ts"), "utf8");
    const tsconfig = JSON.parse(await readFile(path.join(generatedDir, "tsconfig.json"), "utf8"));

    assert.equal(
      packageJson.dependencies["@farm.js/solid"],
      await workspaceRendererVersion("farm-solid"),
    );
    assert.equal(packageJson.dependencies["solid-js"], "1.9.18");
    await assertRendererNeutralStarter(generatedDir, packageJson);
    assert.match(config, /renderer: solid\(\)/);
    assert.match(config, /from "@farm\.js\/solid"/);
    assert.match(page, /createSignal/);
    assert.match(page, /apiClient\.greeting\.post/);
    assert.match(apiRoute, /createEndpoint/);
    assert.match(apiRoute, /Farm\.js server/);
    assert.match(apiClient, /createApiClients<APIRouter>/);
    assert.match(apiClient, /export const \{ api, apiClient \}/);
    assert.match(apiClient, /routes: apiRoutes/);
    assert.match(apiClient, /from "@farm\.js\/core\/api\/client"/);
    assert.doesNotMatch(apiClient, /from ["'].*(?:route|server)["']/);
    assert.equal(tsconfig.compilerOptions.jsx, "preserve");
    assert.equal(tsconfig.compilerOptions.jsxImportSource, "solid-js");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("generates a Preact starter with typed server interaction", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-preact-"));

  try {
    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "preact-app",
        "--template",
        "basic",
        "--renderer",
        "preact",
        "--typescript",
        "--skip-install",
      ],
      { cwd: tempDir, stdio: "pipe" },
    );

    const generatedDir = path.join(tempDir, "preact-app");
    const packageJson = JSON.parse(await readFile(path.join(generatedDir, "package.json"), "utf8"));
    const config = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
    const page = await readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8");
    const apiRoute = await readFile(
      path.join(generatedDir, "src/app/api/greeting/route.ts"),
      "utf8",
    );
    const apiClient = await readFile(path.join(generatedDir, "src/lib/api.ts"), "utf8");
    const tsconfig = JSON.parse(await readFile(path.join(generatedDir, "tsconfig.json"), "utf8"));
    const rendererPackage = JSON.parse(
      await readFile(path.join(packageDir, "..", "farm-preact", "package.json"), "utf8"),
    );

    assert.equal(packageJson.dependencies["@farm.js/preact"], rendererPackage.version);
    assert.equal(packageJson.dependencies.preact, "10.29.8");
    await assertRendererNeutralStarter(generatedDir, packageJson);
    assert.match(config, /renderer: preact\(\)/);
    assert.match(config, /from "@farm\.js\/preact"/);
    assert.match(page, /useState/);
    assert.match(page, /apiClient\.greeting\.post/);
    assert.match(page, /Edit <code>page\.tsx<\/code>/);
    assert.match(apiRoute, /createEndpoint/);
    assert.match(apiRoute, /Farm\.js server/);
    assert.match(apiClient, /createApiClients<APIRouter>/);
    assert.match(apiClient, /export const \{ api, apiClient \}/);
    assert.match(apiClient, /routes: apiRoutes/);
    assert.match(apiClient, /from "@farm\.js\/core\/api\/client"/);
    assert.doesNotMatch(apiClient, /from ["'].*(?:route|server)["']/);
    assert.equal(tsconfig.compilerOptions.jsx, "react-jsx");
    assert.equal(tsconfig.compilerOptions.jsxImportSource, "preact");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("generates a Vue SFC starter with typed server interaction", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-vue-"));

  try {
    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "vue-app",
        "--template",
        "basic",
        "--renderer",
        "vue",
        "--typescript",
        "--skip-install",
      ],
      { cwd: tempDir, stdio: "pipe" },
    );

    const generatedDir = path.join(tempDir, "vue-app");
    const packageJson = JSON.parse(await readFile(path.join(generatedDir, "package.json"), "utf8"));
    const config = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
    const page = await readFile(path.join(generatedDir, "src/app/page.vue"), "utf8");
    const layout = await readFile(path.join(generatedDir, "src/app/layout.vue"), "utf8");
    const tsconfig = JSON.parse(await readFile(path.join(generatedDir, "tsconfig.json"), "utf8"));

    assert.equal(
      packageJson.dependencies["@farm.js/vue"],
      await workspaceRendererVersion("farm-vue"),
    );
    assert.equal(packageJson.dependencies.vue, "3.5.44");
    await assertRendererNeutralStarter(generatedDir, packageJson);
    assert.equal(packageJson.scripts["type-check"], "vue-tsc --noEmit");
    assert.ok(packageJson.devDependencies["@farm.js/devtools"]);
    assert.match(config, /plugins: \[devtools\(\)\]/);
    assert.match(config, /renderer: vue\(\)/);
    assert.match(config, /from "@farm\.js\/vue"/);
    assert.match(page, /export const hydrate = true/);
    assert.match(page, /apiClient\.greeting\.post/);
    assert.match(page, /Edit <code>page\.vue<\/code>/);
    assert.match(layout, /<slot \/>/);
    assert.deepEqual(tsconfig.include, ["src/**/*.ts", "src/**/*.vue", "farm.config.ts"]);
    await assert.rejects(readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8"));
    await assert.rejects(readFile(path.join(generatedDir, "src/app/layout.tsx"), "utf8"));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("generates a Svelte starter with typed server interaction", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-svelte-"));

  try {
    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "svelte-app",
        "--template",
        "basic",
        "--renderer",
        "svelte",
        "--typescript",
        "--skip-install",
      ],
      { cwd: tempDir, stdio: "pipe" },
    );

    const generatedDir = path.join(tempDir, "svelte-app");
    const packageJson = JSON.parse(await readFile(path.join(generatedDir, "package.json"), "utf8"));
    const config = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
    const page = await readFile(path.join(generatedDir, "src/app/page.svelte"), "utf8");
    const layout = await readFile(path.join(generatedDir, "src/app/layout.svelte"), "utf8");
    const tsconfig = JSON.parse(await readFile(path.join(generatedDir, "tsconfig.json"), "utf8"));
    const rendererPackage = JSON.parse(
      await readFile(path.join(packageDir, "..", "farm-svelte", "package.json"), "utf8"),
    );

    assert.equal(packageJson.dependencies["@farm.js/svelte"], rendererPackage.version);
    assert.equal(packageJson.dependencies.svelte, "5.56.8");
    await assertRendererNeutralStarter(generatedDir, packageJson);
    assert.equal(packageJson.scripts["type-check"], "svelte-check --tsconfig ./tsconfig.json");
    assert.match(config, /renderer: svelte\(\)/);
    assert.match(config, /from "@farm\.js\/svelte"/);
    assert.match(page, /export const hydrate = true/);
    assert.match(page, /apiClient\.greeting\.post/);
    assert.match(page, /Edit <code>page\.svelte<\/code>/);
    assert.match(page, /let message = \$state/);
    assert.match(layout, /\{@render children\?\.\(\)\}/);
    assert.deepEqual(tsconfig.include, ["src/**/*.ts", "src/**/*.svelte", "farm.config.ts"]);
    await assert.rejects(readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8"));
    await assert.rejects(readFile(path.join(generatedDir, "src/app/layout.tsx"), "utf8"));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

const betterAuthRenderers = [
  {
    name: "preact",
    packageName: "@farm.js/preact",
    label: "Preact",
    authClient: "better-auth/client",
    page: "page.tsx",
    form: "auth-form.tsx",
    nativePattern: /from "preact\/hooks"/,
  },
  {
    name: "solid",
    packageName: "@farm.js/solid",
    label: "Solid",
    authClient: "better-auth/solid",
    page: "page.tsx",
    form: "auth-form.tsx",
    nativePattern: /createSignal/,
  },
  {
    name: "vue",
    packageName: "@farm.js/vue",
    label: "Vue",
    authClient: "better-auth/vue",
    page: "page.vue",
    form: "auth-form.vue",
    nativePattern: /computed, ref/,
  },
  {
    name: "svelte",
    packageName: "@farm.js/svelte",
    label: "Svelte",
    authClient: "better-auth/svelte",
    page: "page.svelte",
    form: "auth-form.svelte",
    nativePattern: /\$state\(false\)/,
  },
];

test("generates renderer-native Better Auth starters", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-native-auth-"));
  const templatePackage = JSON.parse(
    await readFile(path.join(packageDir, "templates/better-auth/package.json"), "utf8"),
  );

  try {
    for (const renderer of betterAuthRenderers) {
      const projectName = `${renderer.name}-auth-app`;
      execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          "better-auth",
          "--renderer",
          renderer.name,
          "--typescript",
          "--skip-install",
        ],
        { cwd: tempDir, stdio: "pipe" },
      );

      const generatedDir = path.join(tempDir, projectName);
      const packageJson = JSON.parse(
        await readFile(path.join(generatedDir, "package.json"), "utf8"),
      );
      const config = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
      const auth = await readFile(path.join(generatedDir, "src/lib/auth.ts"), "utf8");
      const migration = await readFile(path.join(generatedDir, "src/lib/migrate-auth.ts"), "utf8");
      const home = await readFile(path.join(generatedDir, "src/app", renderer.page), "utf8");
      const form = await readFile(path.join(generatedDir, "src/components", renderer.form), "utf8");
      const authClient = await readFile(path.join(generatedDir, "src/lib/auth-client.ts"), "utf8");

      assert.equal(typeof packageJson.dependencies[renderer.packageName], "string");
      assert.equal(
        packageJson.dependencies["@farm.js/better-auth"],
        templatePackage.dependencies["@farm.js/better-auth"],
      );
      assert.equal(packageJson.dependencies["better-auth"], "1.7.14");
      assert.equal(
        packageJson.scripts["auth:migrate"],
        "node --experimental-strip-types src/lib/migrate-auth.ts",
      );
      assert.equal(packageJson.dependencies.react, undefined);
      assert.equal(packageJson.dependencies["react-dom"], undefined);
      assert.equal(packageJson.devDependencies["@types/react"], undefined);
      assert.equal(packageJson.devDependencies["@types/react-dom"], undefined);
      assert.match(config, new RegExp(`renderer: ${renderer.name}\\(\\)`));
      assert.match(config, /auth: betterAuth\(\{ instance: auth \}\)/);
      assert.match(config, /command: "pnpm auth:migrate"/);
      assert.doesNotMatch(auth, /runMigrations/);
      assert.match(migration, /await migrations\.runMigrations\(\)/);
      assert.match(migration, /await authDatabase\.end\(\)/);
      assert.match(home, new RegExp(`Farm\\.js / ${renderer.label} \\+ Better Auth`));
      assert.match(home, /Get started/);
      assert.match(form, renderer.nativePattern);
      assert.doesNotMatch(form, /from "react/);
      assert.match(authClient, new RegExp(`from "${renderer.authClient.replace("/", "\\/")}"`));
      await readFile(path.join(generatedDir, "src/app/dashboard/middleware.ts"), "utf8");

      if (renderer.name === "vue" || renderer.name === "svelte") {
        await assert.rejects(readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8"));
        await assert.rejects(
          readFile(path.join(generatedDir, "src/components/auth-form.tsx"), "utf8"),
        );
      }
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("Better Auth starter trusts the dev server's own origin and requires BETTER_AUTH_URL in production", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-better-auth-origin-"));

  try {
    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "origin-app",
        "--template",
        "better-auth",
        "--typescript",
        "--skip-install",
      ],
      { cwd: tempDir, stdio: "pipe" },
    );

    const generatedDir = path.join(tempDir, "origin-app");
    const auth = await readFile(path.join(generatedDir, "src/lib/auth.ts"), "utf8");
    const envExample = await readFile(path.join(generatedDir, ".env.example"), "utf8");
    assert.doesNotMatch(auth, /BETTER_AUTH_URL \?\? "http:\/\/localhost:3000"/);
    assert.match(
      auth,
      /trustedOrigins: authBaseUrl \? \[new URL\(authBaseUrl\)\.origin\] : devServerOrigin/,
    );
    assert.match(envExample, /^# BETTER_AUTH_URL=/m);
    assert.doesNotMatch(envExample, /^BETTER_AUTH_URL=/m);

    // Run the generated module with stand-ins for its SDKs: betterAuth() returns its options.
    for (const [name, source] of [
      ["better-auth", "export const betterAuth = (options) => options;\n"],
      ["pg", 'export class Pool extends (await import("node:events")).EventEmitter {}\n'],
    ]) {
      const dir = path.join(generatedDir, "node_modules", name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        path.join(dir, "package.json"),
        JSON.stringify({ name, type: "module", exports: "./index.js" }),
      );
      await writeFile(path.join(dir, "index.js"), source);
    }
    const probe = `
const { auth, authDatabase } = await import("./src/lib/auth.ts");
// The pool emits this when the server closes an idle connection. Without a listener it throws.
authDatabase.emit("error", new Error("terminating connection"));
const trusted = typeof auth.trustedOrigins === "function"
  ? (url) => auth.trustedOrigins(new Request(url + "/api/auth/sign-in/email"))
  : () => auth.trustedOrigins;
console.log(JSON.stringify({
  baseURL: auth.baseURL,
  origins: Object.fromEntries(
    ["http://localhost:3311", "http://10.0.2.2:3311", "http://192.168.1.20:5173", "http://[::1]:3311",
     "http://app.localhost:3311", "http://evil.example:3311"].map((url) => [url, trusted(url)]),
  ),
  withoutRequest: typeof auth.trustedOrigins === "function" ? auth.trustedOrigins() : null,
}));
`;
    const run = (env) => {
      const childEnv = {
        ...process.env,
        BETTER_AUTH_SECRET: "test-secret",
        DATABASE_URL: "postgresql://user:password@localhost/database",
        ...env,
      };
      for (const [key, value] of Object.entries(childEnv)) {
        if (value === undefined) delete childEnv[key];
      }
      return execFileSync(
        process.execPath,
        ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", probe],
        { cwd: generatedDir, env: childEnv, encoding: "utf8", stdio: "pipe" },
      );
    };

    const dev = JSON.parse(run({ NODE_ENV: "development", BETTER_AUTH_URL: undefined }));
    assert.equal(dev.baseURL, "http://localhost:3000");
    for (const origin of [
      "http://localhost:3311",
      "http://10.0.2.2:3311",
      "http://192.168.1.20:5173",
      "http://[::1]:3311",
      "http://app.localhost:3311",
    ]) {
      assert.deepEqual(dev.origins[origin], [origin]);
    }
    // A DNS-rebinding name sends a matching Host and Origin, but is never trusted.
    assert.deepEqual(dev.origins["http://evil.example:3311"], []);
    assert.deepEqual(dev.withoutRequest, []);

    // A configured URL stays authoritative in development.
    const configured = JSON.parse(
      run({ NODE_ENV: "development", BETTER_AUTH_URL: "http://app.localhost:4000" }),
    );
    assert.equal(configured.baseURL, "http://app.localhost:4000");
    assert.deepEqual(configured.origins["http://10.0.2.2:3311"], ["http://app.localhost:4000"]);

    const production = JSON.parse(
      run({ NODE_ENV: "production", BETTER_AUTH_URL: "https://app.example.com" }),
    );
    assert.deepEqual(production.origins["http://localhost:3311"], ["https://app.example.com"]);
    assert.throws(
      () => run({ NODE_ENV: "production", BETTER_AUTH_URL: undefined }),
      (error) => /BETTER_AUTH_URL is required in production/.test(String(error.stderr)),
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

for (const template of [
  {
    name: "auth",
    dependency: "@farm.js/auth",
    homePagePattern: /auth\.session\(\)/,
    brandPattern: /Farm\.js \/ Auth starter/,
    instructionPattern:
      /Farm\.js Auth uses local SQLite automatically and generates a random \.farm\/auth-secret/,
    betterCall: "1.3.2",
  },
  {
    name: "better-auth",
    dependency: "@farm.js/better-auth",
    homePagePattern: /getServerSession\(\)/,
    brandPattern: /Farm\.js \/ Better Auth starter/,
    instructionPattern: /copy \.env\.example to \.env\.local/,
    betterCall: "1.3.7",
  },
]) {
  test(`generates the ${template.name} starter with setup guidance`, async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), `create-farm-app-${template.name}-`));

    try {
      const output = execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          "generated-app",
          "--template",
          template.name,
          "--typescript",
          "--skip-install",
        ],
        {
          cwd: tempDir,
          encoding: "utf8",
          env: {
            ...process.env,
            npm_config_user_agent: "pnpm/11.18.0 npm/? node/v22.0.0",
          },
        },
      );

      const templateDir = path.join(packageDir, "templates", template.name);
      const generatedDir = path.join(tempDir, "generated-app");
      const templatePackage = JSON.parse(
        await readFile(path.join(templateDir, "package.json"), "utf8"),
      );
      const generatedPackage = JSON.parse(
        await readFile(path.join(generatedDir, "package.json"), "utf8"),
      );

      assert.equal(generatedPackage.name, "generated-app");
      assert.equal(generatedPackage.packageManager, "pnpm@11.18.0");
      assert.equal(
        generatedPackage.dependencies[template.dependency],
        templatePackage.dependencies[template.dependency],
      );
      assert.equal(
        generatedPackage.dependencies["@farm.js/core"],
        templatePackage.dependencies["@farm.js/core"],
      );
      assert.equal(
        generatedPackage.dependencies["@fontsource-variable/geist"],
        templatePackage.dependencies["@fontsource-variable/geist"],
      );
      assert.equal(
        generatedPackage.dependencies["@fontsource-variable/geist-mono"],
        templatePackage.dependencies["@fontsource-variable/geist-mono"],
      );
      assert.equal(generatedPackage.dependencies["better-call"], template.betterCall);
      assert.equal(
        generatedPackage.devDependencies["@farm.js/cli"],
        templatePackage.devDependencies["@farm.js/cli"],
      );

      const generatedHomePage = await readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8");
      assert.match(generatedHomePage, template.homePagePattern);
      assert.match(generatedHomePage, template.brandPattern);
      assert.match(generatedHomePage, /className="hero-section"/);
      assert.match(generatedHomePage, /className="command-list"/);
      assert.match(generatedHomePage, /className="resource-links"/);
      assert.doesNotMatch(generatedHomePage, /SiteHeader/);
      assert.doesNotMatch(generatedHomePage, /hero-description/);
      assert.doesNotMatch(generatedHomePage, /className="flow-section"/);

      const generatedResourceLinks = await readFile(
        path.join(generatedDir, "src/components/resource-links.tsx"),
        "utf8",
      );
      assert.match(generatedResourceLinks, /function DocsIcon\(\)/);
      assert.match(generatedResourceLinks, /function GitHubIcon\(\)/);
      assert.match(generatedResourceLinks, /function ResourceSeparator\(\)/);
      assert.match(generatedResourceLinks, /className="resource-separator"/);
      assert.match(generatedResourceLinks, /aria-hidden="true"/);
      assert.match(generatedResourceLinks, /href="https:\/\/farmjs\.dev"/);
      assert.doesNotMatch(generatedResourceLinks, /https:\/\/farm\.js\.dev/);
      assert.doesNotMatch(generatedResourceLinks, /Docs ↗|GitHub ↗/);

      const generatedSiteHeader = await readFile(
        path.join(generatedDir, "src/components/site-header.tsx"),
        "utf8",
      );
      assert.match(generatedSiteHeader, /href="https:\/\/farmjs\.dev"/);
      assert.doesNotMatch(generatedSiteHeader, /https:\/\/farm\.js\.dev/);

      const generatedStyles = await readFile(
        path.join(generatedDir, "src/app/globals.css"),
        "utf8",
      );
      assert.match(generatedStyles, /@fontsource-variable\/geist\/wght\.css/);
      assert.match(generatedStyles, /@fontsource-variable\/geist-mono\/wght\.css/);
      assert.match(generatedStyles, /background: rgb\(255 255 255 \/ 0\.025\)/);
      assert.match(generatedStyles, /\.hero-section \{[^}]*min-height: 100vh/s);
      assert.match(generatedStyles, /align-items: center/);
      assert.match(generatedStyles, /justify-content: flex-start/);
      assert.match(generatedStyles, /\.resource-icon/);
      assert.doesNotMatch(generatedStyles, /background-image:/);

      const generatedAuthShell = await readFile(
        path.join(generatedDir, "src/components/auth-shell.tsx"),
        "utf8",
      );
      assert.match(generatedAuthShell, /className="auth-home-link"/);
      assert.match(generatedAuthShell, /className="auth-resource-links"/);
      assert.match(generatedAuthShell, template.brandPattern);
      assert.doesNotMatch(generatedAuthShell, /auth-context/);

      const generatedAuthForm = await readFile(
        path.join(generatedDir, "src/components/auth-form.tsx"),
        "utf8",
      );
      assert.match(generatedAuthForm, /01 \/ SIGN UP/);
      assert.match(generatedAuthForm, /Create account\./);
      assert.doesNotMatch(generatedAuthForm, /Add social providers/);

      const generatedWorkspace = await readFile(
        path.join(generatedDir, "pnpm-workspace.yaml"),
        "utf8",
      );
      assert.match(generatedWorkspace, /^packages:\n  - "\."$/m);
      assert.match(generatedWorkspace, /^allowBuilds:$/m);
      assert.match(generatedWorkspace, /^minimumReleaseAgeExclude:$/m);
      assert.match(generatedWorkspace, /^  - "@farm\.js\/\*"$/m);

      const generatedGitignore = await readFile(path.join(generatedDir, ".gitignore"), "utf8");
      assert.match(generatedGitignore, /^\.env\.local$/m);
      assert.match(generatedGitignore, /^\.netlify\/?$/m);
      const generatedConfig = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
      assert.match(generatedConfig, /theme:\s*\{\s*default: "dark"/s);
      assertNoSecretValues(await readFile(path.join(generatedDir, ".env.example"), "utf8"));
      const generatedReadme = await readFile(path.join(generatedDir, "README.md"), "utf8");
      assert.match(generatedReadme, /^# Farm\.js /);

      assert.match(output, /Create Farm\.js App/);
      assert.match(output, template.instructionPattern);
      assert.match(output, /pnpm install/);
      assert.match(output, /pnpm dev/);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
}

const integrationTemplates = [
  {
    name: "ai",
    label: "AI",
    route: "ai",
    packageName: "@farm.js/ai",
    env: ["AI_GATEWAY_API_KEY"],
  },
  {
    name: "auth0",
    label: "Auth0",
    route: "auth0",
    packageName: "@farm.js/auth0",
    env: ["AUTH0_DOMAIN", "AUTH0_CLIENT_ID", "AUTH0_CLIENT_SECRET", "AUTH0_SECRET"],
  },
  {
    name: "authjs",
    label: "Auth.js",
    route: "authjs",
    packageName: "@farm.js/authjs",
    env: ["AUTH_SECRET", "AUTH_GITHUB_ID", "AUTH_GITHUB_SECRET"],
  },
  {
    name: "autumn",
    label: "Autumn",
    route: "autumn",
    packageName: "@farm.js/autumn",
    env: ["AUTUMN_SECRET_KEY", "AUTUMN_WEBHOOK_SECRET", "APP_BASE_URL"],
  },
  {
    name: "clerk",
    label: "Clerk",
    route: "clerk",
    packageName: "@farm.js/clerk",
    env: ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"],
  },
  {
    name: "jobs-inngest",
    label: "Inngest",
    route: "jobs-inngest",
    packageName: "@farm.js/jobs",
    env: ["INNGEST_APP_ID", "INNGEST_EVENT_KEY", "INNGEST_SIGNING_KEY"],
  },
  {
    name: "jobs-trigger",
    label: "Trigger.dev",
    route: "jobs-trigger",
    packageName: "@farm.js/jobs",
    env: ["TRIGGER_PROJECT_REF", "TRIGGER_SECRET_KEY", "TRIGGER_WEBHOOK_SECRET"],
  },
  {
    name: "polar",
    label: "Polar",
    route: "polar",
    packageName: "@farm.js/polar",
    env: ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET", "APP_BASE_URL"],
  },
  {
    name: "resend",
    label: "Resend",
    route: "resend",
    packageName: "@farm.js/email",
    env: ["RESEND_API_KEY", "RESEND_FROM_EMAIL", "RESEND_WEBHOOK_SECRET"],
  },
  {
    name: "stripe",
    label: "Stripe",
    route: "stripe",
    packageName: "@farm.js/stripe",
    env: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  },
  {
    name: "supabase",
    label: "Supabase",
    route: "supabase",
    packageName: "@farm.js/supabase",
    env: ["SUPABASE_URL", "SUPABASE_ANON_KEY", "APP_BASE_URL"],
  },
  {
    name: "unkey",
    label: "Unkey",
    route: "unkey",
    packageName: "@farm.js/unkey",
    env: ["UNKEY_ROOT_KEY", "UNKEY_API_ID", "UNKEY_BASE_URL"],
  },
  {
    name: "workos",
    label: "WorkOS",
    route: "workos",
    packageName: "@farm.js/workos",
    env: ["WORKOS_CLIENT_ID", "WORKOS_API_KEY", "WORKOS_COOKIE_PASSWORD"],
  },
];

test("generates every official integration starter", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-integrations-"));

  try {
    for (const template of integrationTemplates) {
      const projectName = `${template.name}-app`;
      const output = execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          template.name,
          "--typescript",
          "--skip-install",
        ],
        {
          cwd: tempDir,
          encoding: "utf8",
          env: {
            ...process.env,
            npm_config_user_agent: "pnpm/11.18.0 npm/? node/v22.0.0",
          },
        },
      );
      const generatedDir = path.join(tempDir, projectName);
      const packageJson = JSON.parse(
        await readFile(path.join(generatedDir, "package.json"), "utf8"),
      );
      const homePage = await readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8");
      const styles = await readFile(path.join(generatedDir, "src/app/globals.css"), "utf8");
      const environment = await readFile(path.join(generatedDir, ".env.example"), "utf8");
      const readme = await readFile(path.join(generatedDir, "README.md"), "utf8");

      assert.equal(packageJson.name, projectName);
      assert.equal(packageJson.packageManager, "pnpm@11.18.0");
      assert.equal(
        packageJson.dependencies[template.packageName],
        packageJson.dependencies["@farm.js/core"],
      );
      assert.equal(packageJson.dependencies["@farm.js/integrations"], undefined);
      assert.equal(packageJson.dependencies["class-variance-authority"], "^0.7.1");
      assert.match(homePage, new RegExp(`Farm\\.js / ${escapeRegExp(template.label)} starter`));
      assert.match(homePage, new RegExp(`href: "/integrations/${template.route}"`));
      assert.match(homePage, new RegExp(`Start at <code>/integrations/${template.route}</code>`));
      assert.match(homePage, /label: "Get started"/);
      assert.match(homePage, /cp \.env\.example \.env\.local/);
      assert.match(styles, /\[data-theme="dark"\] \{/);
      assert.doesNotMatch(styles, /^\.dark \{/m);
      assert.match(readme, new RegExp(`^# Farm\\.js ${escapeRegExp(template.label)} Starter`, "m"));
      assert.match(readme, /https:\/\/farmjs\.dev\/docs\/integrations/);
      assert.doesNotMatch(readme, /https:\/\/farm\.js\.dev/);
      await readFile(
        path.join(generatedDir, "src/app/integrations", template.route, "page.tsx"),
        "utf8",
      );

      for (const key of template.env) {
        assert.match(environment, new RegExp(`^${key}=`, "m"));
      }
      assertNoSecretValues(environment);

      if (template.name === "ai") {
        const chatRoute = await readFile(
          path.join(generatedDir, "src/app/api/chat/route.ts"),
          "utf8",
        );
        assert.match(chatRoute, /authorize: \(\) => process\.env\.NODE_ENV === "development"/);
      } else {
        assert.match(
          await readFile(path.join(generatedDir, "farm.config.ts"), "utf8"),
          /integrations: appIntegrations/,
        );
        await readFile(path.join(generatedDir, "src/lib/integrations.ts"), "utf8");
      }

      if (template.name === "authjs") {
        assert.equal(packageJson.dependencies["@auth/core"], "^0.41.3");
        assert.match(
          await readFile(path.join(generatedDir, "src/lib/auth.ts"), "utf8"),
          /GitHub\(\{/,
        );
      }
      if (template.name === "clerk") {
        assert.equal(packageJson.dependencies["@clerk/react"], "^6.4.3");
      }

      assert.match(output, new RegExp(`Open /integrations/${template.route}`));
      assert.match(output, /Copy \.env\.example to \.env\.local/);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

for (const { name, userAgent, windowsExtension } of [
  { name: "pnpm", userAgent: "pnpm/10.15.0 npm/? node/v22.0.0", windowsExtension: ".cmd" },
  // Bun installs bun.exe on Windows, not a .cmd shim. A .bat launcher stands in
  // for it: the installer must resolve the bare name rather than assume .cmd.
  { name: "bun", userAgent: "bun/1.2.0 npm/? node/v22.0.0", windowsExtension: ".bat" },
]) {
  test(`installs dependencies with the invoking package manager (${name})`, async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-install-"));
    const binDir = path.join(tempDir, "bin");
    const markerPath = path.join(tempDir, "install.json");
    const runnerPath = path.join(binDir, "fake-package-manager.cjs");
    const executablePath = path.join(
      binDir,
      process.platform === "win32" ? `${name}${windowsExtension}` : name,
    );

    try {
      await mkdir(binDir, { recursive: true });
      await writeFile(
        runnerPath,
        `const { writeFileSync } = require("node:fs");
writeFileSync(process.env.FARM_CREATE_APP_INSTALL_MARKER, JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
}));
`,
      );

      if (process.platform === "win32") {
        await writeFile(executablePath, `@"${process.execPath}" "${runnerPath}" %*\r\n`);
      } else {
        await writeFile(
          executablePath,
          `#!/bin/sh\nexec "${process.execPath}" "${runnerPath}" "$@"\n`,
        );
        await chmod(executablePath, 0o755);
      }

      const output = execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          "generated-app",
          "--template",
          "basic",
          "--typescript",
        ],
        {
          cwd: tempDir,
          encoding: "utf8",
          env: {
            ...process.env,
            FARM_CREATE_APP_INSTALL_MARKER: markerPath,
            PATH: `${binDir}${path.delimiter}${process.env.PATH || ""}`,
            npm_config_user_agent: userAgent,
          },
        },
      );

      const invocation = JSON.parse(await readFile(markerPath, "utf8"));
      const generatedPackage = JSON.parse(
        await readFile(path.join(tempDir, "generated-app/package.json"), "utf8"),
      );

      assert.deepEqual(invocation.args, ["install"]);
      assert.equal(
        await realpath(invocation.cwd),
        await realpath(path.join(tempDir, "generated-app")),
      );
      assert.equal(generatedPackage.packageManager, userAgent.split(" ")[0].replace("/", "@"));
      assert.match(output, new RegExp(`Installing dependencies with ${name}`));
      assert.match(output, /Dependencies installed/);
      assert.match(output, new RegExp(`${name} (run )?dev`));
      assert.doesNotMatch(output, new RegExp(`${name} install`));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
}

test("uses the invoking package manager throughout generated guidance", async () => {
  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "create-farm-app-package-manager-guidance-"),
  );
  const cases = [
    {
      name: "npm",
      userAgent: "npm/11.6.0 node/v22.0.0",
      dev: "npm run dev",
      migrate: "npm run auth:migrate",
      start: "npm run start",
      farmStart: "npm exec -- farm start",
      check: "npm run type-check && npm run build",
    },
    {
      name: "pnpm",
      userAgent: "pnpm/11.18.0 npm/? node/v22.0.0",
      dev: "pnpm dev",
      migrate: "pnpm auth:migrate",
      start: "pnpm start",
      farmStart: "pnpm exec farm start",
      check: "pnpm type-check && pnpm build",
    },
    {
      name: "yarn",
      userAgent: "yarn/4.9.2 npm/? node/v22.0.0",
      dev: "yarn dev",
      migrate: "yarn auth:migrate",
      start: "yarn start",
      farmStart: "yarn run farm start",
      check: "yarn type-check && yarn build",
    },
    {
      name: "bun",
      userAgent: "bun/1.2.22 npm/? node/v22.0.0",
      dev: "bun run dev",
      migrate: "bun run auth:migrate",
      start: "bun run start",
      farmStart: "bun run farm start",
      check: "bun run type-check && bun run build",
    },
  ];

  try {
    for (const packageManager of cases) {
      const projectName = `${packageManager.name}-app`;
      const output = execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          "better-auth",
          "--skip-install",
        ],
        {
          cwd: tempDir,
          encoding: "utf8",
          env: { ...process.env, npm_config_user_agent: packageManager.userAgent },
        },
      );
      const generatedDir = path.join(tempDir, projectName);
      const homePage = await readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8");
      const readme = await readFile(path.join(generatedDir, "README.md"), "utf8");
      const farmConfig = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
      const packageJson = JSON.parse(
        await readFile(path.join(generatedDir, "package.json"), "utf8"),
      );

      assert.match(homePage, new RegExp(`<code>${escapeRegExp(packageManager.dev)}</code>`));
      assert.match(readme, new RegExp(escapeRegExp(`${packageManager.name} install`)));
      assert.match(readme, new RegExp(escapeRegExp(packageManager.dev)));
      assert.match(readme, new RegExp(escapeRegExp(packageManager.migrate)));
      assert.match(readme, new RegExp(escapeRegExp(packageManager.start)));
      assert.match(readme, new RegExp(escapeRegExp(packageJson.scripts.start)));
      assert.ok(readme.includes(`\`${packageManager.farmStart}\``), packageManager.farmStart);
      assert.match(farmConfig, new RegExp(escapeRegExp(packageManager.migrate)));
      assert.equal(packageJson.scripts.check, packageManager.check);
      assert.match(output, new RegExp(escapeRegExp(packageManager.dev)));
      if (packageManager.name !== "pnpm") {
        assert.doesNotMatch(homePage, /<code>pnpm dev<\/code>/);
        assert.doesNotMatch(readme, /\bpnpm exec farm start\b/);
      }
    }

    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "npm-integration-app",
        "--template",
        "ai",
        "--skip-install",
      ],
      {
        cwd: tempDir,
        encoding: "utf8",
        env: { ...process.env, npm_config_user_agent: "npm/11.6.0 node/v22.0.0" },
      },
    );
    const integrationDir = path.join(tempDir, "npm-integration-app");
    assert.match(
      await readFile(path.join(integrationDir, "src/app/page.tsx"), "utf8"),
      /<code>npm run dev<\/code>/,
    );
    const integrationReadme = await readFile(path.join(integrationDir, "README.md"), "utf8");
    assert.match(integrationReadme, /npm install/);
    assert.match(integrationReadme, /npm run dev/);
    assert.doesNotMatch(integrationReadme, /pnpm (?:install|dev)/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("generates starters that start the built server and deploy to Vercel explicitly", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-self-host-"));
  const builtServer = "node .farm/.output/server/index.mjs";
  const starters = [
    { template: "basic" },
    ...["preact", "solid", "vue", "svelte"].map((renderer) => ({ template: "basic", renderer })),
    { template: "auth" },
    { template: "better-auth" },
    ...betterAuthRenderers.map(({ name }) => ({ template: "better-auth", renderer: name })),
  ];

  try {
    for (const { template, renderer } of starters) {
      const projectName = `${template}-${renderer ?? "react"}-app`;
      execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          template,
          ...(renderer ? ["--renderer", renderer] : []),
          "--typescript",
          "--skip-install",
        ],
        { cwd: tempDir, stdio: "pipe" },
      );

      const generatedDir = path.join(tempDir, projectName);
      const packageJson = JSON.parse(
        await readFile(path.join(generatedDir, "package.json"), "utf8"),
      );
      const farmConfig = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");

      // Hosts that prune devDependencies before `start` would lose the `farm`
      // CLI, so `start` runs the self-contained server that `farm build` emits.
      assert.equal(packageJson.scripts.start, builtServer, projectName);
      assert.equal(packageJson.scripts.deploy, "farm deploy --vercel", projectName);
      assert.doesNotMatch(farmConfig, /\btarget:/, projectName);
    }

    execFileSync(
      process.execPath,
      [
        path.join(packageDir, "bin/create-farm-app.js"),
        "react-compiler-app",
        "--template",
        "react-compiler",
        "--typescript",
        "--skip-install",
      ],
      { cwd: tempDir, stdio: "pipe" },
    );
    const compilerPackage = JSON.parse(
      await readFile(path.join(tempDir, "react-compiler-app/package.json"), "utf8"),
    );
    assert.equal(compilerPackage.scripts.start, builtServer);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

// A placeholder secret that passes a provider's length check would be accepted
// as-is once the file is copied, so every secret ships empty, commented or not.
function assertNoSecretValues(environment) {
  for (const match of environment.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=(.*)$/gm)) {
    const [, key, value] = match;
    if (/SECRET|_KEY$|TOKEN|PASSWORD/.test(key)) {
      assert.equal(value.trim(), "", `${key} ships a value in .env.example`);
    }
  }
}

function escapeRegExp(input) {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Feature packages that @farm.js/core declares as optional peers. A starter that
 * uses the feature must declare the package, or it breaks on a clean install.
 */
const optionalCorePeers = [
  {
    name: "@tailwindcss/vite",
    section: "devDependencies",
    async isUsed(generatedDir) {
      const stylesheets = await readGeneratedFiles(generatedDir, /\.css$/);
      return stylesheets.some((source) => /@import\s+["']tailwindcss["']/.test(source));
    },
  },
  {
    name: "@farming-labs/docs",
    section: "dependencies",
    async isUsed(generatedDir) {
      // Farm enables docs for an explicit config or a discovered docs.config.* / docs.json.
      const [config] = await readGeneratedFiles(generatedDir, /^farm\.config\.[cm]?[jt]s$/);
      const docsFiles = await readGeneratedFiles(
        generatedDir,
        /^docs\.(?:config\.[cm]?[jt]s|json)$/,
      );
      return docsFiles.length > 0 || /\bdocs:\s*(?:true|\{)/.test(config ?? "");
    },
  },
];

async function readGeneratedFiles(directory, pattern) {
  const sources = [];
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    const parent = entry.parentPath ?? entry.path;
    if (!entry.isFile() || !pattern.test(entry.name) || parent.includes("node_modules")) continue;
    sources.push(await readFile(path.join(parent, entry.name), "utf8"));
  }
  return sources;
}

test("generated starters declare the optional core peers their features use", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-optional-peers-"));
  const starters = [
    ...["basic", "auth", "better-auth", "react-compiler"].map((template) => ({ template })),
    ...["preact", "solid", "svelte", "vue"].map((renderer) => ({ template: "basic", renderer })),
    ...integrationTemplates.map(({ name }) => ({ template: name })),
  ];
  const used = new Set();

  try {
    for (const { template, renderer } of starters) {
      const projectName = `${template}-${renderer || "react"}-app`;
      execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          template,
          ...(renderer ? ["--renderer", renderer] : []),
          "--typescript",
          "--skip-install",
        ],
        {
          cwd: tempDir,
          env: { ...process.env, npm_config_user_agent: "pnpm/11.18.0 npm/? node/v22.0.0" },
          stdio: "pipe",
        },
      );
      const generatedDir = path.join(tempDir, projectName);
      const packageJson = JSON.parse(
        await readFile(path.join(generatedDir, "package.json"), "utf8"),
      );

      for (const peer of optionalCorePeers) {
        if (!(await peer.isUsed(generatedDir))) continue;
        used.add(peer.name);
        assert.equal(
          typeof packageJson[peer.section]?.[peer.name],
          "string",
          `${projectName} uses ${peer.name} but does not declare it in ${peer.section}`,
        );
      }
    }

    // Guard against a detector that silently stops matching the starters.
    assert.deepEqual([...used].sort(), optionalCorePeers.map(({ name }) => name).sort());
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("generated starters declare the Vite core pins so npm installs one copy", async () => {
  // `@tailwindcss/vite` accepts any Vite 8 as a peer. Without `vite` in the app,
  // npm gives it the newest release and nests core's exact pin, so `farm dev`
  // loads two Vites, each with its own Rolldown binding.
  const coreVite = JSON.parse(
    await readFile(path.resolve(packageDir, "..", "farm", "package.json"), "utf8"),
  ).dependencies.vite;
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-vite-pin-"));
  const starters = [
    ...["basic", "auth", "better-auth", "react-compiler"].map((template) => ({ template })),
    ...["preact", "solid", "svelte", "vue"].map((renderer) => ({ template: "basic", renderer })),
    ...integrationTemplates.map(({ name }) => ({ template: name })),
  ];

  try {
    for (const { template, renderer } of starters) {
      const projectName = `${template}-${renderer || "react"}-app`;
      execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          template,
          ...(renderer ? ["--renderer", renderer] : []),
          "--skip-install",
        ],
        { cwd: tempDir, stdio: "pipe" },
      );
      const packageJson = JSON.parse(
        await readFile(path.join(tempDir, projectName, "package.json"), "utf8"),
      );
      assert.equal(packageJson.devDependencies?.vite, coreVite, projectName);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("basic starters ship what agents read: server-rendered copy and an Open Graph image", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-agent-ready-"));
  const image = await readFile(
    path.join(packageDir, "templates/basic/src/app/opengraph-image.png"),
  );
  const pages = {
    react: "src/app/page.tsx",
    preact: "src/app/page.tsx",
    solid: "src/app/page.tsx",
    vue: "src/app/page.vue",
    svelte: "src/app/page.svelte",
  };

  try {
    for (const [renderer, page] of Object.entries(pages)) {
      const projectName = `agent-ready-${renderer}-app`;
      execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          "basic",
          ...(renderer === "react" ? [] : ["--renderer", renderer]),
          "--typescript",
          "--skip-install",
        ],
        { cwd: tempDir, stdio: "pipe" },
      );
      const generatedDir = path.join(tempDir, projectName);
      // Copied byte for byte: og:image for the whole app through the file convention.
      assert.deepEqual(
        await readFile(path.join(generatedDir, "src/app/opengraph-image.png")),
        image,
        renderer,
      );
      // Agent checks treat a page with a few words of HTML as an empty client shell, so the
      // starter says what it is in the server-rendered markup.
      const source = await readFile(path.join(generatedDir, page), "utf8");
      const text = source
        .slice(source.indexOf("<main"))
        .replace(/<[^>]+>/g, " ")
        .replace(/\{[^}]*\}/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      assert.ok(text.length > 500, `${renderer}: ${text.length} characters of text`);
      assert.match(source, /class(?:Name)?="feature-list"/, renderer);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("every starter links a site icon and ships its file", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-icon-"));
  const layouts = {
    react: "layout.tsx",
    preact: "layout.tsx",
    solid: "layout.tsx",
    vue: "layout.vue",
    svelte: "layout.svelte",
  };
  const starters = [
    ...Object.keys(layouts).flatMap((renderer) => [
      ["basic", renderer],
      ["better-auth", renderer],
    ]),
    ["auth", "react"],
    ["react-compiler", "react"],
  ];

  try {
    for (const [template, renderer] of starters) {
      const projectName = `icon-${template}-${renderer}-app`;
      execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          template,
          ...(renderer === "react" ? [] : ["--renderer", renderer]),
          "--skip-install",
        ],
        { cwd: tempDir, stdio: "pipe" },
      );
      const generatedDir = path.join(tempDir, projectName);
      const layout = await readFile(path.join(generatedDir, "src/app", layouts[renderer]), "utf8");
      // Without a linked icon, browsers ask for /favicon.ico, which no starter has.
      const icon = layout.match(/icon: \[\{ url: "([^"]+)"/)?.[1];
      assert.ok(icon, `${projectName} links no icon`);
      const file = await readFile(path.join(generatedDir, "public", icon), "utf8");
      assert.match(file, /^<svg /, projectName);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("auth starters keep server error messages off the production error page", async () => {
  for (const template of ["auth", "better-auth"]) {
    const source = await readFile(
      path.join(packageDir, "templates", template, "src/app/error.tsx"),
      "utf8",
    );
    const messages = source.match(/error\.message/g) ?? [];
    assert.equal(messages.length, 1, template);
    assert.match(
      source,
      /process\.env\.NODE_ENV !== "production" && error instanceof Error\s*\? error\.message/,
      template,
    );
  }
});

test("React starters leave the /docs pages to the docs theme", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-docs-styles-"));

  try {
    for (const template of ["basic", "auth", "better-auth", "react-compiler"]) {
      const projectName = `docs-styles-${template}-app`;
      execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          template,
          "--typescript",
          "--skip-install",
        ],
        { cwd: tempDir, stdio: "pipe" },
      );
      const generatedDir = path.join(tempDir, projectName);
      assert.ok(
        (await readGeneratedFiles(generatedDir, /^docs\.config\.ts$/)).length > 0,
        `${template} ships docs`,
      );

      // The docs pages link the app's global stylesheet after the docs theme. Unlayered rules
      // beat every cascade layer, so an unlayered `body { background: #000 }` painted the light
      // docs theme black. In `@layer base`, with Tailwind's reset, the theme overrides them.
      const styles = await readFile(path.join(generatedDir, "src/app/globals.css"), "utf8");
      const { layered, unlayered } = splitTopLevelRules(styles);
      const elementRule =
        /^(?:\*|html|body|a|code|button|input|::selection|:focus-visible)(?![\w-])/;
      assert.deepEqual(
        unlayered.filter((selector) => elementRule.test(selector)),
        [],
        `${template} styles elements outside @layer base`,
      );
      assert.ok(layered.base?.includes("body"), `${template} styles body in @layer base`);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

/** The selectors of a stylesheet's unlayered rules, and those of the rules in each `@layer`. */
function splitTopLevelRules(css) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const layered = {};
  const unlayered = [];
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("{", index);
    const statementEnd = source.indexOf(";", index);
    if (open === -1) break;
    if (statementEnd !== -1 && statementEnd < open) {
      index = statementEnd + 1;
      continue;
    }
    let depth = 1;
    let close = open + 1;
    for (; depth > 0; close++) {
      if (source[close] === "{") depth++;
      if (source[close] === "}") depth--;
    }
    const prelude = source.slice(index, open).trim();
    const layer = prelude.match(/^@layer\s+([\w-]+)$/);
    if (layer) {
      layered[layer[1]] = splitTopLevelRules(source.slice(open + 1, close - 1)).unlayered;
    } else if (!prelude.startsWith("@")) {
      unlayered.push(prelude);
    }
    index = close;
  }
  return { layered, unlayered };
}

test("starter templates pin the @farming-labs/* versions the docs app runs", async () => {
  const docsManifest = JSON.parse(
    await readFile(path.resolve(packageDir, "..", "..", "docs", "package.json"), "utf8"),
  );
  const templatesDir = path.join(packageDir, "templates");
  const pins = [];

  for (const entry of await readdir(templatesDir, { withFileTypes: true, recursive: true })) {
    const parent = entry.parentPath ?? entry.path;
    if (!entry.isFile() || entry.name !== "package.json" || parent.includes("node_modules")) {
      continue;
    }
    const manifest = JSON.parse(await readFile(path.join(parent, entry.name), "utf8"));
    for (const section of ["dependencies", "devDependencies"]) {
      for (const [name, version] of Object.entries(manifest[section] ?? {})) {
        if (!name.startsWith("@farming-labs/")) continue;
        pins.push(name);
        assert.equal(
          version,
          docsManifest.dependencies[name],
          `${path.relative(templatesDir, parent)} pins ${name}@${version}`,
        );
      }
    }
  }

  assert.ok(pins.length > 0, "expected at least one template to pin @farming-labs/*");
});

test("starters prerender the pages that read no request state and list them all in the sitemap", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "create-farm-app-prerender-"));
  const starters = [
    // The basic homepage is static. The auth homepages read the session, so they render per request.
    { template: "basic", homepage: true },
    { template: "auth", homepage: false },
    { template: "better-auth", homepage: false },
    { template: "react-compiler", homepage: false },
  ];

  try {
    for (const { template, homepage } of starters) {
      const projectName = `prerender-${template}-app`;
      execFileSync(
        process.execPath,
        [
          path.join(packageDir, "bin/create-farm-app.js"),
          projectName,
          "--template",
          template,
          "--typescript",
          "--skip-install",
        ],
        { cwd: tempDir, stdio: "pipe" },
      );
      const generatedDir = path.join(tempDir, projectName);
      const page = await readFile(path.join(generatedDir, "src/app/page.tsx"), "utf8");
      const farmConfig = await readFile(path.join(generatedDir, "farm.config.ts"), "utf8");
      assert.equal(/^export const dynamic = "force-static";$/m.test(page), homepage, template);
      // Docs change only with a deploy, so every starter with docs prerenders them.
      assert.match(
        farmConfig,
        /docs: \{\n\s+enabled: true,\n(?:\s+\/\/.*\n)*\s+prerender: true,/,
        template,
      );
      // With docs on, only `agent.sitemap` puts the app's own pages in /sitemap.xml.
      assert.match(farmConfig, /^ {2}agent: \{\n {4}sitemap: true,\n {2}\},$/m, template);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
