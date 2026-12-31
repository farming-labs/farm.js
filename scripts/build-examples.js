#!/usr/bin/env node
const { run } = require("./build-packages.js");
const { parseOptions } = require("./test-packages.js");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const examplesRoot = path.join(root, "examples");

// "stackblitz" installs published packages from npm instead of workspace:*,
// so it has no node_modules here and is built by StackBlitz itself.
const ignoredDirs = new Set(["node_modules", ".output", ".vercel", ".eve", "dist", "stackblitz"]);
const args = new Set(process.argv.slice(2).filter((arg) => arg !== "--"));
const skipIncompatible = args.has("--skip-incompatible");
const onlyWithNodeEngine = args.has("--only-with-node-engine");
const currentNodeVersion = process.versions.node;
const currentNodeMajor = Number(currentNodeVersion.split(".")[0]);

const buildEnv = {
  ...process.env,
  APP_BASE_URL: process.env.APP_BASE_URL || "http://localhost:3000",
  AUTH0_CLIENT_ID: process.env.AUTH0_CLIENT_ID || "ci-auth0-client-id",
  AUTH0_CLIENT_SECRET: process.env.AUTH0_CLIENT_SECRET || "ci-auth0-client-secret",
  AUTH0_DOMAIN: process.env.AUTH0_DOMAIN || "ci.example.auth0.com",
  AUTH0_SECRET: process.env.AUTH0_SECRET || "ci-auth0-session-secret-at-least-32-characters",
  AUTUMN_SECRET_KEY: process.env.AUTUMN_SECRET_KEY || "am_sk_ci",
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET || "ci-better-auth-secret",
  CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY || "sk_test_ci",
  CONVEX_URL: process.env.CONVEX_URL || "https://farm-ci-example.convex.cloud",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || "pk_test_ci",
  INNGEST_APP_ID: process.env.INNGEST_APP_ID || "farm-ci",
  INNGEST_EVENT_KEY: process.env.INNGEST_EVENT_KEY || "ci-inngest-event-key",
  INNGEST_SIGNING_KEY: process.env.INNGEST_SIGNING_KEY || "ci-inngest-signing-key",
  POLAR_ACCESS_TOKEN: process.env.POLAR_ACCESS_TOKEN || "polar_ci",
  RESEND_API_KEY: process.env.RESEND_API_KEY || "re_ci",
  RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL || "Farm CI <ci@example.com>",
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || "sk_test_ci",
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY || "ci-supabase-anon-key",
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || "ci-supabase-service-key",
  SUPABASE_URL: process.env.SUPABASE_URL || "https://ci.supabase.co",
  TRIGGER_PROJECT_REF: process.env.TRIGGER_PROJECT_REF || "proj_ci",
  TRIGGER_SECRET_KEY: process.env.TRIGGER_SECRET_KEY || "tr_ci",
  TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY || "ci-turnstile-site-key",
  WORKOS_API_KEY: process.env.WORKOS_API_KEY || "sk_test_ci",
  WORKOS_CLIENT_ID: process.env.WORKOS_CLIENT_ID || "client_ci",
  WORKOS_COOKIE_PASSWORD:
    process.env.WORKOS_COOKIE_PASSWORD || "ci-cookie-password-at-least-32-characters",
};

function supportsCurrentNode(range) {
  if (!range) {
    return true;
  }

  const normalized = range.trim();
  if (normalized === "22.x") {
    return currentNodeMajor === 22;
  }

  const minMajorMatch = normalized.match(/^>=\s*(\d+)/);
  if (minMajorMatch) {
    return currentNodeMajor >= Number(minMajorMatch[1]);
  }

  return true;
}

function findExamplePackages(dir, packages = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoredDirs.has(entry.name)) {
      continue;
    }

    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findExamplePackages(entryPath, packages);
      continue;
    }

    if (entry.name !== "package.json") {
      continue;
    }

    const pkg = JSON.parse(fs.readFileSync(entryPath, "utf8"));
    if (pkg.scripts?.build) {
      packages.push({
        dir: path.dirname(entryPath),
        nodeEngine: pkg.engines?.node,
        prisma: Boolean(pkg.dependencies?.["@prisma/client"]),
      });
    }
  }

  return packages;
}

function buildExample({ dir }) {
  console.log(`\n> Building ${path.relative(root, dir)}`);
  return run("pnpm", ["build"], { cwd: dir, env: buildEnv, shell: true });
}

async function buildExamples(examples, jobs, build = buildExample) {
  // The Prisma examples write the same generated client. Keep them on one
  // worker through the entire build, including the code that reads the client.
  const prisma = examples.filter((example) => example.prisma);
  const rest = examples.filter((example) => !example.prisma).values();
  const failures = [];
  async function buildOne(example) {
    if (!(await build(example))) failures.push(path.relative(root, example.dir));
  }
  await Promise.all(
    Array.from({ length: Math.min(jobs, examples.length) }, async (_, worker) => {
      if (worker === 0) for (const example of prisma) await buildOne(example);
      for (const example of rest) await buildOne(example);
    }),
  );
  if (failures.length) throw new Error(`Example builds failed: ${failures.join(", ")}`);
}

async function main() {
  const { jobs } = parseOptions([...args]);
  const examples = findExamplePackages(examplesRoot).sort((left, right) =>
    left.dir.localeCompare(right.dir),
  );

  const selected = [];

  for (const example of examples) {
    const relative = path.relative(root, example.dir);
    const isCompatible = supportsCurrentNode(example.nodeEngine);

    if (onlyWithNodeEngine && !example.nodeEngine) {
      continue;
    }

    if (!isCompatible) {
      if (!skipIncompatible) {
        console.error(
          `\nExample ${relative} requires Node ${example.nodeEngine}, current Node is ${currentNodeVersion}.`,
        );
        process.exit(1);
      }

      console.log(
        `\n> Skipping ${relative} (requires Node ${example.nodeEngine}, current Node is ${currentNodeVersion})`,
      );
      continue;
    }

    selected.push(example);
  }
  await buildExamples(selected, jobs);
  console.log(
    `\nBuilt ${selected.length} examples. Skipped ${examples.length - selected.length} examples.`,
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { buildExamples };
