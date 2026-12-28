// @vitest-environment node

import { afterEach, describe, it } from "vitest";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import {
  checkRootDocumentNavigation,
  createRootDocumentApp,
  removeRootDocumentApps,
  resolveChromium,
} from "./root-document-app";

afterEach(removeRootDocumentApps);

describe("development navigation between layouts that render the document", () => {
  it.each([
    { engine: "the default engine", islands: false },
    { engine: "islands mode", islands: true },
  ])(
    "loads a page only for another document, in $engine",
    async ({ islands }) => {
      const executablePath = await resolveChromium();
      if (!executablePath) return;
      const server = await createServer({
        root: await createRootDocumentApp(true),
        images: { provider: "none" },
        telemetry: false,
        ...(islands ? { serverComponents: true } : {}),
      });
      try {
        await server.listen(await getAvailablePort());
        const address = server.httpServer?.address();
        if (!address || typeof address === "string") throw new Error("Missing dev server address");
        await checkRootDocumentNavigation(`http://localhost:${address.port}`, executablePath);
      } finally {
        await server.close();
      }
    },
    120_000,
  );
});
