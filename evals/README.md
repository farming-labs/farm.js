# Farm.js agent evals

**Measures whether coding agents can build Farm.js apps, and what helps them do it.**

Each eval is a small Farm.js app, a task prompt, and a grader the agent never sees.
[`@vercel/agent-eval`](https://github.com/vercel-labs/agent-eval) gives the prompt to a coding agent
in a sandbox, then runs the grader against what the agent wrote: a production build, a running
server, and HTTP checks. It is the setup behind [nextjs.org/evals](https://nextjs.org/evals).

Model runs are local and manual. CI never calls a model and nothing here publishes results; CI only
checks that each grader can tell a wrong app from a right one ([below](#the-fixture-check)).

## Experiments

| Experiment  | What the agent gets                                                                        |
| ----------- | ------------------------------------------------------------------------------------------ |
| `baseline`  | The app and the prompt.                                                                    |
| `agents-md` | The same, plus this checkout's docs in `.farm-docs/` and an `AGENTS.md` that indexes them. |

Agent, model, prompt, and app are identical, so the gap between the two is what the docs are worth.
`@farm.js/core` does not ship its docs yet; `agents-md` measures what shipping them would change.

## Run

```bash
pnpm install && pnpm build    # at the repository root
cd evals
pnpm install                  # the runner installs on its own, outside the workspace
pnpm pack:local               # pack the built @farm.js packages into .packages/
cp .env.example .env.local    # then add a model key
pnpm eval:dry                 # the plan, with no model calls
pnpm eval:smoke baseline      # one eval, one attempt: proves keys and sandbox work
pnpm eval baseline agents-md  # every eval that is new or changed
pnpm playground               # browse results/
```

Pack again after rebuilding. Runs use Vercel Sandbox when `VERCEL_OIDC_TOKEN` is set, or
`VERCEL_TOKEN` with `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`, and local Docker otherwise. Results are
cached by a fingerprint of the eval and the experiment, so a rerun covers only what changed;
`--force` reruns everything.

| Variable            | Default                         | Effect                                                           |
| ------------------- | ------------------------------- | ---------------------------------------------------------------- |
| `FARM_EVAL_AGENT`   | `vercel-ai-gateway/claude-code` | The agent-eval agent, such as `claude-code` or `codex`.          |
| `FARM_EVAL_MODEL`   | The agent's own default         | A model id, or several separated by commas.                      |
| `FARM_EVAL_RUNS`    | `4`                             | Attempts per eval.                                               |
| `FARM_EVAL_VERSION` | Unset                           | Install this published version from npm instead of `.packages/`. |
| `EVAL_FILTER`       | All evals                       | One eval name, a glob, or a comma-separated list.                |

Every attempt counts, so a pass rate is the share of attempts that passed. Three evals at four
attempts is 12 attempts per experiment and model: enough to see a large gap, not a small one.

## Add an eval

1. Copy an eval in `evals/` and take the next number.
2. Write `PROMPT.md` the way a user would ask: the goal or the symptom, not the API to use.
3. Write `EVAL.ts` with Vitest. `buildFarmApp()` and `startFarmServer()` from
   `./__agent_eval__/farm-test-utils.mjs` build the app for Node and serve it on a free port. Check
   behavior rather than source where you can, so every correct solution passes.
4. Put the files a correct agent would write in `solutions/<name>/`. They are copied over the
   fixture.
5. Run `node scripts/check-fixtures.mjs <name>`.

The agent sees every file in the fixture except `EVAL.ts`, `EVAL.tsx`, and `PROMPT.md`, which is why
solutions live outside it.

## The fixture check

`scripts/check-fixtures.mjs` installs each fixture with npm, as the sandbox does, and runs its
grader twice:

- against the untouched starter, which must fail on an assertion, not on a build or startup error;
- with the reference solution applied, which must pass.

A grader that passes the starter measures nothing, and one that fails a correct solution marks good
work as wrong. CI runs the check against this checkout's packed packages after `pnpm build`. Locally,
`--packages .packages` reuses a pack and `--version <published>` checks against npm instead.

Run it with Node 24, as the sandbox does. The graders use vitest 5, which npm cannot install before
11.6, and every Node 22 release ships npm 10; the check stops with that message instead.

## Limits

- Three evals is a start. They cover file routing with a 404, request middleware, and a validated
  API route; rendering modes, data loading, integrations, deployment targets, and the other
  renderers have none yet.
- Graders check HTTP responses from a Node production build. Hydration and client navigation are
  not graded.
- `agents-md` copies the docs from this checkout. With `FARM_EVAL_VERSION`, they can describe a
  different version than the one installed.
