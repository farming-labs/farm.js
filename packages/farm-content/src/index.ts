import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { definePlugin } from "@farm.js/core/plugin";
import fg from "fast-glob";
import { asset, createContentLoadCache } from "./assets.js";
import { collection, files, isSupportedContentFile } from "./config.js";
import { loadContentCollections, writeContentServerModule } from "./loader.js";
import { invalidateFileModules, type ContentModuleGraph } from "./module-graph.js";
import { registerContentWriteRuntime, setContentAfterWrite } from "./runtime.js";
import type { ContentCollections, ContentOptions, ContentPlugin } from "./types.js";

const CONTENT_PACKAGE = "@farm.js/content";
const CONTENT_SERVER_ID = `${CONTENT_PACKAGE}/server`;

export { asset, collection, files };
export { remote } from "./config.js";
export type { ContentRemoteOptions } from "./config.js";
export type { ContentFilesOptions } from "./config.js";
export type {
  AppContentEntry,
  AppContentRegistry,
  ContentAssetField,
  ContentAssetFields,
  ContentAssetsInput,
  ContentAssetValue,
  ContentCollection,
  ContentCollectionInput,
  ContentCollectionName,
  ContentCollections,
  ContentEntry,
  ContentFileAsset,
  ContentFileSource,
  ContentRemoteDocument,
  ContentRemoteSource,
  ContentSource,
  ContentImageAsset,
  ContentOptions,
  ContentPlugin,
  ContentSchema,
  ContentTransformContext,
  InferContentCollectionEntry,
  InferContentAssetFields,
  InferContentRegistry,
  InferContentSchema,
} from "./types.js";

