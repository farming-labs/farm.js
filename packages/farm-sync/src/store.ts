export type SyncRow = Record<string, unknown>;

export type SyncModelDescriptor = {
  key: string;
  access: "read" | "write";
  persist: boolean;
  cursor: string | null;
  /** Schema column names, for deriving an action's optimistic patch from its
   *  input. Absent on configs emitted before this field existed. */
  fields?: readonly string[];
  /** Scope fingerprint shared by every caller, set only for `where: false` models. */
  scope?: string;
};

export type SyncRuntimeConfig = {
  path: string;
  models: Record<string, SyncModelDescriptor>;
};

export type SyncStoreStatus = "idle" | "loading" | "ready" | "error";

/** A write the server refused, kept until the user retries or dismisses it. */
export type SyncWriteFailure = {
  id: number;
  /** "insert" | "update" | "delete", or a server action name. */
  operation: string;
  input: unknown;
  error: Error;
  at: number;
  /** Re-apply the optimistic state and send the write again. */
  retry: () => unknown;
  dismiss: () => void;
};

type OptimisticLayer =
  | { type: "upsert"; key: unknown; row: SyncRow }
  | { type: "delete"; key: unknown };

/**
 * In-memory rows for one model: confirmed server rows plus an ordered stack of
 * optimistic layers. Visible rows are the confirmed set with layers applied, so
 * a rollback is removing one layer rather than reconstructing prior state.
 */
export class SyncModelStore {
  private confirmed = new Map<string, SyncRow>();
  private layers: OptimisticLayer[] = [];
  private listeners = new Set<() => void>();
  private snapshot: SyncRow[] = [];
  private snapshotDirty = true;

  status: SyncStoreStatus = "idle";
  error: Error | null = null;
  cursor: string | null = null;
  /**
   * Fingerprint of the scope the confirmed rows belong to, as the server last
   * reported it. Null until a list succeeds (or public rows are hydrated).
   */
  scope: string | null = null;
  pending = 0;
  paused = 0;
  /** Rolled-back writes awaiting the user. Replaced, never mutated, so a
   *  useSyncExternalStore snapshot of it stays referentially stable. */
  failures: readonly SyncWriteFailure[] = [];
  /**
   * Bumped by reset(). A load or write that started before a reset compares
   * against it and drops its result, so a response for the previous session
   * cannot land in the store after it was cleared.
   */
  generation = 0;
  private nextFailureId = 1;
  /** Bumped on every local commit, so a list can tell which commits it raced. */
  revision = 0;
  /** When this client last wrote or deleted a row, by key, for lists still on their way. */
  private committedAt = new Map<string, number>();
  private listsSent = 0;
  private listApplied = 0;

