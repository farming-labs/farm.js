import type { FarmUserConfig } from "./config";
import type { FarmConfig } from "./types";
import { logger } from "./utils";

// Keep the runtime key lists exhaustive while allowing apps to pass extra fields to defineConfig.
type DeclaredOptions<T> = {
  [K in keyof T as string extends K ? never : number extends K ? never : K]-?: true;
};

export const farmConfigOptionNames: ReadonlySet<string> = new Set(
  Object.keys({
    agent: true,
    analytics: true,
    api: true,
    auth: true,
    basePath: true,
    cache: true,
    compress: true,
    context: true,
    cron: true,
    deploy: true,
    deploymentId: true,
    desktop: true,
    devIndicators: true,
    devtools: true,
    distDir: true,
    docs: true,
    env: true,
    experimental: true,
    extends: true,
    generateBuildId: true,
    headers: true,
    i18n: true,
    images: true,
    integrations: true,
    mcp: true,
    md: true,
    mdx: true,
    middleware: true,
    migrations: true,
    mobile: true,
    notFound: true,
    observability: true,
    openapi: true,
    outDir: true,
    performance: true,
    plugins: true,
    preset: true,
    publicDir: true,
    publicRuntimeConfig: true,
    redirects: true,
    renderer: true,
    rewrites: true,
    root: true,
    routeRules: true,
    schema: true,
    security: true,
    server: true,
    serverActions: true,
    serverComponents: true,
    serverRuntimeConfig: true,
    srcDir: true,
    storage: true,
    suppressLintOnLink: true,
    telemetry: true,
    theme: true,
    trailingSlash: true,
    vite: true,
    workflows: true,
  } satisfies DeclaredOptions<FarmUserConfig>),
);

const experimentalKeys = new Set(
  Object.keys({
    clientChunkGroups: true,
    isolatedClientHydration: true,
    optimizePackageImports: true,
    optimizedBoundary: true,
    ppr: true,
    serverActions: true,
    serverComponents: true,
    staticNotFound: true,
    staticPages: true,
  } satisfies DeclaredOptions<NonNullable<FarmConfig["experimental"]>>),
);

const nextConfigKeys = new Set([
  "assetPrefix",
  "cacheComponents",
  "eslint",
  "experimental.cacheComponents",
  "experimental.typedRoutes",
  "poweredByHeader",
  "reactCompiler",
  "reactStrictMode",
  "serverExternalPackages",
  "transpilePackages",
  "turbopack",
  "typedRoutes",
  "webpack",
]);

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    for (let j = 1; j <= right.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[right.length];
}

function closestOption(key: string, candidates: ReadonlySet<string>): string | undefined {
  const limit = Math.min(3, Math.max(1, Math.floor(key.length / 3)));
  let bestDistance = limit + 1;
  let closest: string | undefined;
  for (const candidate of candidates) {
    if (Math.abs(key.length - candidate.length) > limit) continue;
    const distance = editDistance(key.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      closest = candidate;
      bestDistance = distance;
    } else if (distance === bestDistance) {
      closest = undefined;
    }
  }
  return closest;
}

function warnUnknownOption(key: string, candidates: ReadonlySet<string>, prefix = "") {
  const path = prefix + key;
  let message = `\`${path}\` is not a Farm.js config option.`;
  const suggestion = closestOption(key, candidates);
  if (suggestion) message += ` Did you mean \`${prefix}${suggestion}\`?`;
  if (nextConfigKeys.has(path)) {
    message += " See the Next.js migration guide at https://farmjs.dev/docs/migrations/nextjs.";
  }
  logger.warn(message);
}

export function warnUnknownConfigOptions(
  config: FarmUserConfig,
  authoredKeys: Iterable<string>,
): void {
  for (const key of authoredKeys) {
    if (farmConfigOptionNames.has(key)) continue;
    if (key === "typescript") {
      logger.warn(
        'The top-level "typescript" option is not supported and has no effect. Configure TypeScript in `tsconfig.json` and run `tsc --noEmit` separately when builds must enforce project type errors.',
      );
    } else if (key === "output") {
      logger.warn(
        'The top-level "output" option is not supported and has no effect. Configure `deploy.target`, `deploy.preset`, or `deploy.outputDir` for deployment output, and use route rendering configuration for static pages.',
      );
    } else {
      warnUnknownOption(key, farmConfigOptionNames);
    }
  }

  const experimental = config.experimental;
  if (experimental && typeof experimental === "object" && !Array.isArray(experimental)) {
    for (const key of Object.keys(experimental)) {
      if (!experimentalKeys.has(key)) warnUnknownOption(key, experimentalKeys, "experimental.");
    }
  }
}
