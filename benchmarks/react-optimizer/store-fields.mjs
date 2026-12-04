// Run after building @farm.js/core and @farm.js/react in an installed workspace.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const workspace = resolve(import.meta.dirname, "../..");
const reactPackage = join(workspace, "packages/farm-react");
const solidModules = join(workspace, "packages/farm-solid/node_modules");
const temp = await mkdtemp(join(tmpdir(), "farm-store-fields-"));
const modules = join(temp, "node_modules");
const require = createRequire(join(temp, "runner.cjs"));
const warmups = 8;
const samples = 40;
const writes = 256;

const reactSource = `
"use compiler";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createStore } from "@farm.js/core/client";
const stock = createStore({count: 0, name: "Apples"});
function Quantity() {
  const value = stock.use("count");
  return <output>{value}</output>;
}
function ProductName() {
  const label = stock.use("name");
  return <span>{label}</span>;
}
const root = createRoot(document.body.appendChild(document.createElement("main")));
flushSync(() => root.render(<><Quantity /><Quantity /><ProductName /></>));
window.writeCount = value => stock.count.set(value);
`;
const solidSource = `
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
const [count, setCount] = createSignal(0);
const [name] = createSignal("Apples");
function Quantity() { return <output>{count()}</output>; }
function ProductName() { return <span>{name()}</span>; }
render(() => <><Quantity /><Quantity /><ProductName /></>, document.body.appendChild(document.createElement("main")));
window.writeCount = setCount;
`;

async function preparePackages() {
  for (const scope of ["@farm.js", "@babel"])
    await mkdir(join(modules, scope), { recursive: true });
  for (const name of ["react", "react-dom", "vite", "@babel/core", "@farm.js/core"]) {
    await symlink(join(reactPackage, "node_modules", name), join(modules, name), "junction");
  }
  for (const name of ["solid-js", "vite-plugin-solid"]) {
    await symlink(join(solidModules, name), join(modules, name), "junction");
  }
  execFileSync("pnpm", ["pack", "--pack-destination", temp], { cwd: reactPackage, stdio: "pipe" });
  const archive = (await readdir(temp)).find((name) => name.endsWith(".tgz"));
  assert.ok(archive);
  const target = join(modules, "@farm.js/react");
  await mkdir(target);
  execFileSync("tar", ["-xzf", join(temp, archive), "--strip-components=1", "-C", target]);
}

async function bundle(variant, staticSiblings) {
  const entry = join(temp, variant + ".jsx");
  const solid = variant === "solid";
  let source = solid ? solidSource : reactSource;
  if (staticSiblings > 0) {
    const siblings = Array.from({ length: staticSiblings }, (_, i) => `<i>Row ${i}</i>`).join("");
    source = source.replace(
      /return (<output>.+?<\/output>);/,
      `return <section>$1${siblings}</section>;`,
    );
  }
  await writeFile(entry, source);
  const { build } = await import(pathToFileURL(require.resolve("vite")));
  const { createFarmRendererPlugin } = require("@farm.js/react/vite");
  const { react } = require("@farm.js/react");
  const plugins = solid
    ? [require("vite-plugin-solid")()]
    : variant === "farm"
      ? createFarmRendererPlugin({
          rendererOptions: react({ compiler: { report: true, compiledRoot: false } }).options,
        })
      : [];
  const result = await build({
    root: temp,
    configFile: false,
    logLevel: "error",
    plugins,
    define: { "process.env.NODE_ENV": '"production"' },
    resolve: { dedupe: ["react", "react-dom", "solid-js"] },
    build: {
      lib: { entry, name: "storeFieldFixture", formats: ["iife"] },
      write: false,
      minify: true,
      rolldownOptions: { output: { codeSplitting: false } },
    },
  });
  if (variant === "farm") {
    const report = JSON.parse(await readFile(join(temp, ".farm/react-compiler.json"), "utf8"));
    assert.deepEqual(report.modules.flatMap((module) => module.compiled).sort(), [
      "ProductName",
      "Quantity",
    ]);
  }
  return [result]
    .flat()
    .flatMap((output) => output.output)
    .find((chunk) => chunk.type === "chunk" && chunk.isEntry).code;
}

async function sample(page) {
  return page.evaluate(async (writes) => {
    const [first, second] = document.querySelectorAll("output");
    const label = document.querySelector("span");
    let count = Number(first.textContent);
    let resolveWrite;
    const observer = new MutationObserver(() => resolveWrite());
    observer.observe(document.querySelector("main"), {
      subtree: true,
      characterData: true,
      childList: true,
    });
    let timer;
    const failed = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Timed out waiting for a store write.")), 10_000);
    });
    const start = performance.now();
    try {
      for (let i = 0; i < writes; i++) {
        const committed = new Promise((resolve) => {
          resolveWrite = resolve;
        });
        window.writeCount(++count);
        await Promise.race([committed, failed]);
        if (
          first.textContent !== String(count) ||
          second.textContent !== String(count) ||
          label.textContent !== "Apples"
        ) {
          throw new Error("The consumers diverged or an unrelated field changed.");
        }
      }
      return (performance.now() - start) / writes;
    } finally {
      clearTimeout(timer);
      observer.disconnect();
    }
  }, writes);
}

async function measure(browser, staticSiblings) {
  const bundles = {};
  for (const variant of ["react", "farm", "solid"])
    bundles[variant] = await bundle(variant, staticSiblings);
  const variants = ["react-A", "farm", "solid", "react-B"];
  const pages = new Map();
  const timings = Object.fromEntries(variants.map((name) => [name, []]));
  for (const variant of variants) {
    const page = await browser.newPage();
    await page.setContent("<!doctype html><body></body>");
    await page.addScriptTag({ content: bundles[variant.startsWith("react-") ? "react" : variant] });
    assert.deepEqual(await page.locator("output").allTextContents(), ["0", "0"]);
    assert.deepEqual(await page.locator("span").allTextContents(), ["Apples"]);
    assert.equal(await page.locator("i").count(), 2 * staticSiblings);
    pages.set(variant, page);
  }
  for (let round = 0; round < warmups + samples; round++) {
    for (let index = 0; index < variants.length; index++) {
      const name = variants[(index + round) % variants.length];
      const value = await sample(pages.get(name));
      if (round >= warmups) timings[name].push(value);
    }
  }
  const results = {};
  for (const [name, times] of Object.entries(timings)) {
    times.sort((a, b) => a - b);
    results[name] = {
      medianMsPerWrite: times[Math.ceil(samples * 0.5) - 1],
      p95MsPerWrite: times[Math.ceil(samples * 0.95) - 1],
    };
  }
  await Promise.all([...pages.values()].map((page) => page.close()));
  return results;
}

let browser;
try {
  await preparePackages();
  browser = await chromium.launch({ executablePath: process.env.FARM_EXPERIMENT_BROWSER_PATH });
  const results = {};
  for (const siblings of [0, 128]) results[siblings] = await measure(browser, siblings);
  console.log(
    JSON.stringify(
      {
        browser: browser.version(),
        node: process.version,
        cpu: cpus()[0].model,
        os: [platform(), release()],
        react: require("react/package.json").version,
        solid: require("solid-js/package.json").version,
        warmups,
        samples,
        writesPerSample: writes,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  try {
    await browser?.close();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
