// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { after } from "../after";
import { definePlugin, type FarmPlugin } from "../plugin";
import { cookies } from "../headers";
import { createPluginTestHarness } from "../testing";

describe("createPluginTestHarness", () => {
  it("runs pre, normal, and post plugins in that order", async () => {
    const calls: string[] = [];
    const record = (name: string, enforce?: "pre" | "post"): FarmPlugin => ({
      name,
      enforce,
      runtime: {
        before() {
          calls.push(name);
        },
      },
    });

    const harness = createPluginTestHarness({
      plugins: [record("post", "post"), record("normal"), [record("pre", "pre")], false],
    });

    const response = await harness.fetch("/");
    expect(response.status).toBe(200);
    expect(calls).toEqual(["pre", "normal", "post"]);
    await harness.close();
  });

  it("still runs runtime.after when runtime.before short-circuits", async () => {
    const handler = vi.fn(() => new Response("handler"));
    const harness = createPluginTestHarness({
      plugins: [
        {
          name: "guard",
          runtime: {
            before: ({ request }) =>
              new URL(request.url).pathname === "/admin"
                ? new Response("denied", { status: 401 })
                : undefined,
            after: ({ response }) => {
              const headers = new Headers(response.headers);
              headers.set("x-after", "ran");
              return new Response(response.body, { status: response.status, headers });
            },
          },
        },
      ],
    });

    const response = await harness.fetch("/admin", undefined, { handler });
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("denied");
    expect(response.headers.get("x-after")).toBe("ran");
    expect(handler).not.toHaveBeenCalled();
    await harness.close();
  });

  it("answers from a runtime endpoint before the handler", async () => {
    const harness = createPluginTestHarness({
      plugins: [
        {
          name: "status",
          runtime: {
            endpoints: [{ path: "/status", handler: () => Response.json({ ok: true }) }],
          },
        },
      ],
    });

    const response = await harness.fetch("/status", undefined, {
      handler: () => new Response("not this", { status: 404 }),
    });
    expect(await response.json()).toEqual({ ok: true });
    await harness.close();
  });

  it("merges runtime.context and rejects a duplicate key", async () => {
    const errors: unknown[] = [];
    const harness = createPluginTestHarness({
      plugins: [
        { name: "a", runtime: { context: () => ({ user: "a" }) } },
        {
          name: "b",
          runtime: {
            context: () => ({ user: "b" }),
            error: ({ error }) => {
              errors.push(error);
            },
          },
        },
      ],
    });

    await expect(harness.fetch("/")).rejects.toThrow(
      'Farm plugin context key "user" from "b" conflicts with "a"',
    );
    expect(errors).toHaveLength(1);
    await harness.close();
  });

  it("makes the request available to cookies() and after() in hooks and the handler", async () => {
    const calls: string[] = [];
    const harness = createPluginTestHarness({
      plugins: [
        definePlugin({
          name: "viewer",
          runtime: {
            before: ({ request }) => {
              after(() => {
                calls.push("before");
              });
              return new Request(request, { headers: { cookie: "session=from-plugin" } });
            },
            context: () => ({ viewer: cookies().get("session")?.value }),
          },
        }),
      ],
    });

    const response = await harness.fetch("/", undefined, {
      handler: () => {
        after(() => {
          calls.push("handler");
        });
        return new Response(cookies().get("session")?.value);
      },
    });
    expect(await response.text()).toBe("from-plugin");
    await vi.waitFor(() => expect(calls).toEqual(["before", "handler"]));
    await harness.close();
  });

  it("runs runtime.error when the handler throws, and rethrows", async () => {
    const failure = new Error("boom");
    const reported: unknown[] = [];
    const harness = createPluginTestHarness({
      plugins: [
        {
          name: "reporter",
          runtime: {
            context: () => ({ requestId: "r1" }),
            error: ({ error, ctx }) => {
              reported.push([error, ctx.requestId]);
            },
          },
        },
      ],
    });

    await expect(
      harness.fetch("/", undefined, {
        handler: () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(reported).toEqual([[failure, "r1"]]);
    await harness.close();
  });

  it("builds the request from test request options or takes a Request", async () => {
    const seen: string[] = [];
    const harness = createPluginTestHarness({
      plugins: [
        {
          name: "seen",
          runtime: {
            before({ request }) {
              seen.push(`${request.method} ${request.url} ${request.headers.get("cookie")}`);
            },
          },
        },
      ],
    });

    await harness.fetch("/a", { method: "POST", json: {}, cookies: { s: "1" } });
    await harness.fetch(new Request("https://example.com/b"));
    expect(seen).toEqual(["POST http://farm.test/a s=1", "GET https://example.com/b null"]);
    await expect(harness.fetch(new Request("https://example.com/"), {})).rejects.toThrow(TypeError);
    await harness.close();
  });

  it("passes setup state to render.html without an explicit start", async () => {
    const plugin = definePlugin({
      name: "banner",
      setup: () => ({ text: "hello" }),
      transformHTML: (html: string) => html.replace("</body>", "<i>legacy</i></body>"),
      render: {
        html: (html, render, { state }) =>
          html.replace("</body>", `<b>${state.text} ${render.pathname}</b></body>`),
      },
    });
    const harness = createPluginTestHarness({ plugins: [plugin] });

    await expect(harness.html("<body></body>", { pathname: "/docs" })).resolves.toBe(
      "<body><i>legacy</i><b>hello /docs</b></body>",
    );
    await expect(harness.state(plugin)).resolves.toEqual({ text: "hello" });
    await harness.close();
  });

  it("runs render.before with the render payload before transforming", async () => {
    const order: string[] = [];
    const harness = createPluginTestHarness({
      plugins: [
        {
          name: "order",
          render: {
            before: (render) => {
              order.push(`before ${render.method} ${render.routePattern}`);
            },
            html: (html) => {
              order.push("html");
              return html;
            },
          },
        },
      ],
    });

    await harness.html("<p></p>", { routePattern: "/users/[id]" });
    expect(order).toEqual(["before GET /users/[id]", "html"]);
    await harness.close();
  });

  it("rejects state for a plugin it was not given", async () => {
    const harness = createPluginTestHarness({ plugins: [] });
    await expect(harness.state({ name: "stranger" })).rejects.toThrow(
      'Plugin "stranger" is not in this harness',
    );
    await harness.close();
  });

  it("runs runtime.close and lifecycle cleanups in reverse order on close", async () => {
    const calls: string[] = [];
    const harness = createPluginTestHarness({
      plugins: [
        {
          name: "resources",
          setup({ lifecycle }) {
            lifecycle.onShutdown(() => {
              calls.push("first");
            });
            lifecycle.onShutdown(() => {
              calls.push("second");
            });
          },
          runtime: {
            close({ reason }) {
              calls.push(`close ${reason}`);
            },
          },
        },
      ],
      dev: true,
    });

    await harness.fetch("/");
    await harness.close("test-end");
    expect(calls).toEqual(["close test-end", "second", "first"]);
  });

  it("runs the create-plugin guide's security plugin example", async () => {
    const plugin = definePlugin({
      name: "acme:security",
      setup: () => ({ frameAncestors: "'self'" }),
      runtime: {
        after({ response, state }) {
          const headers = new Headers(response.headers);
          headers.set("content-security-policy", `frame-ancestors ${state.frameAncestors}`);
          return new Response(response.body, { status: response.status, headers });
        },
      },
    });
    const harness = createPluginTestHarness({ plugins: [plugin] });

    const response = await harness.fetch("/admin");
    expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    expect(await harness.state(plugin)).toEqual({ frameAncestors: "'self'" });
    await harness.close();
  });

  it("gives hooks the configured config and dev flags", async () => {
    const seen: unknown[] = [];
    const harness = createPluginTestHarness({
      plugins: [
        {
          name: "flags",
          setup: ({ config, isDev, isProd }) => {
            seen.push(config.basePath, isDev, isProd);
          },
        },
      ],
      config: { basePath: "/app" },
      dev: true,
    });

    await harness.fetch("/");
    expect(seen).toEqual(["/app", true, false]);
    await harness.close();
  });
});
