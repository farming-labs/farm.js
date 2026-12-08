import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeFarmSha256Digest,
  createEndpoint,
  createRouteFactory,
  createServerFn,
  createServerQuery,
} from "@farm.js/core";
import {
  apiMcp,
  definePrompt,
  defineResource,
  defineSkill,
  defineTool,
  loadSkillsFromDirectory,
  loadSkillsFromIndex,
} from "./index.js";
import { z } from "zod";

const tmpDirs: string[] = [];

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

async function mountMcp(
  plugin: ReturnType<typeof apiMcp>,
  endpoints: Array<{ method: string; path: string; endpoint: any }> = [],
) {
  const routeMap = new Map<string, any>();
  for (const item of endpoints) {
    routeMap.set(`${item.method.toUpperCase()} ${item.path}`, {
      method: item.method.toUpperCase(),
      path: item.path,
      mcp: item.endpoint.__mcp,
      input: item.endpoint.__types ?? {},
      output: item.endpoint.__output,
      invoke: async (request: Request, params: Record<string, string | string[]>) => {
        const { invokeAPIRouteEndpoint } = await import("@farm.js/core/api/runtime");
        return invokeAPIRouteEndpoint(item.endpoint, request, params);
      },
    });
  }
  const routes = plugin.routes!({
    route: createRouteFactory(),
    api: {
      available: true,
      get(method, routePath) {
        return routeMap.get(`${method.toUpperCase()} ${routePath}`);
      },
      list() {
        return [...routeMap.values()];
      },
    },
  });
  const postRoute = routes.find((r) => r.method === "POST")!;
  const callRpc = async (
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ response: Response; data: any }> => {
    const request = new Request("http://farm.test/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
    });
    const { invokeAPIRouteEndpoint } = await import("@farm.js/core/api/runtime");
    const response = await invokeAPIRouteEndpoint(postRoute.endpoint, request, {});
    const text = await response.text();
    const data = response.headers.get("content-type")?.startsWith("text/event-stream")
      ? JSON.parse(
          text
            .split("\n")
            .find((line) => line.startsWith("data: "))!
            .slice(6),
        )
      : text
        ? JSON.parse(text)
        : undefined;
    return { response, data };
  };
  return { plugin, callRpc, routes };
}

