import { PassThrough, Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { generateSsrEntry } from "./ssr.js";

const context = {
  srcDir: "src",
  outDir: "dist",
  basePath: "/",
  actionsEnabled: false,
  serverActions: { allowedOrigins: [], bodySizeLimit: 500_000 },
  deploymentId: "test",
  debug: false,
};
const entry = generateSsrEntry(context);
// Execute the emitted implementation, not a second copy of the algorithm.
const start = entry.indexOf("function injectBeforeStream(");
const end = entry.indexOf("/** Collect Node stream", start);
type Inject = (marker: string, tag: string) => TransformStream<Uint8Array | string, Uint8Array>;
// Node searches with Buffer.indexOf; a Workers runtime has no Buffer and uses the byte loop.
const inject = new Function("Buffer", `${entry.slice(start, end)}; return injectBeforeStream;`)(
  Buffer,
) as Inject;
const injectWithoutBuffer = new Function(
  "Buffer",
  `${entry.slice(start, end)}; return injectBeforeStream;`,
)(undefined) as Inject;
const encoder = new TextEncoder();

async function run(
  chunks: Array<Uint8Array | string>,
  marker: string,
  tag: string,
  injector: Inject = inject,
) {
  const source = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Uint8Array(
    await new Response(source.pipeThrough(injector(marker, tag))).arrayBuffer(),
  );
}

describe.each([
  ["Buffer.indexOf", inject],
  ["the byte loop", injectWithoutBuffer],
])("searching with %s", (_name, injector) => {
  it.each(["</head>", "</body></html>"])("preserves every byte split around %s", async (marker) => {
    const input = `🍀<html><head>café 漢字</head><body>🍀 café 漢字</body></html>🍀`;
    const bytes = encoder.encode(input);
    const expected = encoder.encode(input.replace(marker, `<insert>é🍀</insert>${marker}`));
    for (let i = 0; i <= bytes.length; i++) {
      expect(
        await run(
          [bytes.slice(0, i), new Uint8Array(), bytes.slice(i)],
          marker,
          "<insert>é🍀</insert>",
          injector,
        ),
      ).toEqual(expected);
    }
    expect(
      await run(
        Array.from(bytes, (byte) => new Uint8Array([byte])),
        marker,
        "<insert>é🍀</insert>",
        injector,
      ),
    ).toEqual(expected);
  });
});

it("preserves bytes when disabled or the marker is absent, including invalid UTF-8", async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0xff, 0xf0, 0x80]);
  expect(await run([bytes], "</head>", "x")).toEqual(bytes);
  expect(await run([bytes], "</head>", "")).toEqual(bytes);
  expect(await run([], "</head>", "x")).toEqual(new Uint8Array());
});

it("injects only once and handles marker-only and string chunks", async () => {
  expect(await run(["</head>", "🍀</head>"], "</head>", "x")).toEqual(
    encoder.encode("x</head>🍀</head>"),
  );
});

it("sends the tag with the text around it, and holds back only what may begin the marker", async () => {
  // Every chunk is a write of its own on the socket, and a flush of the compressed page.
  const chunks = async (input: string[], injector: Inject) => {
    const source = new ReadableStream({
      start(controller) {
        for (const chunk of input) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const sent: string[] = [];
    const reader = source.pipeThrough(injector("</body></html>", "<script></script>")).getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      sent.push(new TextDecoder().decode(next.value));
    }
    return sent;
  };
  for (const injector of [inject, injectWithoutBuffer]) {
    await expect(chunks(["<main>a</main>", "</body></html>"], injector)).resolves.toEqual([
      "<main>a</main>",
      "<script></script></body></html>",
    ]);
    await expect(chunks(["<p>a</p></bo", "ld></body></ht", "ml>"], injector)).resolves.toEqual([
      "<p>a</p>",
      "</bold>",
      "<script></script></body></html>",
    ]);
  }
});

it("emits a chunk before EOF and propagates cancellation", async () => {
  const cancel = vi.fn();
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode("x".repeat(1024)));
    },
    cancel,
  });
  const reader = source.pipeThrough(inject("</head>", "x")).getReader();
  const first = await reader.read();
  expect(first.value?.length).toBe(1024);
  await reader.cancel("navigation cancelled");
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith("navigation cancelled"));
});

it("writes the script that starts the browser entry with the shell, not at the end", () => {
  // The build replaces this call, and only the call.
  expect(entry).toContain("= await import.meta.viteRsc.loadBootstrapScriptContent('index');");
  expect(entry.match(/bootstrapScriptContent: bootstrap/g)).toHaveLength(1);
  expect(entry).not.toContain("</body></html>");
  // The head's tags still go in as the shell passes.
  expect(entry).toContain("injectBeforeStream('</head>', tag)");
});

it("leaves a server component's error to the RSC render's log in development only", () => {
  const onError = (code: string, error: unknown) => {
    const helpers = code.slice(
      code.indexOf("function isFarmNavigationError(error) {"),
      code.indexOf("const CLIENT_ENTRY_STYLESHEETS"),
    );
    const start = code.indexOf("      onError(error) {");
    const handler = code.slice(start, code.indexOf("\n      },", start) + 8);
    const log = vi.fn();
    new Function("passThrough", "console", "error", `${helpers}; ({${handler}}).onError(error);`)(
      { destroyed: false },
      { error: log },
      error,
    );
    return log.mock.calls.length;
  };
  const development = generateSsrEntry({ ...context, development: true });
  const copied = Object.assign(new Error("server component"), { environmentName: "Server" });
  expect(onError(development, copied)).toBe(0);
  expect(onError(development, new Error("client component"))).toBe(1);
  expect(onError(entry, copied)).toBe(1);
});

it("survives a client that leaves right after the response asked for more", async () => {
  const start = entry.indexOf("const passThrough = new PassThrough(");
  const create = new Function(
    "PassThrough",
    `${entry.slice(start, entry.indexOf("});", start) + 3)} return passThrough;`,
  ) as (stream: typeof PassThrough) => PassThrough;
  // Node throws from a timer tick, which only this event hears of.
  const listeners = process.listeners("uncaughtException");
  const uncaught = vi.fn();
  process.removeAllListeners("uncaughtException").on("uncaughtException", uncaught);
  try {
    const stream = create(PassThrough);
    for (let chunk = 0; chunk < 6; chunk++) stream.write(Buffer.alloc(40_000));
    const reader = Readable.toWeb(stream).getReader();
    await reader.read();
    await reader.read();
    void reader.read();
    await reader.cancel();
    await new Promise((resolve) => setImmediate(resolve));
    expect(stream.destroyed).toBe(true);
    expect(uncaught).not.toHaveBeenCalled();
  } finally {
    process.removeAllListeners("uncaughtException");
    for (const listener of listeners) process.on("uncaughtException", listener);
  }
});
