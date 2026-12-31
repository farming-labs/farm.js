// Serves a copy of a renderer example with prefetch(), scrollRestoration() and
// viewTransitions() registered and two pages to navigate between, for
// tests/e2e-renderer-plugins. Like the DevTools compatibility test,
// the copy reuses the example's installed dependencies and leaves the example untouched.
//
//   node tests/e2e-renderer-plugins/serve.mjs <leaf|preact|solid|vue|svelte> <dev|production> <port>
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXAMPLES = {
  leaf: "custom-renderer",
  preact: "preact-renderer",
  solid: "solid-renderer",
  vue: "vue-renderer",
  svelte: "svelte-renderer",
};

const [renderer, server, port] = process.argv.slice(2);
if (
  !Object.hasOwn(EXAMPLES, renderer ?? "") ||
  (server !== "dev" && server !== "production") ||
  !/^\d+$/.test(port ?? "")
) {
  console.error(
    "Usage: node tests/e2e-renderer-plugins/serve.mjs <leaf|preact|solid|vue|svelte> <dev|production> <port>",
  );
  process.exit(2);
}

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const example = path.join(workspace, "examples", EXAMPLES[renderer]);

// A long page with an intent link below the fold and a viewport link further down, and a short
// page to navigate to. Plain anchors: the plugins exist for links that are not core `Link`s.
// The view-transition link carries core's per-navigation `viewTransition` option, so the test
// can prove the plugin and core do not start two transitions for one navigation; the hash link
// cancels an in-flight navigation.
const LONG_PAGE = `<main>
  <h1 id="probe-title">Plugin probe</h1>
  <div style="height: 3000px"></div>
  <a id="probe-link" href="/plugin-probe/target">Go to target</a>
  <a id="probe-vt-link" data-view-transition="true" href="/plugin-probe/target">Go with core view transition</a>
  <a id="probe-hash-link" href="#probe-title">Same-page hash link</a>
  <div style="height: 1500px"></div>
  <a id="probe-viewport" data-farm-prefetch="viewport" href="/plugin-probe/target?via=viewport">Viewport link</a>
</main>
`;
const TARGET_PAGE = `<main>
  <h1 id="probe-target">Probe target</h1>
  <a id="probe-back" href="/plugin-probe">Back to probe</a>
</main>
`;

function component(markup) {
  const body = markup
    .trimEnd()
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
  return `export default function Page() {\n  return (\n${body}\n  );\n}\n`;
}

const PAGE_FILES = {
  leaf: (markup) => ["page.leaf", markup],
  preact: (markup) => ["page.tsx", component(markup)],
  solid: (markup) => ["page.tsx", component(markup)],
  vue: (markup) => ["page.vue", `<template>\n${markup}</template>\n`],
  svelte: (markup) => ["page.svelte", markup],
};

// A page that does not hydrate and one that does, each with `<style>` blocks of its own and in a
// component it renders, for component-styles.spec.ts.
const STYLED_PAGE_FILES = {
  vue: {
    "page.vue": `<script setup>
import Card from "./Card.vue";
</script>
<template><main><h1 id="styled-page" class="title">Styled page</h1><Card /></main></template>
<style scoped>.title { padding-top: 7px; }</style>
`,
    "Card.vue": `<template><p id="styled-card" class="card">Card</p></template>
<style scoped>.card { padding-top: 7px; }</style>
`,
    "live/page.vue": `<script>
export const hydrate = true;
</script>
<script setup>
import { ref } from "vue";
import LiveCard from "./LiveCard.vue";
const count = ref(0);
</script>
<template><main><button id="styled-count" class="count" @click="count++">{{ count }}</button><LiveCard /></main></template>
<style scoped>.count { padding-top: 7px; }</style>
`,
    "live/LiveCard.vue": `<template><p id="live-card" class="card">Card</p></template>
<style scoped>.card { padding-top: 7px; }</style>
`,
  },
  svelte: {
    "page.svelte": `<script>
  import Card from "./Card.svelte";
</script>
<main><h1 id="styled-page" class="title">Styled page</h1><Card /></main>
<style>.title { padding-top: 7px; }</style>
`,
    "Card.svelte": `<p id="styled-card" class="card">Card</p>
<style>.card { padding-top: 7px; }</style>
`,
    "live/page.svelte": `<script module>
  export const hydrate = true;
</script>
<script>
  import LiveCard from "./LiveCard.svelte";
  let count = $state(0);
</script>
<main><button id="styled-count" class="count" onclick={() => count++}>{count}</button><LiveCard /></main>
<style>.count { padding-top: 7px; }</style>
`,
    "live/LiveCard.svelte": `<p id="live-card" class="card">Card</p>
<style>.card { padding-top: 7px; }</style>
`,
  },
};

