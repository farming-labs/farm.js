import type { ExperimentConfig } from "@vercel/agent-eval";
import { installFarm, prepareFixture, writeAgentsMd } from "./setup";

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, not "${raw}".`);
  }
  return value;
}

/**
 * One experiment per treatment. Everything else is shared so the treatments differ only in
 * what the agent is given before it starts.
 *
 * - FARM_EVAL_AGENT: an agent-eval agent id (default `vercel-ai-gateway/claude-code`)
 * - FARM_EVAL_MODEL: a model id, or several separated by commas (default: the agent's own)
 * - FARM_EVAL_RUNS: attempts per eval (default 4)
 * - EVAL_FILTER: which evals to run (default all)
 */
export function defineFarmExperiment({ agentsMd }: { agentsMd: boolean }): ExperimentConfig {
  const models = process.env.FARM_EVAL_MODEL?.split(",")
    .map((model) => model.trim())
    .filter(Boolean);
  return {
    agent: (process.env.FARM_EVAL_AGENT ??
      "vercel-ai-gateway/claude-code") as ExperimentConfig["agent"],
    ...(models?.length ? { model: models.length === 1 ? models[0] : models } : {}),
    evals: process.env.EVAL_FILTER ?? "*",
    // Every attempt counts, so a pass rate is the share of attempts that passed (pass@1), not
    // whether any of them did.
    runs: positiveInteger("FARM_EVAL_RUNS", 4),
    earlyExit: false,
    timeout: 900,
    sandbox: "auto",
    // Eval builds are not real usage, so they stay out of Farm.js telemetry.
    agentEnv: { FARM_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" },
    setup: async (sandbox) => {
      await installFarm(sandbox);
      await prepareFixture(sandbox);
      if (agentsMd) await writeAgentsMd(sandbox);
    },
  };
}