describe("@farm.js/mcp skills, cache hints, ETag, and full tool source compatibility", () => {
  it("exposes defineSkill() as skill:// MCP resources with SHA-256 digests and serves /.well-known/agent-skills/index.json", async () => {
    const skillBody =
      "---\nname: triage\ndescription: Triage incidents\n---\n# Triage\nCheck logs first.\n";
    const expectedDigest = await computeFarmSha256Digest(skillBody);
    const scriptBody = "echo checking\n";
    const scriptDigest = await computeFarmSha256Digest(scriptBody);

    const triageSkill = defineSkill({
      name: "triage",
      title: "Incident Triage",
      description: "Triage incidents",
      content: skillBody,
      digest: expectedDigest,
      files: [
        {
          path: "scripts/check.sh",
          content: scriptBody,
        },
      ],
    });

    const { plugin, callRpc } = await mountMcp(
      apiMcp({
        name: "ops",
        version: "1.2.0",
        allowUnauthenticated: true,
        cache: { ttlMs: 15_000, cacheScope: "public" },
        skills: [triageSkill],
      }),
    );

    const { response, data: listed } = await callRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "resources/list",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-farm-mcp-catalog-etag")).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(response.headers.get("x-farm-mcp-cache-ttl-ms")).toBe("15000");

    expect(listed.result.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: "skill://triage/SKILL.md",
          name: "triage/SKILL.md",
          title: "Incident Triage",
          description: "Triage incidents",
          mimeType: "text/markdown",
          _meta: expect.objectContaining({ digest: expectedDigest }),
        }),
        expect.objectContaining({
          uri: "skill://triage/scripts/check.sh",
          name: "triage/scripts/check.sh",
          mimeType: "text/x-shellscript",
          _meta: expect.objectContaining({ digest: scriptDigest }),
        }),
      ]),
    );

    const { data: readMain } = await callRpc({
      jsonrpc: "2.0",
      id: 2,
      method: "resources/read",
      params: { uri: "skill://triage/SKILL.md" },
    });
    expect(readMain.result.contents).toEqual([
      expect.objectContaining({
        uri: "skill://triage/SKILL.md",
        mimeType: "text/markdown",
        text: skillBody,
        _meta: expect.objectContaining({ digest: expectedDigest }),
      }),
    ]);

    const { data: readFile } = await callRpc({
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: { uri: "skill://triage/scripts/check.sh" },
    });
    expect(readFile.result.contents).toEqual([
      expect.objectContaining({
        uri: "skill://triage/scripts/check.sh",
        mimeType: "text/x-shellscript",
        text: scriptBody,
        _meta: expect.objectContaining({ digest: scriptDigest }),
      }),
    ]);

    // Public static skills are also served at /.well-known/agent-skills/index.json, after app
    // middleware: only a request the app answered with a 404 gets the mirror.
    expect(plugin.runtime?.before).toBeUndefined();
    const after = plugin.runtime!.after!;
    const unhandled = () => new Response("Not Found", { status: 404 });
    const indexRes = (await after({
      request: new Request("https://ops.test/.well-known/agent-skills/index.json"),
      response: unhandled(),
    } as any)) as Response;
    expect(indexRes.status).toBe(200);
    expect(await indexRes.json()).toMatchObject({
      skills: [
        {
          name: "triage",
          type: "skill-md",
          description: "Triage incidents",
          url: "https://ops.test/.well-known/agent-skills/triage/SKILL.md",
          digest: expectedDigest,
        },
      ],
    });

    const mdRes = (await after({
      request: new Request("https://ops.test/.well-known/agent-skills/triage/SKILL.md"),
      response: unhandled(),
    } as any)) as Response;
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("x-skill-digest")).toBe(expectedDigest);
    expect(await mdRes.text()).toBe(skillBody);

    // Middleware that refused the request keeps its answer.
    const refused = new Response("Unauthorized", { status: 401 });
    expect(
      await after({
        request: new Request("https://ops.test/.well-known/agent-skills/triage/SKILL.md"),
        response: refused,
      } as any),
    ).toBeUndefined();

    // A guard that let this visitor through marked the response private; the mirror keeps it
    // out of shared caches.
    const guardedRes = (await after({
      request: new Request("https://ops.test/.well-known/agent-skills/triage/SKILL.md"),
      response: new Response("Not Found", {
        status: 404,
        headers: { "Cache-Control": "private, no-store" },
      }),
    } as any)) as Response;
    expect(guardedRes.status).toBe(200);
    expect(guardedRes.headers.get("cache-control")).toBe("private, no-store");

    // Other 404s pass through.
    expect(
      await after({
        request: new Request("https://ops.test/missing"),
        response: unhandled(),
      } as any),
    ).toBeUndefined();
  });

  it("enforces SHA-256 digest integrity and authorization.skills allowlisting", async () => {
    expect(() =>
      apiMcp({
        allowUnauthenticated: true,
        skills: [
          defineSkill({
            name: "bad",
            description: "Tampered skill",
            content: "# Real",
            digest: `sha256:${"0".repeat(64)}`,
          }),
        ],
      }),
    ).toThrow(/digest mismatch/i);

    let dynamicText = "# Dynamic v1";
    const expectedDynamicDigest = await computeFarmSha256Digest(dynamicText);
    const { plugin, callRpc } = await mountMcp(
      apiMcp({
        authorize: ({ request }) => {
          const auth = request.headers.get("authorization");
          if (auth === "Bearer alpha") return { subject: "u1", skills: ["alpha"] };
          if (auth === "Bearer dynamic") return { subject: "u2", skills: ["dynamic"] };
          if (auth === "Bearer unknown") return { subject: "u3", skills: ["nonexistent"] };
          return false;
        },
        skills: [
          defineSkill({ name: "alpha", description: "Alpha skill", content: "# Alpha" }),
          defineSkill({ name: "beta", description: "Beta skill", content: "# Beta" }),
          defineSkill({
            name: "dynamic",
            description: "Dynamic verified skill",
            digest: expectedDynamicDigest,
            content: () => dynamicText,
          }),
        ],
      }),
    );

    // Authorized servers do not expose public /.well-known/agent-skills/index.json
    expect(plugin.runtime).toBeUndefined();

    const { data: alphaList } = await callRpc(
      { jsonrpc: "2.0", id: 1, method: "resources/list" },
      { authorization: "Bearer alpha" },
    );
    expect(alphaList.result.resources.map((r: any) => r.uri)).toEqual(["skill://alpha/SKILL.md"]);

    const { data: forbiddenRead } = await callRpc(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "resources/read",
        params: { uri: "skill://beta/SKILL.md" },
      },
      { authorization: "Bearer alpha" },
    );
    expect(forbiddenRead.error).toBeDefined();

    // Dynamic skill passes when matching digest, fails closed when tampered
    const { data: okDynamic } = await callRpc(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "resources/read",
        params: { uri: "skill://dynamic/SKILL.md" },
      },
      { authorization: "Bearer dynamic" },
    );
    expect(okDynamic.result.contents[0].text).toBe("# Dynamic v1");

    dynamicText = "# Tampered!";
    const { data: tamperedDynamic } = await callRpc(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "resources/read",
        params: { uri: "skill://dynamic/SKILL.md" },
      },
      { authorization: "Bearer dynamic" },
    );
    expect(tamperedDynamic.error).toBeDefined();

    // Unknown skill name in authorization.skills fails closed
    const unknownRes = await callRpc(
      { jsonrpc: "2.0", id: 5, method: "resources/list" },
      { authorization: "Bearer unknown" },
    ).catch((e) => e);
    if (unknownRes && "response" in unknownRes) {
      expect(unknownRes.response.status).toBeGreaterThanOrEqual(400);
    } else {
      expect(unknownRes).toBeInstanceOf(Error);
    }
  });

  it("loads skills from a local directory and from a /.well-known/agent-skills/index.json endpoint", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-mcp-skills-"));
    tmpDirs.push(dir);
    const skillDir = path.join(dir, "deploy-prod");
    await fs.mkdir(path.join(skillDir, "refs"), { recursive: true });
    const skillText = "---\nname: deploy-prod\ndescription: Production deploy\n---\n# Deploy\n";
    await fs.writeFile(path.join(skillDir, "SKILL.md"), skillText);
    await fs.writeFile(path.join(skillDir, "refs", "checklist.md"), "- Verify tests\n");

    const loaded = await loadSkillsFromDirectory(dir);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      name: "deploy-prod",
      description: "Production deploy",
      content: skillText,
    });
    expect(loaded[0]!.digest).toBe(await computeFarmSha256Digest(skillText));
    expect(loaded[0]!.files).toEqual([
      expect.objectContaining({ path: "refs/checklist.md", content: "- Verify tests\n" }),
    ]);

    const digest = loaded[0]!.digest!;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/index.json")) {
        return Response.json({
          skills: [
            {
              name: "deploy-prod",
              type: "skill-md",
              description: "Production deploy",
              url: "/.well-known/agent-skills/deploy-prod/SKILL.md",
              digest,
            },
          ],
        });
      }
      return new Response(skillText, { headers: { "content-type": "text/markdown" } });
    };

    const fromIndex = await loadSkillsFromIndex(
      "https://example.test/.well-known/agent-skills/index.json",
      { fetch: mockFetch },
    );
    expect(fromIndex).toEqual([
      expect.objectContaining({
        name: "deploy-prod",
        description: "Production deploy",
        content: skillText,
        digest,
      }),
    ]);

    const tamperedFetch: typeof fetch = async (input) => {
      if (String(input).endsWith("/index.json")) {
        return Response.json({
          skills: [
            {
              name: "deploy-prod",
              type: "skill-md",
              description: "Production deploy",
              url: "/.well-known/agent-skills/deploy-prod/SKILL.md",
              digest,
            },
          ],
        });
      }
      return new Response("# TAMPERED", { headers: { "content-type": "text/markdown" } });
    };

    await expect(
      loadSkillsFromIndex("https://example.test/.well-known/agent-skills/index.json", {
        fetch: tamperedFetch,
      }),
    ).rejects.toThrow(/digest mismatch/i);
  });

  it("unifies createEndpoint, createRouteFactory, createServerFn, createServerQuery, defineTool, defineResource, definePrompt, and defineSkill", async () => {
    const getHealth = createEndpoint(
      "/api/health",
      {
        method: "GET",
        mcp: { name: "get_health", description: "Check service health" },
      },
      () => ({ ok: true }),
    );

    const api = createRouteFactory();
    const listItems = api.get("/api/items", {
      input: { query: z.object({ tag: z.string().optional() }) },
      mcp: { name: "list_items", description: "List items by optional tag" },
      handler: (_req, { input }) => ({ items: [input.query.tag ?? "all"] }),
    });
    const deleteItem = api.delete("/api/items/[id]", {
      mcp: { name: "delete_item", description: "Delete an item by id" },
      handler: (_req, { params }) => ({ deleted: params.id }),
    });

    const getSummary = createServerQuery({
      key: () => ["summary"],
      mcp: { name: "get_summary", description: "Read current summary" },
      handler: () => ({ total: 42 }),
    });

    const renameProject = createServerFn({
      input: z.object({ name: z.string() }),
      mcp: { name: "rename_project", description: "Rename a project", destructiveHint: false },
      handler: ({ input }) => ({ renamedTo: input.name }),
    });

    const pingTool = defineTool({
      name: "ping_tool",
      description: "Ping standalone tool",
      readOnlyHint: true,
      destructiveHint: false,
      inputSchema: z.object({ message: z.string().default("pong") }),
      execute: ({ message }) => ({ reply: message }),
    });

    const statusResource = defineResource({
      name: "status",
      uri: "app://status",
      description: "Live status JSON",
      mimeType: "application/json",
      cache: { ttlMs: 5_000 },
      read: () => ({ json: { ready: true } }),
    });

    const itemResource = defineResource({
      name: "item",
      uriTemplate: "app://items/{id}",
      description: "Read item detail by id",
      mimeType: "application/json",
      list: () => [{ uri: "app://items/1", name: "item-1", title: "Item 1" }],
      read: ({ variables }) => ({ json: { id: variables.id } }),
    });

    const reviewPrompt = definePrompt({
      name: "review_item",
      description: "Draft an item review",
      arguments: z.object({ id: z.string() }),
      render: ({ id }) => `Review item ${id}.`,
    });

    const opsSkill = defineSkill({
      name: "items-guide",
      description: "How to work with items",
      content: "# Items Guide\nUse list_items before delete_item.\n",
    });

    const { callRpc } = await mountMcp(
      apiMcp({
        name: "unified",
        version: "1.0.0",
        allowUnauthenticated: true,
        cache: { ttlMs: 20_000, cacheScope: "public" },
        tools: [getHealth, listItems, deleteItem, getSummary, renameProject, pingTool],
        resources: [statusResource, itemResource],
        prompts: [reviewPrompt],
        skills: [opsSkill],
      }),
      [
        { method: "GET", path: "/api/health", endpoint: getHealth },
        { method: "GET", path: "/api/items", endpoint: listItems.endpoint },
        { method: "DELETE", path: "/api/items/[id]", endpoint: deleteItem.endpoint },
      ],
    );

    const { data: toolsList } = await callRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const toolsByName = new Map<string, any>(toolsList.result.tools.map((t: any) => [t.name, t]));
    expect([...toolsByName.keys()]).toEqual([
      "get_health",
      "list_items",
      "delete_item",
      "get_summary",
      "rename_project",
      "ping_tool",
    ]);
    // Verify annotations across sources
    expect(toolsByName.get("get_health").annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(toolsByName.get("list_items").annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(toolsByName.get("delete_item").annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(toolsByName.get("get_summary").annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(toolsByName.get("rename_project").annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(toolsByName.get("ping_tool").annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });

    // Call createRouteFactory tool
    const { data: listRes } = await callRpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_items", arguments: { query: { tag: "urgent" } } },
    });
    expect(listRes.result.structuredContent).toEqual({ result: { items: ["urgent"] } });

    // Call createServerQuery & createServerFn & defineTool
    const { data: queryRes } = await callRpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_summary", arguments: {} },
    });
    expect(queryRes.result.structuredContent).toEqual({ result: { total: 42 } });

    const { data: fnRes } = await callRpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "rename_project", arguments: { name: "farm" } },
    });
    expect(fnRes.result.structuredContent).toEqual({ result: { renamedTo: "farm" } });

    const { data: toolRes } = await callRpc({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "ping_tool", arguments: { message: "hello" } },
    });
    expect(toolRes.result.structuredContent).toEqual({ result: { reply: "hello" } });

    // Read fixed resource, templated resource, prompt, and skill
    const { data: resList } = await callRpc({ jsonrpc: "2.0", id: 6, method: "resources/list" });
    expect(resList.result.resources.map((r: any) => r.uri)).toEqual(
      expect.arrayContaining(["app://status", "app://items/1", "skill://items-guide/SKILL.md"]),
    );

    const { data: readItem } = await callRpc({
      jsonrpc: "2.0",
      id: 7,
      method: "resources/read",
      params: { uri: "app://items/99" },
    });
    expect(JSON.parse(readItem.result.contents[0].text)).toEqual({ id: "99" });

    const { data: promptRes } = await callRpc({
      jsonrpc: "2.0",
      id: 8,
      method: "prompts/get",
      params: { name: "review_item", arguments: { id: "99" } },
    });
    expect(promptRes.result.messages[0].content.text).toBe("Review item 99.");
  });
});