// A component that a page which hydrates and one the server renders both show.
const SHARED_PAGE_FILES = {
  preact: {
    "Card.tsx": `export const Card = () => <p id="shared-card">Card</p>;
`,
    "page.tsx": `import { Card } from "./Card";
export default function Page() { return <main><Card /></main>; }
`,
    "live/page.tsx": `"use client";
import { useState } from "preact/hooks";
import { Card } from "../Card";
export default function Page() {
  const [count, setCount] = useState(0);
  return <main><button id="shared-count" onClick={() => setCount(count + 1)}>{count}</button><Card /></main>;
}
`,
  },
  solid: {
    "Card.tsx": `export const Card = () => <p id="shared-card">Card</p>;
`,
    "page.tsx": `import { Card } from "./Card";
export default function Page() { return <main><Card /></main>; }
`,
    "live/page.tsx": `"use client";
import { createSignal } from "solid-js";
import { Card } from "../Card";
export default function Page() {
  const [count, setCount] = createSignal(0);
  return <main><button id="shared-count" onClick={() => setCount(count() + 1)}>{count()}</button><Card /></main>;
}
`,
  },
  vue: {
    "Card.vue": `<template><p id="shared-card">Card</p></template>
`,
    "page.vue": `<script setup>
import Card from "./Card.vue";
</script>
<template><main><Card /></main></template>
`,
    "live/page.vue": `<script>
export const hydrate = true;
</script>
<script setup>
import { ref } from "vue";
import Card from "../Card.vue";
const count = ref(0);
</script>
<template><main><button id="shared-count" @click="count++">{{ count }}</button><Card /></main></template>
`,
  },
  svelte: {
    "Card.svelte": `<p id="shared-card">Card</p>
`,
    "page.svelte": `<script>
  import Card from "./Card.svelte";
</script>
<main><Card /></main>
`,
    "live/page.svelte": `<script module>
  export const hydrate = true;
</script>
<script>
  import Card from "../Card.svelte";
  let count = $state(0);
</script>
<main><button id="shared-count" onclick={() => count++}>{count}</button><Card /></main>
`,
  },
};

// A layout below the example's root layout, around pages that do not hydrate, for
// nested-layout.spec.ts.
const NESTED_PAGE_FILES = {
  "layout.tsx": `export default function Layout(props: any) {
  return (
    <main>
      <a id="nested-one" href="/nested-page/one">One</a>
      <a id="nested-two" href="/nested-page/two">Two</a>
      {props.children}
    </main>
  );
}
`,
  "one/page.tsx": component('<h1 id="nested-title">One</h1>'),
  "two/page.tsx": component('<h1 id="nested-title">Two</h1>'),
};

// A layout and pages that write their own head tags, for head-tags.spec.ts. The layout is the
// server's below head-page, and runs in the browser below head-layout.
const LIVE = `<script module>export const hydrate = true;</script>
`;
const headPageFiles = (directory, layout = "") => ({
  "layout.svelte": `${layout}<script>let { children } = $props();</script>
<svelte:head><meta name="author" content="layout" /></svelte:head>
${["one", "two", "styled", "live"].map((page) => `<a id="head-${page}" href="/${directory}/${page}">${page}</a>`).join("\n")}
{@render children()}
`,
  "one/page.svelte": `<svelte:head><meta name="keywords" content="one" /></svelte:head>
<h1 id="head-title">One</h1>
`,
  "two/page.svelte": `<svelte:head><meta name="keywords" content="two" /></svelte:head>
<h1 id="head-title">Two</h1>
`,
  // The app's globals.css sets the width too.
  "styled/page.svelte": `<svelte:head>
  <link rel="stylesheet" href="data:text/css,body%7Bmin-width:12px%7D" />
  <script>window.headScripts = (window.headScripts || 0) + 1;</script>
</svelte:head>
<h1 id="head-title">Styled</h1>
`,
  "live/page.svelte": `${LIVE}<script>let count = $state(0);</script>
<svelte:head>
  <link rel="stylesheet" href="data:text/css,body%7Bmin-width:34px%7D" />
  <meta name="keywords" content="live {count}" />
</svelte:head>
<h1 id="head-title">Live</h1>
<button id="head-count" onclick={() => count++}>{count}</button>
`,
});

