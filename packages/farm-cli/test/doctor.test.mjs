import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  formatFarmDoctorReport,
  generateFarmArtifacts,
  runFarmDoctor,
} = require("../dist/index.js");
const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");

test("uses the running DevTools snapshot as the source of truth", async () => {
  let requestedUrl;
  const report = await runFarmDoctor({
    url: "http://localhost:4319/",
    fetch: async (input) => {
      requestedUrl = String(input);
      return Response.json({
        generatedAt: "2026-07-20T10:00:00.000Z",
        health: "attention",
        project: { name: "storefront", root: "/repo/storefront" },
        deployment: { target: "vercel", preset: "vercel" },
        counts: {
          pages: 8,
          layouts: 1,
          apiRoutes: 4,
          middleware: 2,
          integrations: 3,
          storageMounts: 2,
          cronJobs: 1,
          workflows: 0,
        },
        diagnostics: [
          {
            severity: "warning",
            code: "EPHEMERAL_PRODUCTION_STORAGE",
            title: "Production storage is in memory",
            message: "Vercel instances do not preserve in-memory data.",
          },
        ],
      });
    },
  });

  assert.equal(requestedUrl, "http://localhost:4319/__farm/devtools.json");
  assert.equal(report.source, "live");
  assert.equal(report.health, "attention");
  assert.equal(report.runtime.pages, 8);
  assert.equal(report.target.devtoolsUrl, "http://localhost:4319/__farm/devtools");
  assert.ok(report.checks.some((check) => check.code === "EPHEMERAL_PRODUCTION_STORAGE"));
});

test("preserves live runtime health without matching diagnostics", async () => {
  for (const [health, status] of [
    ["attention", "warn"],
    ["error", "fail"],
  ]) {
    const report = await runFarmDoctor({
      url: "http://localhost:4319",
      fetch: async () =>
        Response.json({
          health,
          project: { name: "storefront", root: "/repo/storefront" },
          deployment: { target: "node", preset: "node-server" },
          counts: {
            pages: 1,
            layouts: 1,
            apiRoutes: 0,
            middleware: 0,
            integrations: 0,
            storageMounts: 0,
            cronJobs: 0,
            workflows: 0,
          },
          diagnostics: [],
        }),
    });

    assert.equal(report.health, health);
    assert.ok(
      report.checks.some(
        (check) => check.code === "LIVE_RUNTIME_HEALTH" && check.status === status,
      ),
    );
  }
});

