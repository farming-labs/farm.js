import path from "node:path";

/** Azure Static Web Apps refuses a config file past this size. */
export const AZURE_CONFIG_SIZE_LIMIT = 20 * 1024;

interface AzureRoute {
  route: string;
  methods?: string[];
  rewrite?: string;
}

/**
 * Sends the server actions that prerendered pages post to the server function.
 *
 * The browser posts an action to the page's URL. Nitro writes a rule for each page that answers
 * every method from the page's file, and Azure refuses a POST to a file (405). Azure applies the
 * first rule that matches a request's URL and method, so a rule for POST goes right before the
 * page's own: the app's rules, which Nitro puts first, still apply before it.
 */
export async function routeFarmAzureActions(options: {
  /** Where Nitro wrote `staticwebapp.config.json`. */
  rootDir: string;
  /** The file of each prerendered page in the public output, by the page's URL. */
  files: ReadonlyMap<string, string>;
  /** Whether a prerendered page can post a server action (`createFarmActionPageTest`). */
  postsActions: (page: string) => Promise<boolean>;
  fs: typeof import("fs/promises");
  warn: (message: string) => void;
}): Promise<void> {
  const { rootDir, files, postsActions, fs, warn } = options;
  const actionFiles = new Set<string>();
  for (const [page, file] of files) if (await postsActions(page)) actionFiles.add(file);
  if (actionFiles.size === 0) return;

  const configFile = path.join(rootDir, "staticwebapp.config.json");
  const config = JSON.parse(await fs.readFile(configFile, "utf8")) as {
    routes: AzureRoute[];
    navigationFallback: { rewrite: string };
  };
  const rewrite = config.navigationFallback.rewrite;
  config.routes = config.routes.flatMap((rule) =>
    rule.rewrite !== undefined && !rule.methods && actionFiles.has(rule.rewrite)
      ? [{ route: rule.route, methods: ["POST"], rewrite }, rule]
      : [rule],
  );
  const source = JSON.stringify(config, null, 2);
  if (Buffer.byteLength(source) > AZURE_CONFIG_SIZE_LIMIT) {
    warn(
      "Azure Static Web Apps takes a config file of 20 KB, which has no room for the prerendered " +
        "pages that call server actions. Their actions will fail with a 405. Render those pages on " +
        'request with `export const dynamic = "force-dynamic"`.',
    );
    return;
  }
  await fs.writeFile(configFile, source);
}
