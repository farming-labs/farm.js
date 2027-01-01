import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { cpus, release } from "node:os";
import { createApp as js } from "@farm.js/mini/js";
import { createApp as node } from "@farm.js/mini/node";
import { createApp as rust } from "@farm.js/mini/rust";
import { createApp as blood } from "@farm.js/mini/blood";

const warmups = 12;
const rounds = 48;
const batch = 48;
const compare = process.argv.includes("--compare");
const live = process.argv.includes("--react");
const nodeOnly = live || process.argv.includes("--node");
const writersByName = Object.entries(
  nodeOnly
    ? { JavaScript: js, Node: node }
    : { JavaScript: js, Node: node, Rust: rust, Blood: blood },
);
const host = process.platform + "-" + process.arch;
const size = (file) => statSync(new URL("./dist/" + file, import.meta.url)).size;
const shared = size("config.js") + size("app.js") + size("js-writer.js");
const nodeJs = shared + size("node.js") + size("node-writer.js");
// createHandler and renderFiles load these on first use.
const docs = ["handler.js", "site.js", "response.js", "mcp.js", "markdown.js"];
const report = {
  host: [cpus()[0].model, host, release(), process.version].join(" "),
  bytes: {
    portableJs: shared + size("js.js"),
    nodeJs,
    nodeDocsJs: docs.reduce((total, file) => total + size(file), nodeJs),
    ...(!nodeOnly && {
      rust: size("rust-" + host + ".node"),
      blood: size("blood-" + host + ".node"),
    }),
  },
  warmups,
  rounds,
  batch,
  pages: [],
};

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  const median = (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2;
  const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
  return { median: Number(median.toFixed(2)), p95: Number(p95.toFixed(2)) };
}

async function measure(name, config, body, expected) {
  const page = { metadata: { title: "Writing & editing" }, default: () => body };
  const reference = new TextEncoder().encode(
    config.shell
      ? expected
      : '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Writing &amp; editing</title></head><body>' +
          expected +
          "</body></html>",
  );
  const entries = writersByName.map(([label, create]) => ({ label, create, direct: false }));
  if (compare) {
    for (const [name, create] of writersByName) {
      entries.push({ label: name + " direct", create, direct: true });
    }
  }
  await time(name, page, reference, entries, config);
}

async function time(name, page, reference, entries, config) {
  const writers = [...entries, ...entries].map(({ create, direct }) => ({
    direct,
    app: create(config),
    cpu: [],
    wall: [],
  }));
  for (const { app, direct } of writers) {
    if (!direct) assert.deepEqual(await (await app.renderPage(page)).bytes(), reference);
    assert.deepEqual(Buffer.from(await app.renderDocument(page)), Buffer.from(reference));
  }

  for (let round = 0; round < warmups + rounds; round++) {
    const offset = Math.floor(round / 2) % writers.length;
    const order = writers.slice(offset).concat(writers.slice(0, offset));
    if (round % 2) order.reverse();
    for (const writer of order) {
      let bytes = 0;
      const cpu = process.threadCpuUsage();
      const start = performance.now();
      for (let i = 0; i < batch; i++) {
        if (writer.direct) {
          const result = await writer.app.renderDocument(page);
          bytes += typeof result === "string" ? Buffer.from(result).length : result.byteLength;
        } else {
          const response = await writer.app.renderPage(page);
          bytes += (await response.bytes()).length;
        }
      }
      const wall = performance.now() - start;
      const { user, system } = process.threadCpuUsage(cpu);
      assert.equal(bytes, reference.length * batch);
      if (round >= warmups) {
        writer.cpu.push((user + system) / batch);
        writer.wall.push((wall * 1000) / batch);
      }
    }
  }

  const results = entries.map(({ label }, i) => {
    const first = writers[i];
    const repeat = writers[i + entries.length];
    function summarize(key) {
      const difference = first[key].map((value, n) => Math.abs(value - repeat[key][n]));
      return { ...stats(first[key]), repeat: stats(repeat[key]), noise: stats(difference) };
    }
    return { label, cpu: summarize("cpu"), elapsed: summarize("wall") };
  });
  report.pages.push({ name, bytes: reference.length, results });
}

const line = 'Use <code> & "quotes" in your guide. 雪\n';
const links = Array.from({ length: 128 }, (_, i) => `<a href="/docs/${i}">Guide ${i}</a>`).join("");
const article = "<article>" + "<p>Write &amp; edit a guide.</p>".repeat(320) + "雪</article>";
const template = (title, content) =>
  `<title>${title}</title><nav>${links}</nav><main><h1>${title}</h1>${content}</main>`;
if (live) {
  assert.equal(
    process.env.NODE_ENV,
    "production",
    "Set NODE_ENV=production for the React benchmark.",
  );
  const { createElement: h } = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { createPrerenderTemplate } = await import("../farm/dist/prerender.mjs");
  const shell = template("{{farm:title}}", "{{farm:bodyHtml}}");
  const fill = createPrerenderTemplate({ html: shell });
  const config = { shell, renderer: { renderToString } };
  let renders = 0;
  const page = {
    metadata: { title: "Writing & editing" },
    default() {
      renders++;
      return h("article", null, h("h2", null, "Getting started"), h("p", null, line.repeat(200)));
    },
  };
  const direct = ({ metadata, default: view }) => {
    const title = metadata.title.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
    return Buffer.from(template(title, renderToString(view())));
  };
  const core = ({ metadata, default: view }) =>
    Buffer.from(fill({ ...metadata, bodyHtml: renderToString(view()) }));
  const entries = [
    { label: "React DOM + manual shell", direct: true, create: () => ({ renderDocument: direct }) },
    { label: "React DOM + Core template", direct: true, create: () => ({ renderDocument: core }) },
    { label: "React DOM + Mini", direct: true, create: node },
  ];
  const reference = direct(page);
  renders = 0;
  await time("Live React docs shell", page, reference, entries, config);
  assert.equal(renders, entries.length * 2 * (1 + (warmups + rounds) * batch));
} else {
  const escaped = "Use &lt;code&gt; &amp; &quot;quotes&quot; in your guide. 雪\n";
  for (const [name, lines] of [
    ["Short post", 24],
    ["Prepared HTML", 768],
  ]) {
    const article = "<article>" + ("<p>" + escaped + "</p>").repeat(lines) + "</article>";
    await measure(
      name,
      { renderer: { renderToString: (post) => post.html } },
      { html: article },
      article,
    );
  }
  await measure("Plain text", {}, line.repeat(768), escaped.repeat(768));

  await measure(
    "Shared docs shell",
    {
      shell: template("{{farm:title}}", "{{farm:bodyHtml}}"),
      renderer: { renderToString: (post) => post.html },
    },
    { html: article },
    template("Writing &#38; editing", article),
  );
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const { pages, ...environment } = report;
  console.log(environment);
  const format = ({ median, p95 }) => median + " / " + p95;
  for (const { name, bytes, results } of pages) {
    console.log(name, bytes, "bytes. Median / p95 of batch averages in µs per document.");
    console.table(
      results.map(({ label, cpu, elapsed }) => ({
        label,
        cpu: format(cpu),
        "cpu repeat": format(cpu.repeat),
        "cpu |A-A|": format(cpu.noise),
        elapsed: format(elapsed),
        "elapsed repeat": format(elapsed.repeat),
        "elapsed |A-A|": format(elapsed.noise),
      })),
    );
  }
}
