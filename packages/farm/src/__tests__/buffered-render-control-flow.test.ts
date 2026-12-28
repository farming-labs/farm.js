// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { notFound, redirect } from "../navigation-errors";
import { onFarmEvent, type FarmEvent } from "../observability";
import { ServerRenderer } from "../server/renderer";

/**
 * The buffered render (the anonymous check behind a page's Markdown source, a renderer without
 * streaming, a static-shell capture) hands a redirect(), notFound() or thrown Response to the
 * page's catch, which answers the request with it. As on the streaming render and in
 * production, none of them is a render error: a `render.error` subscriber such as the Sentry
 * plugin would otherwise record every redirect as an exception.
 */

const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected a throw");
}

function createRenderer(thrown: unknown) {
  const config = { root: "/test", srcDir: "src", outDir: "dist", basePath: "/" };
  const renderer = new ServerRenderer(config as any, {} as any) as any;
  renderer.rendererRuntime = {
    createElement: (component: unknown, props: unknown) => ({ component, props }),
    renderToString: async () => {
      throw thrown;
    },
  };
  renderer.routeManager = {
    generateClientManifest: () => ({ routes: [], layouts: [], slots: [] }),
  };
  return renderer;
}

function fakeRes() {
  return {
    headersSent: false,
    writableEnded: false,
    statusCode: 200,
    setHeader() {},
    getHeader() {},
    removeHeader() {},
    write: () => true,
    end() {},
  };
}

async function renderErrorsFor(thrown: unknown): Promise<FarmEvent[]> {
  const events: FarmEvent[] = [];
  stops.push(onFarmEvent((event) => void events.push(event)));
  await expect(
    createRenderer(thrown).renderBufferedSSR(
      {},
      { url: "/dashboard", method: "GET", headers: {} },
      fakeRes(),
      undefined,
      { observabilityRoute: "/dashboard" },
    ),
  ).rejects.toBe(thrown);
  return events.filter((event) => event.type === "render.error");
}

describe("buffered render control flow", () => {
  it("reports no render error for a redirect(), a notFound() or a thrown Response", async () => {
    for (const thrown of [
      thrownBy(() => redirect("/login")),
      thrownBy(() => notFound()),
      new Response(null, { status: 401, headers: { "www-authenticate": "Bearer" } }),
    ]) {
      expect(await renderErrorsFor(thrown)).toEqual([]);
    }
  });

  it("still reports a real render error once", async () => {
    const error = new Error("render failed");
    expect(await renderErrorsFor(error)).toEqual([
      expect.objectContaining({ type: "render.error", route: "/dashboard", error }),
    ]);
  });
});
