// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Authorize = (input: unknown) => unknown;

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

/**
 * Pulls the `authorize` arrow function out of a doc's fenced `ts` block and evaluates it against a
 * fake `process`, so the test runs the exact code readers copy.
 */
function authorizeFrom(source: string, env: Record<string, string | undefined>): Authorize {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^\s*authorize: \(/.test(line));
  if (start === -1) throw new Error("No `authorize` example found.");
  const indent = lines[start]!.search(/\S/);
  const body = [lines[start]!.trim().slice("authorize: ".length)];
  // The value ends on the line back at the key's indent (a closing `},`) or just before the
  // enclosing object closes at a shallower indent.
  for (const line of lines.slice(start + 1)) {
    const lineIndent = line.search(/\S/);
    if (lineIndent < indent) break;
    body.push(line);
    if (lineIndent === indent) break;
  }
  const expression = body.join("\n").trim().replace(/,$/, "");
  return new Function("process", `return (${expression});`)({ env }) as Authorize;
}

const withHeader = (value?: string) =>
  new Request("https://app.test/api/agents", value ? { headers: { authorization: value } } : {});

const agentExamples = [
  "../app/docs/integrations/agent/page.md",
  "../../versions/0.1/integrations/agent/page.md",
  "../../../packages/farm-agent/README.md",
];

describe("bearer authorize examples", () => {
  for (const file of agentExamples) {
    describe(file, () => {
      const source = read(file);
      const authorize = (env: Record<string, string | undefined>, header?: string) =>
        authorizeFrom(source, env)(withHeader(header));

      it("refuses every request when AGENT_TOKEN is unset or empty", () => {
        expect(authorize({}, "Bearer undefined")).toBe(false);
        expect(authorize({ AGENT_TOKEN: "" }, "Bearer ")).toBe(false);
        expect(authorize({ AGENT_TOKEN: "" }, "Bearer")).toBe(false);
      });

      it("refuses a mismatched or missing header and allows the matching token", () => {
        expect(authorize({ AGENT_TOKEN: "secret" }, "Bearer other")).toBe(false);
        expect(authorize({ AGENT_TOKEN: "secret" })).toBe(false);
        expect(authorize({ AGENT_TOKEN: "secret" }, "Bearer secret")).toBe(true);
      });
    });
  }

  describe("tanstack-ai mcp.authorize", () => {
    const source = read("../app/docs/integrations/tanstack-ai/page.md");
    const authorize = (env: Record<string, string | undefined>, header?: string) =>
      authorizeFrom(source, env)({ request: withHeader(header) });

    it("refuses every request when MCP_TOKEN is unset or empty", () => {
      expect(authorize({}, "Bearer undefined")).toBe(false);
      expect(authorize({ MCP_TOKEN: "" }, "Bearer ")).toBe(false);
    });

    it("refuses a mismatched header and returns the subject for the matching token", () => {
      expect(authorize({ MCP_TOKEN: "secret" }, "Bearer other")).toBe(false);
      expect(authorize({ MCP_TOKEN: "secret" }, "Bearer secret")).toEqual({
        subject: "chat-agent",
      });
    });
  });
});
