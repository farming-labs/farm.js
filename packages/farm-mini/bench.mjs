import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { cpus, release } from "node:os";
import { createFarmApp as js } from "@farm.js/mini/js";
import { createFarmApp as rust } from "@farm.js/mini/rust";
import { createFarmApp as blood } from "@farm.js/mini/blood";

const warmups = 12;
const rounds = 48;
const batch = 48;
const compare = process.argv.includes("--compare");
const host = process.platform + "-" + process.arch;
const size = (file) => statSync(new URL("./dist/" + file, import.meta.url)).size;
const report = {
  host: [cpus()[0].model, host, release(), process.version].join(" "),
  bytes: {
    portableJs: size("config.js") + size("app.js") + size("js.js"),
    rust: size("rust-" + host + ".node"),
    blood: size("blood-" + host + ".node"),
  },
  warmups,
  rounds,
  batch,
  pages: [],
};

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const percentile = (p) => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(2));
  return { median: percentile(0.5), p95: percentile(0.95) };
}

async function measure(name, config, body, expected) {
  const page = { metadata: { title: "Writing & editing" }, default: () => body };
  const reference = new TextEncoder().encode(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Writing &amp; editing</title></head><body>' +
      expected +
      "</body></html>",
  );
  const writersByName = Object.entries({ JavaScript: js, Rust: rust, Blood: blood });
  const entries = writersByName.map(([label, create]) => ({ label, create, direct: false }));
  if (compare) {
    for (const [name, create] of writersByName) {
      entries.push({ label: name + " direct", create, direct: true });
    }
  }
  const writers = [...entries, ...entries].map(({ create, direct }) => ({
    direct,
    app: create(config),
    cpu: [],
    wall: [],
  }));
  for (const { app } of writers) {
    assert.deepEqual(await (await app.renderPage(page)).bytes(), reference);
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