describe("@farm.js/mcp MCP Skills extension (skills/list and skills/get)", () => {
  const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
  const modern = (method: string) => ({
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  });
  const ENVELOPE = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
  };

  /** Reads each listed file back and checks its byte size and digest, as mcpfs does on open. */
  async function expectFilesVerify(
    callRpc: Awaited<ReturnType<typeof mountMcp>>["callRpc"],
    files: Array<{ uri: string; digest: string; size: number }>,
    headers: Record<string, string> = {},
  ) {
    for (const file of files) {
      const { data } = await callRpc(
        { jsonrpc: "2.0", id: 90, method: "resources/read", params: { uri: file.uri } },
        headers,
      );
      const [content] = data.result.contents;
      const bytes =
        typeof content.text === "string"
          ? new TextEncoder().encode(content.text)
          : new Uint8Array(Buffer.from(content.blob, "base64"));
      expect(bytes.byteLength, file.uri).toBe(file.size);
      expect(await computeFarmSha256Digest(bytes), file.uri).toBe(file.digest);
    }
  }

  it("advertises the extension and lists every skill file with its SHA-256 digest and byte size", async () => {
    const skillBody =
      "---\nname: triage\ndescription: Triage incidents\n---\n# Triage\nCheck the café logs first.\n";
    const scriptBody = "echo checking ✓\n";
    const logo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    const { callRpc } = await mountMcp(
      apiMcp({
        name: "ops",
        version: "1.2.0",
        allowUnauthenticated: true,
        cache: { ttlMs: 15_000, cacheScope: "public" },
        skills: [
          defineSkill({
            name: "triage",
            description: "Triage incidents",
            content: skillBody,
            files: [
              { path: "scripts/check.sh", content: scriptBody },
              { path: "assets/logo.png", content: logo, mimeType: "image/png" },
            ],
          }),
          defineSkill({ name: "live", description: "Live report", content: () => "# Live\n" }),
        ],
      }),
    );

    const { data: initialized } = await callRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "mcpfs", version: "1" },
      },
    });
    expect(initialized.result.capabilities).toMatchObject({
      resources: {},
      extensions: { [SKILLS_EXTENSION]: {} },
    });

    const triage = {
      uri: "skill://triage/SKILL.md",
      frontmatter: { name: "triage", description: "Triage incidents" },
      resources: [
        {
          uri: "skill://triage/SKILL.md",
          digest: await computeFarmSha256Digest(skillBody),
          size: Buffer.byteLength(skillBody),
        },
        {
          uri: "skill://triage/scripts/check.sh",
          digest: await computeFarmSha256Digest(scriptBody),
          size: Buffer.byteLength(scriptBody),
        },
        {
          uri: "skill://triage/assets/logo.png",
          digest: await computeFarmSha256Digest(logo),
          size: logo.byteLength,
        },
      ],
    };
    // A loader's bytes are only known when it runs, so the skill has no stable manifest.
    const live = {
      uri: "skill://live/SKILL.md",
      frontmatter: { name: "live", description: "Live report" },
      resources: "dynamic",
    };

    const { data: listed } = await callRpc({ jsonrpc: "2.0", id: 2, method: "skills/list" });
    expect(listed.result).toEqual({
      resultType: "complete",
      skills: [triage, live],
      ttlMs: 15_000,
      cacheScope: "public",
    });
    await expectFilesVerify(callRpc, triage.resources);

    const { data: got } = await callRpc({
      jsonrpc: "2.0",
      id: 3,
      method: "skills/get",
      params: { uri: "skill://triage/SKILL.md" },
    });
    expect(got.result).toEqual({
      resultType: "complete",
      skill: triage,
      ttlMs: 15_000,
      cacheScope: "public",
    });
    for (const uri of ["skill://nope/SKILL.md", "skill://triage/scripts/check.sh"]) {
      const { data: missing } = await callRpc({
        jsonrpc: "2.0",
        id: 4,
        method: "skills/get",
        params: { uri },
      });
      expect(missing.error).toMatchObject({ code: -32602, message: expect.stringContaining(uri) });
    }

    // mcpfs negotiates protocol revision 2026-07-28 first, through server/discover.
    const { data: discovered } = await callRpc(
      { jsonrpc: "2.0", id: 5, method: "server/discover", params: { _meta: ENVELOPE } },
      modern("server/discover"),
    );
    expect(discovered.result.capabilities.extensions).toEqual({ [SKILLS_EXTENSION]: {} });
    const { data: modernList } = await callRpc(
      { jsonrpc: "2.0", id: 6, method: "skills/list", params: { _meta: ENVELOPE } },
      modern("skills/list"),
    );
    expect(modernList.result).toMatchObject({
      resultType: "complete",
      skills: [triage, live],
      ttlMs: 15_000,
      cacheScope: "public",
    });
  });

  it("does not advertise the extension without skills", async () => {
    const { callRpc } = await mountMcp(
      apiMcp({
        allowUnauthenticated: true,
        resources: [
          defineResource({
            name: "status",
            uri: "app://status",
            description: "Live status JSON",
            read: () => ({ json: { ready: true } }),
          }),
        ],
      }),
    );
    const { data } = await callRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    });
    expect(data.result.capabilities.extensions).toBeUndefined();
  });

  it("pages skills/list without splitting a skill and rejects a cursor it did not issue", async () => {
    const names = Array.from(
      { length: 120 },
      (_, index) => `skill-${String(index).padStart(3, "0")}`,
    );
    const { callRpc } = await mountMcp(
      apiMcp({
        allowUnauthenticated: true,
        skills: names.map((name) =>
          defineSkill({
            name,
            description: `Skill ${name}`,
            content: `# ${name}\n`,
            files: [{ path: "notes.md", content: `${name} notes\n` }],
          }),
        ),
      }),
    );

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const { data } = await callRpc({
        jsonrpc: "2.0",
        id: pages + 1,
        method: "skills/list",
        ...(cursor === undefined ? {} : { params: { cursor } }),
      });
      pages += 1;
      for (const skill of data.result.skills) {
        expect(skill.resources.map((file: { uri: string }) => file.uri)).toEqual([
          skill.uri,
          skill.uri.replace("SKILL.md", "notes.md"),
        ]);
        seen.push(skill.frontmatter.name);
      }
      cursor = data.result.nextCursor;
    } while (cursor !== undefined && pages < 10);
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(names);

    const { data: invalid } = await callRpc({
      jsonrpc: "2.0",
      id: 20,
      method: "skills/list",
      params: { cursor: "not-a-cursor" },
    });
    expect(invalid.error).toMatchObject({ code: -32602 });
  });

  it("keeps skills the principal cannot read out of skills/list and skills/get", async () => {
    const { callRpc } = await mountMcp(
      apiMcp({
        authorize: ({ request }) => {
          const auth = request.headers.get("authorization");
          if (auth === "Bearer alpha") return { subject: "u1", skills: ["alpha"] };
          if (auth === "Bearer all") return { subject: "u2" };
          return false;
        },
        skills: [
          defineSkill({ name: "alpha", description: "Alpha skill", content: "# Alpha\n" }),
          defineSkill({ name: "beta", description: "Beta skill", content: "# Beta\n" }),
        ],
      }),
    );

    const alpha = { authorization: "Bearer alpha" };
    const { data: alphaList } = await callRpc(
      { jsonrpc: "2.0", id: 1, method: "skills/list" },
      alpha,
    );
    expect(alphaList.result.skills.map((skill: { uri: string }) => skill.uri)).toEqual([
      "skill://alpha/SKILL.md",
    ]);
    await expectFilesVerify(callRpc, alphaList.result.skills[0].resources, alpha);

    const { data: hidden } = await callRpc(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "skills/get",
        params: { uri: "skill://beta/SKILL.md" },
      },
      alpha,
    );
    expect(hidden.error).toMatchObject({ code: -32602 });

    const { data: allList } = await callRpc(
      { jsonrpc: "2.0", id: 3, method: "skills/list" },
      { authorization: "Bearer all" },
    );
    expect(allList.result.skills.map((skill: { uri: string }) => skill.uri)).toEqual([
      "skill://alpha/SKILL.md",
      "skill://beta/SKILL.md",
    ]);
  });
});
