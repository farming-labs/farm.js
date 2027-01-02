import { describe, expect, it, onTestFinished, vi } from "vitest";
import { executeSyncOperation, SyncOperationError, type SyncOrmClient } from "./server";
import { resolveSyncModels } from "./types";

// Importing the full core entry in this package test would initialize Farm's
// build-time esbuild integration. The sync factory only needs the plugin
// helpers and the origin contract, so pull the real request-security module
// (it is dependency-light) and stub only the plugin surface.
vi.mock("@farm.js/core", async () => ({
  declareSchemaTables: (target: object) => target,
  definePlugin: (plugin: object) => plugin,
  ...(await vi.importActual<Record<string, unknown>>(
    "../../farm/src/integration-request-security",
  )),
}));

const { sync } = await import("./index");

const schema = {
  models: {
    tasks: {
      fields: {
        id: { type: "uuid" as const, primaryKey: true },
        title: { type: "string" as const, required: true },
        status: { type: "enum" as const, values: ["open", "done"] },
        listId: { type: "string" as const, required: true },
        updatedAt: { type: "datetime" as const },
      },
    },
    secrets: {
      fields: { id: { type: "uuid" as const, primaryKey: true } },
    },
  },
};

function makeOrm(rows: Record<string, unknown>[] = []) {
  const calls: Array<{ op: string; args: unknown }> = [];
  const store = [...rows];
  const matches = (row: any, where: any): boolean =>
    Object.entries(where ?? {}).every(([field, expected]: [string, any]) =>
      field === "AND"
        ? (expected as any[]).every((clause) => matches(row, clause))
        : expected && typeof expected === "object" && "gt" in expected
          ? new Date(row[field]).getTime() > new Date(expected.gt).getTime()
          : expected && typeof expected === "object" && "gte" in expected
            ? new Date(row[field]).getTime() >= new Date(expected.gte).getTime()
            : row[field] === expected,
    );

  const orm: SyncOrmClient = {
    tasks: {
      async findMany(args) {
        calls.push({ op: "findMany", args });
        const found = store.filter((row) => matches(row, (args as any)?.where));
        const select = (args as any)?.select as Record<string, boolean> | undefined;
        if (!select) return found;
        return found.map((row) =>
          Object.fromEntries(Object.keys(select).map((field) => [field, row[field]])),
        );
      },
      async create({ data }) {
        calls.push({ op: "create", args: data });
        store.push(data);
        return data;
      },
      async update({ where, data }) {
        calls.push({ op: "update", args: { where, data } });
        const row = store.find((entry) => matches(entry, where));
        if (!row) return null;
        Object.assign(row, data);
        return row;
      },
      async deleteMany({ where }) {
        calls.push({ op: "deleteMany", args: where });
        const removed = store.filter((row) => matches(row, where));
        for (const row of removed) store.splice(store.indexOf(row), 1);
        return removed.length;
      },
    },
  };
  return { orm, calls, store };
}

const request = new Request("https://app.test/_farm/sync", { method: "POST" });

function models(overrides: Record<string, any> = { tasks: "write" }) {
  return resolveSyncModels(
    schema as any,
    overrides,
    ({ context }) => ({ listId: (context as any).listId }),
    true,
  );
}

