import { callMcpToolLive, type McpRequestOptions, type ToolCallResponse } from "./client";
import { isToolDestructive, isToolReadOnly } from "./schema-cli";
import type { FarmMcpCatalogSnapshot, FarmMcpSearchMatch, FarmMcpToolEntry } from "./types";

export type FarmMcpSearchKind = "all" | "tools" | "resources" | "prompts" | "skills";

export interface LocalSearchOptions {
  kind?: FarmMcpSearchKind;
  readOnly?: boolean;
  limit?: number;
}

function scoreText(tokens: string[], fields: Array<{ text?: string; weight: number }>): number {
  if (tokens.length === 0) return 1;
  let total = 0;
  for (const token of tokens) {
    let best = 0;
    for (const field of fields) {
      if (!field.text) continue;
      const lower = field.text.toLowerCase();
      if (lower === token) {
        best = Math.max(best, field.weight * 4);
      } else if (lower.startsWith(token)) {
        best = Math.max(best, field.weight * 3);
      } else if (lower.includes(token)) {
        best = Math.max(best, field.weight * 2);
      }
    }
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

function collectParamNames(tool: FarmMcpToolEntry): string {
  const props = (tool.inputSchema as { properties?: Record<string, unknown> } | undefined)
    ?.properties;
  if (!props || typeof props !== "object") return "";
  return Object.keys(props).join(" ");
}

export function searchCatalogLocally(
  catalog: FarmMcpCatalogSnapshot,
  query = "",
  options: LocalSearchOptions = {},
): FarmMcpSearchMatch[] {
  const kind = options.kind ?? "all";
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches: FarmMcpSearchMatch[] = [];

  if (kind === "all" || kind === "tools") {
    for (const tool of catalog.tools) {
      const readOnly = isToolReadOnly(tool);
      const destructive = isToolDestructive(tool);
      if (options.readOnly && !readOnly) continue;
      const score = scoreText(tokens, [
        { text: tool.name, weight: 5 },
        { text: tool.title, weight: 3 },
        { text: tool.description, weight: 2 },
        { text: collectParamNames(tool), weight: 1 },
      ]);
      if (score > 0) {
        matches.push({
          kind: "tool",
          name: tool.name,
          title: tool.title,
          description: tool.description,
          score,
          readOnly,
          destructive,
        });
      }
    }
  }

  if (kind === "all" || kind === "resources") {
    for (const resource of catalog.resources) {
      const score = scoreText(tokens, [
        { text: resource.name, weight: 5 },
        { text: resource.uri, weight: 4 },
        { text: resource.title, weight: 3 },
        { text: resource.description, weight: 2 },
      ]);
      if (score > 0) {
        matches.push({
          kind: "resource",
          name: resource.name,
          title: resource.title,
          description: resource.description,
          uri: resource.uri,
          score,
          readOnly: true,
        });
      }
    }
    for (const template of catalog.resourceTemplates) {
      const score = scoreText(tokens, [
        { text: template.name, weight: 5 },
        { text: template.uriTemplate, weight: 4 },
        { text: template.title, weight: 3 },
        { text: template.description, weight: 2 },
      ]);
      if (score > 0) {
        matches.push({
          kind: "resourceTemplate",
          name: template.name,
          title: template.title,
          description: template.description,
          uri: template.uriTemplate,
          score,
          readOnly: true,
        });
      }
    }
  }

  if (kind === "all" || kind === "prompts") {
    for (const prompt of catalog.prompts) {
      const score = scoreText(tokens, [
        { text: prompt.name, weight: 5 },
        { text: prompt.title, weight: 3 },
        { text: prompt.description, weight: 2 },
      ]);
      if (score > 0) {
        matches.push({
          kind: "prompt",
          name: prompt.name,
          title: prompt.title,
          description: prompt.description,
          score,
          readOnly: true,
        });
      }
    }
  }

  if (kind === "all" || kind === "skills") {
    for (const skill of catalog.skills) {
      const score = scoreText(tokens, [
        { text: skill.name, weight: 5 },
        { text: skill.title, weight: 3 },
        { text: skill.description, weight: 2 },
        { text: skill.uri, weight: 2 },
      ]);
      if (score > 0) {
        matches.push({
          kind: "skill",
          name: skill.name,
          title: skill.title,
          description: skill.description,
          uri: skill.uri,
          score,
          readOnly: true,
        });
      }
    }
  }

  matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return options.limit && options.limit > 0 ? matches.slice(0, options.limit) : matches;
}

export function findDeepSearchTool(catalog: FarmMcpCatalogSnapshot): FarmMcpToolEntry | undefined {
  const preferredNames = ["search_site", "search_docs", "search_pages", "search"];
  for (const name of preferredNames) {
    const found = catalog.tools.find((t) => t.name === name);
    if (found) return found;
  }
  return catalog.tools.find((tool) => {
    if (!/search/i.test(tool.name)) return false;
    const props = (tool.inputSchema as { properties?: Record<string, unknown> } | undefined)
      ?.properties;
    return Boolean(props && ("query" in props || "q" in props));
  });
}

export async function runDeepSearch(
  catalog: FarmMcpCatalogSnapshot,
  query: string,
  options: McpRequestOptions = {},
): Promise<{ toolName: string; response: ToolCallResponse } | null> {
  const tool = findDeepSearchTool(catalog);
  if (!tool) return null;
  const props = (tool.inputSchema as { properties?: Record<string, unknown> } | undefined)
    ?.properties;
  const argName = props && "query" in props ? "query" : props && "q" in props ? "q" : "query";
  const res = await callMcpToolLive(catalog.endpoint, tool.name, { [argName]: query }, options);
  return { toolName: tool.name, response: res.result };
}
