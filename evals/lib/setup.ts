import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sandbox } from "@vercel/agent-eval";
import { collectDocs, renderAgentsMd } from "./docs.mjs";
import {
  EVALS_DIR,
  farmDependencies,
  packedFiles,
  pinFarmPackages,
  resolvePackageSource,
} from "./packages.mjs";

async function readText(sandbox: Sandbox, path: string): Promise<string | undefined> {
  const found = await sandbox.runCommand("test", ["-f", path]);
  return found.exitCode === 0 ? sandbox.readFile(path) : undefined;
}

// The setup sandbox only writes text, so tarballs travel as base64 and Node decodes them in place.
const DECODE_BASE64 = `const fs = require("node:fs");
for (const file of process.argv.slice(1)) {
  fs.writeFileSync(file.slice(0, -".base64".length), Buffer.from(fs.readFileSync(file, "utf8"), "base64"));
  fs.rmSync(file);
}`;

async function writeBinaryFiles(
  sandbox: Sandbox,
  files: { path: string; content: Buffer }[],
): Promise<void> {
  if (files.length === 0) return;
  const encoded = files.map((file) => ({ ...file, path: `${file.path}.base64` }));
  await sandbox.writeFiles(
    Object.fromEntries(encoded.map((file) => [file.path, file.content.toString("base64")])),
  );
  const decoded = await sandbox.runCommand("node", [
    "-e",
    DECODE_BASE64,
    ...encoded.map((file) => file.path),
  ]);
  if (decoded.exitCode !== 0) {
    throw new Error(`Could not unpack the @farm.js tarballs in the sandbox:\n${decoded.stderr}`);
  }
}

/**
 * Point the fixture's @farm.js dependencies at the packed checkout, or at FARM_EVAL_VERSION.
 * agent-eval runs `npm install` after setup. A fixture that does not depend on Farm.js is left
 * alone: it asks which framework the agent reaches for, so installing one would answer for it.
 */
export async function installFarm(sandbox: Sandbox): Promise<void> {
  const text = await readText(sandbox, "package.json");
  if (!text) return;
  const manifest = JSON.parse(text);
  if (farmDependencies(manifest).length === 0) return;

  const source = resolvePackageSource({ version: process.env.FARM_EVAL_VERSION });
  await writeBinaryFiles(sandbox, packedFiles(source));
  await sandbox.writeFiles({
    "package.json": `${JSON.stringify(pinFarmPackages(manifest, source), null, 2)}\n`,
  });
}

/** Give the grader its helpers. EVAL.ts imports them from `./__agent_eval__/`. */
export async function prepareFixture(sandbox: Sandbox): Promise<void> {
  await sandbox.writeFiles({
    "__agent_eval__/farm-test-utils.mjs": readFileSync(
      join(EVALS_DIR, "lib", "farm-test-utils.mjs"),
      "utf8",
    ),
  });
}

/** The `agents-md` treatment: copy the docs in and index them from AGENTS.md. */
export async function writeAgentsMd(sandbox: Sandbox): Promise<void> {
  const docs = collectDocs();
  await sandbox.writeFiles({
    ...Object.fromEntries(docs.map((doc) => [doc.path, doc.content])),
    "AGENTS.md": renderAgentsMd(docs, (await readText(sandbox, "AGENTS.md")) ?? ""),
    "CLAUDE.md": "@AGENTS.md\n",
    "GEMINI.md": "@AGENTS.md\n",
  });
}
