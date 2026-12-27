// @vitest-environment node

import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { startProductionServer } from "./production-server";
import {
  checkRootDocumentNavigation,
  createRootDocumentApp,
  removeRootDocumentApps,
  resolveChromium,
} from "./root-document-app";

afterEach(removeRootDocumentApps);

describe("production navigation between layouts that render the document", () => {
  it.each([
    { client: "without client components", clientComponent: false, islands: false },
    { client: "with a client component", clientComponent: true, islands: false },
    { client: "in islands mode", clientComponent: true, islands: true },
  ])(
    "loads a page only for another document, $client",
    async ({ clientComponent, islands }) => {
      const executablePath = await resolveChromium();
      if (!executablePath) return;
      const root = await createRootDocumentApp(clientComponent);
      const config = await resolveConfig(
        {
          ...(await loadConfig(root, undefined, "production")),
          root,
          srcDir: "src",
          ...(islands ? { serverComponents: true } : {}),
        },
        "production",
      );
      await build(config, { root, preset: "node-server" });
      const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
      try {
        await checkRootDocumentNavigation(server.origin, executablePath);
      } finally {
        await server.stop();
      }
    },
    120_000,
  );
});
