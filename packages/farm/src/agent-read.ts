import { classifyFarmAgent, FARM_INTERNAL_READ_HEADER } from "./agent-identity";
import { emitFarmEvent } from "./observability";

/**
 * Reports a read of an agent surface as an `agent.read` event, with the agent
 * the request declares. The route is the path only, never the query string.
 */
export function emitFarmAgentRead(
  request: Request,
  surface: "markdown" | "llms" | "llms-full" | "api-catalog" | "ai-catalog" | "mcp-server-card",
  status: number,
  view?: "outline" | "section" | "parts" | "actions",
): void {
  if (request.headers.has(FARM_INTERNAL_READ_HEADER)) return;
  let route: string;
  try {
    route = new URL(request.url).pathname;
  } catch {
    return;
  }
  emitFarmEvent({
    type: "agent.read",
    surface,
    route,
    ...(view ? { view } : {}),
    status,
    agent: classifyFarmAgent(request.headers.get("user-agent")),
  });
}
