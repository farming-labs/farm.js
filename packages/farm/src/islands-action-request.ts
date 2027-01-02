/**
 * @internal What islands mode's server action calls send with them: the deployment that rendered
 * the page, so the server refuses a call from a page left open across a deploy before the action
 * runs. The deployment cookie alone does not tell. A page a shared cache can store sets none, and
 * a page opened in another tab replaces it.
 */
import type { ActionRequestInit } from "@farm.js/islx/client";
import { FARM_DEPLOYMENT_ID_HEADER } from "./deployment";
import type { FarmServerQueryActionInvocation } from "./server-query-call";

/** The ID of the deployment that rendered this page, which every page sets. */
export function getFarmPageDeploymentId(): string | undefined {
  return (globalThis as { __FARM_DEPLOYMENT_ID__?: string }).__FARM_DEPLOYMENT_ID__;
}

export function getFarmIslandsActionRequest(
  invocation: FarmServerQueryActionInvocation,
): ActionRequestInit {
  const deploymentId = getFarmPageDeploymentId();
  return {
    headers: deploymentId ? { [FARM_DEPLOYMENT_ID_HEADER]: deploymentId } : undefined,
    // A server query only reads: queries run together, and the page has nothing new to show.
    readOnly: invocation.owner !== undefined,
  };
}
