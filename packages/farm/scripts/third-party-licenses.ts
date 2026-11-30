import fs from "node:fs/promises";
import path from "node:path";
import type { Plugin } from "esbuild";

export const THIRD_PARTY_LICENSES_FILE = "THIRD-PARTY-LICENSES.md";

// Licenses whose terms are met by shipping the notice with the code.
const PERMISSIVE_LICENSES = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "Unlicense",
]);

const LICENSE_FILE = /^(licen[cs]e|copying)([.-]|$)/i;

/**
 * The directory of the npm package an esbuild input path belongs to, or null for the package's
 * own source. Paths are relative to the build's working directory.
 */
export function bundledPackageDirectory(input: string): string | null {
  const normalized = input.replaceAll("\\", "/");
  const marker = normalized.lastIndexOf("node_modules/");
  if (marker === -1) return null;
  const segments = normalized.slice(marker + "node_modules/".length).split("/");
  const nameLength = segments[0]?.startsWith("@") ? 2 : 1;
  if (segments.length <= nameLength) return null;
  return normalized.slice(0, marker) + "node_modules/" + segments.slice(0, nameLength).join("/");
}

/** Whether an SPDX expression lets the package ship with only its notice. */
export function isPermissiveLicense(expression: string): boolean {
  const alternatives = expression.replace(/[()]/g, "").split(/\s+OR\s+/);
  return alternatives.some((alternative) =>
    alternative.split(/\s+AND\s+/).every((license) => PERMISSIVE_LICENSES.has(license.trim())),
  );
}

/**
 * Collects the npm packages an esbuild build inlines, keyed by output format. Core bundles some
 * packages (the Markdown compiler, the libSQL HTTP client) instead of installing them, and their
 * licenses must ship with the code.
 */
export function collectBundledPackages(packages: Map<string, Set<string>>): Plugin {
  return {
    name: "farm-bundled-packages",
    setup(build) {
      const format = build.initialOptions.format ?? "esm";
      const workingDirectory = build.initialOptions.absWorkingDir ?? process.cwd();
      build.onEnd((result) => {
        const directories = new Set<string>();
        for (const input of Object.keys(result.metafile?.inputs ?? {})) {
          const directory = bundledPackageDirectory(input);
          if (directory) directories.add(path.resolve(workingDirectory, directory));
        }
        packages.set(format, directories);
      });
    },
  };
}

interface BundledPackageNotice {
  name: string;
  version: string;
  license: string;
  repository: string | undefined;
  texts: string[];
}

function repositoryUrl(repository: unknown): string | undefined {
  const url =
    typeof repository === "string"
      ? repository
      : typeof (repository as { url?: unknown } | undefined)?.url === "string"
        ? (repository as { url: string }).url
        : undefined;
  return url?.replace(/^git\+/, "").replace(/\.git$/, "");
}

async function readBundledPackageNotice(directory: string): Promise<BundledPackageNotice> {
  const manifest = JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8"));
  const id = `${manifest.name}@${manifest.version}`;
  const license = typeof manifest.license === "string" ? manifest.license : "";
  if (!isPermissiveLicense(license)) {
    throw new Error(
      `@farm.js/core bundles ${id}, whose license is ${license ? `\`${license}\`` : "not declared"}. ` +
        "Install it as a dependency instead of bundling it, or confirm the license allows bundling " +
        "and add it to the list in scripts/third-party-licenses.ts.",
    );
  }
  // A package that publishes no license file (@libsql/client) is listed by its license and source.
  const files = (await fs.readdir(directory)).filter((file) => LICENSE_FILE.test(file)).sort();
  const texts = await Promise.all(
    files.map(async (file) => (await fs.readFile(path.join(directory, file), "utf8")).trim()),
  );
  return {
    name: manifest.name,
    version: manifest.version,
    license,
    repository: repositoryUrl(manifest.repository),
    texts,
  };
}

function renderNotice(id: string, notice: BundledPackageNotice): string {
  const lines = [`## ${id}`, "", `License: ${notice.license}`];
  if (notice.repository) lines.push(`Source: ${notice.repository}`);
  lines.push("");
  if (notice.texts.length === 0) lines.push("The package publishes no license file.", "");
  for (const text of notice.texts) lines.push("```text", text, "```", "");
  return lines.join("\n");
}

/** The notice file for the packages a build bundled, or null when it bundled none. */
export async function renderThirdPartyLicenses(
  directories: Iterable<string>,
): Promise<string | null> {
  const notices = await Promise.all([...new Set(directories)].map(readBundledPackageNotice));
  const unique = new Map(notices.map((notice) => [`${notice.name}@${notice.version}`, notice]));
  if (unique.size === 0) return null;
  const sections = [...unique.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, notice]) => renderNotice(id, notice));
  return [
    "# Third-party licenses",
    "",
    "@farm.js/core bundles the packages below into `dist`. Each one's license follows.",
    "",
    ...sections,
  ].join("\n");
}

/** Writes the notice file for every format's bundled packages into `outDir`. */
export async function writeThirdPartyLicenses(
  outDir: string,
  packages: Map<string, Set<string>>,
): Promise<void> {
  const content = await renderThirdPartyLicenses(
    [...packages.values()].flatMap((directories) => [...directories]),
  );
  const file = path.join(outDir, THIRD_PARTY_LICENSES_FILE);
  if (content === null) {
    await fs.rm(file, { force: true });
    return;
  }
  await fs.writeFile(file, content);
}