  constructor(
    readonly name: string,
    readonly descriptor: SyncModelDescriptor,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Stable array identity between changes so `useSyncExternalStore` stays quiet. */
  getRows(): SyncRow[] {
    if (!this.snapshotDirty) return this.snapshot;

    const rows = new Map(this.confirmed);
    for (const layer of this.layers) {
      const id = String(layer.key);
      if (layer.type === "delete") rows.delete(id);
      else rows.set(id, layer.row);
    }

    this.snapshot = Array.from(rows.values());
    this.snapshotDirty = false;
    return this.snapshot;
  }

  get(key: unknown): SyncRow | undefined {
    return this.getRows().find((row) => String(row[this.descriptor.key]) === String(key));
  }

  setStatus(status: SyncStoreStatus, error: Error | null = null): void {
    this.status = status;
    this.error = error;
    this.emit();
  }

  /**
   * Apply a server snapshot or delta. A full result replaces confirmed rows. A
   * delta carrying `keys` also drops confirmed rows the server no longer lists:
   * deleted ones, and ones that left this caller's scope.
   *
   * `revision` is the store's revision when the list was sent. The server may
   * have read a row before a write or delete that this client committed since,
   * so for such a row this client's own version counts, not the list's.
   */
  applyServerRows(
    rows: SyncRow[],
    options: {
      full: boolean;
      cursor: string | null;
      keys?: unknown[];
      list?: number;
      revision?: number;
      scope?: string | null;
    },
  ): void {
    this.listApplied = options.list ?? this.listApplied;
    const sentAt = options.revision ?? this.revision;
    // Undefined for a row that this client deleted.
    const own = new Map<string, SyncRow | undefined>();
    for (const [id, committedAt] of this.committedAt) {
      if (committedAt > sentAt) own.set(id, this.confirmed.get(id));
      // Lists sent before this one are not applied anymore, so nothing asks for it again.
      else this.committedAt.delete(id);
    }

    if (options.full) this.confirmed.clear();
    for (const row of rows) {
      const id = String(row[this.descriptor.key]);
      const kept = own.has(id) && !this.isLater(row, own.get(id)) ? own.get(id) : row;
      own.delete(id);
      if (kept) this.confirmed.set(id, kept);
    }
    for (const [id, row] of own) {
      if (row) this.confirmed.set(id, row);
    }
    if (!options.full && options.keys) {
      const listed = new Set(options.keys.map(String));
      for (const id of this.confirmed.keys()) {
        if (!listed.has(id) && !this.committedAt.has(id)) this.confirmed.delete(id);
      }
    }
    this.cursor = options.cursor ?? this.cursor;
    if (options.scope !== undefined) this.scope = options.scope;
    this.status = "ready";
    this.error = null;
    this.invalidate();
  }

  /**
   * Whether the cursor column shows that a listed row is later than this client's version. A row
   * that this client deleted stays gone: a later cursor then only says that someone changed it
   * before the delete, which the server read before it too.
   */
  private isLater(listed: SyncRow, own: SyncRow | undefined): boolean {
    const field = this.descriptor.cursor;
    if (!field || !own) return false;
    return new Date(listed[field] as string) > new Date(own[field] as string);
  }

  /** Number a list before it is sent, for `isOutdated` and `applyServerRows`. */
  startList(): number {
    this.listsSent += 1;
    return this.listsSent;
  }

  /** Whether the rows of a list that was sent later are in the store already. */
  isOutdated(list: number): boolean {
    return list < this.listApplied;
  }

  addLayer(layer: OptimisticLayer): () => void {
    this.layers.push(layer);
    this.invalidate();
    return () => this.removeLayer(layer);
  }

  removeLayer(layer: OptimisticLayer): void {
    const index = this.layers.indexOf(layer);
    if (index === -1) return;
    this.layers.splice(index, 1);
    this.invalidate();
  }

  /** Fold a confirmed server row in and drop the layer that predicted it. */
  commitLayer(layer: OptimisticLayer, confirmed: SyncRow | null): void {
    const index = this.layers.indexOf(layer);
    if (index !== -1) this.layers.splice(index, 1);

    this.revision += 1;
    if (layer.type === "delete") {
      this.confirmed.delete(String(layer.key));
      this.committedAt.set(String(layer.key), this.revision);
    } else {
      const id = String((confirmed && confirmed[this.descriptor.key]) ?? layer.key);
      this.confirmed.set(id, confirmed ?? layer.row);
      this.committedAt.set(id, this.revision);
    }
    this.invalidate();
  }

  mergeRow(key: unknown, changes: SyncRow): SyncRow {
    const current = this.get(key) ?? { [this.descriptor.key]: key };
    return { ...current, ...changes };
  }

  /**
   * Forget everything this store holds for a session change: confirmed rows,
   * optimistic layers, recorded failures, and the incremental cursor. The next
   * load is a full one, scoped to whoever is signed in by then.
   */
  reset(): void {
    this.generation += 1;
    this.confirmed.clear();
    this.committedAt.clear();
    this.layers = [];
    this.failures = [];
    this.cursor = null;
    this.scope = null;
    this.status = "idle";
    this.error = null;
    this.invalidate();
  }

  /** Rows worth persisting: confirmed only, never optimistic guesses. */
  confirmedRows(): SyncRow[] {
    return Array.from(this.confirmed.values());
  }

  hydrate(rows: SyncRow[], cursor: string | null, scope: string | null = null): void {
    if (this.confirmed.size > 0) return; // live data always wins
    for (const row of rows) {
      this.confirmed.set(String(row[this.descriptor.key]), row);
    }
    this.cursor = cursor;
    this.scope = scope;
    if (rows.length > 0) this.status = "ready";
    this.invalidate();
  }

  /**
   * Fold saved rows under a delta the server confirmed for the same scope.
   * Rows this session already holds win; the delta's `keys` prunes the rest.
   */
  seed(rows: SyncRow[]): void {
    for (const row of rows) {
      const id = String(row[this.descriptor.key]);
      // One that this client wrote and that is not here anymore was deleted.
      if (!this.confirmed.has(id) && !this.committedAt.has(id)) this.confirmed.set(id, row);
    }
    this.invalidate();
  }

  /** True when no optimistic layer still shadows this row's key. */
  isPersisted(row: SyncRow): boolean {
    const key = String(row[this.descriptor.key]);
    return !this.layers.some((layer) => String(layer.key) === key);
  }

  recordFailure(entry: {
    operation: string;
    input: unknown;
    error: Error;
    retry: () => unknown;
  }): void {
    const id = this.nextFailureId++;
    const failure: SyncWriteFailure = {
      id,
      operation: entry.operation,
      input: entry.input,
      error: entry.error,
      at: Date.now(),
      // Retrying is a fresh write; the stale entry goes first so a second
      // refusal records once instead of stacking duplicates.
      retry: () => {
        this.dismissFailure(id);
        return entry.retry();
      },
      dismiss: () => this.dismissFailure(id),
    };
    this.failures = [...this.failures, failure];
    this.emit();
  }

  dismissFailure(id: number): void {
    if (!this.failures.some((failure) => failure.id === id)) return;
    this.failures = this.failures.filter((failure) => failure.id !== id);
    this.emit();
  }

  trackPending(delta: number): void {
    this.pending = Math.max(0, this.pending + delta);
    this.emit();
  }

  trackPaused(delta: number): void {
    this.paused = Math.max(0, this.paused + delta);
    this.emit();
  }

  private invalidate(): void {
    this.snapshotDirty = true;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
