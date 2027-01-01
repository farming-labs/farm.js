const { execFileSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");

const maxAgeMs = 24 * 60 * 60 * 1000;
const sha = /^[0-9a-f]{40}$/;

function testedCheckout({ jobs, total_count }, isPR) {
  // A successful workflow may itself have reused results. Only the original
  // run can prove the checkout, so reuse never extends the 24-hour window.
  if (!jobs.length || jobs.length !== total_count) return;
  for (const job of jobs) {
    if (job.status !== "completed") return;
    if (job.conclusion === "success") continue;
    if (job.conclusion !== "skipped") return;
    if (job.name === "App Scale Diagnostic") continue;
    if (!isPR && job.name === "Commit Attribution") continue;
    return;
  }
  if (!jobs.some((job) => job.name === "Type Check")) return;
  const inputs = jobs.find((job) => job.name === "CI inputs");
  const checkout = inputs?.steps?.find((step) => step.name.startsWith("Checkout "));
  if (checkout?.conclusion === "success")
    return checkout.name.match(/^Checkout ([0-9a-f]{40})$/)?.[1];
}

async function findVerifiedRun({
  repository,
  tree,
  workflow,
  revision,
  prHead,
  get,
  now = Date.now(),
}) {
  const cutoff = now - maxAgeMs;
  const since = encodeURIComponent(">=" + new Date(cutoff).toISOString());
  const { workflow_runs } = await get(
    "actions/workflows/ci.yml/runs?status=success&per_page=10&created=" + since,
  );
  // A branch with a different tree is relevant only if GitHub merged it into
  // this revision. Find those heads once, after checking exact matches.
  let heads = prHead ? [prHead] : undefined;
  const byTree = (run) => Number(run.head_commit?.tree_id === tree);
  for (const run of workflow_runs.sort((a, b) => byTree(b) - byTree(a))) {
    const created = Date.parse(run.created_at);
    if (
      run.status !== "completed" ||
      run.conclusion !== "success" ||
      run.path !== ".github/workflows/ci.yml" ||
      run.head_repository?.full_name !== repository ||
      !Number.isSafeInteger(run.id) ||
      !sha.test(run.head_sha) ||
      !(created >= cutoff && created <= now)
    )
      continue;

    const isPR = run.event === "pull_request";
    if (
      !isPR &&
      (run.head_branch !== "main" || !["push", "workflow_dispatch", "schedule"].includes(run.event))
    )
      continue;
    if (run.head_commit?.tree_id !== tree) {
      if (!isPR) continue;
      heads ??= (await get(`commits/${revision}/pulls`)).map((pr) => pr.head.sha);
      if (!heads.includes(run.head_sha)) continue;
    }

    const jobs = await get(`actions/runs/${run.id}/jobs?per_page=100`);
    const checkout = testedCheckout(jobs, isPR);
    if (!checkout) continue;
    if (!isPR) {
      if (checkout === run.head_sha) return run.id;
      continue;
    }

    // A pull_request run lists the branch as head_sha, but checkout tested
    // GitHub's temporary merge. Check its parent and its complete file tree.
    const commit = await get(`git/commits/${checkout}`);
    if (
      commit.sha !== checkout ||
      commit.parents.length !== 2 ||
      commit.parents[1].sha !== run.head_sha ||
      commit.tree.sha !== tree
    )
      continue;

    // A PR that supplied another workflow must not vouch for its own checkout.
    const file = await get(`contents/.github/workflows/ci.yml?ref=${run.head_sha}`);
    if (file.sha === workflow) return run.id;
  }
}

async function main() {
  const {
    GITHUB_REPOSITORY: repository,
    GITHUB_SHA: revision,
    PR_HEAD: prHead,
    GITHUB_API_URL,
    GITHUB_SERVER_URL,
    GH_TOKEN,
  } = process.env;
  const rev = (ref) =>
    execFileSync("git", ["rev-parse", "--verify", ref], { encoding: "utf8" }).trim();
  const tree = rev("HEAD^{tree}");
  const workflow = rev("HEAD:.github/workflows/ci.yml");
  const signal = AbortSignal.timeout(12_000);
  async function get(path) {
    const response = await fetch(`${GITHUB_API_URL}/repos/${repository}/${path}`, {
      headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: "application/vnd.github+json" },
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${path}`);
    return response.json();
  }

  let verified;
  try {
    verified = await findVerifiedRun({ repository, tree, workflow, revision, prHead, get });
  } catch (error) {
    console.warn(
      "::warning::Could not verify earlier CI. Running the full suite. " + error.message,
    );
  }
  const url = `${GITHUB_SERVER_URL}/${repository}/actions/runs/${verified}`;
  const summary = verified
    ? `Reusing [run ${verified}](${url}) for Git tree \`${tree}\`. Lint runs separately.`
    : `No verified match for Git tree \`${tree}\`. Running the full suite.`;
  console.log(summary);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  if (verified) appendFileSync(process.env.GITHUB_OUTPUT, "verified=" + verified + "\n");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { findVerifiedRun };
