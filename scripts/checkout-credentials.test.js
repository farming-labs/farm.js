const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { parse } = require("yaml");

const workflows = path.resolve(__dirname, "../.github/workflows");

function inspectCheckouts(source) {
  const unsafe = [];
  let count = 0;
  for (const [job, { steps = [] }] of Object.entries(parse(source).jobs)) {
    for (const [index, step] of steps.entries()) {
      if (!/^actions\/checkout@/i.test(step.uses)) continue;
      count++;
      if (step.with?.["persist-credentials"] !== false) {
        unsafe.push(`${job} step ${index + 1}`);
      }
    }
  }
  return { count, unsafe };
}

test("only a checkout's own inputs can disable credential persistence", () => {
  const result = inspectCheckouts(`
jobs:
  build:
    steps:
      - name: Checkout
        uses: actions/checkout@v7
        with:
          fetch-depth: 0
          # persist-credentials: false
      - uses: actions/checkout@v7
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: actions/checkout@v7
        with:
          persist-credentials: true
        env:
          persist-credentials: false
`);
  assert.deepEqual(result, { count: 4, unsafe: ["build step 1", "build step 2", "build step 4"] });
});

test("every actions/checkout step sets persist-credentials: false", (t) => {
  const unsafe = [];
  let total = 0;
  for (const file of fs.readdirSync(workflows)) {
    if (!/\.ya?ml$/i.test(file)) continue;
    const result = inspectCheckouts(fs.readFileSync(path.join(workflows, file), "utf8"));
    total += result.count;
    unsafe.push(...result.unsafe.map((step) => `${file} ${step}`));
  }
  t.diagnostic(`Checked ${total} checkouts, ${unsafe.length} missing persist-credentials: false`);
  assert.ok(total > 0, "No checkout steps found in .github/workflows");
  assert.deepEqual(unsafe, [], "Set persist-credentials: false under each checkout's with block");
});
