import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  generateFarmClientPluginEntryCode,
  isFarmAppClientEntryFile,
  resolveFarmAppClientEntry,
  resolveFarmClientPlugins,
} from "../client-plugin-build";
import { defineIntegration, resolveIntegrationPlugins } from "../integrations";
import { definePlugin } from "../plugin";

describe("client plugin build boundary", () => {
  it("discovers and imports the typed application client entry", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "farm-app-client-"));
    try {
      const sourceRoot = path.join(root, "source");
      fs.mkdirSync(sourceRoot, { recursive: true });
      const entry = path.join(sourceRoot, "client.ts");
      fs.writeFileSync(entry, "export default { setup() {} };\n");

      expect(resolveFarmAppClientEntry(root, "source")).toBe(entry);
      const generated = generateFarmClientPluginEntryCode([], root, "source", {
        apiBase: "https://api.example.com",
      });
      expect(generated.imports).toContain(entry.replace(/\\/g, "/"));
      expect(generated.registrations).toContain('name: "farm:app-client"');
      expect(generated.registrations).toContain("definition: farmAppClientDefinition");
      expect(generated.registrations).toContain("https://api.example.com");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("recognizes the application client entry by its path, before the file exists", () => {
    const root = path.resolve("project");
    const source = (...parts: string[]) => path.join(root, "source", ...parts);
    for (const extension of ["ts", "tsx", "js", "jsx", "mts", "mjs"]) {
      expect(isFarmAppClientEntryFile(source(`client.${extension}`), root, "source")).toBe(true);
    }
    expect(isFarmAppClientEntryFile(source("lib", "client.ts"), root, "source")).toBe(false);
    expect(isFarmAppClientEntryFile(source("client.d.ts"), root, "source")).toBe(false);
    expect(isFarmAppClientEntryFile(source("client.css"), root, "source")).toBe(false);
    expect(isFarmAppClientEntryFile(path.join(root, "client.ts"), root, "source")).toBe(false);
  });

  it("resolves lifecycle hooks directly from definePlugin", () => {
    const setup = () => ({ ready: true });
    const plugins = [
      definePlugin({ name: "inline", client: { setup } }),
      definePlugin({ name: "server-only" }),
    ];

    const resolved = resolveFarmClientPlugins(plugins);

    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ name: "inline" });
    expect(resolved[0]?.definition.setup).toBe(setup);
  });

  it("generates inline hooks and embeds only explicitly public data", () => {
    const serverSecret = "must-not-reach-client";
    const plugin = definePlugin({
      name: "acme:analytics",
      version: "1.2.0",
      enforce: "post",
      setup() {
        return { serverSecret };
      },
      client: {
        public: { projectId: "storefront", sampleRate: 0.25 },
        setup({ public: config }) {
          return { projectId: config.projectId };
        },
        navigation: {
          rendered({ state, to }) {
            document.documentElement.dataset.analytics = `${state.projectId}:${to.pathname}`;
          },
        },
      },
    });

    const generated = generateFarmClientPluginEntryCode([plugin]);

    expect(generated.imports).toBe("");
    expect(generated.registrations).toContain('name: "acme:analytics"');
    expect(generated.registrations).toContain('version: "1.2.0"');
    expect(generated.registrations).toContain('enforce: "post"');
    expect(generated.registrations).toContain('"setup"');
    expect(generated.registrations).toContain('"navigation"');
    expect(generated.registrations).toContain("storefront");
    expect(generated.registrations).not.toContain(serverSecret);
    expect(generated.registrations).not.toContain("source");
  });

  it("does not serialize an owning integration or its instance", () => {
    const integration = defineIntegration({
      category: "auth",
      type: "private-instance",
      instance: { secret: "integration-secret-must-stay-server-side" },
      plugins: [
        definePlugin({
          name: "auth:client-lifecycle",
          client: {
            public: { enabled: true },
            setup({ public: config }) {
              return { enabled: config.enabled };
            },
          },
        }),
      ],
    });

    const generated = generateFarmClientPluginEntryCode(
      resolveIntegrationPlugins({ auth: integration }),
    );

    const registrations = Function(`return ${generated.registrations}`)();
    expect(generated.registrations).toContain('name: "auth:client-lifecycle"');
    expect(registrations[0].public).toEqual({ enabled: true });
    expect(generated.registrations).not.toContain("integration-secret-must-stay-server-side");
    expect(generated.registrations).not.toContain("private-instance");
  });

  it("emits valid JavaScript for methods, functions, and arrows", async () => {
    const generated = generateFarmClientPluginEntryCode([
      definePlugin({
        name: "syntax",
        client: {
          async setup() {
            const ready = () => true;
            return { ready: ready() };
          },
          hydration: {
            before: () => undefined,
            after: function after() {},
          },
        },
      }),
    ]);

    const registrations = Function(`return ${generated.registrations}`)();
    expect(registrations).toHaveLength(1);
    await expect(registrations[0].definition.setup()).resolves.toEqual({ ready: true });
    expect(registrations[0].definition.hydration.before()).toBeUndefined();
  });

  it("keeps async arrows as arrows and still accepts a method named async", async () => {
    const named = {
      async(value: number) {
        return ((next: number) => next + 1)(value);
      },
    };
    const generated = generateFarmClientPluginEntryCode([
      definePlugin({
        name: "async-arrows",
        client: {
          setup: async (event) => ({ ready: Boolean(event) }),
          error: async (event) => {
            void event;
          },
          performance: named.async as never,
          navigation: {
            before: async (event) => {
              void event;
            },
            rendered: async (event, label = String((() => "/")())) => {
              void event;
              void label;
            },
          },
        },
      }),
    ]);

    const registrations = Function(`return ${generated.registrations}`)();
    const definition = registrations[0].definition;
    await expect(definition.setup({})).resolves.toEqual({ ready: true });
    await expect(definition.error(new Error("x"))).resolves.toBeUndefined();
    await expect(definition.navigation.before({})).resolves.toBeUndefined();
    await expect(definition.navigation.rendered({})).resolves.toBeUndefined();
    expect(definition.performance(1)).toBe(2);
  });

  it("rejects a class passed as a lifecycle hook", () => {
    class Hook {
      run = () => true;
    }
    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({ name: "class-hook", client: { setup: Hook as never } }),
      ]),
    ).toThrow(
      'Client plugin "class-hook" client.setup must use a function, method, or arrow function',
    );
  });

  it("rejects non-JSON public data instead of dropping it", () => {
    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({
          name: "unsafe",
          client: {
            public: { token: () => "secret" },
          },
        }),
      ]),
    ).toThrow('Client plugin "unsafe" at client.public.token cannot contain function values');

    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({
          name: "unsafe-date",
          client: {
            public: { startedAt: new Date() },
          },
        }),
      ]),
    ).toThrow("must contain only plain objects and arrays");
  });

  it("rejects public data that JSON would silently reshape or omit", () => {
    const withSymbol = { projectId: "storefront" } as Record<PropertyKey, unknown>;
    withSymbol[Symbol("token")] = "secret";

    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({ name: "symbol-key", client: { public: withSymbol } }),
      ]),
    ).toThrow("cannot contain symbol keys");

    const sparse = ["first", , "third"];
    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({ name: "sparse-array", client: { public: sparse } }),
      ]),
    ).toThrow("at client.public.1 cannot contain sparse array slots");

    const withAccessor = Object.defineProperty({}, "token", {
      enumerable: true,
      get: () => "secret",
    });
    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({ name: "accessor", client: { public: withAccessor } }),
      ]),
    ).toThrow("at client.public.token cannot contain accessor properties");
  });

  it("rejects the removed source API and unknown lifecycle fields", () => {
    expect(() =>
      resolveFarmClientPlugins([definePlugin({ name: "legacy", client: "./client.ts" as never })]),
    ).toThrow('Client plugin "legacy" client must be an object');

    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({
          name: "unknown",
          client: { source: "./client.ts" } as never,
        }),
      ]),
    ).toThrow("unknown client.source option");
  });

  it("rejects accessors and native or bound lifecycle hooks", () => {
    const accessor = Object.defineProperty({}, "setup", {
      enumerable: true,
      get: () => () => undefined,
    });
    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({ name: "accessor-hook", client: accessor as never }),
      ]),
    ).toThrow("client.setup cannot be an accessor");

    expect(() =>
      resolveFarmClientPlugins([
        definePlugin({
          name: "native-hook",
          client: { setup: Math.max as never },
        }),
      ]),
    ).toThrow("must be authored inline and cannot be native or bound");

    const bound = (() => undefined).bind(null);
    expect(() =>
      resolveFarmClientPlugins([definePlugin({ name: "bound-hook", client: { setup: bound } })]),
    ).toThrow("must be authored inline and cannot be native or bound");
  });
});