/** Load schema-validated local content as a typed server-only collection registry. */
export function content<const TCollections extends ContentCollections>(
  options: ContentOptions<TCollections>,
): ContentPlugin<TCollections> {
  validateOptions(options);

  // Writes need the live sources and schemas; the snapshot module carries
  // only data. Registered here so both dev and the production runtime (where
  // the config module is evaluated too) can reach them.
  const unregisterWriteRuntime = registerContentWriteRuntime(
    Object.fromEntries(
      Object.entries(options.collections).map(([name, definition]) => [
        name,
        {
          ...(definition.source.kind === "remote" ? { source: definition.source } : {}),
          schema: definition.schema,
        },
      ]),
    ),
  );

  let root = process.cwd();
  let generatedFile = "";
  let sourceFiles = new Set<string>();
  const loadCache = createContentLoadCache();

  const plugin = definePlugin({
    name: "farm:content",
    enforce: "pre",

    async configure(config) {
      if (
        (config.plugins ?? []).filter((candidate) => candidate.name === "farm:content").length > 1
      ) {
        throw new Error(
          "[farm:content] Configure all collections in one content() plugin instance",
        );
      }

      root = path.resolve(config.root ?? ".");
      generatedFile = path.join(root, ".farm", "content", "server.mjs");
      await rebuild();

      const vite = config.vite ?? {};
      return {
        ...config,
        vite: {
          ...vite,
          optimizeDeps: {
            ...vite.optimizeDeps,
            exclude: [...new Set([CONTENT_SERVER_ID, ...(vite.optimizeDeps?.exclude ?? [])])],
          },
          plugins: [createContentVitePlugin(), ...(vite.plugins ?? [])],
        },
      };
    },
  }) as ContentPlugin<TCollections>;

  async function rebuild(): Promise<boolean> {
    const attemptedSourceFiles = new Set<string>();
    try {
      await assertGeneratedOutputInsideRoot(root, generatedFile);
      const loaded = await loadContentCollections(
        root,
        options.collections,
        attemptedSourceFiles,
        loadCache,
      );
      const changed = await writeContentServerModule(
        generatedFile,
        loaded.collections,
        loaded.assetImports,
      );
      sourceFiles = new Set(loaded.sourceFiles);
      return changed;
    } catch (error) {
      sourceFiles = new Set([...sourceFiles, ...attemptedSourceFiles]);
      throw error;
    }
  }

  function createContentVitePlugin() {
    let rebuildQueue = Promise.resolve();

    return {
      name: "farm:content-runtime",
      enforce: "pre" as const,
      // In development, Vite leaves an installed package's imports to Node without asking plugins to
      // resolve them, so server code would load the package's placeholder instead of the generated
      // module.
      configEnvironment(name: string) {
        return name === "client" ? undefined : { resolve: { noExternal: [CONTENT_PACKAGE] } };
      },
      resolveId(id: string, importer: string | undefined, resolveOptions?: { ssr?: boolean }) {
        if (id !== CONTENT_SERVER_ID) return undefined;
        const environmentName = (this as { environment?: { name?: string } }).environment?.name;
        const serverEnvironment =
          resolveOptions?.ssr || environmentName === "ssr" || environmentName === "rsc";
        if (!serverEnvironment) {
          throw new Error(
            `[farm:content] ${CONTENT_SERVER_ID} is server-only and cannot be imported into the client environment${
              importer ? ` by ${importer}` : ""
            }`,
          );
        }
        return generatedFile;
      },
      configureServer(server: ContentViteDevServer) {
        let changes: ContentFileChange[] = [];
        const onFile = (event: string, filePath: string) => {
          if (event !== "add" && event !== "change" && event !== "unlink") return;
          changes.push({ event, filePath: path.resolve(filePath) });
          // Switching branches changes many files at once. A rebuild reads them all, so the one
          // that waits for its turn covers every change until it starts.
          if (changes.length > 1) return;

          rebuildQueue = rebuildQueue
            .then(async () => {
              const covered = changes;
              changes = [];
              if (!(await shouldRebuildFor(root, covered, sourceFiles, options.collections))) {
                return;
              }
              await rebuild();
              invalidateFileModules(server.moduleGraph, generatedFile);
              server.ws.send({ type: "full-reload" });
            })
            .catch((error) => {
              reportContentRebuildError(server, error);
            });
        };
        server.watcher.on("all", onFile);
        server.httpServer?.once("close", () => server.watcher.off?.("all", onFile));

        // A successful write refreshes the snapshot immediately in development.
        // The stored chain must always settle: a rejected tail would swallow
        // the next watcher rebuild entirely, so the error report lives inside
        // the chain and the queue continues past it.
        const disposeAfterWrite = setContentAfterWrite(async () => {
          const settled = (rebuildQueue = rebuildQueue
            .then(async () => {
              if (!(await rebuild())) return;
              invalidateFileModules(server.moduleGraph, generatedFile);
              server.ws.send({ type: "full-reload" });
            })
            .catch((error) => {
              reportContentRebuildError(server, error);
            }));
          await settled;
        });
        // Vite restart creates the replacement server before closing this one;
        // the scoped disposers only clear registrations this server owns.
        server.httpServer?.once("close", () => {
          disposeAfterWrite();
          unregisterWriteRuntime();
        });

        // Remote sources have no file events; poll the ones that asked for it.
        // One timer at the smallest requested cadence keeps ordering simple,
        // and a reload only goes out when the generated module actually changed.
        const intervals = Object.values(options.collections)
          .map((definition) => definition.source)
          .filter((candidate) => candidate.kind === "remote")
          .map((candidate) => candidate.refreshInterval)
          .filter((value): value is number => typeof value === "number");
        if (intervals.length > 0) {
          // A persistently failing remote fetch reports once per distinct
          // message, not once per tick - the overlay is a signal, not a log.
          let lastPollError: string | undefined;
          const timer = setInterval(
            () => {
              rebuildQueue = rebuildQueue
                .then(async () => {
                  const changed = await rebuild();
                  // The source answers again, maybe with the same data: a reload also takes the
                  // error off the screen.
                  if (!changed && lastPollError === undefined) return;
                  lastPollError = undefined;
                  if (changed) invalidateFileModules(server.moduleGraph, generatedFile);
                  server.ws.send({ type: "full-reload" });
                })
                .catch((error) => {
                  const message = error instanceof Error ? error.message : String(error);
                  if (message === lastPollError) return;
                  lastPollError = message;
                  reportContentRebuildError(server, error);
                });
            },
            Math.min(...intervals),
          );
          timer.unref?.();
          server.httpServer?.once("close", () => clearInterval(timer));
        }
      },
    };
  }

  return plugin;
}

