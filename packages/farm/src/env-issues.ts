/**
 * Scope and key of an env var that failed validation. It never carries the
 * value or the validator's message, which can quote the value.
 */
export interface FarmEnvValidationIssue {
  scope: "server" | "public";
  key: string;
}

// Shared through Symbol.for so duplicated module instances agree on it.
const FARM_ENV_ISSUES_SYMBOL = Symbol.for("farm.env.issues");

export function attachFarmEnvValidationIssues(
  error: Error,
  issues: readonly FarmEnvValidationIssue[],
): Error {
  Object.defineProperty(error, FARM_ENV_ISSUES_SYMBOL, {
    value: issues.map(({ scope, key }) => ({ scope, key })),
    enumerable: false,
  });
  return error;
}

/** Read the invalid env keys from an error thrown by `resolveEnv`, if it was one. */
export function getFarmEnvValidationIssues(error: unknown): FarmEnvValidationIssue[] | undefined {
  if (!error || typeof error !== "object") return undefined;
  const issues = (error as { [FARM_ENV_ISSUES_SYMBOL]?: unknown })[FARM_ENV_ISSUES_SYMBOL];
  return Array.isArray(issues) ? (issues as FarmEnvValidationIssue[]) : undefined;
}
