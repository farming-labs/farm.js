const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { parse } = require("yaml");
const { findVerifiedRun } = require("./ci-reuse.js");

const repository = "owner/project";
const tree = "a".repeat(40);
const head = "b".repeat(40);
const merge = "c".repeat(40);
const workflow = "d".repeat(40);
const other = "e".repeat(40);
const revision = "f".repeat(40);
const now = Date.parse("2026-12-01T12:00:00Z");

function fixture(event = "pull_request") {
  const run = {
    id: 100,
    event,
    head_repository: { full_name: repository },
    head_branch: event === "pull_request" ? "fix/example" : "main",
    path: ".github/workflows/ci.yml",
    head_sha: head,
    head_commit: { tree_id: event === "pull_request" ? other : tree },
    status: "completed",
    conclusion: "success",
    created_at: new Date(now - 60_000).toISOString(),
  };
  const job = (name, conclusion = "success") => ({ name, conclusion, status: "completed" });
  const checkout = job("Checkout " + (event === "pull_request" ? merge : head));
  const jobs = [
    { ...job("CI inputs"), steps: [checkout] },
    job("Type Check"),
    job("Test (windows-latest, Node 24, 1/5)"),
    job("Commit Attribution", event === "pull_request" ? "success" : "skipped"),
    job("App Scale Diagnostic", "skipped"),
  ];
  const listing = { total_count: jobs.length, jobs };
  const commit = { sha: merge, parents: [{ sha: other }, { sha: head }], tree: { sha: tree } };
  const file = { sha: workflow };
  const get = async (url) => {
    if (url.startsWith("actions/workflows/ci.yml/runs?")) return { workflow_runs: [run] };
    if (url === "commits/" + revision + "/pulls") return [{ head: { sha: head } }];
    if (url === "actions/runs/100/jobs?per_page=100") return listing;
    if (url === "git/commits/" + merge) return commit;
    if (url === "contents/.github/workflows/ci.yml?ref=" + head) return file;
    throw new Error("Unexpected request " + url);
  };
  const options = { repository, tree, workflow, get, now, revision };
  return { options, run, listing, jobs, checkout, file, commit };
}

test("reuses a complete green main run or the tested PR merge, including when its branch differs", async () => {
  for (const event of ["push", "pull_request", "workflow_dispatch", "schedule"]) {
    const { options } = fixture(event);
    assert.equal(await findVerifiedRun(options), 100, event);
  }
});

test("a matching branch tip does not certify a different merge checkout", async () => {
  const { options, run, commit } = fixture();
  run.head_commit.tree_id = tree;
  commit.tree.sha = other;
  assert.equal(await findVerifiedRun(options), undefined);
});

test("a miss checks the current change once instead of opening every unrelated PR run", async () => {
  const { options, run } = fixture();
  const requests = [];
  const get = async (url) => {
    requests.push(url);
    if (url.startsWith("actions/workflows/")) {
      return {
        workflow_runs: Array.from({ length: 10 }, (_, index) => ({ ...run, id: index + 1 })),
      };
    }
    if (url === "commits/" + revision + "/pulls") return [];
    return { jobs: [], total_count: 0 };
  };
  assert.equal(await findVerifiedRun({ ...options, get }), undefined);
  assert.equal(requests.length, 2);
  requests.length = 0;
  assert.equal(await findVerifiedRun({ ...options, get, prHead: other }), undefined);
  assert.equal(requests.length, 1);
});

test("a hit points to the original full run even when a newer run reused it", async () => {
  const { options, run, jobs } = fixture("push");
  const get = async (url) => {
    if (url.startsWith("actions/workflows/")) return { workflow_runs: [{ ...run, id: 101 }, run] };
    if (url === "actions/runs/101/jobs?per_page=100") {
      const reused = jobs.map((job) =>
        job.name === "Type Check" ? { ...job, conclusion: "skipped" } : job,
      );
      return { jobs: reused, total_count: reused.length };
    }
    return options.get(url);
  };
  assert.equal(await findVerifiedRun({ ...options, get }), 100);
});