// A layout with slots, for route-slots.spec.ts: one that the server renders on one page and the browser
// runs on the next, and one that shows the same page beside both. The layout hydrates in slot-live.
const slotLinks = (route) =>
  `<a id="slot-one" href="/${route}/one">One</a><a id="slot-two" href="/${route}/two">Two</a>`;
const SLOT_FIXTURES = {
  preact: {
    counter: (id, label) => `"use client";
import { useState } from "preact/hooks";
export default function Page() {
  const [count, setCount] = useState(0);
  return <button id="${id}" onClick={() => setCount(count + 1)}>${label} {count}</button>;
}
`,
    layout: (
      route,
      live,
    ) => `${live ? '"use client";\n' : ""}import { useState } from "preact/hooks";
export default function Layout(props: any) {
  const [count, setCount] = useState(0);
  return (
    <main>
      ${slotLinks(route)}
      <button id="slot-layout" onClick={() => setCount(count + 1)}>{count}</button>
      <aside id="side">{props.side}</aside>
      <aside id="tools">{props.tools}</aside>
      {props.children}
    </main>
  );
}
`,
  },
  solid: {
    counter: (id, label) => `"use client";
import { createSignal } from "solid-js";
export default function Page() {
  const [count, setCount] = createSignal(0);
  return <button id="${id}" onClick={() => setCount(count() + 1)}>${label} {count()}</button>;
}
`,
    layout: (
      route,
      live,
    ) => `${live ? '"use client";\n' : ""}import { createSignal } from "solid-js";
export default function Layout(props: any) {
  const [count, setCount] = createSignal(0);
  return (
    <main>
      ${slotLinks(route)}
      <button id="slot-layout" onClick={() => setCount(count() + 1)}>{count()}</button>
      <aside id="side">{props.side}</aside>
      <aside id="tools">{props.tools}</aside>
      {props.children}
    </main>
  );
}
`,
  },
  vue: {
    counter: (id, label) => `<script>
export const hydrate = true;
</script>
<script setup>
import { ref } from "vue";
const count = ref(0);
</script>
<template><button id="${id}" @click="count++">${label} {{ count }}</button></template>
`,
    layout: (route, live) => `<script>
export const hydrate = ${live};
</script>
<script setup>
import { ref } from "vue";
const count = ref(0);
</script>
<template>
  <main>
    ${slotLinks(route)}
    <button id="slot-layout" @click="count++">{{ count }}</button>
    <aside id="side"><slot name="side" /></aside>
    <aside id="tools"><slot name="tools" /></aside>
    <slot />
  </main>
</template>
`,
  },
  svelte: {
    counter: (id, label) => `<script module>
  export const hydrate = true;
</script>
<script>
  let count = $state(0);
</script>
<button id="${id}" onclick={() => count++}>${label} {count}</button>
`,
    layout: (route, live) => `<script module>
  export const hydrate = ${live};
</script>
<script>
  let { side, tools, children } = $props();
  let count = $state(0);
</script>
<main>
  ${slotLinks(route)}
  <button id="slot-layout" onclick={() => count++}>{count}</button>
  <aside id="side">{@render side?.()}</aside>
  <aside id="tools">{@render tools?.()}</aside>
  {@render children()}
</main>
`,
  },
};

function slotPageFiles(route) {
  const fixture = SLOT_FIXTURES[renderer];
  if (!fixture) return {};
  const page = (markup) => PAGE_FILES[renderer](`${markup}\n`)[1];
  const extension = path.extname(PAGE_FILES[renderer]("")[0]);
  return {
    [`layout${extension}`]: fixture.layout(route, route === "slot-live"),
    [`one/page${extension}`]: page('<h1 id="slot-page">One</h1>'),
    [`two/page${extension}`]: page('<h1 id="slot-page">Two</h1>'),
    [`@side/one/page${extension}`]: page("<p>side one</p>"),
    [`@side/two/page${extension}`]: fixture.counter("slot-count", "side two"),
    [`@tools/default${extension}`]: fixture.counter("slot-tools", "tools"),
  };
}

