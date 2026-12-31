// @vitest-environment node
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const source = `
import { z } from "zod";
import { createEndpoint, GET as get } from "./src/api/endpoint";
import { cronRoute, type FarmCronContext } from "./src/cron";

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Types<T extends { __types: unknown }> = T["__types"];
function same<_T extends true>(): void {}

// The handler knows context.cron in each form of createEndpoint() and of GET().
cronRoute(createEndpoint(({ context }) => Response.json(context.cron.name)), {
  schedule: "0 2 * * *",
  input: { olderThanDays: 30 },
});
cronRoute(createEndpoint({ query: z.object({ page: z.string() }) }, ({ context, query }) => {
  same<Same<typeof context.cron, FarmCronContext>>();
  return { page: query.page.length, at: context.cron.scheduledAt?.getTime() };
}));
cronRoute(createEndpoint("/api/job", { method: "GET" }, ({ context }) => context.cron.signal));
cronRoute(get(({ context }) => context.cron.input));
cronRoute(get({ query: z.object({ page: z.string() }) }, ({ context }) => context.cron.input));
cronRoute(createEndpoint(({ context }) => {
  // @ts-expect-error not a field of the cron context
  return context.cron.missing;
}));

// Next to the context of its middleware.
const user = async () => ({ user: { id: "1" } });
cronRoute(createEndpoint({ middleware: [user] }, ({ context }) => {
  const id: string = context.user.id;
  // @ts-expect-error not in the context
  context.session;
  return { id, name: context.cron.name };
}));

// The endpoint keeps its types.
const stored = createEndpoint(
  { body: z.object({ count: z.string().transform(Number) }), errors: { GONE: { status: 410, data: z.object({ id: z.string() }) } } },
  ({ body }) => ({ doubled: body.count * 2 }),
);
const wrapped = cronRoute(stored, { schedule: "0 2 * * *" });
same<Same<Types<typeof wrapped>, Types<typeof stored>>>();
const direct = cronRoute(createEndpoint(({ context }) => ({ job: context.cron.name })));
same<Same<Types<typeof direct>["response"], { job: string | undefined }>>();

// A plain handler gets the request.
const plain = cronRoute(async (request) => Response.json(request.headers.get("x-farm-cron-name")));
const answer: Promise<Response> | Response = plain(new Request("https://example.com"));

// Without cronRoute() there is no context.cron, and other context is not made up.
createEndpoint(({ context }) => {
  // @ts-expect-error only cronRoute() adds it
  return context.cron;
});
get(({ context }) => {
  // @ts-expect-error only cronRoute() adds it
  return context.cron;
});
// @ts-expect-error no middleware provides the user
createEndpoint(({ context }: { context: { user: string } }) => context.user);
// @ts-expect-error no middleware provides the user
cronRoute(createEndpoint(({ context }: { context: { user: string; cron: FarmCronContext } }) => context.user));
`;

it("types context.cron in an endpoint handler inside cronRoute()", () => {
  // TypeScript normalizes compiler filenames to forward slashes, including on Windows.
  const filename = path.resolve("cron-context.type-test.ts").replace(/\\/g, "/");
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ["node"],
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) =>
    name === filename
      ? ts.createSourceFile(name, source, languageVersion, true)
      : getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram({ rootNames: [filename], options, host });
  const file = program.getSourceFile(filename);
  const diagnostics = [
    ...program.getSyntacticDiagnostics(file),
    ...program.getSemanticDiagnostics(file),
  ];
  expect(
    ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: () => process.cwd(),
      getNewLine: () => "\n",
    }),
  ).toBe("");
}, 60_000);
