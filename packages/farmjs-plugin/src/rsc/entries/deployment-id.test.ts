import { expect, it } from "vitest";
import type { EntryContext } from "../types.js";
import { generateClientEntry } from "./client.js";
import { generateSsrEntry } from "./ssr.js";

const context = (deploymentId: string): EntryContext => ({
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  actionsEnabled: true,
  serverActions: { allowedOrigins: [], bodySizeLimit: 500_000 },
  deploymentId,
  debug: false,
});

/** The tag the SSR entry adds to each page's head, as its generated code builds it. */
function deploymentIdTag(deploymentId: string): string {
  const entry = generateSsrEntry(context(deploymentId));
  const line = /^const deploymentIdTag = .+$/m.exec(entry)?.[0];
  expect(line).toBeDefined();
  return new Function(`${line}; return deploymentIdTag;`)() as string;
}

it("keeps the deployment ID out of the client bundle, so a deploy doesn't rename its files", () => {
  expect(generateClientEntry(context("release-a"))).toBe(generateClientEntry(context("release-b")));
});

it("sets the deployment ID in the head of every page", () => {
  expect(deploymentIdTag("release-a")).toBe(
    '<script>window.__FARM_DEPLOYMENT_ID__="release-a"</script>',
  );
  // Both ways a page is written, streamed and buffered, put these tags in its head.
  const entry = generateSsrEntry(context("release-a"));
  expect(/const headTags =[^;]+;/.exec(entry)?.[0]).toContain("deploymentIdTag");
});

it("keeps a deployment ID from closing its script", () => {
  const id = '</script><script>alert("x")</script>';
  const tag = deploymentIdTag(id);
  expect(tag.match(/<script/g)).toHaveLength(1);
  const window: { __FARM_DEPLOYMENT_ID__?: string } = {};
  new Function("window", tag.slice("<script>".length, -"</script>".length))(window);
  expect(window.__FARM_DEPLOYMENT_ID__).toBe(id);
});
