import prompts from "prompts";
import path from "path";
import fs from "fs/promises";
import { spawn } from "node:child_process";
import {
  addFarmIntegration,
  type AddFarmIntegrationResult,
  type FarmIntegrationProvider,
} from "@farm.js/cli/add-integration";
import { trackFarmCreateAppCommand, trackFarmProjectCreated } from "@farm.js/cli/telemetry";
import { logger, showBanner, showStarInvitation } from "./utils";

interface CreateAppOptions {
  template?: string;
  renderer?: string;
  /** @deprecated All maintained templates use TypeScript. */
  typescript?: boolean;
  skipInstall?: boolean;
  listTemplates?: boolean;
  telemetryPackageVersion?: string;
}

interface TemplateDetails {
  title: string;
  description: string;
  instructions: string[];
  integration?: {
    provider: FarmIntegrationProvider;
    label: string;
    route: string;
    docsPath: string;
  };
}

interface TemplatePackageJson extends Record<string, unknown> {
  type?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const templateDetails: Record<string, TemplateDetails> = {
  basic: {
    title: "Basic starter",
    description: "A minimal Farm.js app with built-in Tailwind support",
    instructions: [
      "Tailwind is enabled by default. You only need postcss config for custom plugins.",
    ],
  },
  "react-compiler": {
    title: "React Compiler starter",
    description: "React AOT compiler with a focused live comparison",
    instructions: [
      "The React AOT compiler is opt-in; unsupported components safely stay on React.",
      "Run pnpm experiment after installing Playwright Chromium to verify the compiled update path.",
    ],
  },
  auth: {
    title: "Auth starter",
    description: "Farm.js-native auth with local SQLite, secure sessions, and protected routes",
    instructions: [
      "Farm.js Auth uses local SQLite automatically and generates a random .farm/auth-secret; no auth environment variables are needed locally.",
      "For production, set FARM_AUTH_URL, FARM_AUTH_SECRET, and DATABASE_URL, then run the auth:migrate script.",
    ],
  },
  "better-auth": {
    title: "Better Auth starter",
    description: "Better Auth with Postgres, secure sessions, and protected routes",
    instructions: [
      "Before starting, copy .env.example to .env.local and set DATABASE_URL and BETTER_AUTH_SECRET.",
      "Run pnpm auth:migrate before starting the app or serving production traffic.",
    ],
  },
  ai: integrationTemplate({
    title: "AI starter",
    description: "AI SDK chat route with a ready-to-use chat interface",
    provider: "ai",
    label: "AI",
    route: "/integrations/ai",
    docsPath: "/docs/integrations",
  }),
  auth0: integrationTemplate({
    title: "Auth0 starter",
    description: "Auth0 login, sessions, protected routes, and account controls",
    provider: "auth0",
    label: "Auth0",
    route: "/integrations/auth0",
    docsPath: "/docs/integrations/auth/auth0",
  }),
  authjs: integrationTemplate({
    title: "Auth.js starter",
    description: "Auth.js with GitHub OAuth and Farm.js-owned route mounting",
    provider: "authjs",
    label: "Auth.js",
    route: "/integrations/authjs",
    docsPath: "/docs/integrations/auth/authjs",
  }),
  autumn: integrationTemplate({
    title: "Autumn starter",
    description: "Autumn products, checkout, billing state, and customer portal",
    provider: "autumn",
    label: "Autumn",
    route: "/integrations/autumn",
    docsPath: "/docs/integrations/autumn",
  }),
  clerk: integrationTemplate({
    title: "Clerk starter",
    description: "Clerk authentication, account entry points, and protected routes",
    provider: "clerk",
    label: "Clerk",
    route: "/integrations/clerk",
    docsPath: "/docs/integrations/auth/clerk",
  }),
  "jobs-inngest": integrationTemplate({
    title: "Inngest starter",
    description: "Typed background jobs backed by Inngest",
    provider: "jobs-inngest",
    label: "Inngest",
    route: "/integrations/jobs-inngest",
    docsPath: "/docs/integrations/inngest",
  }),
  "jobs-trigger": integrationTemplate({
    title: "Trigger.dev starter",
    description: "Typed background jobs backed by Trigger.dev",
    provider: "jobs-trigger",
    label: "Trigger.dev",
    route: "/integrations/jobs-trigger",
    docsPath: "/docs/integrations/trigger",
  }),
  polar: integrationTemplate({
    title: "Polar starter",
    description: "Polar products, checkout, billing state, and customer portal",
    provider: "polar",
    label: "Polar",
    route: "/integrations/polar",
    docsPath: "/docs/integrations/polar",
  }),
  resend: integrationTemplate({
    title: "Resend starter",
    description: "Resend templates, delivery, scheduling, and webhooks",
    provider: "resend",
    label: "Resend",
    route: "/integrations/resend",
    docsPath: "/docs/integrations/email",
  }),
  stripe: integrationTemplate({
    title: "Stripe starter",
    description: "Stripe products, checkout, billing portal, and webhooks",
    provider: "stripe",
    label: "Stripe",
    route: "/integrations/stripe",
    docsPath: "/docs/integrations/stripe",
  }),
  supabase: integrationTemplate({
    title: "Supabase starter",
    description: "Supabase authentication, sessions, OAuth, and protected routes",
    provider: "supabase",
    label: "Supabase",
    route: "/integrations/supabase",
    docsPath: "/docs/integrations/auth/supabase",
  }),
  unkey: integrationTemplate({
    title: "Unkey starter",
    description: "Unkey API key creation, verification, and route protection",
    provider: "unkey",
    label: "Unkey",
    route: "/integrations/unkey",
    docsPath: "/docs/integrations/unkey",
  }),
  workos: integrationTemplate({
    title: "WorkOS starter",
    description: "WorkOS AuthKit, organization sessions, and protected routes",
    provider: "workos",
    label: "WorkOS",
    route: "/integrations/workos",
    docsPath: "/docs/integrations/auth/workos",
  }),
};

function integrationTemplate(
  input: NonNullable<TemplateDetails["integration"]> & {
    title: string;
    description: string;
  },
): TemplateDetails {
  return {
    title: input.title,
    description: input.description,
    instructions: [],
    integration: {
      provider: input.provider,
      label: input.label,
      route: input.route,
      docsPath: input.docsPath,
    },
  };
}

export type PackageManagerName = "npm" | "pnpm" | "yarn" | "bun";
export type RendererName = "react" | "preact" | "solid" | "vue" | "svelte";

export interface PackageManager {
  name: PackageManagerName;
  version?: string;
}

export async function createApp(projectName?: string, options: CreateAppOptions = {}) {
  showBanner();
  void trackFarmCreateAppCommand({
    command: options.listTemplates ? "list-templates" : "create",
    packageVersion: options.telemetryPackageVersion ?? "unknown",
  });

  const templates = await getAvailableTemplates();
  if (templates.length === 0) {
    logger.error("No templates are available in this package.");
    process.exit(1);
  }

  if (options.listTemplates) {
    logger.info("Available templates");
    for (const template of templates) {
      const details = templateDetails[template];
      logger.info(`  ${template.padEnd(14)} ${details?.description ?? ""}`.trimEnd());
    }
    return;
  }

  // Get project name if not provided
  if (!projectName) {
    const response = await prompts({
      type: "text",
      name: "projectName",
      message: "What is your project named?",
      initial: "my-farm-app",
      validate: validateProjectName,
    });

    if (!response.projectName) {
      logger.error("Operation cancelled.");
      process.exit(1);
    }

    projectName = response.projectName;
  } else {
    const validation = validateProjectPathArg(projectName);
    if (validation !== true) {
      logger.error(validation);
      process.exit(1);
    }
  }

  // Get template if not provided
  let template = options.template;
  if (!template) {
    const response = await prompts({
      type: "select",
      name: "template",
      message: "Which template would you like to use?",
      choices: templates.map((name) => {
        const details = templateDetails[name];
        return {
          title: details?.title ?? prettifyTemplateName(name),
          value: name,
          description: details?.description,
        };
      }),
      initial: 0,
    });

    if (!response.template) {
      logger.error("Operation cancelled.");
      process.exit(1);
    }
    template = response.template;
  } else if (!templates.includes(template)) {
    logger.error(
      `Unknown template "${template}". Available: ${templates.map((t) => `"${t}"`).join(", ")}`,
    );
    process.exit(1);
  }

  let renderer = options.renderer?.toLowerCase() as RendererName | undefined;
  if (
    renderer &&
    renderer !== "react" &&
    renderer !== "preact" &&
    renderer !== "solid" &&
    renderer !== "vue" &&
    renderer !== "svelte"
  ) {
    logger.error(
      `Unknown renderer "${options.renderer}". Available: "react", "preact", "solid", "vue", "svelte".`,
    );
    process.exit(1);
  }

  // Preserve React for every existing scripted command. Renderer-aware
  // templates expose the chooser in the fully interactive flow, while
  // --renderer keeps CI and scripted scaffolding deterministic.
  if (!renderer && !options.template && (template === "basic" || template === "better-auth")) {
    const response = await prompts({
      type: "select",
      name: "renderer",
      message: "Which rendering library would you like to use?",
      choices: [
        {
          title: "React",
          value: "react",
          description: "The default Farm.js renderer",
        },
        {
          title: "Preact",
          value: "preact",
          description: "Small React-compatible runtime with SSR and hydration",
        },
        {
          title: "Solid",
          value: "solid",
          description: "Fine-grained reactivity with Solid",
        },
        {
          title: "Vue",
          value: "vue",
          description: "Vue SFCs with server rendering and hydration",
        },
        {
          title: "Svelte",
          value: "svelte",
          description: "Svelte components with server rendering and hydration",
        },
      ],
      initial: 0,
    });
    if (!response.renderer) {
      logger.error("Operation cancelled.");
      process.exit(1);
    }
    renderer = response.renderer;
  }
  renderer ||= "react";

  if (
    renderer !== "react" &&
    template !== "basic" &&
    !(await hasRendererIntegrationTemplate(template!, renderer))
  ) {
    logger.error(
      `The "${template}" starter currently targets React. Use --template basic or --template better-auth with --renderer ${renderer}.`,
    );
    process.exit(1);
  }

  const projectPath = path.resolve(process.cwd(), projectName!);
  const packageManager = detectPackageManager();
  const hasExistingFiles = await directoryHasFiles(projectPath);
  if (hasExistingFiles) {
    const overwriteResponse = await prompts({
      type: "confirm",
      name: "overwrite",
      message: `Directory "${projectName}" is not empty. Continue and overwrite conflicting files?`,
      initial: false,
    });

    if (!overwriteResponse.overwrite) {
      logger.error("Operation cancelled.");
      process.exit(1);
    }
  }

  logger.info(`Creating Farm.js app in ${projectPath}`);

  await fs.mkdir(projectPath, { recursive: true });

  const integrationResult = await copyTemplate(template!, projectPath, renderer);

  await updatePackageJson(projectPath, projectName!, packageManager);
  await updatePackageManagerInstructions(projectPath, packageManager.name);

  logger.success(`🚜 Created ${projectName}`);

  if (!options.skipInstall) {
    logger.info(`Installing dependencies with ${packageManager.name}...`);
    await installDependencies(projectPath, packageManager);
    logger.success("Dependencies installed");
  }

  logger.info("");
  logger.info("Next steps");
  logger.info(`  cd ${projectName}`);
  if (options.skipInstall) {
    logger.info(`  ${packageManager.name} install`);
  }
  logger.info(`  ${getDevCommand(packageManager.name)}`);
  logger.info("");
  for (const instruction of templateDetails[template!]?.instructions ?? []) {
    logger.info(rewritePackageManagerCommands(instruction, packageManager.name));
  }
  if (integrationResult) {
    const details = templateDetails[template!].integration!;
    logger.info(`Open ${details.route} for the ${details.label} starter.`);
    if (integrationResult.env.length) {
      logger.info(
        "Copy .env.example to .env.local, add your provider credentials, and generate any empty secret with openssl rand -base64 32.",
      );
    }
    for (const note of integrationResult.notes) {
      logger.info(note);
    }
  }

  showStarInvitation();

  void trackFarmProjectCreated({
    packageVersion: options.telemetryPackageVersion ?? "unknown",
    template,
    renderer,
    packageManager: packageManager.name,
    typescript: true,
    installedDependencies: !options.skipInstall,
  });
}

async function copyTemplate(
  template: string,
  projectPath: string,
  renderer: RendererName,
): Promise<AddFarmIntegrationResult | undefined> {
  const details = templateDetails[template];
  const templatePath = path.join(
    __dirname,
    "..",
    "templates",
    details?.integration ? "basic" : template,
  );

  // Copy base template files
  await copyDir(templatePath, projectPath);

  const basePackageJson = await readPackageJson(projectPath);

  if (renderer !== "react") {
    await applyRendererTemplate(projectPath, renderer, basePackageJson);

    const integrationRendererPath = getRendererIntegrationTemplatePath(template, renderer);
    if (await dirExists(integrationRendererPath)) {
      await removeRendererIntegrationConflicts(projectPath);
      await copyDir(integrationRendererPath, projectPath);
    }
  }

  if (!details?.integration) {
    return undefined;
  }

  const result = await addFarmIntegration({
    root: projectPath,
    provider: details.integration.provider,
    ui: true,
  });
  await writeEnvironmentExample(projectPath, result.env);
  await writeIntegrationHomePage(projectPath, details.integration, result.env.length > 0);
  await writeIntegrationReadme(projectPath, details.integration, result.env);
  return result;
}

async function applyRendererTemplate(
  projectPath: string,
  renderer: Exclude<RendererName, "react">,
  basePackageJson: TemplatePackageJson,
) {
  const rendererTemplatePath = path.join(__dirname, "..", "templates", "_renderers", renderer);

  // The starter docs page and config are powered by React-only packages. A
  // renderer overlay must not leave that route or its configuration behind.
  await Promise.all([
    fs.rm(path.join(projectPath, "docs.config.ts"), { force: true }),
    fs.rm(path.join(projectPath, "docs.json"), { force: true }),
    fs.rm(path.join(projectPath, "src", "app", "docs"), { recursive: true, force: true }),
  ]);

  if (renderer === "vue" || renderer === "svelte") {
    await Promise.all([
      fs.rm(path.join(projectPath, "src", "app", "page.tsx"), { force: true }),
      fs.rm(path.join(projectPath, "src", "app", "layout.tsx"), { force: true }),
      fs.rm(path.join(projectPath, "src", "components", "resource-links.tsx"), { force: true }),
    ]);
  }

  await copyDir(rendererTemplatePath, projectPath);
  const rendererPackageJson = await readPackageJson(projectPath);
  await writePackageJson(
    projectPath,
    mergeRendererPackageJson(basePackageJson, rendererPackageJson),
  );
}

function mergeRendererPackageJson(
  base: TemplatePackageJson,
  renderer: TemplatePackageJson,
): Record<string, unknown> {
  const dependencies = { ...base.dependencies, ...renderer.dependencies };
  const devDependencies = { ...base.devDependencies, ...renderer.devDependencies };

  for (const name of [
    "@farming-labs/docs",
    "@farming-labs/farmjs",
    "@farming-labs/theme",
    "react",
    "react-dom",
  ]) {
    delete dependencies[name];
  }
  for (const name of ["@types/react", "@types/react-dom"]) delete devDependencies[name];

  return {
    ...base,
    ...(renderer.type ? { type: renderer.type } : {}),
    scripts: { ...base.scripts, ...renderer.scripts },
    dependencies,
    devDependencies,
  };
}

async function readPackageJson(projectPath: string): Promise<TemplatePackageJson> {
  return JSON.parse(
    await fs.readFile(path.join(projectPath, "package.json"), "utf8"),
  ) as TemplatePackageJson;
}

async function writePackageJson(projectPath: string, packageJson: Record<string, unknown>) {
  await fs.writeFile(
    path.join(projectPath, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
    "utf8",
  );
}

function getRendererIntegrationTemplatePath(template: string, renderer: RendererName): string {
  return path.join(__dirname, "..", "templates", "_integrations", template, renderer);
}

async function hasRendererIntegrationTemplate(template: string, renderer: RendererName) {
  return dirExists(getRendererIntegrationTemplatePath(template, renderer));
}

async function removeRendererIntegrationConflicts(projectPath: string) {
  const appFiles = [
    "page.tsx",
    "layout.tsx",
    "loading.tsx",
    "error.tsx",
    "not-found.tsx",
    "sign-in/page.tsx",
    "sign-up/page.tsx",
    "dashboard/page.tsx",
    "preact.css",
    "solid.css",
    "vue.css",
    "svelte.css",
    "api/greeting/route.ts",
  ];
  const componentFiles = [
    "auth-form.tsx",
    "auth-shell.tsx",
    "sign-out-button.tsx",
    "site-header.tsx",
  ];

  await Promise.all([
    ...appFiles.map((file) => fs.rm(path.join(projectPath, "src", "app", file), { force: true })),
    ...componentFiles.map((file) =>
      fs.rm(path.join(projectPath, "src", "components", file), { force: true }),
    ),
    fs.rm(path.join(projectPath, "src", "lib", "api-client.ts"), { force: true }),
    fs.rm(path.join(projectPath, "src", "lib", "api.ts"), { force: true }),
    fs.rm(path.join(projectPath, "src", "lib", "api.generated.ts"), { force: true }),
  ]);

  // The generic renderer owns the native resource-links component. The
  // integration overlay supplies all other UI files.
}

async function writeEnvironmentExample(projectPath: string, keys: string[]) {
  if (keys.length === 0) {
    return;
  }

  const envPath = path.join(projectPath, ".env.example");
  let current = "";
  try {
    current = await fs.readFile(envPath, "utf8");
  } catch {
    // The provider has no setup-owned environment file yet.
  }

  const existingKeys = new Set(
    current
      .split(/\r?\n/)
      .map((line) => line.match(/^([A-Z][A-Z0-9_]*)=/)?.[1])
      .filter((key): key is string => Boolean(key)),
  );
  const additions = keys
    .filter((key) => !existingKeys.has(key))
    .flatMap((key) => environmentExampleLines(key));

  if (additions.length > 0) {
    await fs.writeFile(
      envPath,
      `${current.trimEnd()}${current.trim() ? "\n" : ""}${additions.join("\n")}\n`,
      "utf8",
    );
  }
}

// Secrets the app signs or encrypts sessions with. A placeholder long enough to
// pass the provider's length check would be accepted as-is when the file is
// copied, and every app that kept it could forge the others' sessions, so they
// ship empty with the command that generates one.
const GENERATED_SECRET_KEYS = new Set([
  "AUTH_SECRET",
  "AUTH0_SECRET",
  "BETTER_AUTH_SECRET",
  "WORKOS_COOKIE_PASSWORD",
]);

function environmentExampleLines(key: string): string[] {
  if (GENERATED_SECRET_KEYS.has(key)) {
    return ["# Generate with: openssl rand -base64 32", `${key}=`];
  }
  if (key === "APP_BASE_URL") {
    return [`${key}=http://localhost:3000`];
  }
  if (key === "UNKEY_BASE_URL") {
    return [`${key}=https://api.unkey.com`];
  }
  return [`${key}=`];
}

async function writeIntegrationHomePage(
  projectPath: string,
  integration: NonNullable<TemplateDetails["integration"]>,
  hasEnvironment: boolean,
) {
  const commands = [...(hasEnvironment ? ["cp .env.example .env.local"] : []), "pnpm dev"];
  const commandRows = commands
    .map(
      (command, index) => `            <div className="command-row">
              <span>${String(index + 1).padStart(2, "0")}</span>
              <code>${command}</code>
            </div>`,
    )
    .join("\n");
  const source = `import { ResourceLinks } from "../components/resource-links";

export default function HomePage() {
  return (
    <main className="landing-main">
      <section className="hero-section">
        <div className="hero-copy">
          <div className="eyebrow-row">
            <span>00</span>
            <span>Farm.js / ${integration.label} starter</span>
          </div>

          <h1>
            Start at <code>${integration.route}</code>.
          </h1>

          <div className="command-list" aria-label="Getting started commands">
${commandRows}
          </div>

          <ResourceLinks
            className="resource-links"
            primary={{ href: "${integration.route}", label: "Get started" }}
          />
        </div>
      </section>
    </main>
  );
}
`;

  await fs.writeFile(path.join(projectPath, "src", "app", "page.tsx"), source, "utf8");
}

async function writeIntegrationReadme(
  projectPath: string,
  integration: NonNullable<TemplateDetails["integration"]>,
  env: string[],
) {
  const environmentSetup = env.length
    ? `cp .env.example .env.local\n# Add values for: ${env.join(", ")}\n# Generate secrets with: openssl rand -base64 32\n`
    : "";
  const wiring =
    integration.provider === "ai"
      ? "The AI route lives in `src/app/api/chat/route.ts` and its local UI lives under `src/components/farm`. Every request spends your AI credits, so the route answers only in development until its `authorize` checks a signed-in user."
      : "The provider wiring lives in `src/lib/integrations` and is registered from `farm.config.ts`.";
  const source = `# Farm.js ${integration.label} Starter

## Getting started

\`\`\`bash
pnpm install
${environmentSetup}pnpm dev
\`\`\`

Open [${integration.route}](http://localhost:3000${integration.route}) for the integration UI.

${wiring}
See the [${integration.label} integration guide](https://farmjs.dev${integration.docsPath}) for provider setup and production guidance.
`;

  await fs.writeFile(path.join(projectPath, "README.md"), source, "utf8");
}

async function copyDir(src: string, dest: string) {
  await fs.mkdir(dest, { recursive: true });

  const entries = await fs.readdir(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    // npm excludes .gitignore files from published tarballs. Keep the template
    // file publishable and restore its dot when generating the application.
    const destinationName = entry.name === "gitignore" ? ".gitignore" : entry.name;
    const destPath = path.join(dest, destinationName);

    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

async function dirExists(path: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function directoryHasFiles(dirPath: string): Promise<boolean> {
  if (!(await dirExists(dirPath))) {
    return false;
  }
  const files = await fs.readdir(dirPath);
  return files.length > 0;
}

function validateProjectName(value: string): true | string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "Project name is required";
  }

  // npm package-safe pattern
  if (!/^[a-z0-9._-]+$/i.test(trimmed)) {
    return "Use letters, numbers, hyphens, underscores, or dots";
  }

  if (trimmed.startsWith(".") || trimmed.startsWith("_")) {
    return "Project name cannot start with '.' or '_'";
  }

  return true;
}

function validateProjectPathArg(value: string): true | string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "Project name is required";
  }

  const normalized = trimmed.replace(/[\\/]+$/, "");
  const baseName = path.basename(normalized);
  if (!baseName || baseName === "." || baseName === "..") {
    return "Please provide a valid project directory name";
  }

  return validateProjectName(baseName);
}

function prettifyTemplateName(name: string): string {
  return name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

async function getAvailableTemplates(): Promise<string[]> {
  const templatesRoot = path.join(__dirname, "..", "templates");
  const entries = await fs.readdir(templatesRoot, { withFileTypes: true });
  const templateOrder = Object.keys(templateDetails);
  const directoryTemplates = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
    .map((entry) => entry.name);
  const generatedTemplates = Object.entries(templateDetails)
    .filter(([, details]) => Boolean(details.integration))
    .map(([name]) => name);

  return [...new Set([...directoryTemplates, ...generatedTemplates])].sort((left, right) => {
    const leftIndex = templateOrder.indexOf(left);
    const rightIndex = templateOrder.indexOf(right);
    const normalizedLeft = leftIndex === -1 ? Number.MAX_SAFE_INTEGER : leftIndex;
    const normalizedRight = rightIndex === -1 ? Number.MAX_SAFE_INTEGER : rightIndex;
    return normalizedLeft - normalizedRight || left.localeCompare(right);
  });
}

async function updatePackageJson(
  projectPath: string,
  projectName: string,
  packageManager: PackageManager,
) {
  const packageJsonPath = path.join(projectPath, "package.json");

  try {
    const content = await fs.readFile(packageJsonPath, "utf-8");
    const packageJson = JSON.parse(content);

    // projectName may be a nested path (e.g. "apps/my-app"): the directory is
    // created at that path, but an unscoped package name cannot contain a
    // slash, so the manifest name is the final path segment only.
    packageJson.name = path.basename(projectName.replace(/[\\/]+$/, "")) || projectName;
    if (packageManager.version) {
      packageJson.packageManager = `${packageManager.name}@${packageManager.version}`;
    }

    await fs.writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
  } catch {
    logger.warn("Could not update package.json");
  }
}

export function detectPackageManager(
  userAgent = process.env.npm_config_user_agent,
): PackageManager {
  const match = userAgent?.match(/^(npm|pnpm|yarn|bun)\/([^\s]+)/);
  if (!match) {
    return { name: "pnpm" };
  }

  const [, name, version] = match;
  return {
    name: name as PackageManagerName,
    version: version === "?" ? undefined : version,
  };
}

export function installDependencies(
  projectPath: string,
  packageManager: PackageManager,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === "win32";
    // Node rejects spawning .cmd/.bat files without a shell since the fix for
    // CVE-2024-27980 (EINVAL), so Windows runs through cmd.exe, which resolves
    // the bare name with PATHEXT: npm/pnpm/yarn are .cmd shims but bun usually
    // ships as bun.exe. Safe here: the command is one of npm|pnpm|yarn|bun and
    // the argument list is a literal.
    const child = spawn(packageManager.name, ["install"], {
      cwd: projectPath,
      env: process.env,
      stdio: "inherit",
      shell: isWindows,
    });

    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      const reason = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
      reject(new Error(`${packageManager.name} install failed with ${reason}.`));
    });
  });
}

