import { describe, expect, it } from "vitest";
import type { EntryContext } from "../types.js";
import { generateRscEntry } from "./rsc.js";

const context: EntryContext = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  actionsEnabled: false,
  serverActions: { allowedOrigins: [], bodySizeLimit: 1024 * 1024 } as never,
  deploymentId: "json-ld-test",
  debug: false,
};

const headOptions = (jsonLd: EntryContext["jsonLd"]) =>
  generateRscEntry({ ...context, jsonLd }).match(/renderMetadataHead\(metadata, (.+)\);/)?.[1];

describe("RSC site JSON-LD", () => {
  it("passes agent.jsonLd to core's page head", () => {
    expect(headOptions({ type: "Organization", name: "Acme" })).toBe(
      '{ pathname: url.pathname, jsonLd: {"type":"Organization","name":"Acme"} }',
    );
    expect(headOptions(false)).toBe("{ pathname: url.pathname, jsonLd: false }");
  });
});
