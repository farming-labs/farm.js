/**
 * Compile-time contract for the generated SyncModels map. Never imported at
 * runtime; `pnpm --filter @farm.js/sync type-check` fails if any expectation
 * breaks. Mirrors what the generated farm.d.ts does in an app.
 */
import {
  sync,
  type SyncMiddleware,
  type SyncMiddlewareContext,
  type SyncWhereContext,
} from "./index.js";
import { useLiveQuery, useSyncAction } from "./react.js";

declare module "./client.js" {
  interface SyncModels {
    tasks: { id: string; title: string; status: "open" | "done" | "archived" };
    lists: { id: string; name: string };
  }
  interface SyncModelInputs {
    tasks: { id?: string; title: string; status?: "open" | "done" | "archived" };
    lists: { id?: string; name: string };
  }
}

export function compileTimeContract() {
  const tasks = useLiveQuery("tasks", (t) => t.status === "open");

  // Rows and writes are typed from the model the first argument names.
  const title: string = tasks.rows[0]!.title;
  tasks.insert({ title: "typed" }); // id and status optional per the input map
  tasks.update("t1", { status: "done" });
  const persisted: boolean = tasks.isPersisted(tasks.rows[0]!);

  // A row may have no value to sort by.
  useLiveQuery("tasks", undefined, { orderBy: (t) => (t.status === "open" ? t.title : null) });
  useLiveQuery("tasks", undefined, { orderBy: () => undefined });

  // @ts-expect-error unknown model name
  useLiveQuery("task", () => true);
  // @ts-expect-error no such field on tasks
  useLiveQuery("tasks", (t) => t.stauts === "open");
  // @ts-expect-error "opne" is outside the enum union
  useLiveQuery("tasks", (t) => t.status === "opne");
  // @ts-expect-error the row type follows the named model: lists has no status
  useLiveQuery("lists", (t) => t.status === "open");
  // @ts-expect-error unknown insert field
  tasks.insert({ titel: "typo" });
  // @ts-expect-error title is required on insert
  tasks.insert({ status: "open" });

  // The model-name form is the plain write surface; reads never mutate.
  const writes = useSyncAction("tasks");
  writes.insert({ title: "typed" });
  writes.update("t1", { status: "done" });
  const counts: number = writes.inFlight + writes.queued;
  // @ts-expect-error unknown insert field on the CRUD form
  writes.insert({ titel: "typo" });
  // @ts-expect-error unknown model on the CRUD form
  useSyncAction("task");

  const complete = useSyncAction((input: { id: string }) => Promise.resolve(input), "tasks", {
    optimistic: { status: "done" },
  });
  const handle = complete({ id: "t1" });

  // The function form works too when the patch depends on the input.
  useSyncAction((input: { id: string; note: string }) => Promise.resolve(input), "tasks", {
    optimistic: (input) => ({ title: input.note }),
  });

  // @ts-expect-error unknown model on an action binding
  useSyncAction((input: { id: string }) => Promise.resolve(input), "task");
  useSyncAction((input: { id: string }) => Promise.resolve(input), "tasks", {
    // @ts-expect-error the optimistic patch is checked against the model's row
    optimistic: { status: "opne" },
  });

  return { title, persisted, handle, counts };
}

interface Org {
  id: string;
}

/** `where` reads what the middleware returns. */
export function contextContract(schema: Parameters<typeof sync>[0]["schema"]) {
  const withOrg = async ({ request }: SyncMiddlewareContext) => {
    if (!request.headers.get("cookie")) throw new Error("Not signed in");
    return { org: { id: "o1" } as Org, role: "member" };
  };
  const withRole = () => ({ role: 1 });
  const withUser = async ({ request }: SyncMiddlewareContext) =>
    request.headers.get("cookie") ? { user: { id: "u1" } } : undefined;

  sync({
    schema,
    models: {
      tasks: "write",
      lists: { access: "read", where: ({ context }) => ({ orgId: context.org.id }) },
    },
    middleware: [withOrg],
    where: ({ context }) => {
      const id: string = context.org.id;
      // @ts-expect-error a field that no middleware returns
      context.orgs;
      // @ts-expect-error a field that the org does not have
      context.org.uuid;
      return { orgId: id };
    },
  });

  // In order: a later middleware replaces a field, and one that can return nothing may add none.
  sync({
    schema,
    models: { tasks: "write" },
    middleware: [withOrg, withRole, withUser],
    where: ({ context }) => {
      const role: number = context.role;
      // @ts-expect-error nobody may be signed in
      context.user.id;
      return { orgId: context.org.id, role, ownerId: context.user?.id ?? null };
    },
  });

  // Written in place, before `where`.
  sync({
    schema,
    models: { tasks: "write" },
    middleware: [({ request }) => ({ listId: request.url })],
    where: ({ context }) => {
      const listId: string = context.listId;
      return { listId };
    },
  });

  // Without a type for the middleware, the fields are unknown, as they were.
  const untyped: SyncMiddleware = () => ({ listId: "l1" });
  const list: SyncMiddleware[] = [withOrg, untyped];
  for (const middleware of [[untyped], list, undefined]) {
    sync({
      schema,
      models: { tasks: "write" },
      middleware,
      where: ({ context }) => {
        const listId: unknown = context.listId;
        // @ts-expect-error unknown
        context.listId.length;
        return { listId };
      },
    });
  }

  // Filters and options that name their types keep working.
  const byOrg = ({ context }: SyncWhereContext) => ({ orgId: (context.org as Org).id });
  sync({ schema, models: { tasks: "write" }, middleware: [withOrg], where: byOrg });
  sync({
    schema,
    models: { tasks: "write" },
    where: ({ context }) => ({ listId: context.listId }),
    middleware: [() => ({ listId: "l1" })],
  });
  sync({
    schema,
    models: { tasks: "write" },
    middleware: [withOrg],
    where: ({ context }) => ({ orgId: (context as { org: Org }).org.id }),
  });
}