// A page that waits for its data while it renders, on the server and again in the browser.
const WAITING_PAGE_FILES = {
  vue: {
    "page.vue": `<script lang="ts">
export const hydrate = true;
export default {};
</script>

<script setup lang="ts">
import { onMounted, ref } from "vue";

const count = ref(0);
const mounted = ref(false);
onMounted(() => (mounted.value = true));
const name = await new Promise<string>((resolve) => setTimeout(resolve, 100, "Data"));
</script>

<template>
  <button id="waiting-count" type="button" :data-mounted="mounted" @click="count += 1">{{ name }} {{ count }}</button>
</template>
`,
  },
};

// Server pages whose <Suspense> content arrives after the rest of the page, for every request.
const STREAMED_PAGE_SOURCES = {
  preact: (route, name, next) => `import { Suspense } from "preact/compat";

export const dynamic = "force-dynamic";
let data: { ready: boolean; promise: Promise<void> } | undefined;

function Data() {
  if (!data) {
    const wait = { ready: false, promise: Promise.resolve() };
    wait.promise = new Promise((resolve) => setTimeout(resolve, 200)).then(() => {
      wait.ready = true;
    });
    data = wait;
  }
  if (!data.ready) throw data.promise;
  data = undefined;
  return <b id="streamed-data">${name} data</b>;
}

export default function StreamedPage() {
  return (
    <main>
      <Suspense fallback={<i>Loading</i>}>
        <Data />
      </Suspense>
      <a id="streamed-next" href="/${route}/${next}">
        ${next}
      </a>
    </main>
  );
}
`,
  solid: (route, name, next) => `import { createResource, Suspense } from "solid-js";

export const dynamic = "force-dynamic";
const load = () => new Promise<string>((resolve) => setTimeout(resolve, 200, "${name} data"));

function Data() {
  const [data] = createResource(load);
  return <b id="streamed-data">{data()}</b>;
}

export default function StreamedPage() {
  return (
    <main>
      <Suspense fallback={<i>Loading</i>}>
        <Data />
      </Suspense>
      <a id="streamed-next" href="/${route}/${next}">
        ${next}
      </a>
    </main>
  );
}
`,
};

function streamedPageFiles(route, files) {
  const source = STREAMED_PAGE_SOURCES[renderer];
  if (!source) return {};
  return {
    ...files,
    "one/page.tsx": source(route, "one", "two"),
    "two/page.tsx": source(route, "two", "one"),
  };
}

// A layout the browser keeps, with a counter that shows its state.
const STREAMED_LAYOUT = {
  "layout.tsx": `"use client";
${
  renderer === "solid"
    ? 'import { createSignal as useState } from "solid-js";'
    : 'import { useState } from "preact/hooks";'
}

export default function StreamedLayout(props: any) {
  const [count, setCount] = useState(0);
  return (
    <section>
      <button id="streamed-count" type="button" onClick={() => setCount((value: number) => value + 1)}>
        {${renderer === "solid" ? "count()" : "count"}}
      </button>
      {props.children}
    </section>
  );
}
`,
};

// Interactive pages that wait for data on the server only: in the browser it is already there, so
// the page hydrates at once.
const streamedClientPage = (name, next) => `"use client";

import { Suspense } from "preact/compat";
import { useState } from "preact/hooks";

export const dynamic = "force-dynamic";
let ready = typeof window !== "undefined";

function Data() {
  if (!ready) {
    throw new Promise((resolve) => setTimeout(resolve, 200)).then(() => {
      ready = true;
    });
  }
  if (typeof window === "undefined") ready = false;
  return <b id="streamed-data">${name} data</b>;
}

export default function StreamedClientPage() {
  const [count, setCount] = useState(0);
  return (
    <>
      <Suspense fallback={<i>Loading</i>}>
        <Data />
      </Suspense>
      <button id="streamed-count" type="button" onClick={() => setCount((value) => value + 1)}>
        {count}
      </button>
      <a id="streamed-next" href="/streamed-client/${next}">
        ${next}
      </a>
    </>
  );
}
`;

