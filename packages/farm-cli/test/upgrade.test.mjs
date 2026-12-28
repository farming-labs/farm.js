import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { createFarmUpgradePlan, upgradeFarm } = require("../dist/index.js");
const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");

test("plans stable upgrades with the detected package manager and dependency sections", async () => {
  const root = await createTempProject({
    packageManager: "pnpm@8.12.1",
    dependencies: {
      "@farm.js/core": "^0.1.0-beta.3",
      react: "^19.0.0",
    },
    devDependencies: {
      "@farm.js/cli": "^0.1.0-beta.3",
    },
    optionalDependencies: {
      "@farm.js/plugin": "^0.1.0-beta.3",
    },
    peerDependencies: {
      "@farm.js/integrations": "^0.1.0-beta.3",
    },
  });

  try {
    const plan = await createFarmUpgradePlan({ root, channel: "latest" });

    assert.equal(plan.packageManager, "pnpm");
    assert.deepEqual(
      plan.packages.map(({ name, section, target }) => ({ name, section, target })),
      [
        {
          name: "@farm.js/cli",
          section: "devDependencies",
          target: "@farm.js/cli@latest",
        },
        {
          name: "@farm.js/core",
          section: "dependencies",
          target: "@farm.js/core@latest",
        },
        {
          name: "@farm.js/integrations",
          section: "peerDependencies",
          target: "@farm.js/integrations@latest",
        },
        {
          name: "@farm.js/plugin",
          section: "optionalDependencies",
          target: "@farm.js/plugin@latest",
        },
      ],
    );
    assert.deepEqual(
      plan.commands.map(({ command, args }) => ({ command, args })),
      [
        {
          command: "pnpm",
          args: ["add", "@farm.js/core@latest"],
        },
        {
          command: "pnpm",
          args: ["add", "--save-dev", "@farm.js/cli@latest"],
        },
        {
          command: "pnpm",
          args: ["add", "--save-optional", "@farm.js/plugin@latest"],
        },
        {
          command: "pnpm",
          args: ["add", "--save-peer", "@farm.js/integrations@latest"],
        },
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("executes beta upgrades and skips local Farm packages", async () => {
  const root = await createTempProject({
    dependencies: {
      "@farm.js/core": "^0.1.0-beta.3",
      "@farm.js/plugin": "workspace:*",
    },
  });
  const commands = [];

  try {
    const result = await upgradeFarm({
      root,
      channel: "beta",
      packageManager: "npm",
      runCommand: async (command) => {
        commands.push(command);
      },
    });

    assert.equal(result.executed, true);
    assert.equal(result.plan.skipped.length, 1);
    assert.equal(result.plan.skipped[0].name, "@farm.js/plugin");
    assert.deepEqual(
      commands.map(({ command, args }) => ({ command, args })),
      [
        {
          command: "npm",
          args: ["install", "@farm.js/core@beta"],
        },
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("upgrades every manifest section when a Farm package is repeated", async () => {
  const root = await createTempProject({
    packageManager: "pnpm@8.12.1",
    devDependencies: {
      "@farm.js/core": "^0.1.0-beta.3",
    },
    peerDependencies: {
      "@farm.js/core": "^0.1.0-beta.2",
    },
  });

  try {
    const plan = await createFarmUpgradePlan({ root, channel: "beta" });

    assert.deepEqual(
      plan.packages.map(({ name, current, section }) => ({ name, current, section })),
      [
        {
          name: "@farm.js/core",
          current: "^0.1.0-beta.3",
          section: "devDependencies",
        },
        {
          name: "@farm.js/core",
          current: "^0.1.0-beta.2",
          section: "peerDependencies",
        },
      ],
    );
    assert.deepEqual(
      plan.commands.map(({ command, args }) => ({ command, args })),
      [
        {
          command: "pnpm",
          args: ["add", "--save-dev", "@farm.js/core@beta"],
        },
        {
          command: "pnpm",
          args: ["add", "--save-peer", "@farm.js/core@beta"],
        },
        {
          command: "pnpm",
          args: ["install"],
        },
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("restores repeated sections after the package manager relocates a package", async () => {
  const root = await createTempProject({
    devDependencies: { "@farm.js/core": "^0.1.0-beta.3" },
    peerDependencies: { "@farm.js/core": "^0.1.0-beta.2" },
  });

  try {
    const commands = [];
    await upgradeFarm({
      root,
      channel: "beta",
      packageManager: "pnpm",
      runCommand: async (command) => {
        commands.push(command.args);
        if (command.args[0] !== "add") return;
        const manifestPath = path.join(root, "package.json");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        delete manifest.devDependencies?.["@farm.js/core"];
        delete manifest.peerDependencies?.["@farm.js/core"];
        const section = command.args.includes("--save-peer")
          ? "peerDependencies"
          : "devDependencies";
        manifest[section] = { ...manifest[section], "@farm.js/core": "^0.1.0-beta.91" };
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      },
    });

    const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    assert.equal(manifest.devDependencies["@farm.js/core"], "^0.1.0-beta.91");
    assert.equal(manifest.peerDependencies["@farm.js/core"], "^0.1.0-beta.91");
    assert.deepEqual(commands.at(-1), ["install"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("restores the upgraded specifier when a repeated section is left stale", async () => {
  const root = await createTempProject({
    devDependencies: { "@farm.js/core": "^0.1.0-beta.3" },
    peerDependencies: { "@farm.js/core": "^0.1.0-beta.2" },
  });

  try {
    await upgradeFarm({
      root,
      channel: "beta",
      packageManager: "yarn",
      runCommand: async (command) => {
        if (command.args[0] !== "add") return;
        if (command.args.includes("--peer")) return;
        const manifestPath = path.join(root, "package.json");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        manifest.devDependencies = {
          ...manifest.devDependencies,
          "@farm.js/core": "^0.1.0-beta.99",
        };
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      },
    });

    const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    assert.equal(manifest.devDependencies["@farm.js/core"], "^0.1.0-beta.99");
    assert.equal(manifest.peerDependencies["@farm.js/core"], "^0.1.0-beta.99");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("does not silently no-op when repeated sections start equal and one is left stale", async () => {
  const root = await createTempProject({
    devDependencies: { "@farm.js/core": "^0.1.0-beta.3" },
    peerDependencies: { "@farm.js/core": "^0.1.0-beta.3" },
  });

  try {
    await upgradeFarm({
      root,
      channel: "beta",
      packageManager: "yarn",
      runCommand: async (command) => {
        if (command.args[0] !== "add") return;
        if (command.args.includes("--peer")) return;
        const manifestPath = path.join(root, "package.json");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        manifest.devDependencies = {
          ...manifest.devDependencies,
          "@farm.js/core": "^0.1.0-beta.99",
        };
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      },
    });

    const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    assert.equal(manifest.devDependencies["@farm.js/core"], "^0.1.0-beta.99");
    assert.equal(manifest.peerDependencies["@farm.js/core"], "^0.1.0-beta.99");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("detects Bun from its lockfile when packageManager is not declared", async () => {
  const root = await createTempProject({
    dependencies: {
      "@farm.js/core": "^0.1.0-beta.3",
    },
  });

  try {
    await writeFile(path.join(root, "bun.lock"), "", "utf8");

    const plan = await createFarmUpgradePlan({ root, channel: "latest" });

    assert.equal(plan.packageManager, "bun");
    assert.deepEqual(plan.commands[0].args, ["add", "@farm.js/core@latest"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prints a dry-run plan through the CLI", async () => {
  const root = await createTempProject({
    packageManager: "pnpm@8.12.1",
    dependencies: {
      "@farm.js/core": "^0.1.0-beta.3",
    },
    devDependencies: {
      "@farm.js/cli": "^0.1.0-beta.3",
    },
  });

  try {
    const { stdout } = await execFileAsync(process.execPath, [
      cliBin,
      "upgrade",
      "--latest",
      "--root",
      root,
      "--dry-run",
    ]);

    assert.match(stdout, /Farm upgrade: latest stable/);
    assert.match(stdout, /pnpm add @farm\.js\/core@latest/);
    assert.match(stdout, /pnpm add --save-dev @farm\.js\/cli@latest/);
    assert.match(stdout, /Dry run only\. No packages were changed\./);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("targets the pnpm workspace root only when upgrading that project", async () => {
  const manifest = {
    packageManager: "pnpm@8.12.1",
    dependencies: { "@farm.js/core": "0.2.10" },
    devDependencies: { "@farm.js/cli": "0.2.10", vite: "8.4.1" },
  };
  const root = await createTempProject(manifest);
  try {
    await writeFile(path.join(root, "pnpm-workspace.yaml"), 'packages:\n  - "."\n  - "app"\n');
    const commands = [];
    await upgradeFarm({
      root,
      channel: "latest",
      runCommand: async ({ args }) => {
        commands.push(args);
        if (args.includes("@farm.js/core@latest")) await installCore(root, { vite: "8.4.5" });
        if (args.includes("vite@8.4.5")) await saveDevVite(root, "8.4.5");
      },
    });
    assert.deepEqual(commands, [
      ["add", "--workspace-root", "@farm.js/core@latest"],
      ["add", "--workspace-root", "--save-dev", "@farm.js/cli@latest"],
      ["add", "--workspace-root", "--save-dev", "--save-exact", "vite@8.4.5"],
    ]);

    const member = path.join(root, "app");
    await mkdir(member);
    const memberManifest = { ...manifest, packageManager: undefined };
    await writeFile(path.join(member, "package.json"), JSON.stringify(memberManifest));
    const plan = await createFarmUpgradePlan({ root: member, channel: "latest" });
    assert.equal(plan.packageManager, "pnpm");
    assert.ok(plan.commands.every(({ cwd }) => cwd === member));
    assert.deepEqual(
      plan.commands.map(({ args }) => args),
      [
        ["add", "@farm.js/core@latest"],
        ["add", "--save-dev", "@farm.js/cli@latest"],
      ],
    );

    await writeFile(path.join(member, "package-lock.json"), "{}");
    const local = await createFarmUpgradePlan({ root: member, channel: "latest" });
    assert.equal(local.packageManager, "npm");
    assert.deepEqual(local.commands[0].args, ["install", "@farm.js/core@latest"]);

    const explicit = await createFarmUpgradePlan({
      root,
      channel: "latest",
      packageManager: "yarn",
    });
    assert.deepEqual(explicit.commands[0].args, ["add", "@farm.js/core@latest"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("inherits a shared pnpm lockfile without crossing a checkout boundary", async () => {
  const root = await createTempProject({ name: "workspace" });
  const member = path.join(root, "app");
  try {
    await writeFile(path.join(root, "pnpm-workspace.yaml"), 'packages:\n  - "app"\n');
    await writeFile(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await mkdir(member);
    await writeFile(
      path.join(member, "package.json"),
      JSON.stringify({
        dependencies: { "@farm.js/core": "0.2.10" },
      }),
    );
    const options = { root: member, channel: "latest" };
    const plan = await createFarmUpgradePlan(options);
    assert.deepEqual(plan.commands, [
      { command: "pnpm", args: ["add", "@farm.js/core@latest"], cwd: member },
    ]);

    await mkdir(path.join(member, ".git"));
    assert.equal((await createFarmUpgradePlan(options)).packageManager, "npm");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pins vite and syncs the lockfile when pnpm keeps the previous range", async () => {
  const root = await createTempProject({
    packageManager: "pnpm@8.12.1",
    dependencies: { "@farm.js/core": "0.2.10" },
    devDependencies: { vite: "^8.4.1" },
  });
  const manifest = path.join(root, "package.json");
  const commands = [];
  try {
    await upgradeFarm({
      root,
      channel: "latest",
      runCommand: async ({ args }) => {
        commands.push(args);
        if (args.includes("@farm.js/core@latest")) await installCore(root, { vite: "8.4.1" });
        // pnpm 8 retains the caret even with --save-exact.
        if (args[0] === "install") {
          assert.equal(JSON.parse(await readFile(manifest, "utf8")).devDependencies.vite, "8.4.1");
        }
      },
    });
    assert.equal(JSON.parse(await readFile(manifest, "utf8")).devDependencies.vite, "8.4.1");
    assert.deepEqual(commands.at(-1), ["install", "--lockfile-only"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("moves a declared vite to the version the upgraded core pins", async () => {
  // A starter declares core's Vite so npm installs one copy. Left on the old version after core
  // moves its pin, the app would load two Vites again.
  const root = await createTempProject({
    packageManager: "pnpm@10.9.0",
    dependencies: { "@farm.js/core": "0.2.10" },
    devDependencies: { "@farm.js/cli": "0.2.10", vite: "8.4.1" },
  });
  const commands = [];

  try {
    const result = await upgradeFarm({
      root,
      channel: "latest",
      runCommand: async (command) => {
        commands.push(command);
        if (command.args.includes("@farm.js/core@latest")) {
          await installCore(root, { vite: "8.4.5" });
        }
        if (command.args.includes("vite@8.4.5")) await saveDevVite(root, "8.4.5");
      },
    });

    assert.deepEqual(result.vite, { from: "8.4.1", to: "8.4.5" });
    assert.deepEqual(
      commands.map(({ args }) => args),
      [
        ["add", "@farm.js/core@latest"],
        ["add", "--save-dev", "@farm.js/cli@latest"],
        ["add", "--save-dev", "--save-exact", "vite@8.4.5"],
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("saves vite exactly, so a caret range cannot resolve past core's pin", async () => {
  // npm saves `vite@8.4.5` as `^8.4.5` without `--save-exact`; a later install could then pick
  // a newer Vite for the app and nest core's copy beside it.
  for (const [packageManager, exactFlag] of [
    ["npm", "--save-exact"],
    ["bun", "--exact"],
    ["yarn", "--exact"],
  ]) {
    const root = await createTempProject({
      dependencies: { "@farm.js/core": "0.2.10", vite: "^8.4.5" },
    });
    const commands = [];

    try {
      const result = await upgradeFarm({
        root,
        channel: "latest",
        packageManager,
        runCommand: async (command) => {
          commands.push(command);
          await installCore(root, { vite: "8.4.5" });
        },
      });

      assert.deepEqual(result.vite, { from: "^8.4.5", to: "8.4.5" });
      assert.deepEqual(commands.at(-1).args.slice(1), [exactFlag, "vite@8.4.5"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("leaves vite alone when it already matches core, or the app does not declare it", async () => {
  for (const devDependencies of [{ vite: "8.4.5" }, {}]) {
    const root = await createTempProject({
      dependencies: { "@farm.js/core": "0.2.10" },
      devDependencies,
    });
    const commands = [];

    try {
      const result = await upgradeFarm({
        root,
        channel: "latest",
        packageManager: "npm",
        runCommand: async (command) => {
          commands.push(command);
          await installCore(root, { vite: "8.4.5" });
        },
      });

      assert.equal(result.vite, undefined);
      assert.deepEqual(
        commands.map(({ args }) => args),
        [["install", "@farm.js/core@latest"]],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("leaves vite alone when the upgrade does not install core, or only a peer names it", async () => {
  for (const packageJson of [
    { devDependencies: { "@farm.js/cli": "0.2.10", vite: "8.4.1" } },
    {
      dependencies: { "@farm.js/core": "workspace:*" },
      devDependencies: { "@farm.js/cli": "0.2.10", vite: "8.4.1" },
    },
    { dependencies: { "@farm.js/core": "0.2.10" }, peerDependencies: { vite: "^8.0.0" } },
  ]) {
    const root = await createTempProject(packageJson);
    const commands = [];

    try {
      const result = await upgradeFarm({
        root,
        channel: "latest",
        packageManager: "npm",
        runCommand: async (command) => {
          commands.push(command);
          await installCore(root, { vite: "8.4.5" });
        },
      });

      assert.equal(result.vite, undefined);
      assert.deepEqual(result.plan.vite, []);
      assert.ok(commands.every(({ args }) => !args.some((arg) => arg.startsWith("vite@"))));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("says how to finish when it cannot read the Vite version core pins", async () => {
  const root = await createTempProject({
    dependencies: { "@farm.js/core": "0.2.10" },
    devDependencies: { vite: "8.4.1" },
  });

  try {
    await assert.rejects(
      upgradeFarm({ root, channel: "latest", packageManager: "npm", runCommand: async () => {} }),
      /could not find the installed @farm\.js\/core.*`vite`.*`dependencies\.vite`/s,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("lists a declared vite in the dry-run plan", async () => {
  const root = await createTempProject({
    packageManager: "pnpm@10.9.0",
    dependencies: { "@farm.js/core": "0.2.10" },
    devDependencies: { vite: "8.4.1" },
  });

  try {
    const { stdout } = await execFileAsync(process.execPath, [
      cliBin,
      "upgrade",
      "--latest",
      "--root",
      root,
      "--dry-run",
    ]);

    assert.match(stdout, /vite \(devDependencies\): 8\.4\.1 -> the version @farm\.js\/core pins/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("requires an explicit stable or beta channel", async () => {
  const root = await createTempProject({
    dependencies: {
      "@farm.js/core": "^0.1.0-beta.3",
    },
  });

  try {
    await assert.rejects(
      () => execFileAsync(process.execPath, [cliBin, "upgrade", "--root", root, "--dry-run"]),
      /Choose exactly one release channel/,
    );
    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [
          cliBin,
          "upgrade",
          "--latest",
          "--beta",
          "--root",
          root,
          "--dry-run",
        ]),
      /Choose exactly one release channel/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function saveDevVite(root, version) {
  const file = path.join(root, "package.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  manifest.devDependencies.vite = version;
  await writeFile(file, JSON.stringify(manifest));
}

async function installCore(root, dependencies) {
  const dir = path.join(root, "node_modules", "@farm.js", "core");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "@farm.js/core", version: "0.2.11", dependencies }),
  );
}

async function createTempProject(packageJson) {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-upgrade-"));
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "upgrade-fixture", ...packageJson }, null, 2)}\n`,
    "utf8",
  );
  return root;
}