describe("resolveSyncModels", () => {
  it("derives the primary key and cursor field from the schema", () => {
    const resolved = models().get("tasks")!;
    expect(resolved.key).toBe("id");
    expect(resolved.cursorField).toBe("updatedAt");
    expect(resolved.access).toBe("write");
  });

  it("rejects a writable model with no row filter", () => {
    expect(() => resolveSyncModels(schema as any, { tasks: "write" }, undefined, true)).toThrow(
      /no row filter is configured/,
    );
  });

  it("rejects a read-only model with no row filter", () => {
    // An unfiltered read model would hand every row to any caller.
    expect(() => resolveSyncModels(schema as any, { tasks: "read" }, undefined, true)).toThrow(
      /models\.tasks is readable but no row filter is configured/,
    );
    expect(() =>
      resolveSyncModels(schema as any, { tasks: { access: "read" } }, undefined, true),
    ).toThrow(/no row filter is configured/);
  });

  it("allows an explicitly public read-only model", () => {
    const perModel = resolveSyncModels(
      schema as any,
      { tasks: { access: "read", where: false } },
      undefined,
      true,
    );
    expect(perModel.get("tasks")!.where).toBe(false);
    const global = resolveSyncModels(schema as any, { tasks: "read" }, false, true);
    expect(global.get("tasks")!.where).toBe(false);
  });

  it("allows an explicit unscoped model", () => {
    const resolved = resolveSyncModels(
      schema as any,
      { tasks: { access: "write", where: false } },
      undefined,
      true,
    );
    expect(resolved.get("tasks")!.where).toBe(false);
  });

  it("rejects models that are not in the schema", () => {
    expect(() => resolveSyncModels(schema as any, { ghosts: "read" }, false, true)).toThrow(
      /not in the schema/,
    );
  });

  it("skips models set to false", () => {
    const resolved = resolveSyncModels(schema as any, { tasks: false }, false, true);
    expect(resolved.size).toBe(0);
  });
});