// A page that waits for its data with a loading file as its only boundary, and an interactive page
// below the same file.
function loadingPageFiles() {
  const markup =
    '<main><h1 id="loading-title">Slow page</h1><a id="to-live" href="/loading-page/live">Live</a></main>';
  const slowPage = {
    preact: `export const dynamic = "force-dynamic";
let wait: { ready: boolean; promise: Promise<void> } | undefined;

export default function SlowPage() {
  if (!wait) {
    const next = { ready: false, promise: Promise.resolve() };
    next.promise = new Promise((resolve) => setTimeout(resolve, 200)).then(() => {
      next.ready = true;
    });
    wait = next;
  }
  if (!wait.ready) throw wait.promise;
  wait = undefined;
  return ${markup.replace("Slow page", "Slow page loaded")};
}
`,
    solid: `import { createResource } from "solid-js";

export const dynamic = "force-dynamic";
const load = () => new Promise<string>((resolve) => setTimeout(resolve, 200, "loaded"));

export default function SlowPage() {
  const [data] = createResource(load);
  return ${markup.replace("Slow page", "Slow page {data()}")};
}
`,
  }[renderer];
  if (!SLOT_FIXTURES[renderer]) return {};
  const [file, plainPage] = PAGE_FILES[renderer](markup.replace("Slow page", "Slow page loaded"));
  const extension = path.extname(file);
  return {
    [`loading${extension}`]: PAGE_FILES[renderer]('<p id="loading-state">Loading the page</p>')[1],
    [`page${extension}`]: slowPage ?? plainPage,
    [`live/page${extension}`]: SLOT_FIXTURES[renderer].counter("loading-count", "live"),
  };
}

// Server pages that call notFound() or redirect() after their data arrived, when the response has
// started.
const LATE_PAGE_SOURCES = {
  preact: (call) => `import { ${call.split("(")[0]} } from "@farm.js/core";
import { Suspense } from "preact/compat";

export const dynamic = "force-dynamic";
let wait: { ready: boolean; promise: Promise<void> } | undefined;

function Data() {
  if (!wait) {
    const next = { ready: false, promise: Promise.resolve() };
    next.promise = new Promise((resolve) => setTimeout(resolve, 200)).then(() => {
      next.ready = true;
    });
    wait = next;
  }
  if (!wait.ready) throw wait.promise;
  wait = undefined;
  ${call};
  return null;
}

export default function LatePage() {
  return <main id="late-page"><Suspense fallback={<i>Loading</i>}><Data /></Suspense></main>;
}
`,
  solid: (call) => `import { ${call.split("(")[0]} } from "@farm.js/core";
import { createResource, Suspense } from "solid-js";

export const dynamic = "force-dynamic";
const load = () => new Promise<boolean>((resolve) => setTimeout(resolve, 200, true));

function Answer(props: { ready?: boolean }) {
  if (props.ready) ${call};
  return null;
}

function Data() {
  const [ready] = createResource(load);
  return <Answer ready={ready()} />;
}

export default function LatePage() {
  return <main id="late-page"><Suspense fallback={<i>Loading</i>}><Data /></Suspense></main>;
}
`,
  vue: (call) => `<script lang="ts">
export const dynamic = "force-dynamic";
export default {};
</script>

<script setup lang="ts">
import { ${call.split("(")[0]} } from "@farm.js/core";

await new Promise((resolve) => setTimeout(resolve, 200));
${call};
</script>

<template><main id="late-page"></main></template>
`,
};

function latePageFiles() {
  const source = LATE_PAGE_SOURCES[renderer];
  if (!source) return {};
  const [file] = PAGE_FILES[renderer]("");
  return {
    [`missing/${file}`]: source("notFound()"),
    [`moved/${file}`]: source('redirect("/shared-page?from=late")'),
  };
}

const link = (source, target) =>
  symlink(source, target, process.platform === "win32" ? "junction" : "dir");

