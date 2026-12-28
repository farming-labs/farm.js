// @vitest-environment node

import path from "node:path";
import { expect, it } from "vitest";
import { farmConfigDirnamePlugin } from "../build/source-location";

it("defines __dirname only in the config's own ES modules", async () => {
  const config = path.resolve("app", "farm.config.ts");
  const commonJs = path.resolve("app", "paths.cjs");
  const { transform } = farmConfigDirnamePlugin([config, commonJs]) as unknown as {
    transform: {
      filter: { id: RegExp };
      handler: (code: string, id: string) => Promise<{ code: string } | null>;
    };
  };
  const source = "export const here: string = __dirname;\nexport const file = __filename;\n";

  // The RSC pipeline asks for the parts of the config a server needs with a query.
  for (const id of [config, `${config.replace(/\\/g, "/")}?farm-rsc-plugins`]) {
    expect(id).toMatch(transform.filter.id);
    const result = await transform.handler(source, id);
    expect(result?.code).toContain(JSON.stringify(path.dirname(config)));
    expect(result?.code).toContain(JSON.stringify(config));
  }
  await expect(transform.handler("exports.here = __dirname;\n", commonJs)).resolves.toBeNull();
  await expect(transform.handler(source, path.resolve("app", "page.ts"))).resolves.toBeNull();
});