async function assertGeneratedOutputInsideRoot(root: string, outputFile: string): Promise<void> {
  const actualRoot = await realpath(root);
  const missingSegments: string[] = [];
  let existingAncestor = outputFile;
  const unsafeOutput = () =>
    new Error(
      "[farm:content] Generated content output must stay inside the Farm project root, including through symlinks",
    );

  // Check the prospective destination before mkdir or writeFile can follow a link.
  while (true) {
    let actualAncestor: string;
    try {
      actualAncestor = await realpath(existingAncestor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const entry = await lstat(existingAncestor).catch((statError: NodeJS.ErrnoException) => {
        if (statError.code !== "ENOENT") throw statError;
        return undefined;
      });
      if (entry) throw unsafeOutput(); // A dangling symlink is not a missing directory.
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) throw error;
      missingSegments.unshift(path.basename(existingAncestor));
      existingAncestor = parent;
      continue;
    }
    const destination = path.join(actualAncestor, ...missingSegments);
    const relative = path.relative(actualRoot, destination);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw unsafeOutput();
    }
    return;
  }
}

/**
 * Show a failed content rebuild in the browser overlay and in the dev terminal. A backend-only
 * app (`renderer: false`) has no browser to show the overlay, and the API keeps serving the last
 * good content, so the terminal is the only place the error would surface.
 */
function reportContentRebuildError(server: ContentViteDevServer, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  server.config?.logger.error(`[farm:content] ${message}`, {
    error: error instanceof Error ? error : undefined,
  });
  server.ws.send({
    type: "error",
    err: { message, stack: error instanceof Error ? error.stack : undefined },
  });
}

interface ContentViteDevServer {
  config?: { logger: { error(message: string, options?: { error?: Error }): void } };
  watcher: {
    on(event: "all", listener: (event: string, filePath: string) => void): void;
    off?(event: "all", listener: (event: string, filePath: string) => void): void;
  };
  moduleGraph: ContentModuleGraph;
  ws: {
    send(payload: Record<string, unknown>): void;
  };
  httpServer?: {
    once(event: "close", listener: () => void): unknown;
  } | null;
}

interface ContentFileChange {
  readonly event: "add" | "change" | "unlink";
  readonly filePath: string;
}

async function shouldRebuildFor(
  root: string,
  changes: readonly ContentFileChange[],
  sourceFiles: Set<string>,
  collections: ContentCollections,
): Promise<boolean> {
  if (changes.some(({ filePath }) => sourceFiles.has(filePath))) return true;
  const added = new Set<string>();
  for (const { event, filePath } of changes) {
    const relative = path.relative(root, filePath);
    if (
      event === "add" &&
      relative !== "" &&
      !relative.startsWith("..") &&
      !path.isAbsolute(relative) &&
      isSupportedContentFile(filePath)
    ) {
      added.add(filePath);
    }
  }
  if (added.size === 0) return false;

  for (const definition of Object.values(collections)) {
    if (definition.source.kind !== "files") continue;
    const matches = await fg([...definition.source.patterns], {
      cwd: root,
      absolute: true,
      onlyFiles: true,
      unique: true,
      dot: false,
      followSymbolicLinks: false,
      ignore: [...definition.source.ignore],
    });
    if (matches.some((candidate) => added.has(path.resolve(candidate)))) return true;
  }
  return false;
}

function validateOptions(options: ContentOptions<ContentCollections>): void {
  if (!options || typeof options !== "object" || !options.collections) {
    throw new TypeError("Content plugin needs a collections object");
  }
  if (Object.keys(options.collections).length === 0) {
    throw new TypeError("Content plugin needs at least one collection");
  }
  for (const [name, definition] of Object.entries(options.collections)) {
    if (!definition || typeof definition !== "object") {
      throw new TypeError(`Content collection "${name}" must come from collection()`);
    }
  }
}
