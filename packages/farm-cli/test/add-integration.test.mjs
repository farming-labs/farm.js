import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { addFarmIntegration, listFarmIntegrationProviders } = require("../dist/add-integration.js");
const { handleUIRegistryRequest } = require("../dist/ui-registry.js");
const ts = require("typescript");
const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");

test("lists official integration providers", () => {
  const providers = listFarmIntegrationProviders().map((provider) => provider.name);

  assert.ok(providers.includes("stripe"));
  assert.ok(providers.includes("ai"));
  assert.ok(providers.includes("supabase"));
  assert.ok(providers.includes("unkey"));
  assert.ok(providers.includes("jobs-inngest"));
  assert.ok(providers.includes("strapi"));
});

test("the CLI reference lists the integration generator's providers", async () => {
  const reference = await readFile(
    new URL("../../../docs/src/app/docs/cli/page.md", import.meta.url),
    "utf8",
  );
  const list = reference.match(
    /^## Provider names\s+The integration generator supports ([^.]+)\./m,
  );
  assert.ok(list, "Expected the provider list under 'Provider names' in the CLI reference.");
  const documented = list[1].split(/,\s*(?:and\s+)?/);
  assert.deepEqual(
    documented.sort(),
    listFarmIntegrationProviders()
      .map(({ name }) => name)
      .sort(),
  );
});

test("all official integration providers expose opt-in UI metadata", () => {
  for (const provider of listFarmIntegrationProviders()) {
    assert.ok(provider.ui, `${provider.name} should expose a --ui feature pack`);
    assert.ok(provider.ui.feature, `${provider.name} should name its UI feature pack`);
    assert.ok(provider.ui.components.length, `${provider.name} should declare shadcn components`);
  }
});