function getDevCommand(packageManager: PackageManagerName) {
  if (packageManager === "npm" || packageManager === "bun") {
    return `${packageManager} run dev`;
  }
  return `${packageManager} dev`;
}

function getRunCommand(packageManager: PackageManagerName, script: string) {
  if (packageManager === "npm" || packageManager === "bun") {
    return `${packageManager} run ${script}`;
  }
  return `${packageManager} ${script}`;
}

const localFarmCommand: Record<PackageManagerName, string> = {
  npm: "npm exec -- farm",
  pnpm: "pnpm exec farm",
  yarn: "yarn run farm",
  bun: "bun run farm",
};

function rewritePackageManagerCommands(content: string, packageManager: PackageManagerName) {
  let output = content.replace(/\bpnpm install\b/g, `${packageManager} install`);
  output = output.replace(/\bpnpm exec farm\b/g, localFarmCommand[packageManager]);
  output = output.replace(
    /\bpnpm run (dev|auth:migrate|type-check|build|check|deploy|experiment|start)\b/g,
    (match, script: string) =>
      packageManager === "pnpm" ? match : getRunCommand(packageManager, script),
  );
  return output.replace(
    /\bpnpm (dev|auth:migrate|type-check|build|check|deploy|experiment|start)\b/g,
    (_match, script: string) => getRunCommand(packageManager, script),
  );
}

async function updatePackageManagerInstructions(
  projectPath: string,
  packageManager: PackageManagerName,
): Promise<void> {
  const generatedGuidanceFiles = [
    "package.json",
    "README.md",
    "farm.config.ts",
    "src/app/page.tsx",
    "src/app/page.jsx",
    "src/app/page.vue",
    "src/app/page.svelte",
  ];

  await Promise.all(
    generatedGuidanceFiles.map(async (file) => {
      const entryPath = path.join(projectPath, file);
      try {
        const content = await fs.readFile(entryPath, "utf8");
        const nextContent = rewritePackageManagerCommands(content, packageManager);
        if (nextContent !== content) {
          await fs.writeFile(entryPath, nextContent, "utf8");
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }),
  );
}
