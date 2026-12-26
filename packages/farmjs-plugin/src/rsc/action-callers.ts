import path from "node:path";
import type { FarmActionCallers } from "@farm.js/core/internal/production-node-env";

/**
 * Records which client components can call a server action, for a host that answers prerendered
 * pages from their files, which refuse the POST of an action (core's `nitro/action-pages.ts`).
 */

/** What this plugin reads of @vitejs/plugin-rsc's build state, by module id. */
interface RscReferences {
  clientReferenceMetaMap: Record<string, { referenceKey: string }>;
  serverReferenceMetaMap: Record<string, { referenceKey: string }>;
}

/** Imports every client component, which the browser loads by the keys in a page's payload. */
const CLIENT_REFERENCES_MODULE = "\0virtual:vite-rsc/client-references";

const actionCallersDir = (root: string) => path.join(root, ".farm");

const loadCore = () => import("@farm.js/core/internal/production-node-env");

export async function readFarmRscActionCallers(root: string): Promise<FarmActionCallers | null> {
  return (await loadCore()).readFarmActionCallers(actionCallersDir(root));
}

/** Whether the app has a server action. */
export async function hasFarmRscActions(root: string): Promise<boolean> {
  const callers = await readFarmRscActionCallers(root);
  return callers !== null && (callers.everyPage || callers.markers.length > 0);
}

/** Client build plugin: records the text that a page's payload has when it can call an action. */
export function createFarmRscActionCallersPlugin(getRoot: () => string | undefined) {
  let references: RscReferences | undefined;
  return {
    name: "@farm.js/plugin/rsc:action-callers",
    enforce: "post" as const,
    apply: "build" as const,
    configResolved(config: { plugins: readonly { name: string; api?: unknown }[] }) {
      const plugin = config.plugins.find(({ name }) => name === "rsc:minimal");
      references = (plugin?.api as { manager?: RscReferences } | undefined)?.manager;
    },
    async generateBundle(this: {
      environment?: { name?: string };
      getModuleInfo(
        id: string,
      ): { importers: readonly string[]; dynamicImporters: readonly string[] } | null;
    }) {
      const root = getRoot();
      if (!root || !references || this.environment?.name !== "client") return;
      const { findFarmActionCallers, writeFarmActionCallers } = await loadCore();
      // An older @farm.js/core sends no page to the worker for its actions.
      if (typeof findFarmActionCallers !== "function") return;
      const { clientReferenceMetaMap, serverReferenceMetaMap } = references;
      const { modules, everyPage } = findFarmActionCallers(
        this,
        Object.keys(serverReferenceMetaMap),
        (importer) => (importer.startsWith(CLIENT_REFERENCES_MODULE) ? "page" : undefined),
      );
      const keys = [...modules].flatMap((id) => clientReferenceMetaMap[id]?.referenceKey ?? []);
      await writeFarmActionCallers(actionCallersDir(root), {
        // A client component without a key cannot be told from the payload.
        everyPage: everyPage || keys.length < modules.size,
        markers: [
          ...keys,
          // An action in a client component's props, or a form that posts one.
          ...Object.values(serverReferenceMetaMap).map(({ referenceKey }) => `${referenceKey}#`),
        ],
      });
    },
  };
}