async function createApp(root) {
  for (const name of ["src", "public", "package.json", "tsconfig.json"]) {
    const source = path.join(example, name);
    if (existsSync(source)) await cp(source, path.join(root, name), { recursive: true });
  }
  // The repository's .gitignore keeps build output out of Tailwind's source scan in the example;
  // outside the repository the copy needs its own.
  await writeFile(path.join(root, ".gitignore"), ".farm\nnode_modules\n");

  const manifest = JSON.parse(await readFile(path.join(example, "package.json"), "utf8"));
  const dependencies = [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ];
  for (const name of dependencies) {
    const target = path.join(root, "node_modules", name);
    await mkdir(path.dirname(target), { recursive: true });
    await link(await realpath(path.join(example, "node_modules", name)), target);
  }
  for (const name of ["prefetch", "scroll-restoration", "view-transitions"]) {
    const target = path.join(root, "node_modules", "@farm.js", name);
    await mkdir(path.dirname(target), { recursive: true });
    await link(path.join(workspace, "packages", `farm-${name}`), target);
  }

  await cp(path.join(example, "farm.config.ts"), path.join(root, "farm.example.config.ts"));
  await writeFile(
    path.join(root, "farm.config.ts"),
    `import { prefetch } from "@farm.js/prefetch";
import { scrollRestoration } from "@farm.js/scroll-restoration";
import { viewTransitions } from "@farm.js/view-transitions";
import config from "./farm.example.config";

// The example's config with all three plugins. Its packages link into the workspace, which Vite only
// serves from outside the copy when allowed.
export default {
  ...config,
  plugins: [...(config.plugins ?? []), prefetch(), scrollRestoration(), viewTransitions()],
  vite: {
    ...config.vite,
    server: {
      ...config.vite?.server,
      // A style can reach the browser before the watcher's 50 ms throttle ends.
      // Report each completed save so the next edit and the restore both reach Vite.
      watch: {
        ...config.vite?.server?.watch,
        awaitWriteFinish: { stabilityThreshold: 10, pollInterval: 10 },
      },
      fs: { ...config.vite?.server?.fs, allow: [${JSON.stringify(root)}, ${JSON.stringify(workspace)}] },
    },
  },
};
`,
  );

  for (const [route, markup] of [
    ["plugin-probe", LONG_PAGE],
    ["plugin-probe/target", TARGET_PAGE],
  ]) {
    const [file, source] = PAGE_FILES[renderer](markup);
    const directory = path.join(root, "src", "app", route);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, file), source);
  }

  for (const [route, files] of [
    ["styled-page", STYLED_PAGE_FILES[renderer]],
    ["shared-page", SHARED_PAGE_FILES[renderer]],
    ["slot-page", slotPageFiles("slot-page")],
    ["slot-live", slotPageFiles("slot-live")],
    ["waiting-page", WAITING_PAGE_FILES[renderer]],
    ["loading-page", loadingPageFiles()],
    ["late-page", latePageFiles()],
    ["streamed-page", streamedPageFiles("streamed-page")],
    ["streamed-live", streamedPageFiles("streamed-live", STREAMED_LAYOUT)],
    [
      "streamed-client",
      renderer === "preact"
        ? {
            "one/page.tsx": streamedClientPage("one", "two"),
            "two/page.tsx": streamedClientPage("two", "one"),
          }
        : {},
    ],
    ["nested-page", renderer === "preact" || renderer === "solid" ? NESTED_PAGE_FILES : {}],
    ["head-page", renderer === "svelte" ? headPageFiles("head-page") : {}],
    ["head-layout", renderer === "svelte" ? headPageFiles("head-layout", LIVE) : {}],
  ]) {
    for (const [file, source] of Object.entries(files ?? {})) {
      const target = path.join(root, "src", "app", route, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, source);
    }
  }
}

const farm = path.join(workspace, "packages", "farm-cli", "bin", "farm.js");
const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), `farm-renderer-plugins-${renderer}-${server}-`)),
);
let child = null;
let stopping = false;

function run(args, env = {}) {
  child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, FARM_TELEMETRY_DISABLED: "1", FARM_SKIP_NPM_INSTALL: "1", ...env },
    stdio: "inherit",
  });
  return child;
}

async function stop(code) {
  if (stopping) return;
  stopping = true;
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  process.exit(code);
}

process.once("SIGTERM", () => void stop(0));
process.once("SIGINT", () => void stop(0));

try {
  await createApp(root);
  if (server === "production") {
    const [code] = await once(run([farm, "build", "--preset", "node-server"]), "exit");
    if (code !== 0) throw new Error(`farm build exited with ${code}`);
    run([path.join(root, ".farm", ".output", "server", "index.mjs")], {
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: port,
    });
  } else {
    run([farm, "dev", "--host", "127.0.0.1", "--port", port]);
  }
  const [code] = await once(child, "exit");
  if (!stopping) await stop(code ?? 1);
} catch (error) {
  if (!stopping) {
    console.error(error);
    await stop(1);
  }
}