describe("executeSyncOperation", () => {
  const context = { listId: "list-a" };

  it("scopes list queries to the row filter", async () => {
    const { orm, calls } = makeOrm([
      { id: "1", title: "mine", listId: "list-a", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "2", title: "theirs", listId: "list-b", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);

    const result: any = await executeSyncOperation({
      body: { model: "tasks", operation: "list" },
      models: models(),
      orm,
      request,
      context,
    });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].title).toBe("mine");
    expect((calls[0]!.args as any).where).toEqual({ listId: "list-a" });
    expect(result.full).toBe(true);
    expect(result.cursor).toBe("2026-01-01T00:00:00.000Z");
  });

  it("sends only changed rows when given a cursor", async () => {
    const { orm } = makeOrm([
      { id: "1", title: "old", listId: "list-a", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "2", title: "new", listId: "list-a", updatedAt: "2026-02-01T00:00:00.000Z" },
    ]);

    const result: any = await executeSyncOperation({
      body: { model: "tasks", operation: "list", since: "2026-01-15T00:00:00.000Z" },
      models: models(),
      orm,
      request,
      context,
    });

    expect(result.rows.map((row: any) => row.title)).toEqual(["new"]);
    expect(result.full).toBe(false);
  });

  it("keeps the row filter's own condition on the cursor field in a delta", async () => {
    // The filter only shows rows changed since March; an older client cursor must not widen it.
    const { orm } = makeOrm([
      { id: "1", title: "hidden", listId: "list-a", updatedAt: "2026-02-01T00:00:00.000Z" },
      { id: "2", title: "visible", listId: "list-a", updatedAt: "2026-03-15T00:00:00.000Z" },
    ]);
    const recent = resolveSyncModels(
      schema as any,
      { tasks: "read" },
      () => ({ listId: "list-a", updatedAt: { gte: "2026-03-01T00:00:00.000Z" } }),
      true,
    );

    const result: any = await executeSyncOperation({
      body: { model: "tasks", operation: "list", since: "2026-01-15T00:00:00.000Z" },
      models: recent,
      orm,
      request,
      context,
    });

    expect(result.full).toBe(false);
    expect(result.rows.map((row: any) => row.title)).toEqual(["visible"]);
  });

  it("lists every key still visible to the caller with a delta, scoped by the row filter", async () => {
    const { orm, store } = makeOrm([
      { id: "1", title: "unchanged", listId: "list-a", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "2", title: "deleted", listId: "list-a", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "3", title: "changed", listId: "list-a", updatedAt: "2026-02-01T00:00:00.000Z" },
      { id: "4", title: "theirs", listId: "list-b", updatedAt: "2026-02-01T00:00:00.000Z" },
    ]);
    // Deleted straight in the database, so no sync write ever reported it.
    store.splice(1, 1);

    const result: any = await executeSyncOperation({
      body: { model: "tasks", operation: "list", since: "2026-01-15T00:00:00.000Z" },
      models: models(),
      orm,
      request,
      context,
    });

    expect(result.rows.map((row: any) => row.id)).toEqual(["3"]);
    expect(result.keys).toEqual(["1", "3"]);
  });

  it("fingerprints the caller's scope without revealing it, and snapshots on a scope change", async () => {
    const { orm } = makeOrm([
      { id: "1", title: "a", listId: "list-a", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "2", title: "b", listId: "list-b", updatedAt: "2026-02-01T00:00:00.000Z" },
    ]);
    const list = (listId: string, extra: Record<string, unknown> = {}) =>
      executeSyncOperation({
        body: { model: "tasks", operation: "list", ...extra },
        models: models(),
        orm,
        request,
        context: { listId },
      }) as Promise<any>;

    const a = await list("list-a");
    const again = await list("list-a");
    const b = await list("list-b");
    expect(a.scope).toMatch(/^[0-9a-f]{32}$/);
    expect(again.scope).toBe(a.scope);
    expect(b.scope).not.toBe(a.scope);
    expect(a.scope).not.toContain("list-a");

    // A cursor kept under list-a's scope gets list-b a full snapshot.
    const switched = await list("list-b", { since: "2026-01-15T00:00:00.000Z", scope: a.scope });
    expect(switched.full).toBe(true);
    const same = await list("list-b", { since: "2026-01-15T00:00:00.000Z", scope: b.scope });
    expect(same.full).toBe(false);
  });

  it("reports one public fingerprint for an unscoped model", async () => {
    const { orm } = makeOrm([{ id: "1", title: "a", listId: "list-a" }]);
    const result: any = await executeSyncOperation({
      body: { model: "tasks", operation: "list" },
      models: resolveSyncModels(schema as any, { tasks: "write" }, false, true),
      orm,
      request,
      context,
    });
    expect(result.scope).toBe("public");
  });

  it("does not send keys with a full snapshot", async () => {
    const { orm } = makeOrm([{ id: "1", title: "a", listId: "list-a" }]);
    const result: any = await executeSyncOperation({
      body: { model: "tasks", operation: "list" },
      models: models(),
      orm,
      request,
      context,
    });
    expect(result.full).toBe(true);
    expect(result).not.toHaveProperty("keys");
  });

  it("still sends a row written in the same millisecond as the cursor", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    const { orm, store } = makeOrm([{ id: "1", title: "first", listId: "list-a", updatedAt: at }]);

    const first: any = await executeSyncOperation({
      body: { model: "tasks", operation: "list" },
      models: models(),
      orm,
      request,
      context,
    });
    expect(first.cursor).toBe(at);

    // Committed after that list, within the same millisecond.
    store.push({ id: "2", title: "same ms", listId: "list-a", updatedAt: at });

    const next: any = await executeSyncOperation({
      body: { model: "tasks", operation: "list", since: first.cursor },
      models: models(),
      orm,
      request,
      context,
    });
    expect(next.rows.map((row: any) => row.id)).toContain("2");
    expect(next.cursor).toBe(at);
  });

  it.each([["not a date"], [42], [{ gt: "2026-01-01" }]])(
    "rejects a malformed cursor %j as invalid input",
    async (since) => {
      const { orm, calls } = makeOrm();
      await expect(
        executeSyncOperation({
          body: { model: "tasks", operation: "list", since: since as any },
          models: models(),
          orm,
          request,
          context,
        }),
      ).rejects.toMatchObject({ code: "invalid_input", status: 400 });
      expect(calls).toHaveLength(0);
    },
  );

  it("injects scope columns on insert and ignores client-supplied ones", async () => {
    const { orm, store } = makeOrm();

    await executeSyncOperation({
      body: {
        model: "tasks",
        operation: "insert",
        input: { id: "9", title: "x", listId: "list-HIJACK", bogus: 1 },
      },
      models: models(),
      orm,
      request,
      context,
    });

    expect(store[0]).toMatchObject({ id: "9", title: "x", listId: "list-a" });
    expect(store[0]).not.toHaveProperty("bogus"); // unknown columns dropped
  });

  it("cannot update a row outside the caller's scope", async () => {
    const { orm, store } = makeOrm([{ id: "1", title: "theirs", listId: "list-b" }]);

    await expect(
      executeSyncOperation({
        body: { model: "tasks", operation: "update", input: { id: "1", title: "hacked" } },
        models: models(),
        orm,
        request,
        context,
      }),
    ).rejects.toThrow(SyncOperationError);

    expect(store[0]!.title).toBe("theirs");
  });

  it("cannot delete a row outside the caller's scope", async () => {
    const { orm, store } = makeOrm([{ id: "1", title: "theirs", listId: "list-b" }]);

    await expect(
      executeSyncOperation({
        body: { model: "tasks", operation: "delete", input: { id: "1" } },
        models: models(),
        orm,
        request,
        context,
      }),
    ).rejects.toThrow(/No tasks row matched/);
    expect(store).toHaveLength(1);
  });

  it("refuses writes to a read-only model", async () => {
    const { orm } = makeOrm();
    await expect(
      executeSyncOperation({
        body: { model: "tasks", operation: "insert", input: { title: "x" } },
        models: models({ tasks: "read" }),
        orm,
        request,
        context,
      }),
    ).rejects.toMatchObject({ code: "read_only" });
  });

  it("refuses any operation on a model that is not exposed", async () => {
    const { orm } = makeOrm();
    await expect(
      executeSyncOperation({
        body: { model: "secrets", operation: "list" },
        models: models(),
        orm,
        request,
        context,
      }),
    ).rejects.toMatchObject({ code: "not_exposed" });
  });

  it("requires the key for update and delete", async () => {
    const { orm } = makeOrm();
    await expect(
      executeSyncOperation({
        body: { model: "tasks", operation: "update", input: { title: "x" } },
        models: models(),
        orm,
        request,
        context,
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("never lets an update rewrite the primary key", async () => {
    const { orm, store } = makeOrm([{ id: "1", title: "mine", listId: "list-a" }]);

    await executeSyncOperation({
      body: { model: "tasks", operation: "update", input: { id: "1", title: "renamed" } },
      models: models(),
      orm,
      request,
      context,
    });

    expect(store[0]).toMatchObject({ id: "1", title: "renamed" });
  });
});

describe("sync production runtime hook", () => {
  it("serves sync requests through the Web Request/Response boundary", async () => {
    const { orm } = makeOrm([
      { id: "1", title: "mine", listId: "list-a", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    const plugin = sync({
      schema: schema as any,
      client: orm,
      models: { tasks: "read" },
      where: false,
    });

    const response = await plugin.runtime!.before!({
      request: new Request("https://app.test/_farm/sync", {
        method: "POST",
        body: JSON.stringify({ model: "tasks", operation: "list" }),
        headers: { "content-type": "application/json", origin: "https://app.test" },
      }),
      ctx: {},
      kind: "request",
      req: {} as never,
      route: undefined,
      signal: new AbortController().signal,
      waitUntil() {},
    } as any);

    expect(response).toBeInstanceOf(Response);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      rows: [{ id: "1", title: "mine" }],
      full: true,
    });
  });

  it("connects again after the first connection failed", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const { orm } = makeOrm([{ id: "1", title: "mine", listId: "list-a" }]);
    const client = vi.fn(async () => orm);
    client.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    const plugin = sync({
      schema: schema as any,
      client,
      models: { tasks: "read" },
      where: false,
    });
    const list = async () => {
      const response = await plugin.runtime!.before!({
        request: new Request("https://app.test/_farm/sync", {
          method: "POST",
          body: JSON.stringify({ model: "tasks", operation: "list" }),
          headers: { "content-type": "application/json", origin: "https://app.test" },
        }),
      } as any);
      return (response as Response).status;
    };

    expect(await list()).toBe(500);
    expect(await list()).toBe(200);
    expect(await list()).toBe(200);
    expect(client).toHaveBeenCalledTimes(2);
  });

  it("falls through to the Node adapter when the runtime Request has no body", async () => {
    // The development server invokes runtime hooks with a Request built from
    // headers only; the Node stream is readable solely by the legacy
    // beforeRequest adapter. Answering here would 400 every dev operation.
    const { orm } = makeOrm([]);
    const plugin = sync({
      schema: schema as any,
      client: orm,
      models: { tasks: "read" },
      where: false,
    });

    const response = await plugin.runtime!.before!({
      request: new Request("https://app.test/_farm/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
      }),
      ctx: {},
      kind: "request",
      req: {} as never,
      route: undefined,
      signal: new AbortController().signal,
      waitUntil() {},
    } as any);

    expect(response).toBeUndefined();
  });

  it("falls through when an upstream consumer already read the body", async () => {
    const { orm } = makeOrm([]);
    const plugin = sync({
      schema: schema as any,
      client: orm,
      models: { tasks: "read" },
      where: false,
    });

    const request = new Request("https://app.test/_farm/sync", {
      method: "POST",
      body: JSON.stringify({ model: "tasks", operation: "list" }),
      headers: { "content-type": "application/json", origin: "https://app.test" },
    });
    await request.text(); // consume, like an upstream plugin would

    const response = await plugin.runtime!.before!({
      request,
      ctx: {},
      kind: "request",
      req: {} as never,
      route: undefined,
      signal: new AbortController().signal,
      waitUntil() {},
    } as any);

    expect(response).toBeUndefined();
  });
});

describe("key generation on insert", () => {
  const context = { listId: "list-a" };

  it("generates a key when the client omits one", async () => {
    const { orm, store } = makeOrm();

    const created: any = await executeSyncOperation({
      body: { model: "tasks", operation: "insert", input: { title: "no id supplied" } },
      models: models(),
      orm,
      request,
      context,
    });

    expect(typeof created.id).toBe("string");
    expect(created.id).not.toHaveLength(0);
    // The row must be addressable afterwards.
    expect(store[0]!.id).toBe(created.id);
  });

  it("keeps a client-supplied key so optimistic rows stay addressable", async () => {
    const { orm } = makeOrm();

    const created: any = await executeSyncOperation({
      body: { model: "tasks", operation: "insert", input: { id: "client-key", title: "x" } },
      models: models(),
      orm,
      request,
      context,
    });

    expect(created.id).toBe("client-key");
  });
});

describe("server-owned scope columns", () => {
  const context = { listId: "list-a" };

  it("ignores a client attempt to reassign the scope column on update", async () => {
    const { orm, store } = makeOrm([{ id: "1", title: "mine", listId: "list-a" }]);

    await executeSyncOperation({
      body: {
        model: "tasks",
        operation: "update",
        // A row moved into another caller's scope would appear in their
        // synced view as if they authored it.
        input: { id: "1", title: "renamed", listId: "list-b" },
      },
      models: models(),
      orm,
      request,
      context,
    });

    expect(store[0]).toMatchObject({ id: "1", title: "renamed", listId: "list-a" });
  });

  it("keeps a primary-key row filter intact instead of letting the client key replace it", async () => {
    const scoped = resolveSyncModels(
      schema as any,
      { tasks: "write" },
      ({ context: ctx }) => ({ id: (ctx as any).userId }),
      true,
    );
    const { orm, store } = makeOrm([
      { id: "victim", title: "not yours", listId: "x" },
      { id: "attacker", title: "yours", listId: "x" },
    ]);

    await expect(
      executeSyncOperation({
        body: { model: "tasks", operation: "update", input: { id: "victim", title: "planted" } },
        models: scoped,
        orm,
        request,
        context: { userId: "attacker" },
      }),
    ).rejects.toMatchObject({ code: "not_found" });

    await expect(
      executeSyncOperation({
        body: { model: "tasks", operation: "delete", input: { id: "victim" } },
        models: scoped,
        orm,
        request,
        context: { userId: "attacker" },
      }),
    ).rejects.toMatchObject({ code: "not_found" });

    expect(store.find((row) => row.id === "victim")).toMatchObject({ title: "not yours" });
  });
});

describe("primary keys must be single values", () => {
  const context = { listId: "list-a" };
  const rows = () => [
    { id: "1", title: "a", listId: "list-a" },
    { id: "2", title: "b", listId: "list-a" },
  ];

  it.each(["update", "delete"] as const)(
    "rejects an operator object as the %s key",
    async (operation) => {
      const { orm, store } = makeOrm(rows());

      await expect(
        executeSyncOperation({
          body: { model: "tasks", operation, input: { id: { not: null }, title: "x" } },
          models: models(),
          orm,
          request,
          context,
        }),
      ).rejects.toMatchObject({ code: "invalid_input" });

      expect(store).toHaveLength(2);
      expect(store[0]).toMatchObject({ title: "a" });
    },
  );

  it("rejects an operator object as the insert key", async () => {
    const { orm, store } = makeOrm();

    await expect(
      executeSyncOperation({
        body: { model: "tasks", operation: "insert", input: { id: { gte: "" }, title: "x" } },
        models: models(),
        orm,
        request,
        context,
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });

    expect(store).toHaveLength(0);
  });
});

describe("sync middleware", () => {
  it("rejects a middleware entry that is not a function at config time", () => {
    // createServerMiddleware() returns a frozen descriptor, not a function;
    // calling it per request would answer every operation with a 500.
    expect(() =>
      sync({
        schema: schema as any,
        client: {},
        models: { tasks: "read" },
        where: false,
        middleware: [{ __farmServerFnMiddleware: true, handler() {} } as any],
      }),
    ).toThrow(/middleware\[0\] must be a function/);
  });
});

describe("sync endpoint origin checks", () => {
  const listBody = JSON.stringify({ model: "tasks", operation: "list" });

  function makePlugin(options: Record<string, unknown> = {}) {
    const { orm } = makeOrm([{ id: "1", title: "mine", listId: "list-a" }]);
    return sync({
      schema: schema as any,
      client: orm,
      models: { tasks: "read" },
      where: false,
      ...options,
    });
  }

  async function send(plugin: any, headers: Record<string, string>) {
    return plugin.runtime!.before!({
      request: new Request("https://app.test/_farm/sync", {
        method: "POST",
        body: listBody,
        headers: { "content-type": "application/json", ...headers },
      }),
      ctx: {},
      kind: "request",
      req: {} as never,
      route: undefined,
      signal: new AbortController().signal,
      waitUntil() {},
    } as any);
  }

  it("rejects a cross-site request even when it arrives as a simple POST", async () => {
    const response = await send(makePlugin(), {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    });

    expect(response?.status).toBe(403);
    await expect(response?.json()).resolves.toMatchObject({
      error: { code: "unauthorized" },
    });
  });

  it("rejects a state-changing POST with no origin metadata", async () => {
    const response = await send(makePlugin(), {});
    expect(response?.status).toBe(403);
  });

  it("accepts the app's own origin", async () => {
    const response = await send(makePlugin(), { origin: "https://app.test" });
    expect(response?.status).toBe(200);
  });

  it("accepts an origin the app explicitly allows", async () => {
    const response = await send(makePlugin({ allowedOrigins: ["https://partner.example"] }), {
      origin: "https://partner.example",
    });
    expect(response?.status).toBe(200);
  });
});
