import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { withProductionNodeEnv as withCoreProductionNodeEnv } from "@farm.js/core/internal/production-node-env";

const require = createRequire(import.meta.url);
const { withProductionNodeEnv: withCliProductionNodeEnv } = require("../dist/build.js");
const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");

test("reports the helper's source location with native source maps and a symlinked app", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "farm-build-config-error-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = path.join(dir, "nested", "app");
  const link = path.join(dir, "app");
  await mkdir(app, { recursive: true });
  await symlink(app, link, "junction");
  await writeFile(path.join(app, "farm.config.ts"), 'import "./site.ts";');
  await writeFile(path.join(app, "site.ts"), 'type Site = string;\n\nthrow new Error("bad site");');

  await assert.rejects(
    execFileAsync(process.execPath, ["--enable-source-maps", cliBin, "build", "--root", link]),
    { code: 1, stderr: /Failed to load config from farm\.config\.ts: bad site \(site\.ts:3:7\)/ },
  );
});

test("keeps distinct helper filenames when Node applies the config source map", async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "farm-config-source-url-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(root, "site config.ts"),
    'import { check } from "./site%20config.ts";\nexport function site() { return check(); }',
  );
  await writeFile(
    path.join(root, "site%20config.ts"),
    'export function check() {\n  throw new Error("bad site");\n}',
  );
  await writeFile(
    path.join(root, "farm.config.ts"),
    'import { site } from "./site config.ts";\nexport default { value: site() };',
  );

  await assert.rejects(
    execFileAsync(process.execPath, ["--enable-source-maps", cliBin, "build", "--root", root]),
    {
      code: 1,
      stderr: /Failed to load config from farm\.config\.ts: bad site \(site%20config\.ts:2:9\)/,
    },
  );
});

test("keeps the stack frames of a layer installed in node_modules", async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "farm-config-layer-stack-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const layer = path.join(root, "node_modules", "acme-layer");
  await mkdir(path.join(layer, "lib"), { recursive: true });
  await writeFile(path.join(layer, "package.json"), '{"name":"acme-layer","type":"module"}');
  await writeFile(
    path.join(layer, "lib", "theme.ts"),
    'export function readTheme(): string {\n  throw new Error("theme missing");\n}',
  );
  await writeFile(
    path.join(layer, "farm.config.ts"),
    'import { readTheme } from "./lib/theme";\nexport default { title: readTheme() };',
  );
  await writeFile(path.join(root, "farm.config.ts"), 'export default { extends: ["acme-layer"] };');

  // Without --enable-source-maps, Farm.js maps the frames of the deleted config bundle itself.
  await assert.rejects(execFileAsync(process.execPath, [cliBin, "build", "--root", root]), {
    code: 1,
    stderr: /theme missing[\s\S]*at readTheme \(.+acme-layer[\\/]lib[\\/]theme\.ts:2:9\)/,
  });
});