test("requires a recent complete run by this workflow that executed the tests itself", async () => {
  for (const change of [
    ({ run }) => (run.head_repository.full_name = "fork/project"),
    ({ run }) => (run.path = ".github/workflows/other.yml"),
    ({ run }) => (run.status = "in_progress"),
    ({ run }) => (run.conclusion = "cancelled"),
    ({ run }) => (run.created_at = new Date(now - 86_400_001).toISOString()),
    ({ run }) => (run.created_at = "invalid"),
    ({ listing }) => listing.total_count++,
    ({ jobs }) => (jobs[0].steps = []),
    ({ jobs }) => (jobs[1].conclusion = "skipped"),
    ({ jobs }) => (jobs[2].conclusion = "failure"),
    ({ jobs }) => (jobs[3].conclusion = "skipped"),
    ({ checkout }) => (checkout.conclusion = "skipped"),
    ({ checkout }) => (checkout.name = "Checkout"),
    ({ file }) => (file.sha = other),
    ({ commit }) => (commit.parents[1].sha = other),
    ({ commit }) => (commit.tree.sha = other),
  ]) {
    const f = fixture();
    change(f);
    assert.equal(await findVerifiedRun(f.options), undefined, String(change));
  }
  for (const change of [
    ({ run }) => (run.head_branch = "other"),
    ({ run }) => (run.head_commit.tree_id = other),
    ({ checkout }) => (checkout.name = "Checkout " + other),
  ]) {
    const f = fixture("push");
    change(f);
    assert.equal(await findVerifiedRun(f.options), undefined, String(change));
  }
});

test("every existing job stays reachable on a miss, even if the lookup fails", () => {
  const { jobs } = parse(
    fs.readFileSync(path.join(__dirname, "../.github/workflows/ci.yml"), "utf8"),
  );
  assert.deepEqual(jobs.inputs.permissions, {
    contents: "read",
    actions: "read",
    "pull-requests": "read",
  });
  assert.equal(jobs.inputs.steps[0].name, "Checkout ${{ github.sha }}");
  assert.equal(jobs.inputs.outputs.verified, "${{ steps.previous.outputs.verified }}");
  const check = jobs.inputs.steps.find((step) => step.id === "previous");
  assert.equal(check.run, "node scripts/ci-reuse.js");
  assert.match(
    check.if,
    /github\.run_attempt == '1' && !inputs\.full-suite && !inputs\.app-scale-benchmark/,
  );
  assert.equal(jobs.lint.needs, undefined);
  assert.equal(jobs["commit-attribution"], undefined);
  for (const [id, job] of Object.entries(jobs)) {
    if (["app-scale-benchmark", "inputs", "lint"].includes(id)) continue;
    assert.ok([job.needs].flat().includes("inputs"), id);
    assert.equal(job.if, "${{ !cancelled() && !needs.inputs.outputs.verified }}", id);
  }
});

test("CI is scheduled/manual and no workflow runs automatically on a PR", () => {
  const workflows = path.join(__dirname, "../.github/workflows");
  const ci = parse(fs.readFileSync(path.join(workflows, "ci.yml"), "utf8"));
  assert.deepEqual(Object.keys(ci.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.deepEqual(ci.on.schedule, [{ cron: "17 */4 * * *" }]);
  assert.equal(ci.concurrency["cancel-in-progress"], false);
  assert.equal(ci.on.workflow_dispatch.inputs["full-suite"].type, "boolean");
  const attribution = parse(
    fs.readFileSync(path.join(workflows, "commit-attribution.yml"), "utf8"),
  );
  assert.deepEqual(Object.keys(attribution.on), ["workflow_dispatch"]);
  assert.equal(attribution.on.workflow_dispatch.inputs["pull-request"].required, true);
  const job = attribution.jobs["commit-attribution"];
  assert.equal(job.needs, undefined);
  assert.equal(job.name, "Commit Attribution");
  assert.ok(job.steps.some((step) => step.run?.includes("scripts/check-commit-attribution.js")));
  for (const name of fs.readdirSync(workflows).filter((file) => /\.ya?ml$/.test(file))) {
    const workflow = parse(fs.readFileSync(path.join(workflows, name), "utf8"));
    const triggers =
      typeof workflow.on === "string"
        ? [workflow.on]
        : Array.isArray(workflow.on)
          ? workflow.on
          : Object.keys(workflow.on);
    assert.ok(
      !triggers.includes("pull_request") && !triggers.includes("pull_request_target"),
      name,
    );
  }
  for (const [name, cron] of [
    ["mobile-android.yml", "37 4 * * *"],
    ["mobile-ios.yml", "47 4 * * *"],
  ]) {
    const workflow = parse(fs.readFileSync(path.join(workflows, name), "utf8"));
    assert.deepEqual(Object.keys(workflow.on).sort(), ["schedule", "workflow_dispatch"]);
    assert.deepEqual(workflow.on.schedule, [{ cron }]);
  }
});

test("a scheduled full run may be reused, but a skipped scheduled run never certifies a tree", async () => {
  const f = fixture("schedule");
  // Scheduled runs no longer have a PR attribution job.
  f.jobs.splice(
    f.jobs.findIndex((job) => job.name === "Commit Attribution"),
    1,
  );
  f.listing.total_count = f.jobs.length;
  assert.equal(await findVerifiedRun(f.options), 100);
  f.jobs.find((job) => job.name === "Type Check").conclusion = "skipped";
  assert.equal(await findVerifiedRun(f.options), undefined);
});
