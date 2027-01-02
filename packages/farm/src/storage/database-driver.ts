import type { Database } from "db0";
import type { Driver } from "unstorage";

/** A database, and the storage driver that runs its queries on it. */
export interface StorageDatabaseConnection {
  database: Database;
  driver: Driver;
}

interface ActiveConnection extends StorageDatabaseConnection {
  /** Settles once the client is connected. Unset until the first operation. */
  ready?: Promise<void>;
  /** The server or the network closed it. */
  closed: boolean;
  /** An operation succeeded on it. */
  worked: boolean;
  /** Operations that still run on it. */
  running: number;
}

/** `pg` and `mysql2` clients emit these. The clients without a connection of their own do not. */
interface DatabaseClientEvents {
  on?: (event: "error" | "end", listener: () => void) => unknown;
}

/**
 * A storage driver that opens its database again with `open` after it lost the connection.
 *
 * The SQL connectors keep their first client for good. Once the server closes it (a restart, an
 * idle timeout, a function that was paused) every later query fails, and as nothing listens to
 * the client's `error` event, that event can end the process. A first connection or table setup
 * that failed is kept in the same way.
 */
export function createReconnectingDatabaseDriver(open: () => StorageDatabaseConnection): Driver {
  const start = (): ActiveConnection => ({ ...open(), closed: false, worked: false, running: 0 });
  let current = start();
  let disposed = false;

  /** Closes a replaced connection, once the operations that still run on it have ended. */
  const closeReplaced = (connection: ActiveConnection) => {
    if (connection === current || connection.running > 0) return;
    void connection.database.dispose().catch(() => {});
  };

  const replace = (connection: ActiveConnection) => {
    if (connection !== current || disposed) return;
    current = start();
    closeReplaced(connection);
  };

  async function connect(connection: ActiveConnection): Promise<void> {
    const client = (await connection.database.getInstance()) as DatabaseClientEvents | undefined;
    const markClosed = () => {
      connection.closed = true;
    };
    client?.on?.("error", markClosed);
    client?.on?.("end", markClosed);
  }

  async function runOnce(
    connection: ActiveConnection,
    method: keyof Driver,
    args: unknown[],
  ): Promise<unknown> {
    connection.running += 1;
    try {
      await (connection.ready ??= connect(connection));
      const operation = connection.driver[method] as (...args: unknown[]) => unknown;
      const result = await operation(...args);
      connection.worked = true;
      return result;
    } catch (error) {
      if (isConnectionError(error)) connection.closed = true;
      if (connection.closed || !connection.worked) replace(connection);
      throw error;
    } finally {
      connection.running -= 1;
      closeReplaced(connection);
    }
  }

  async function run(method: keyof Driver, args: unknown[]): Promise<unknown> {
    if (current.closed) replace(current);
    const connection = current;
    try {
      return await runOnce(connection, method, args);
    } catch (error) {
      // A connection that was idle may turn out to be closed only when it is used. The clients
      // have many errors for that, some without a code, so the closed connection decides, not the
      // error. A query that failed by itself just then fails again: key-value operations have the
      // same result when they run twice.
      if (!connection.closed || !connection.worked || disposed) throw error;
      return runOnce(current, method, args);
    }
  }

  const driver: Record<string, unknown> = { ...current.driver };
  for (const [name, value] of Object.entries(current.driver)) {
    if (typeof value !== "function") continue;
    driver[name] = (...args: unknown[]) => run(name as keyof Driver, args);
  }
  return {
    ...driver,
    getInstance: () => current.database,
    async dispose() {
      disposed = true;
      await current.database.dispose();
    },
  } as Driver;
}

/**
 * Whether a query failed because its connection closed. The clients give that error to the query
 * that was running, before their own event or instead of it. mysql2 marks it as fatal. Postgres
 * names it: class 08 is a connection exception, and 57P a server that shuts down or ends the
 * session.
 */
function isConnectionError(error: unknown): boolean {
  const { code, fatal } = (error ?? {}) as { code?: unknown; fatal?: unknown };
  return fatal === true || (typeof code === "string" && /^(?:08|57P)/.test(code));
}