function deferred() {
  let resolve;
  const promise = new Promise((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

test("shares production NODE_ENV across overlapping CLI and core scopes", async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const finishCli = deferred();
  const finishCore = deferred();
  const finishSurvivor = deferred();
  const rejectCli = deferred();

  try {
    process.env.NODE_ENV = "development";
    const cliOperation = withCliProductionNodeEnv(async () => {
      await finishCli.promise;
      assert.equal(process.env.NODE_ENV, "production");
    });
    const coreOperation = withCoreProductionNodeEnv(async () => {
      await finishCore.promise;
      assert.equal(process.env.NODE_ENV, "production");
    });

    assert.equal(process.env.NODE_ENV, "production");
    finishCli.resolve();
    await cliOperation;
    assert.equal(process.env.NODE_ENV, "production");

    finishCore.resolve();
    await coreOperation;
    assert.equal(process.env.NODE_ENV, "development");

    delete process.env.NODE_ENV;
    const survivor = withCoreProductionNodeEnv(async () => {
      await finishSurvivor.promise;
      assert.equal(process.env.NODE_ENV, "production");
    });
    const failure = withCliProductionNodeEnv(async () => {
      await rejectCli.promise;
      throw new Error("expected overlapping failure");
    });

    rejectCli.resolve();
    await assert.rejects(failure, /expected overlapping failure/);
    assert.equal(process.env.NODE_ENV, "production");

    finishSurvivor.resolve();
    await survivor;
    assert.equal(process.env.NODE_ENV, undefined);
  } finally {
    finishCli.resolve();
    finishCore.resolve();
    finishSurvivor.resolve();
    rejectCli.resolve();
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
  }
});

test("loads and resolves production config while NODE_ENV is production", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-node-env-"));

  try {
    await writeFile(
      path.join(root, "farm.config.mjs"),
      [
        'if (process.env.NODE_ENV !== "production") {',
        "  throw new Error(`config-load-node-env:${process.env.NODE_ENV}`);",
        "}",
        "export default {",
        "  generateBuildId() {",
        '    if (process.env.NODE_ENV !== "production") {',
        "      throw new Error(`config-resolve-node-env:${process.env.NODE_ENV}`);",
        "    }",
        '    throw new Error("config-resolved-in-production");',
        "  },",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );

    await assert.rejects(
      execFileAsync(process.execPath, [cliBin, "build", "--root", root], {
        env: { ...process.env, NODE_ENV: "development" },
      }),
      (error) => {
        const output = `${error.stdout || ""}\n${error.stderr || ""}`;
        assert.match(output, /config-resolved-in-production/);
        assert.doesNotMatch(output, /config-(?:load|resolve)-node-env:/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function observeBuildPreset(cliPreset) {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-preset-"));

  try {
    await writeFile(
      path.join(root, "farm.config.mjs"),
      [
        "export default {",
        '  preset: "vercel",',
        "  plugins: [{",
        '    name: "test:configure-preset",',
        "    configure(config) {",
        "      return {",
        "        ...config,",
        '        preset: "node-server",',
        "        deploy: {",
        "          ...config.deploy,",
        '          target: "node",',
        '          preset: "node-server",',
        '          outputDir: ".farm/.output",',
        "        },",
        "      };",
        "    },",
        "    build: {",
        "      before(bundle) {",
        "        throw new Error(`observed-build-preset:${bundle.preset}`);",
        "      },",
        "    },",
        "  }],",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );

    const args = [cliBin, "build", "--root", root];
    if (cliPreset) args.push("--preset", cliPreset);

    try {
      await execFileAsync(process.execPath, args);
      assert.fail("expected the preset probe to stop the build");
    } catch (error) {
      return `${error.stdout || ""}\n${error.stderr || ""}`.match(
        /observed-build-preset:([^\s]+)/,
      )?.[1];
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("lets configure change the preset when the CLI has no deploy override", async () => {
  assert.equal(await observeBuildPreset(), "node-server");
});

test("keeps an explicit CLI preset ahead of configure", async () => {
  assert.equal(await observeBuildPreset("vercel"), "vercel");
});

test("builds `serverComponents: true` in islands mode on Farm's own pipeline, without the RSC packages", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-rsc-"));

  try {
    await writeFile(path.join(root, "package.json"), '{ "name": "rsc-app", "type": "module" }\n');
    await writeFile(
      path.join(root, "farm.config.mjs"),
      [
        "export default {",
        "  experimental: { serverComponents: true },",
        "  generateBuildId() {",
        '    throw new Error("normal-pipeline-reached");',
        "  },",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );

    // `true` is islands mode: Farm's own pipeline, which the probe stops, with nothing to install.
    await assert.rejects(
      execFileAsync(process.execPath, [cliBin, "build", "--root", root], {
        env: { ...process.env, FARM_SKIP_RSC_INSTALL: "1" },
      }),
      (error) => {
        const output = `${error.stdout || ""}\n${error.stderr || ""}`;
        assert.doesNotMatch(output, /React Server Components/);
        assert.match(output, /normal-pipeline-reached/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("builds islands mode on Farm's own pipeline, without the RSC packages", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-islands-"));

  try {
    await writeFile(
      path.join(root, "package.json"),
      '{ "name": "islands-app", "type": "module" }\n',
    );
    await writeFile(
      path.join(root, "farm.config.mjs"),
      [
        'import { createRequire } from "node:module";',
        "export default {",
        '  experimental: { serverComponents: { mode: "islands" } },',
        "  generateBuildId() {",
        "    const files = Object.keys(createRequire(import.meta.url).cache);",
        "    const copies = files.filter((file) => /[\\\\/]internal[\\\\/]cli-runtime\\.cjs$/.test(file));",
        "    throw new Error(`normal-pipeline-reached with ${copies.length} CommonJS cores`);",
        "  },",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );
    // Islands mode never installs or loads the RSC packages, nor the installer, which would load a
    // CommonJS copy of core beside the build's own; the probe stops the normal pipeline.
    await assert.rejects(
      execFileAsync(process.execPath, [cliBin, "build", "--root", root]),
      (error) => {
        const output = `${error.stdout || ""}\n${error.stderr || ""}`;
        assert.match(output, /normal-pipeline-reached with 0 CommonJS cores/);
        assert.doesNotMatch(output, /Installing React Server Components packages/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("records the built target, preset and output directory for farm start", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-start-manifest-"));

  try {
    await mkdir(path.join(root, "src/app/api/ping"), { recursive: true });
    // Nitro resolves through the app's own @farm.js/core, as in an installed project.
    await mkdir(path.join(root, "node_modules/@farm.js"), { recursive: true });
    await symlink(
      path.resolve(testDir, "../../farm"),
      path.join(root, "node_modules/@farm.js/core"),
      "junction",
    );
    await writeFile(
      path.join(root, "package.json"),
      '{ "name": "start-manifest-app", "type": "module" }\n',
    );
    await writeFile(
      path.join(root, "farm.config.mjs"),
      'export default { renderer: false, telemetry: false, images: { provider: "none" }, deploy: { target: "node", outputDir: "out" } };\n',
    );
    await writeFile(
      path.join(root, "src/app/api/ping/route.mjs"),
      'export function GET() { return new Response("pong"); }\n',
    );

    await execFileAsync(process.execPath, [cliBin, "build", "--root", root], {
      env: { ...process.env, FARM_TELEMETRY_DISABLED: "1" },
    });

    assert.deepEqual(JSON.parse(await readFile(path.join(root, ".farm/start.json"), "utf8")), {
      version: 1,
      target: "node",
      preset: "node-server",
      outputDir: "out",
    });
    assert.ok(existsSync(path.join(root, "out/server/index.mjs")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a build failure once, without repeating its message", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-failure-"));

  try {
    await mkdir(path.join(root, "src/app/api/ping"), { recursive: true });
    await mkdir(path.join(root, "node_modules/@farm.js"), { recursive: true });
    await symlink(
      path.resolve(testDir, "../../farm"),
      path.join(root, "node_modules/@farm.js/core"),
      "junction",
    );
    await writeFile(
      path.join(root, "package.json"),
      '{ "name": "failing-app", "type": "module" }\n',
    );
    // build.configure runs inside the Nitro build, the innermost layer that used to log too.
    await writeFile(
      path.join(root, "farm.config.mjs"),
      [
        'export default { renderer: false, telemetry: false, images: { provider: "none" },',
        '  plugins: [{ name: "test:fail-nitro-build", build: { configure() {',
        '    throw new Error("nitro-build-refused: set storage");',
        "  } } }],",
        "};",
        "",
      ].join("\n"),
    );
    await writeFile(
      path.join(root, "src/app/api/ping/route.mjs"),
      'export function GET() { return new Response("pong"); }\n',
    );

    await assert.rejects(
      execFileAsync(process.execPath, [cliBin, "build", "--root", root], {
        env: { ...process.env, FARM_TELEMETRY_DISABLED: "1" },
      }),
      (error) => {
        const output = `${error.stdout || ""}\n${error.stderr || ""}`;
        assert.equal(output.match(/nitro-build-refused/g)?.length, 1, output);
        assert.match(output, /^❌ Build failed: nitro-build-refused: set storage$/m);
        assert.match(output, /^\s+at /m, "keeps the stack frames");
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports the build's own failure when a plugin's failure hooks throw too", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-build-failure-hooks-"));

  try {
    await mkdir(path.join(root, "src/app/api/ping"), { recursive: true });
    await mkdir(path.join(root, "node_modules/@farm.js"), { recursive: true });
    await symlink(
      path.resolve(testDir, "../../farm"),
      path.join(root, "node_modules/@farm.js/core"),
      "junction",
    );
    await writeFile(
      path.join(root, "package.json"),
      '{ "name": "failing-hooks-app", "type": "module" }\n',
    );
    // onError and build.after run while the build fails; an upload step that expects output
    // throws there. Their errors must not replace the build's own.
    await writeFile(
      path.join(root, "farm.config.mjs"),
      [
        'export default { renderer: false, telemetry: false, images: { provider: "none" },',
        '  plugins: [{ name: "test:fail-nitro-build",',
        '    onError() { throw new Error("reporter-down"); },',
        "    build: {",
        '      configure() { throw new Error("nitro-build-refused: set storage"); },',
        '      after() { throw new Error("upload-found-no-output"); },',
        "    },",
        "  }],",
        "};",
        "",
      ].join("\n"),
    );
    await writeFile(
      path.join(root, "src/app/api/ping/route.mjs"),
      'export function GET() { return new Response("pong"); }\n',
    );

    await assert.rejects(
      execFileAsync(process.execPath, [cliBin, "build", "--root", root], {
        env: { ...process.env, FARM_TELEMETRY_DISABLED: "1" },
      }),
      (error) => {
        const output = `${error.stdout || ""}\n${error.stderr || ""}`;
        assert.match(output, /^❌ Build failed: nitro-build-refused: set storage$/m, output);
        // The hooks' own failures are still reported, beside the build's.
        assert.match(output, /reporter-down/, output);
        assert.match(output, /upload-found-no-output/, output);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