test("inspects a project without starting its runtime", async () => {
  const root = await createTempProject();

  try {
    const report = await runFarmDoctor({
      root,
      offline: true,
      env: { CRON_SECRET: "configured" },
      now: () => new Date("2026-07-20T10:00:00.000Z"),
    });

    assert.equal(report.source, "project");
    assert.equal(report.health, "ready");
    assert.deepEqual(
      report.checks.filter((check) => check.status === "fail" || check.status === "warn"),
      [],
    );
    assert.ok(report.checks.some((check) => check.code === "APP_ROUTER_READY"));
    assert.ok(report.checks.some((check) => check.code === "DEPLOYMENT_RESOLVED"));

    const output = formatFarmDoctorReport(report, { color: false });
    assert.match(output, /FARM \/ DOCTOR/);
    assert.match(output, /App router has route modules/);
    assert.match(output, /SUMMARY/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("enforces the Node 22.13 runtime baseline", async () => {
  const root = await createTempProject();
  const originalNodeVersion = Object.getOwnPropertyDescriptor(process.versions, "node");

  try {
    Object.defineProperty(process.versions, "node", {
      ...originalNodeVersion,
      configurable: true,
      value: "22.12.0",
    });
    const unsupported = await runFarmDoctor({ root, offline: true });
    const unsupportedCheck = unsupported.checks.find((check) => check.code === "NODE_UNSUPPORTED");
    assert.equal(unsupportedCheck?.status, "fail");
    assert.equal(unsupportedCheck?.action, "Upgrade Node.js to version 22.13 or newer.");

    Object.defineProperty(process.versions, "node", {
      ...originalNodeVersion,
      configurable: true,
      value: "22.13.0",
    });
    const supported = await runFarmDoctor({ root, offline: true });
    assert.ok(supported.checks.some((check) => check.code === "NODE_SUPPORTED"));
  } finally {
    if (originalNodeVersion) {
      Object.defineProperty(process.versions, "node", originalNodeVersion);
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("reports conflicting package-manager signals and an unsupported pnpm version", async () => {
  const root = await createTempProject();

  try {
    const packagePath = path.join(root, "package.json");
    const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
    packageJson.packageManager = "pnpm@7.33.0";
    await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
    await writeFile(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '6.0'\n");
    await writeFile(path.join(root, "package-lock.json"), "{}\n");

    const report = await runFarmDoctor({
      root,
      offline: true,
      env: { npm_config_user_agent: "pnpm/7.33.0 npm/? node/v22.13.0" },
    });

    assert.ok(report.checks.some((check) => check.code === "PACKAGE_MANAGER_CONFLICT"));
    assert.ok(
      report.checks.some((check) => check.code === "PNPM_UNSUPPORTED" && check.status === "fail"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolves workspace protocol dependencies from a workspace root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-doctor-workspace-"));

  try {
    await mkdir(path.join(root, "packages/core"), { recursive: true });
    await mkdir(path.join(root, "src/app"), { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "doctor-workspace",
        packageManager: "pnpm@8.12.1",
        dependencies: { "@farm.js/core": "workspace:*" },
      }),
    );
    await writeFile(path.join(root, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n');
    await writeFile(
      path.join(root, "packages/core/package.json"),
      JSON.stringify({ name: "@farm.js/core", version: "0.1.0-beta.106" }),
    );
    await writeFile(path.join(root, "farm.config.mjs"), "export default {};\n");
    await writeFile(path.join(root, "src/app/page.tsx"), "export default () => null;\n");
    await writeFile(
      path.join(root, "src/app/layout.tsx"),
      "export default ({ children }) => children;\n",
    );
    await generateFarmArtifacts({ root });

    const report = await runFarmDoctor({ root, offline: true });

    assert.ok(report.checks.some((check) => check.code === "LOCAL_PACKAGES_RESOLVED"));
    assert.ok(!report.checks.some((check) => check.code === "LOCAL_PACKAGES_MISSING"));
    assert.ok(report.checks.some((check) => check.code === "PNPM_SUPPORTED"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails when a workspace protocol dependency has no local package", async () => {
  const root = await createTempProject();

  try {
    const packagePath = path.join(root, "package.json");
    const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
    packageJson.packageManager = "pnpm@8.12.1";
    packageJson.dependencies["@farm.js/core"] = "workspace:*";
    await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
    await writeFile(path.join(root, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n');

    const report = await runFarmDoctor({ root, offline: true });
    const check = report.checks.find((entry) => entry.code === "LOCAL_PACKAGES_MISSING");

    assert.equal(report.health, "error");
    assert.equal(check?.status, "fail");
    assert.match(check?.message || "", /@farm\.js\/core \(workspace:\*\)/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("detects stale generated artifacts without changing them", async () => {
  const root = await createTempProject();
  const typesPath = path.join(root, "src/farm.d.ts");

  try {
    const staleSource = `${await readFile(typesPath, "utf8")}\n// stale\n`;
    await writeFile(typesPath, staleSource);

    const report = await runFarmDoctor({ root, offline: true });
    const check = report.checks.find((entry) => entry.code === "GENERATED_ARTIFACTS_STALE");

    assert.equal(check?.status, "fail");
    assert.match(check?.message || "", /src\/farm\.d\.ts/);
    assert.equal(await readFile(typesPath, "utf8"), staleSource);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checks a Polyroute app's generated client with its Rust routes", async () => {
  const root = await createTempProject();

  try {
    const configPath = path.join(root, "farm.config.mjs");
    const config = await readFile(configPath, "utf8");
    await writeFile(
      configPath,
      config.replace(
        "export default {",
        "export default {\n  vite: { plugins: [[{ name: 'polyroute' }]] },",
      ),
    );
    await mkdir(path.join(root, "src/app/api/primes"), { recursive: true });
    await writeFile(path.join(root, "src/app/api/primes/route.rs"), "// Rust\n");
    await generateFarmArtifacts({ root });
    const apiTypes = await readFile(path.join(root, "src/lib/api.generated.ts"), "utf8");
    assert.match(apiTypes, /primes: \{\n\s+get: TypedEndpoint<any, any>;/);

    const report = await runFarmDoctor({ root, offline: true });

    assert.equal(
      report.checks.find((entry) => entry.code.startsWith("GENERATED_ARTIFACTS"))?.code,
      "GENERATED_ARTIFACTS_CURRENT",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports missing renderer entrypoints without importing them", async () => {
  const root = await createTempProject();

  try {
    await writeFile(
      path.join(root, "farm.config.mjs"),
      `export default {
  renderer: {
    name: "missing",
    vite: "missing-renderer/vite",
    server: "missing-renderer/server",
    client: "missing-renderer/client",
    componentExtensions: [".tsx"],
  },
};
`,
    );

    const report = await runFarmDoctor({ root, offline: true });
    const check = report.checks.find((entry) => entry.code === "RENDERER_ENTRYPOINTS_MISSING");

    assert.equal(check?.status, "fail");
    assert.match(check?.message || "", /missing-renderer\/server/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports loaded integrations and declared Farm packages that are not installed", async () => {
  const root = await createTempProject();

  try {
    const packagePath = path.join(root, "package.json");
    const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
    packageJson.dependencies["@farm.js/missing-provider"] = "0.1.0-beta.1";
    packageJson.dependencies["@farm.js/devtools"] = "0.1.0-beta.1";
    await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
    // Installed, with the import-only exports that Farm.js plugins and integrations publish.
    const devtoolsDir = path.join(root, "node_modules/@farm.js/devtools");
    await mkdir(devtoolsDir, { recursive: true });
    await writeFile(
      path.join(devtoolsDir, "package.json"),
      JSON.stringify({
        name: "@farm.js/devtools",
        version: "0.1.0-beta.1",
        type: "module",
        exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
      }),
    );
    await writeFile(
      path.join(root, "farm.config.mjs"),
      `export default {
  integrations: {
    billing: {
      kind: "farm-integration",
      category: "payments",
      type: "stripe",
      instance: {},
    },
  },
};
`,
    );
    await generateFarmArtifacts({ root });

    const report = await runFarmDoctor({ root, offline: true });
    const integrationCheck = report.checks.find(
      (entry) => entry.code === "INTEGRATION_ENTRYPOINTS_READY",
    );
    const packageCheck = report.checks.find(
      (entry) => entry.code === "FARM_PACKAGES_NOT_INSTALLED",
    );

    assert.equal(integrationCheck?.status, "pass");
    assert.match(integrationCheck?.message || "", /billing \(stripe\)/);
    assert.equal(packageCheck?.status, "warn");
    assert.equal(packageCheck?.message, "@farm.js/missing-provider");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports an optional feature package the app uses but has not installed", async () => {
  const root = await createTempProject();

  try {
    await writeFile(path.join(root, "src/app/globals.css"), '@import "tailwindcss";\n');

    const missing = await runFarmDoctor({ root, offline: true });
    const missingCheck = missing.checks.find((entry) => entry.code === "OPTIONAL_PACKAGE_MISSING");
    assert.equal(missingCheck?.status, "warn");
    assert.equal(missingCheck?.title, "@tailwindcss/vite is not installed");
    assert.match(missingCheck?.message || "", /src\/app\/globals\.css imports tailwindcss/);
    assert.equal(
      missingCheck?.action,
      'Install "@tailwindcss/vite" to enable built-in Tailwind CSS support: pnpm add -D @tailwindcss/vite',
    );

    const packageDir = path.join(root, "node_modules/@tailwindcss/vite");
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      path.join(packageDir, "package.json"),
      JSON.stringify({
        name: "@tailwindcss/vite",
        version: "4.3.3",
        exports: { ".": "./index.mjs" },
      }),
    );

    const installed = await runFarmDoctor({ root, offline: true });
    assert.equal(
      installed.checks.some((entry) => entry.code === "OPTIONAL_PACKAGE_MISSING"),
      false,
    );
    assert.equal(
      installed.checks.find((entry) => entry.code === "OPTIONAL_PACKAGE_INSTALLED")?.title,
      "@tailwindcss/vite is installed",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails when the app renders OG images without @vercel/og", async () => {
  for (const [file, source, use] of [
    [
      "src/app/opengraph-image.tsx",
      "export default () => <div>card</div>;\n",
      /src\/app\/opengraph-image\.tsx renders a metadata image/,
    ],
    [
      "src/app/api/card/route.tsx",
      'import { ImageResponse } from "@farm.js/core/og";\nexport const GET = () => new ImageResponse(<div />);\n',
      /src\/app\/api\/card\/route\.tsx imports @farm\.js\/core\/og/,
    ],
  ]) {
    const root = await createTempProject();
    try {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), source);

      const report = await runFarmDoctor({ root, offline: true });
      const check = report.checks.find(
        (entry) =>
          entry.code === "OPTIONAL_PACKAGE_MISSING" && entry.title.startsWith("@vercel/og"),
      );
      assert.equal(check?.status, "fail");
      assert.match(check?.message || "", use);
      assert.equal(
        check?.action,
        'Install "@vercel/og" to render OG and metadata images: pnpm add @vercel/og',
      );
      assert.equal(report.health, "error");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("reports image optimization without sharp by provider", async () => {
  const root = await createTempProject();
  try {
    await writeFile(
      path.join(root, "src/app/hero.tsx"),
      'import { Image } from "@farm.js/core/image";\nexport const Hero = () => <Image src="/a.png" width={10} height={10} alt="" />;\n',
    );
    const sharpCheck = (report) =>
      report.checks.find(
        (entry) => entry.code === "OPTIONAL_PACKAGE_MISSING" && entry.title.startsWith("sharp"),
      );

    const auto = await runFarmDoctor({ root, offline: true });
    assert.equal(sharpCheck(auto)?.status, "warn");
    assert.match(
      sharpCheck(auto)?.message || "",
      /src\/app\/hero\.tsx imports @farm\.js\/core\/image/,
    );
    assert.equal(sharpCheck(auto)?.action, 'Install "sharp" to optimize images: pnpm add sharp');

    const configPath = path.join(root, "farm.config.mjs");
    const source = await readFile(configPath, "utf8");
    await writeFile(
      configPath,
      source.replace("export default {", "export default {\n  images: { provider: 'node' },"),
    );
    assert.equal(sharpCheck(await runFarmDoctor({ root, offline: true }))?.status, "fail");

    await writeFile(
      configPath,
      source.replace("export default {", "export default {\n  images: { provider: 'none' },"),
    );
    assert.equal(sharpCheck(await runFarmDoctor({ root, offline: true })), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails when docs are enabled without @farming-labs/docs", async () => {
  const root = await createTempProject();
  try {
    const configPath = path.join(root, "farm.config.mjs");
    const source = await readFile(configPath, "utf8");
    await writeFile(
      configPath,
      source.replace("export default {", "export default {\n  docs: true,"),
    );

    const report = await runFarmDoctor({ root, offline: true });
    const check = report.checks.find(
      (entry) =>
        entry.code === "OPTIONAL_PACKAGE_MISSING" && entry.title.startsWith("@farming-labs/docs"),
    );
    assert.equal(check?.status, "fail");
    assert.match(check?.message || "", /docs is enabled at \/docs/);
    assert.equal(
      check?.action,
      'Install "@farming-labs/docs" to use the docs engine: pnpm add @farming-labs/docs',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports whether serverComponents runs React Server Components", async () => {
  const root = await createTempProject();
  const writeConfig = (lines) =>
    writeFile(
      path.join(root, "farm.config.mjs"),
      ["export default {", '  serverComponents: { mode: "rsc" },', ...lines, "};", ""].join("\n"),
    );

  try {
    // `{ mode: "rsc" }` without the packages fails with the install command.
    await writeConfig([]);
    const missing = await runFarmDoctor({ root, offline: true });
    const missingCheck = missing.checks.find(
      (entry) => entry.code === "SERVER_COMPONENTS_PACKAGES_MISSING",
    );
    assert.equal(missingCheck?.status, "fail");

    for (const name of ["@farm.js/plugin", "@vitejs/plugin-rsc", "react-server-dom-webpack"]) {
      const dir = path.join(root, "node_modules", ...name.split("/"));
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    }
    const ready = await runFarmDoctor({ root, offline: true });
    assert.equal(
      ready.checks.find((entry) => entry.code === "SERVER_COMPONENTS_READY")?.status,
      "pass",
    );

    // Named slots and Markdown pages, which the RSC pipeline leaves out, get a warning.
    const unservedFiles = {
      "src/app/shop/layout.tsx": "export default function L({ children }) { return children; }\n",
      "src/app/shop/page.tsx": "export default function Shop() { return null; }\n",
      "src/app/shop/@aside/page.tsx": "export default function Aside() { return null; }\n",
      "src/app/notes/page.md": "# Notes\n",
    };
    for (const [file, contents] of Object.entries(unservedFiles)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), contents);
    }
    const unserved = (await runFarmDoctor({ root, offline: true })).checks.find(
      (entry) => entry.code === "RSC_UNSERVED_ROUTE_FILES",
    );
    assert.equal(unserved?.status, "warn");
    assert.match(
      unserved?.message || "",
      /src\/app\/notes\/page\.md: The RSC pipeline serves no page\.md/,
    );
    assert.match(
      unserved?.message || "",
      /src\/app\/shop\/@aside: The RSC pipeline renders no named slots/,
    );
    assert.match(unserved?.action || "", /mode: "islands"/);
    await rm(path.join(root, "src/app/shop"), { recursive: true, force: true });
    await rm(path.join(root, "src/app/notes"), { recursive: true, force: true });

    // RSC runs the configure and client hooks of plugins, and the check says so.
    await writeConfig(['  plugins: [{ name: "app:recorder", client: { setup() {} } }],']);
    const withPlugins = await runFarmDoctor({ root, offline: true });
    assert.equal(
      withPlugins.checks.find((entry) => entry.code === "SERVER_COMPONENTS_READY")?.message,
      "farm dev and farm build run the RSC pipeline; it ignores plugins (except their configure and client hooks).",
    );

    // `true` and `{ mode: "islands" }` both run islands mode, in either spelling.
    for (const value of [
      "serverComponents: true",
      'serverComponents: { mode: "islands" }',
      "experimental: { serverComponents: true }",
    ]) {
      await writeFile(path.join(root, "farm.config.mjs"), `export default { ${value} };\n`);
      const islands = await runFarmDoctor({ root, offline: true });
      assert.equal(
        islands.checks.find((entry) => entry.code === "SERVER_COMPONENTS_ISLANDS")?.status,
        "pass",
      );
    }

    // Config RSC cannot run that decides what a request may receive stops it, as farm dev does.
    await writeConfig(['  routeRules: { "/admin/**": { headers: { "x-admin": "1" } } },']);
    const blocked = await runFarmDoctor({ root, offline: true });
    const blockedCheck = blocked.checks.find((entry) => entry.code === "SERVER_COMPONENTS_BLOCKED");
    assert.equal(blockedCheck?.status, "fail");
    assert.match(blockedCheck?.message || "", /does not run `routeRules` yet/);

    // Config headers(), redirects() and rewrites() run in RSC and no longer block it.
    await writeConfig(["  headers() { return []; },"]);
    const withHeaders = await runFarmDoctor({ root, offline: true });
    assert.equal(
      withHeaders.checks.find((entry) => entry.code === "SERVER_COMPONENTS_BLOCKED"),
      undefined,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("skips optional feature packages the app does not use", async () => {
  const root = await createTempProject();

  try {
    await writeFile(path.join(root, "src/app/globals.css"), "body { margin: 0; }\n");
    const plain = await runFarmDoctor({ root, offline: true });
    assert.equal(
      plain.checks.some((entry) => entry.code.startsWith("OPTIONAL_PACKAGE_")),
      false,
    );

    // A project PostCSS config owns Tailwind, so Farm's built-in plugin is unused.
    await writeFile(path.join(root, "src/app/globals.css"), '@import "tailwindcss";\n');
    await writeFile(path.join(root, "postcss.config.mjs"), "export default { plugins: {} };\n");
    const postcss = await runFarmDoctor({ root, offline: true });
    assert.equal(
      postcss.checks.some((entry) => entry.code.startsWith("OPTIONAL_PACKAGE_")),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checks beta registry tags only when requested and reports a stale beta", async () => {
  const root = await createTempProject();
  const typesPath = path.join(root, "src/farm.d.ts");
  const before = await readFile(typesPath, "utf8");
  const requests = [];

  try {
    const report = await runFarmDoctor({
      root,
      offline: true,
      registry: true,
      fetch: async (input) => {
        requests.push(String(input));
        return Response.json({
          "dist-tags": { beta: "0.1.0-beta.107" },
          versions: { "0.1.0-beta.107": {} },
        });
      },
    });

    assert.deepEqual(requests, [
      "https://registry.npmjs.org/%40farm.js%2Fcore",
      "https://registry.npmjs.org/%40farm.js%2Fcreate-app",
    ]);
    assert.ok(report.checks.some((check) => check.code === "REGISTRY_BETA_RESOLVED"));
    const stale = report.checks.find((check) => check.code === "FARM_BETA_STALE");
    assert.match(stale?.action || "", /^Run farm upgrade --beta,/);
    assert.equal(await readFile(typesPath, "utf8"), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("compares registry versions by precedence across the beta and latest tags", async () => {
  const root = await createTempProject();
  const packagePath = path.join(root, "package.json");
  const signals = [];
  const runWithDeclared = async (declared) => {
    const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
    packageJson.dependencies["@farm.js/core"] = declared;
    await writeFile(packagePath, JSON.stringify(packageJson), "utf8");
    const report = await runFarmDoctor({
      root,
      offline: true,
      registry: true,
      fetch: async (_input, init) => {
        signals.push(init?.signal);
        return Response.json({
          "dist-tags": { beta: "0.1.3-beta.0", latest: "0.1.17" },
          versions: { "0.1.3-beta.0": {}, "0.1.17": {} },
        });
      },
    });
    return report.checks.find((check) => check.code === "FARM_BETA_STALE");
  };

  try {
    assert.equal(await runWithDeclared("0.1.17"), undefined);
    assert.equal(await runWithDeclared("0.1.18-beta.0"), undefined);

    const stale = await runWithDeclared("0.1.16");
    assert.equal(stale?.status, "warn");
    assert.match(stale?.message || "", /declares 0\.1\.16; registry latest is 0\.1\.17/);
    assert.match(stale?.action || "", /^Run farm upgrade --latest,/);

    assert.ok(signals.length > 0);
    assert.ok(signals.every((signal) => signal instanceof AbortSignal));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("suggests farm upgrade commands that the CLI accepts", async () => {
  const root = await createTempProject();
  const packagePath = path.join(root, "package.json");
  const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
  packageJson.dependencies["@farm.js/core"] = "0.1.0";
  await writeFile(packagePath, JSON.stringify(packageJson), "utf8");

  try {
    for (const distTags of [{ beta: "0.1.1-beta.0" }, { beta: "0.1.1-beta.0", latest: "0.1.2" }]) {
      const report = await runFarmDoctor({
        root,
        offline: true,
        registry: true,
        fetch: async () =>
          Response.json({
            "dist-tags": distTags,
            versions: Object.fromEntries(Object.values(distTags).map((version) => [version, {}])),
          }),
      });
      const action = report.checks.find((check) => check.code === "FARM_BETA_STALE")?.action;
      const command = /^Run farm (upgrade[^,]*),/.exec(action || "")?.[1];
      assert.ok(command, `Expected an upgrade command in ${action}`);

      const { stdout } = await execFileAsync(process.execPath, [
        cliBin,
        ...command.split(" "),
        "--root",
        root,
        "--dry-run",
      ]);
      assert.match(stdout, /Dry run only\. No packages were changed\./);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolves unscoped workspace aliases and flow-style workspace packages", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-doctor-workspace-alias-"));

  try {
    await mkdir(path.join(root, "packages/core"), { recursive: true });
    await mkdir(path.join(root, "packages/bar"), { recursive: true });
    await mkdir(path.join(root, "src/app"), { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "doctor-workspace-alias",
        packageManager: "pnpm@8.12.1",
        dependencies: { "@farm.js/core": "workspace:*", "bar-alias": "workspace:bar@*" },
      }),
    );
    await writeFile(path.join(root, "pnpm-workspace.yaml"), "packages: ['packages/*']\n");
    await writeFile(
      path.join(root, "packages/core/package.json"),
      JSON.stringify({ name: "@farm.js/core", version: "0.1.0-beta.106" }),
    );
    await writeFile(
      path.join(root, "packages/bar/package.json"),
      JSON.stringify({ name: "bar", version: "1.0.0" }),
    );
    await writeFile(path.join(root, "farm.config.mjs"), "export default {};\n");
    await writeFile(path.join(root, "src/app/page.tsx"), "export default () => null;\n");
    await writeFile(
      path.join(root, "src/app/layout.tsx"),
      "export default ({ children }) => children;\n",
    );
    await generateFarmArtifacts({ root });

    const report = await runFarmDoctor({ root, offline: true });
    const missing = report.checks.find((check) => check.code === "LOCAL_PACKAGES_MISSING");
    const resolved = report.checks.find((check) => check.code === "LOCAL_PACKAGES_RESOLVED");

    assert.equal(missing, undefined, missing?.message);
    assert.match(resolved?.message || "", /@farm\.js\/core, bar-alias/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports missing cron routes and ephemeral serverless storage", async () => {
  const root = await createTempProject({
    target: "vercel",
    storage: "{ mounts: { cache: { driver: 'memory' } } }",
    cronPath: "/api/missing",
  });

  try {
    const report = await runFarmDoctor({ root, offline: true, env: {} });
    const codes = report.checks.map((check) => check.code);

    assert.equal(report.health, "attention");
    assert.ok(codes.includes("CRON_ROUTE_MISSING"));
    assert.ok(codes.includes("CRON_SECRET_NOT_SET"));
    assert.ok(codes.includes("EPHEMERAL_PRODUCTION_STORAGE"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("finds cron routes mounted under a custom API base path", async () => {
  const root = await createTempProject({
    apiBasePath: "/v2/api",
    cronPath: "/v2/api/maintenance/cleanup",
  });

  try {
    const report = await runFarmDoctor({
      root,
      offline: true,
      env: { CRON_SECRET: "configured" },
    });

    assert.ok(!report.checks.some((check) => check.code === "CRON_ROUTE_MISSING"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("doctor returns a usage error before applying fixes in JSON mode", async (t) => {
  const root = await createTempProject({ layout: false });
  t.after(() => rm(root, { recursive: true, force: true }));
  const cases = [
    [["--unknown-option", "--json"], "--unknown-option"],
    [["--json", "--port"], "--port"],
    [["--json", "--root="], "--root"],
    [["--json", "--config="], "--config"],
    [["--json", "unexpected"], "argument"],
    [["--timeout", "12ms", "--json"], "--timeout"],
    [["--json", "--timeout", "2147483648"], "--timeout"],
    [["--port", "65536", "--json"], "--port"],
    [["--json", "--url", "ftp://localhost"], "--url"],
    [["--json", "--host", "localhost/path"], "--host"],
  ];
  for (const [args, detail] of cases) {
    await assert.rejects(
      execFileAsync(process.execPath, [cliBin, "doctor", "--root", root, "--fix", ...args]),
      (error) => {
        assert.equal(error.code, 2, args.join(" "));
        const result = JSON.parse(error.stdout);
        assert.equal(result.schemaVersion, 1);
        assert.equal(result.error.code, "DOCTOR_INVALID_ARGUMENTS");
        assert.ok(result.error.message.includes(detail), result.error.message);
        assert.equal(error.stderr, "");
        return true;
      },
    );
  }
  await assert.rejects(stat(path.join(root, "src/app/layout.tsx")), { code: "ENOENT" });
});

test("doctor keeps terminal usage errors on stderr", async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [cliBin, "doctor", "--timeout", "bad"]),
    (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /--timeout/);
      return true;
    },
  );
});

test("prints a machine-readable report through the CLI", async () => {
  const root = await createTempProject();

  try {
    const result = await execFileAsync(
      process.execPath,
      [
        cliBin,
        "doctor",
        "--offline",
        "--root",
        root,
        "--host",
        "::1",
        "--port",
        "65535",
        "--timeout",
        "1",
        "--json",
      ],
      { env: { ...process.env, CRON_SECRET: "configured" } },
    );
    const report = JSON.parse(result.stdout);

    assert.equal(report.source, "project");
    assert.equal(report.health, "ready");
    assert.equal(report.project.root, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const DOCTOR_ENV_SECRET = "sk_live_doctor_env_secret";
// Validators that quote the rejected value, like Valibot's default issue messages.
const ECHO_ENV_CONFIG = `{
    server: {
      API_KEY: { "~standard": { version: 1, vendor: "test", validate: (value) => ({
        issues: [{ message: "Received " + JSON.stringify(value), path: ["issue_path_marker"] }],
      }) } },
      PORT: (value) => { throw new Error("bad port " + value); },
    },
    public: {
      PUBLIC_TOKEN: (value) => { throw new Error("bad token " + value); },
    },
  }`;
const ECHO_ENV_VALUES = {
  API_KEY: DOCTOR_ENV_SECRET,
  PORT: DOCTOR_ENV_SECRET,
  PUBLIC_TOKEN: DOCTOR_ENV_SECRET,
};

// Applied after createTempProject, which resolves the config to generate its types.
async function editTempConfig(root, edit) {
  const configPath = path.join(root, "farm.config.mjs");
  await writeFile(configPath, edit(await readFile(configPath, "utf8")), "utf8");
}

function addEnvConfig(env) {
  return (config) => config.replace("export default {", `export default {\n  env: ${env},`);
}

async function withProcessEnv(values, run) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function assertNoEnvValues(text) {
  assert.ok(!text.includes(DOCTOR_ENV_SECRET), `Doctor output leaked an env value:\n${text}`);
  assert.ok(!text.includes("issue_path_marker"), `Doctor output leaked an issue path:\n${text}`);
}

test("reports invalid env keys without their values or validator messages", async () => {
  const root = await createTempProject();
  await editTempConfig(root, addEnvConfig(ECHO_ENV_CONFIG));

  try {
    const report = await withProcessEnv(ECHO_ENV_VALUES, () =>
      runFarmDoctor({ root, offline: true, env: { CRON_SECRET: "configured" } }),
    );
    const check = report.checks.find((entry) => entry.code === "CONFIG_INVALID");
    assert.equal(report.health, "error");
    assert.equal(
      check?.message,
      "Invalid env: server API_KEY, server PORT, public PUBLIC_TOKEN. Check each value against its validator in farm.config.",
    );
    assertNoEnvValues(JSON.stringify(report));
    assertNoEnvValues(formatFarmDoctorReport(report, { color: false }));

    const singleRoot = await createTempProject();
    await editTempConfig(
      singleRoot,
      addEnvConfig(`{ server: { API_KEY: (value) => { throw new Error("bad key " + value); } } }`),
    );
    try {
      const single = await withProcessEnv({ API_KEY: DOCTOR_ENV_SECRET }, () =>
        runFarmDoctor({ root: singleRoot, offline: true, env: { CRON_SECRET: "configured" } }),
      );
      assert.equal(
        single.checks.find((entry) => entry.code === "CONFIG_INVALID")?.message,
        'Invalid server env "API_KEY". Check its value against the validator in farm.config.',
      );
      assertNoEnvValues(JSON.stringify(single));
    } finally {
      await rm(singleRoot, { recursive: true, force: true });
    }

    for (const args of [[], ["--json"]]) {
      await assert.rejects(
        execFileAsync(process.execPath, [cliBin, "doctor", "--offline", "--root", root, ...args], {
          env: { ...process.env, ...ECHO_ENV_VALUES, CRON_SECRET: "configured" },
        }),
        (error) => {
          assert.equal(error.code, 1);
          assert.match(error.stdout, /server API_KEY, server PORT, public PUBLIC_TOKEN/);
          assertNoEnvValues(error.stdout);
          assertNoEnvValues(error.stderr);
          if (args.length) assert.equal(JSON.parse(error.stdout).health, "error");
          return true;
        },
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps the message of a config error that is not env validation", async () => {
  const root = await createTempProject();
  await editTempConfig(root, (config) => config.replace("target: 'node'", "target: 'vercel-edge'"));

  try {
    const report = await runFarmDoctor({ root, offline: true, env: { CRON_SECRET: "configured" } });
    assert.match(
      report.checks.find((entry) => entry.code === "CONFIG_INVALID")?.message || "",
      /^Deploy target "vercel-edge" is not supported/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("exits non-zero with a machine-readable report when a check fails", async () => {
  const root = await createTempProject();

  try {
    const typesPath = path.join(root, "src/farm.d.ts");
    await writeFile(typesPath, `${await readFile(typesPath, "utf8")}\n// stale\n`);

    await assert.rejects(
      execFileAsync(process.execPath, [cliBin, "doctor", "--offline", "--root", root, "--json"]),
      (error) => {
        const report = JSON.parse(error.stdout);
        assert.equal(error.code, 1);
        assert.equal(report.health, "error");
        assert.ok(report.checks.some((check) => check.code === "GENERATED_ARTIFACTS_STALE"));
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("applies only safe additive fixes", async () => {
  const root = await createTempProject({ layout: false });
  const layoutPath = path.join(root, "src/app/layout.tsx");

  try {
    const report = await runFarmDoctor({ root, offline: true, fix: true });

    assert.deepEqual(report.fixes, [
      {
        code: "ROOT_LAYOUT_CREATED",
        title: "Created the missing root layout",
        filePath: "src/app/layout.tsx",
      },
    ]);
    assert.ok(report.checks.some((check) => check.code === "ROOT_LAYOUT_READY"));
    assert.match(await readFile(layoutPath, "utf8"), /export default function RootLayout/);

    const before = (await stat(layoutPath)).mtimeMs;
    const repeated = await runFarmDoctor({ root, offline: true, fix: true });
    assert.deepEqual(repeated.fixes, []);
    assert.equal((await stat(layoutPath)).mtimeMs, before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("recognizes Vue pages and creates a Vue root layout", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-doctor-vue-"));
  const layoutPath = path.join(root, "src/app/layout.vue");

  try {
    await mkdir(path.join(root, "src/app"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "vue-doctor" }));
    await writeFile(
      path.join(root, "farm.config.mjs"),
      `export default {
  renderer: {
    name: "vue",
    vite: "@farm.js/vue/vite",
    server: "@farm.js/vue/server",
    client: "@farm.js/vue/client",
    componentExtensions: [".vue"],
  },
};
`,
    );
    await writeFile(path.join(root, "src/app/page.vue"), "<template><main>Vue</main></template>\n");

    const report = await runFarmDoctor({ root, offline: true, fix: true });

    assert.deepEqual(report.fixes, [
      {
        code: "ROOT_LAYOUT_CREATED",
        title: "Created the missing root layout",
        filePath: "src/app/layout.vue",
      },
    ]);
    assert.ok(report.checks.some((check) => check.code === "APP_ROUTER_READY"));
    assert.match(await readFile(layoutPath, "utf8"), /<slot \/>/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("recognizes routes using the configured renderer extension", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-doctor-svelte-"));

  try {
    await mkdir(path.join(root, "src/app"), { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "svelte-doctor", dependencies: { "@farm.js/core": "workspace:*" } }),
    );
    await writeFile(
      path.join(root, "farm.config.mjs"),
      `export default {
  renderer: {
    name: "svelte",
    vite: "@farm.js/svelte/vite",
    server: "@farm.js/svelte/server",
    client: "@farm.js/svelte/client",
    componentExtensions: [".svelte"],
  },
};
`,
    );
    await writeFile(path.join(root, "src/app/page.svelte"), "<main>Svelte</main>\n");
    await writeFile(path.join(root, "src/app/layout.svelte"), "<slot />\n");

    const report = await runFarmDoctor({ root, offline: true });

    assert.ok(report.checks.some((check) => check.code === "APP_ROUTER_READY"));
    assert.ok(report.checks.some((check) => check.code === "ROOT_LAYOUT_READY"));
    assert.ok(!report.checks.some((check) => check.code === "NO_PAGE_ROUTES"));
    assert.ok(!report.checks.some((check) => check.code === "ROOT_LAYOUT_MISSING"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("warns once about Next.js route files Farm.js ignores", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-doctor-ignored-"));

  try {
    const files = {
      "src/app/layout.tsx": "export default function Layout({ children }) { return children; }\n",
      "src/app/page.tsx": "export default function Page() { return null; }\n",
      "src/app/not-found.tsx": "export default function NotFound() { return null; }\n",
      "src/app/global-error.tsx": "export default function GlobalError() { return null; }\n",
      "src/app/template.tsx":
        "export default function Template({ children }) { return children; }\n",
      "src/app/blog/page.tsx": "export default function Blog() { return null; }\n",
      "src/app/blog/not-found.tsx": "export default function NotFound() { return null; }\n",
      "src/app/feed.xml/route.ts": "export function GET() { return new Response(''); }\n",
      "src/app/api/users/route.ts": "export function GET() { return Response.json([]); }\n",
      "src/middleware.ts": "export function middleware(request) {}\n",
    };
    for (const [file, contents] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), contents);
    }
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "ignored-doctor", dependencies: { "@farm.js/core": "workspace:*" } }),
    );
    await writeFile(path.join(root, "farm.config.mjs"), "export default {};\n");

    const report = await runFarmDoctor({ root, offline: true });
    const ignored = report.checks.filter((check) => check.code === "IGNORED_ROUTE_FILES");

    assert.equal(ignored.length, 1);
    assert.equal(ignored[0].status, "warn");
    for (const file of [
      "src/app/blog/not-found.tsx",
      "src/app/feed.xml/route.ts",
      "src/app/global-error.tsx",
      "src/app/template.tsx",
      "src/middleware.ts",
    ]) {
      assert.match(ignored[0].message, new RegExp(`${file.replaceAll(".", "\\.")}:`), file);
    }
    assert.doesNotMatch(ignored[0].message, /src\/app\/not-found\.tsx|api\/users/);
    assert.match(ignored[0].action, /defineRoutes/);
    assert.match(ignored[0].action, /src\/app\/middleware\.ts/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("treats a renderer: false app as API-only", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-doctor-backend-"));

  try {
    await mkdir(path.join(root, "src/app/api/users"), { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "backend-doctor", dependencies: { "@farm.js/core": "workspace:*" } }),
    );
    await writeFile(path.join(root, "farm.config.mjs"), "export default { renderer: false };\n");
    await writeFile(
      path.join(root, "src/app/api/users/route.ts"),
      "export function GET() { return Response.json([]); }\n",
    );

    const report = await runFarmDoctor({ root, offline: true, fix: true });

    assert.ok(report.checks.some((check) => check.code === "API_ROUTES_READY"));
    for (const code of ["NO_PAGE_ROUTES", "ROOT_LAYOUT_MISSING", "ROOT_LAYOUT_READY"]) {
      assert.ok(!report.checks.some((check) => check.code === code), code);
    }
    // The safe fixes must not add a React layout to an app without pages.
    await assert.rejects(stat(path.join(root, "src/app/layout.tsx")));

    await rm(path.join(root, "src/app/api"), { recursive: true });
    const empty = await runFarmDoctor({ root, offline: true });
    assert.equal(empty.checks.find((check) => check.code === "NO_API_ROUTES")?.status, "fail");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const fixture of [
  {
    renderer: "preact",
    extension: ".tsx",
    expected: /ComponentChildren.*from "preact"/,
    rejected: /from "react"/,
  },
  {
    renderer: "svelte",
    extension: ".svelte",
    expected: /Snippet.*from "svelte"/,
    rejected: /from "react"/,
  },
]) {
  test(`creates a ${fixture.renderer} root layout with renderer-native source`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), `farm-cli-doctor-${fixture.renderer}-`));
    const layoutPath = path.join(root, `src/app/layout${fixture.extension}`);

    try {
      await mkdir(path.join(root, "src/app"), { recursive: true });
      await writeFile(
        path.join(root, "package.json"),
        JSON.stringify({
          name: `${fixture.renderer}-doctor`,
          dependencies: { "@farm.js/core": "workspace:*" },
        }),
      );
      await writeFile(
        path.join(root, "farm.config.mjs"),
        `export default {
  renderer: {
    name: ${JSON.stringify(fixture.renderer)},
    vite: "@farm.js/${fixture.renderer}/vite",
    server: "@farm.js/${fixture.renderer}/server",
    client: "@farm.js/${fixture.renderer}/client",
    componentExtensions: [${JSON.stringify(fixture.extension)}],
  },
};
`,
      );

      const report = await runFarmDoctor({ root, offline: true, fix: true });
      const source = await readFile(layoutPath, "utf8");

      assert.ok(report.fixes?.some((fix) => fix.filePath.endsWith(`layout${fixture.extension}`)));
      assert.match(source, fixture.expected);
      assert.doesNotMatch(source, fixture.rejected);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("applies safe fixes inside a configured project root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-doctor-root-"));
  const projectRoot = path.join(root, "application");
  const layoutPath = path.join(projectRoot, "src/app/layout.tsx");

  try {
    await mkdir(path.join(projectRoot, "src/app"), { recursive: true });
    await writeFile(
      path.join(root, "farm.config.mjs"),
      "export default { root: './application' };\n",
    );
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "doctor-root-fixture" }),
    );
    await writeFile(path.join(projectRoot, "src/app/page.tsx"), "export default () => null;\n");

    const report = await runFarmDoctor({ root, offline: true, fix: true });

    assert.deepEqual(report.fixes, [
      {
        code: "ROOT_LAYOUT_CREATED",
        title: "Created the missing root layout",
        filePath: "application/src/app/layout.tsx",
      },
    ]);
    assert.match(await readFile(layoutPath, "utf8"), /export default function RootLayout/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function createTempProject(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-doctor-"));
  const target = options.target || "node";
  const storage = options.storage || "{ driver: 'local' }";
  const cronPath = options.cronPath || "/api/maintenance/cleanup";

  await mkdir(path.join(root, "src/app/api/maintenance/cleanup"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "doctor-fixture",
      dependencies: { "@farm.js/core": "0.1.0-beta.106" },
    }),
    "utf8",
  );
  await writeFile(
    path.join(root, "farm.config.mjs"),
    [
      "export default {",
      `  deploy: { target: '${target}' },`,
      ...(options.apiBasePath ? [`  api: { basePath: '${options.apiBasePath}' },`] : []),
      `  storage: ${storage},`,
      "  cron: {",
      `    cleanup: { schedule: '0 2 * * *', path: '${cronPath}' },`,
      "  },",
      "};",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(path.join(root, "src/app/page.tsx"), "export default () => null;\n", "utf8");
  if (options.layout !== false) {
    await writeFile(
      path.join(root, "src/app/layout.tsx"),
      "export default ({ children }) => children;\n",
      "utf8",
    );
  }
  await writeFile(
    path.join(root, "src/app/api/maintenance/cleanup/route.ts"),
    "export function GET() { return Response.json({ ok: true }); }\n",
    "utf8",
  );
  await generateFarmArtifacts({ root });
  return root;
}