test("adds a supabase integration to a new app", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {
        "@farm.js/core": "workspace:*",
      },
    },
  });

  try {
    const result = await addFarmIntegration({
      root,
      provider: "supabase",
    });

    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const registry = await readFile(path.join(root, "src/lib/integrations.ts"), "utf8");
    const component = await readFile(path.join(root, "src/lib/integrations/supabase.ts"), "utf8");
    const config = await readFile(path.join(root, "farm.config.ts"), "utf8");

    assert.equal(result.provider, "supabase");
    assert.equal(result.key, "auth");
    assert.equal(packageJson.dependencies["@farm.js/supabase"], "workspace:*");
    assert.match(registry, /import \{ supabaseIntegration \}/);
    assert.match(registry, /auth: supabaseIntegration/);
    assert.match(component, /supabase\(\{/);
    assert.match(config, /import \{ defineConfig \} from "@farm.js\/core"/);
    assert.match(config, /export default defineConfig\(\{/);
    assert.match(config, /integrations: appIntegrations/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("adds a stripe integration to an existing registry and config", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {
        "@farm.js/core": "^0.1.0",
      },
    },
  });

  try {
    await mkdir(path.join(root, "src/lib"), { recursive: true });
    await writeFile(
      path.join(root, "src/lib/integrations.ts"),
      `import { existingIntegration } from "./integrations/existing.ts";

export const appIntegrations = {
  existing: existingIntegration,
} as const;

export type AppIntegrations = typeof appIntegrations;
`,
      "utf8",
    );
    await writeFile(
      path.join(root, "farm.config.ts"),
      `import { defineConfig } from "@farm.js/core";

export default defineConfig({
  vite: {
    server: {
      port: 3000,
    },
  },
});
`,
      "utf8",
    );

    await addFarmIntegration({
      root,
      provider: "stripe",
      key: "payments",
    });

    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const registry = await readFile(path.join(root, "src/lib/integrations.ts"), "utf8");
    const component = await readFile(path.join(root, "src/lib/integrations/stripe.ts"), "utf8");
    const config = await readFile(path.join(root, "farm.config.ts"), "utf8");

    assert.equal(packageJson.dependencies["@farm.js/stripe"], "^0.1.0");
    assert.match(registry, /existing: existingIntegration/);
    assert.match(registry, /payments: stripeIntegration/);
    assert.match(component, /secretKey: process\.env\.STRIPE_SECRET_KEY/);
    assert.match(config, /import \{ appIntegrations \}/);
    assert.match(config, /integrations: appIntegrations/);
    assert.match(config, /vite:/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("adds an integration to a config using defineConfig", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {
        "@farm.js/core": "workspace:*",
      },
    },
  });

  try {
    await writeFile(
      path.join(root, "farm.config.ts"),
      `import { defineConfig } from "@farm.js/core";

export default defineConfig({
  srcDir: "src",
});
`,
      "utf8",
    );

    await addFarmIntegration({
      root,
      provider: "stripe",
    });

    const config = await readFile(path.join(root, "farm.config.ts"), "utf8");

    assert.match(config, /defineConfig\(\{/);
    assert.match(config, /integrations: appIntegrations/);
    assert.match(config, /srcDir: "src"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("adds a stripe integration with the shadcn UI feature pack", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {
        "@farm.js/core": "workspace:*",
      },
    },
  });

  try {
    await mkdir(path.join(root, "src/app"), { recursive: true });
    await writeFile(path.join(root, "src/app/globals.css"), "body { margin: 0; }\n", "utf8");
    const result = await addFarmIntegration({
      root,
      provider: "stripe",
      ui: true,
    });

    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const componentsJson = JSON.parse(await readFile(path.join(root, "components.json"), "utf8"));
    const tsconfig = JSON.parse(await readFile(path.join(root, "tsconfig.json"), "utf8"));
    const globals = await readFile(path.join(root, "src/app/globals.css"), "utf8");
    const api = await readFile(path.join(root, "src/lib/api.ts"), "utf8");
    const pricing = await readFile(
      path.join(root, "src/components/farm/stripe-billing.tsx"),
      "utf8",
    );
    const button = await readFile(path.join(root, "src/components/ui/button.tsx"), "utf8");
    const page = await readFile(path.join(root, "src/app/integrations/stripe/page.tsx"), "utf8");

    assert.deepEqual(result.ui, {
      feature: "stripe-billing",
      components: ["badge", "button", "card"],
      files: result.ui.files,
    });
    assert.equal(packageJson.dependencies["@farm.js/stripe"], "workspace:*");
    assert.equal(packageJson.dependencies["class-variance-authority"], "^0.7.1");
    assert.equal(packageJson.dependencies.clsx, "^2.1.1");
    assert.equal(packageJson.dependencies["tailwind-merge"], "^3.3.1");
    assert.equal(packageJson.dependencies.tailwindcss, "^4.1.18");
    assert.equal(componentsJson.aliases.ui, "@/components/ui");
    assert.equal(componentsJson.registries.farm.url, "https://farmjs.dev/r/{name}.json");
    // Pinning the string alone passed while the endpoint 404'd, so ask the
    // registry handler farmjs.dev mounts to answer the advertised url for every
    // component this install wrote.
    for (const component of result.ui.components) {
      const registryResponse = handleUIRegistryRequest(
        new Request(componentsJson.registries.farm.url.replace("{name}", component)),
      );
      assert.equal(registryResponse.status, 200, `${component} is not served by the registry`);
      const registryItem = await registryResponse.json();
      assert.equal(registryItem.name, component);
      assert.equal(registryItem.type, "registry:ui");
      const installed = await readFile(
        path.join(root, "src/components/ui", `${component}.tsx`),
        "utf8",
      );
      // The install resolves the `@/lib/utils` alias to a relative import; the
      // registry item keeps the alias for the shadcn CLI to resolve.
      assert.equal(
        registryItem.files[0].content,
        installed.replace(/from "(?:\.\.\/)+lib\/utils"/g, 'from "@/lib/utils"'),
      );
    }
    assert.deepEqual(tsconfig.compilerOptions.paths["@/*"], ["./src/*"]);
    assert.match(globals, /--color-background/);
    assert.match(globals, /^@import "tailwindcss";/);
    assert.match(globals, /@custom-variant dark \(&:where\(\[data-theme="dark"\]/);
    assert.match(globals, /\[data-theme="dark"\] \{/);
    assert.doesNotMatch(globals, /^\.dark \{/m);
    assert.match(globals, /body \{ margin: 0; \}/);
    assert.match(api, /createIntegrations<AppIntegrations>/);
    assert.match(pricing, /apiClient\.billing\.products/);
    assert.match(pricing, /apiClient\.billing\.checkout/);
    assert.match(pricing, /from "\.\.\/ui\/button"/);
    assert.match(button, /class-variance-authority/);
    assert.match(button, /from "\.\.\/\.\.\/lib\/utils"/);
    assert.match(page, /from "\.\.\/\.\.\/\.\.\/components\/farm\/stripe-billing"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prepares UI files for every built-in integration provider", async () => {
  for (const provider of listFarmIntegrationProviders()) {
    const root = await createTempProject({
      packageJson: {
        type: "module",
        dependencies: {
          "@farm.js/core": "workspace:*",
        },
      },
    });

    try {
      const result = await addFarmIntegration({
        root,
        provider: provider.name,
        ui: true,
        dryRun: true,
      });

      assert.ok(result.ui, `${provider.name} should install a UI feature`);
      assert.equal(result.ui.feature, provider.ui.feature);
      assert.deepEqual(result.ui.components, provider.ui.components);
      assert.ok(
        result.created.some((file) => file.includes(path.join("src", "components", "farm"))),
        `${provider.name} should prepare a Farm UI component`,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("writes syntactically valid integration and UI files for every provider", async () => {
  for (const provider of listFarmIntegrationProviders()) {
    const root = await createTempProject({
      packageJson: {
        type: "module",
        dependencies: {
          "@farm.js/core": "workspace:*",
        },
      },
    });

    try {
      const result = await addFarmIntegration({
        root,
        provider: provider.name,
        ui: true,
      });
      const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

      assert.equal(
        packageJson.dependencies[provider.packageName],
        "workspace:*",
        `${provider.name} should install ${provider.packageName}`,
      );
      assert.equal(packageJson.dependencies["@farm.js/integrations"], undefined);

      for (const file of result.created.filter((file) => /\.[cm]?[jt]sx?$/.test(file))) {
        const source = await readFile(file, "utf8");
        assertTypeScriptSyntax(source, file);
        assert.doesNotMatch(source, /(["'])@\//, `${file} should use portable relative imports`);
        if (file.includes(path.join("src", "app", "integrations")) && file.endsWith("page.tsx")) {
          const importPath = source.match(/from "([^"]+)"/)?.[1];
          assert.ok(importPath, `${file} should import its feature component`);
          await readFile(path.resolve(path.dirname(file), `${importPath}.tsx`), "utf8");
        }
      }

      if (provider.name === "auth0") {
        const auth0Panel = await readFile(
          path.join(root, "src/components/farm/auth0-auth-panel.tsx"),
          "utf8",
        );
        assert.match(auth0Panel, /\/auth\/profile/);
        assert.doesNotMatch(auth0Panel, /apiClient/);
      }
      if (provider.name === "supabase") {
        assert.match(
          await readFile(path.join(root, "src/components/farm/supabase-auth-panel.tsx"), "utf8"),
          /apiClient\.auth\.login\.post/,
        );
      }
      if (provider.name === "workos") {
        assert.match(
          await readFile(path.join(root, "src/components/farm/workos-auth-panel.tsx"), "utf8"),
          /apiClient\.auth\.session\.get\(\)/,
        );
      }
      if (provider.name === "unkey") {
        assert.doesNotMatch(
          await readFile(path.join(root, "src/components/farm/unkey-api-keys-console.tsx"), "utf8"),
          /apiClient/,
        );
        assert.match(
          await readFile(path.join(root, "src/app/api/protected/route.ts"), "utf8"),
          /Valid Unkey API key/,
        );
      }

      if (result.mode === "integration") {
        assert.match(
          await readFile(result.registryFile, "utf8"),
          new RegExp(`${result.key}:`),
          `${provider.name} should register its integration`,
        );
        assert.match(
          await readFile(result.configFile, "utf8"),
          /integrations: appIntegrations/,
          `${provider.name} should wire farm.config`,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("scaffolds a working Better Auth starter with its UI dependencies", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {
        "@farm.js/core": "workspace:*",
      },
    },
  });

  try {
    await writeFile(path.join(root, ".env.example"), "EXISTING_VALUE=kept\n", "utf8");
    await writeFile(path.join(root, ".gitignore"), "node_modules\n", "utf8");
    const result = await addFarmIntegration({
      root,
      provider: "better-auth",
      ui: true,
    });
    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const auth = await readFile(path.join(root, "src/lib/auth.ts"), "utf8");
    const authClient = await readFile(path.join(root, "src/lib/auth-client.ts"), "utf8");
    const panel = await readFile(
      path.join(root, "src/components/farm/better-auth-panel.tsx"),
      "utf8",
    );
    const env = await readFile(path.join(root, ".env.example"), "utf8");
    const gitignore = await readFile(path.join(root, ".gitignore"), "utf8");

    assert.equal(packageJson.dependencies["better-auth"], "^1.6.22");
    assert.equal(packageJson.dependencies["better-sqlite3"], "^12.6.2");
    assert.equal(packageJson.devDependencies["@types/better-sqlite3"], "^7.6.13");
    // pnpm skips the driver's install script until the app allows it, and the app then stops.
    assert.ok(result.notes.some((note) => /"better-sqlite3: true" under allowBuilds/.test(note)));
    assert.match(auth, /emailAndPassword:/);
    assert.match(auth, /BETTER_AUTH_SECRET/);
    assert.match(auth, /getMigrations/);
    assert.match(auth, /runMigrations/);
    assert.match(authClient, /createAuthClient/);
    assert.match(panel, /authClient\.signIn\.email/);
    assert.match(panel, /authClient\.signUp\.email/);
    assert.match(panel, /authClient\.getSession/);
    assert.match(panel, /authClient\.signOut/);
    // Empty: a placeholder long enough for Better Auth would be accepted as-is.
    assert.match(env, /^BETTER_AUTH_SECRET=$/m);
    assert.match(env, /^# Generate with: openssl rand -base64 32$/m);
    assert.match(env, /EXISTING_VALUE=kept/);
    assert.match(gitignore, /node_modules/);
    assert.match(gitignore, /better-auth\.sqlite/);
    assert.deepEqual(result.env, [
      "BETTER_AUTH_SECRET",
      "BETTER_AUTH_URL",
      "BETTER_AUTH_DATABASE_PATH",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("scaffolds a complete Auth.js instance with matching dependencies", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {
        "@farm.js/core": "0.1.0-beta.23",
      },
    },
  });

  try {
    const result = await addFarmIntegration({
      root,
      provider: "authjs",
      ui: true,
    });
    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const auth = await readFile(path.join(root, "src/lib/auth.ts"), "utf8");

    assert.equal(packageJson.dependencies["@farm.js/authjs"], "0.1.0-beta.23");
    assert.equal(packageJson.dependencies["@auth/core"], "^0.41.3");
    assert.match(auth, /import \{ Auth \} from "@auth\/core"/);
    assert.match(auth, /GitHub\(\{/);
    assert.match(auth, /handlers:\s*\{\s*GET: handler,\s*POST: handler/s);
    // The route @farm.js/authjs mounts; Auth.js otherwise only answers under /auth.
    assert.match(auth, /basePath: "\/api\/auth"/);
    assert.deepEqual(result.env, ["AUTH_SECRET", "AUTH_GITHUB_ID", "AUTH_GITHUB_SECRET"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runs farm add integration stripe --ui through the CLI", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {
        "@farm.js/core": "workspace:*",
      },
    },
  });

  try {
    const { stdout } = await execFileAsync(process.execPath, [
      cliBin,
      "add",
      "integration",
      "stripe",
      "--ui",
      "--root",
      root,
    ]);

    assert.match(stdout, /Added stripe integration as appIntegrations\.billing/);
    assert.match(stdout, /UI feature: stripe-billing/);
    assert.match(stdout, /Shadcn components: badge, button, card/);
    assert.match(
      await readFile(path.join(root, "src/components/farm/stripe-billing.tsx"), "utf8"),
      /apiClient\.billing\.checkout/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("adds a Vercel AI SDK chat route template", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {
        "@farm.js/core": "workspace:*",
      },
    },
  });

  try {
    const result = await addFarmIntegration({
      root,
      provider: "vercel-ai-sdk",
    });

    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    const routeFile = path.join(root, "src/app/api/chat/route.ts");
    const route = await readFile(routeFile, "utf8");

    assert.equal(result.provider, "ai");
    assert.equal(result.key, "chat");
    assert.equal(result.mode, "route");
    assert.equal(result.routeFile, routeFile);
    assert.equal(result.routePath, "/api/chat");
    assert.deepEqual(result.env, ["AI_GATEWAY_API_KEY"]);
    assert.equal(packageJson.dependencies["@farm.js/ai"], "workspace:*");
    assert.match(route, /import \{ aiChatRoute \} from "@farm.js\/ai"/);
    assert.match(route, /export const POST = aiChatRoute/);
    assert.match(route, /model: "openai\/gpt-4o-mini"/);
    // Fails closed in production until the app checks a session.
    assert.match(route, /authorize: \(\) => process\.env\.NODE_ENV === "development"/);
    assert.doesNotMatch(route, /allowUnauthenticated/);
    await assert.rejects(() => readFile(path.join(root, "src/lib/integrations.ts"), "utf8"));
    await assert.rejects(() => readFile(path.join(root, "farm.config.ts"), "utf8"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("imports the generated auth instance relative to a custom registry file", async () => {
  for (const provider of ["better-auth", "authjs"]) {
    const root = await createTempProject({ packageJson: { type: "module", dependencies: {} } });

    try {
      const result = await addFarmIntegration({
        root,
        provider,
        integrationsFile: "src/integrations.ts",
        skipConfig: true,
      });
      const source = await readFile(result.integrationFile, "utf8");
      const specifier = source.match(/import \{ auth \} from "([^"]+)"/)?.[1];
      assert.equal(specifier, "../lib/auth.ts", provider);
      assert.equal(
        path.resolve(path.dirname(result.integrationFile), specifier),
        path.join(root, "src/lib/auth.ts"),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("keeps the default registry's auth import", async () => {
  const root = await createTempProject({ packageJson: { type: "module", dependencies: {} } });

  try {
    const result = await addFarmIntegration({ root, provider: "better-auth", skipConfig: true });
    assert.match(await readFile(result.integrationFile, "utf8"), /from "\.\.\/auth\.ts"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects an unreadable package.json before writing any file", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-add-integration-"));

  try {
    await writeFile(path.join(root, "package.json"), "{ broken", "utf8");
    await assert.rejects(
      () => addFarmIntegration({ root, provider: "better-auth" }),
      (error) => {
        assert.ok(error.message.includes(path.join(root, "package.json")), error.message);
        return true;
      },
    );
    assert.deepEqual(await readdir(root), ["package.json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects duplicate integration keys", async () => {
  const root = await createTempProject({
    packageJson: {
      type: "module",
      dependencies: {},
    },
  });

  try {
    await mkdir(path.join(root, "src/lib"), { recursive: true });
    await writeFile(
      path.join(root, "src/lib/integrations.ts"),
      `export const appIntegrations = {
  auth: existingIntegration,
} as const;
`,
      "utf8",
    );

    await assert.rejects(
      () =>
        addFarmIntegration({
          root,
          provider: "workos",
        }),
      /Integration key "auth" already exists/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses React screens in apps that render with another framework", async () => {
  for (const [renderer, name] of [
    ["@farm.js/solid", "Solid"],
    ["@farm.js/svelte", "Svelte"],
    ["@farm.js/vue", "Vue"],
  ]) {
    const packageJson = { type: "module", dependencies: { [renderer]: "0.2.17" } };
    const root = await createTempProject({ packageJson });
    try {
      for (const provider of ["stripe", "ai"]) {
        await assert.rejects(
          () => addFarmIntegration({ root, provider, ui: true }),
          new RegExp(`--ui adds React components, and this app renders with ${name}\\.`),
        );
      }
      // Nothing is left half done, and the integration alone still installs.
      assert.deepEqual(await readdir(root), ["package.json"]);
      const result = await addFarmIntegration({ root, provider: "stripe" });
      assert.equal(result.ui, undefined);
      assert.ok(result.created.length > 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  const root = await createTempProject({
    packageJson: { type: "module", dependencies: { "@farm.js/preact": "0.2.17" } },
  });
  try {
    assert.ok((await addFarmIntegration({ root, provider: "stripe", ui: true })).ui);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function createTempProject(input) {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-cli-add-integration-"));
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify(input.packageJson, null, 2)}\n`,
    "utf8",
  );
  return root;
}

function assertTypeScriptSyntax(source, fileName) {
  const result = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
    fileName,
    reportDiagnostics: true,
  });
  const errors = (result.diagnostics || []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );

  assert.deepEqual(
    errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
    [],
    `${fileName} should contain valid TypeScript`,
  );
}
