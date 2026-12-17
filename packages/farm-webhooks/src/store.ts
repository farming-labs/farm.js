import { sha256Hex } from "./shared.js";

/**
 * Key-value storage contract compatible with any `@farm.js/core/storage` client
 * (`postgresStorage`, `sqliteStorage`, `redisStorage`, `memoryStorage`, `getStorage(...)`,
 * or any unstorage instance).
 */
export interface WebhookKeyValueStorage {
  getItem<T = unknown>(key: string): T | null | Promise<T | null>;
  setItem(key: string, value: any): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
  getKeys(base?: string): string[] | Promise<string[]>;
  ready?(): Promise<unknown>;
  getMount?(key?: string): { driver?: { name?: string } } | undefined;
}

/** Either a Farm.js storage client/unstorage instance, or a named Farm.js storage mount. */
export type WebhookStorageInput = string | WebhookKeyValueStorage;

export type WebhookDeliveryStatus = "pending" | "retrying" | "delivered" | "failed";

export interface WebhookEndpointRecord {
  v: 1;
  id: string;
  owner: string;
  url: string;
  events: string[];
  description: string | null;
  enabled: boolean;
  disabledAt: string | null;
  disabledReason: string | null;
  consecutiveFailures: number;
  secret: string;
  previousSecret: string | null;
  previousSecretExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Public endpoint view. Never exposes signing secrets. */
export interface WebhookEndpoint {
  id: string;
  owner: string;
  url: string;
  events: string[];
  description: string | null;
  enabled: boolean;
  disabledAt: string | null;
  disabledReason: string | null;
  consecutiveFailures: number;
  previousSecretExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Returned once on endpoint creation or secret rotation. */
export interface WebhookEndpointWithSecret extends WebhookEndpoint {
  secret: string;
}

export interface WebhookDeliveryAttempt {
  attempt: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  statusCode: number | null;
  responseBody: string | null;
  error: string | null;
  succeeded: boolean;
}

export interface WebhookDeliveryRecord {
  v: 1;
  id: string;
  owner: string;
  endpointId: string;
  endpointUrl: string;
  eventKey: string;
  eventType: string;
  body: string;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  replayedFrom: string | null;
  createdAt: string;
  updatedAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  dueKey: string | null;
  gcKey: string | null;
  ownerIndexKey: string;
  endpointIndexKey: string;
  attempts: WebhookDeliveryAttempt[];
}

export interface WebhookDelivery {
  id: string;
  owner: string;
  endpointId: string;
  endpointUrl: string;
  eventKey: string;
  eventType: string;
  body: string;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  replayedFrom: string | null;
  createdAt: string;
  updatedAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  attempts: WebhookDeliveryAttempt[];
}

export interface WebhookReceiveDedupeRecord {
  v: 1;
  receiver: string;
  eventId: string;
  receivedAt: string;
  expiresAt: number;
  gcKey: string;
}

const TIMESTAMP_WIDTH = 16;

export function isWebhookStorageObject(value: unknown): value is WebhookKeyValueStorage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["getItem"] === "function" &&
    typeof candidate["setItem"] === "function" &&
    typeof candidate["removeItem"] === "function" &&
    typeof candidate["getKeys"] === "function"
  );
}

export function padTimestamp(ms: number): string {
  return String(Math.max(0, Math.floor(ms))).padStart(TIMESTAMP_WIDTH, "0");
}

export function makeTimedIndexKey(prefix: string, timestampMs: number, id: string): string {
  return `${prefix}:${padTimestamp(timestampMs)}:${id}`;
}

export function parseTimedIndexKey(
  key: string,
  prefix: string,
): { timestampMs: number; id: string } | null {
  const head = `${prefix}:`;
  if (!key.startsWith(head)) return null;
  const rest = key.slice(head.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  const ts = Number(rest.slice(0, sep));
  const id = rest.slice(sep + 1);
  if (!Number.isFinite(ts) || !id) return null;
  return { timestampMs: ts, id };
}

export function toPublicEndpoint(record: WebhookEndpointRecord): WebhookEndpoint {
  return {
    id: record.id,
    owner: record.owner,
    url: record.url,
    events: [...record.events],
    description: record.description,
    enabled: record.enabled,
    disabledAt: record.disabledAt,
    disabledReason: record.disabledReason,
    consecutiveFailures: record.consecutiveFailures,
    previousSecretExpiresAt: record.previousSecretExpiresAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function toPublicDelivery(record: WebhookDeliveryRecord): WebhookDelivery {
  return {
    id: record.id,
    owner: record.owner,
    endpointId: record.endpointId,
    endpointUrl: record.endpointUrl,
    eventKey: record.eventKey,
    eventType: record.eventType,
    body: record.body,
    status: record.status,
    attemptCount: record.attemptCount,
    maxAttempts: record.maxAttempts,
    replayedFrom: record.replayedFrom,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastAttemptAt: record.lastAttemptAt,
    nextAttemptAt: record.nextAttemptAt,
    deliveredAt: record.deliveredAt,
    lastStatusCode: record.lastStatusCode,
    lastError: record.lastError,
    attempts: record.attempts.map((attempt) => ({ ...attempt })),
  };
}

export class WebhookStore {
  private readonly storageInput: WebhookStorageInput;
  private storageModulePromise: Promise<typeof import("@farm.js/core/storage")> | undefined;
  private resolvedStoragePromise: Promise<WebhookKeyValueStorage> | undefined;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(storageInput: WebhookStorageInput) {
    this.storageInput = storageInput;
  }

  /** Serialize operations on one logical key within this process. */
  withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(key, settled);
    void settled.then(() => {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    return next;
  }

  async storage(): Promise<WebhookKeyValueStorage> {
    if (typeof this.storageInput !== "string") {
      if (typeof this.storageInput.ready === "function") {
        this.resolvedStoragePromise ??= this.storageInput
          .ready()
          .then(() => this.storageInput as WebhookKeyValueStorage);
        return this.resolvedStoragePromise;
      }
      return this.storageInput;
    }
    this.storageModulePromise ??= import("@farm.js/core/storage");
    const { getStorage } = await this.storageModulePromise;
    return getStorage(this.storageInput) as unknown as WebhookKeyValueStorage;
  }

  private async ownerHash(owner: string): Promise<string> {
    return (await sha256Hex(owner)).slice(0, 32);
  }

  async putEndpoint(record: WebhookEndpointRecord): Promise<void> {
    const storage = await this.storage();
    const ownerKey = `owner-endpoints:${await this.ownerHash(record.owner)}:${record.id}`;
    await storage.setItem(`endpoints:${record.id}`, record);
    await storage.setItem(ownerKey, record.id);
  }

  async getEndpoint(id: string): Promise<WebhookEndpointRecord | null> {
    if (!id) return null;
    const storage = await this.storage();
    const record = await storage.getItem<WebhookEndpointRecord>(`endpoints:${id}`);
    return record && typeof record === "object" && record.v === 1 && record.id === id
      ? record
      : null;
  }

  async listEndpointsByOwner(owner: string): Promise<WebhookEndpointRecord[]> {
    const storage = await this.storage();
    const prefix = `owner-endpoints:${await this.ownerHash(owner)}`;
    const keys = await storage.getKeys(prefix);
    const endpoints: WebhookEndpointRecord[] = [];
    for (const key of keys) {
      const id = await storage.getItem<string>(key);
      if (typeof id !== "string") continue;
      const record = await this.getEndpoint(id);
      if (record && record.owner === owner) endpoints.push(record);
    }
    endpoints.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    return endpoints;
  }

  async deleteEndpoint(record: WebhookEndpointRecord): Promise<void> {
    const storage = await this.storage();
    const ownerKey = `owner-endpoints:${await this.ownerHash(record.owner)}:${record.id}`;
    await storage.removeItem(ownerKey);
    await storage.removeItem(`endpoints:${record.id}`);
  }

  async createDeliveryIndexKeys(
    owner: string,
    endpointId: string,
    createdAtMs: number,
    id: string,
  ) {
    const hash = await this.ownerHash(owner);
    const ts = padTimestamp(createdAtMs);
    return {
      ownerIndexKey: `owner-deliveries:${hash}:${ts}:${id}`,
      endpointIndexKey: `endpoint-deliveries:${endpointId}:${ts}:${id}`,
    };
  }

  async putDelivery(record: WebhookDeliveryRecord): Promise<void> {
    const storage = await this.storage();
    await storage.setItem(`deliveries:${record.id}`, record);
    await storage.setItem(record.ownerIndexKey, record.id);
    await storage.setItem(record.endpointIndexKey, record.id);
    if (record.dueKey) await storage.setItem(record.dueKey, record.id);
    if (record.gcKey) await storage.setItem(record.gcKey, record.id);
  }

  async updateDelivery(
    previous: WebhookDeliveryRecord,
    next: WebhookDeliveryRecord,
  ): Promise<void> {
    const storage = await this.storage();
    await storage.setItem(`deliveries:${next.id}`, next);
    if (next.dueKey && next.dueKey !== previous.dueKey) {
      await storage.setItem(next.dueKey, next.id);
    }
    if (previous.dueKey && previous.dueKey !== next.dueKey) {
      await storage.removeItem(previous.dueKey);
    }
    if (next.gcKey && next.gcKey !== previous.gcKey) {
      await storage.setItem(next.gcKey, next.id);
    }
    if (previous.gcKey && previous.gcKey !== next.gcKey) {
      await storage.removeItem(previous.gcKey);
    }
  }

  async getDelivery(id: string): Promise<WebhookDeliveryRecord | null> {
    if (!id) return null;
    const storage = await this.storage();
    const record = await storage.getItem<WebhookDeliveryRecord>(`deliveries:${id}`);
    return record && typeof record === "object" && record.v === 1 && record.id === id
      ? record
      : null;
  }

  async listDeliveriesByOwner(
    owner: string,
    filter: {
      endpointId?: string | undefined;
      status?: WebhookDeliveryStatus | undefined;
      limit?: number | undefined;
    } = {},
  ): Promise<WebhookDeliveryRecord[]> {
    const storage = await this.storage();
    const base = filter.endpointId
      ? `endpoint-deliveries:${filter.endpointId}`
      : `owner-deliveries:${await this.ownerHash(owner)}`;
    const keys = (await storage.getKeys(base)).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 200));
    const results: WebhookDeliveryRecord[] = [];
    for (const key of keys) {
      if (results.length >= limit) break;
      const id = await storage.getItem<string>(key);
      if (typeof id !== "string") continue;
      const record = await this.getDelivery(id);
      if (!record || record.owner !== owner) continue;
      if (filter.status && record.status !== filter.status) continue;
      results.push(record);
    }
    return results;
  }

  async listDueDeliveries(now: number, limit: number): Promise<Array<{ key: string; id: string }>> {
    const storage = await this.storage();
    const keys = await storage.getKeys("due");
    return keys
      .map((key) => ({ key, parsed: parseTimedIndexKey(key, "due") }))
      .filter((entry) => entry.parsed !== null && entry.parsed.timestampMs <= now)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, limit)
      .map((entry) => ({ key: entry.key, id: entry.parsed!.id }));
  }

  async removeDueKey(key: string): Promise<void> {
    const storage = await this.storage();
    await storage.removeItem(key);
  }

  async pruneExpired(now: number, limit = 200): Promise<{ deliveries: number; received: number }> {
    const storage = await this.storage();
    let deliveries = 0;
    let received = 0;

    const deliveryGcKeys = (await storage.getKeys("gc"))
      .map((key) => ({ key, parsed: parseTimedIndexKey(key, "gc") }))
      .filter((entry) => entry.parsed !== null && entry.parsed.timestampMs <= now)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, limit);

    for (const entry of deliveryGcKeys) {
      const id = entry.parsed!.id;
      const record = await this.getDelivery(id);
      await storage.removeItem(entry.key);
      if (!record) continue;
      if (record.gcKey && record.gcKey !== entry.key) {
        await storage.removeItem(record.gcKey);
      }
      if (record.dueKey) await storage.removeItem(record.dueKey);
      await storage.removeItem(record.ownerIndexKey);
      await storage.removeItem(record.endpointIndexKey);
      await storage.removeItem(`deliveries:${id}`);
      deliveries += 1;
    }

    const receivedGcKeys = (await storage.getKeys("gc-received"))
      .map((key) => ({ key, parsed: parseTimedIndexKey(key, "gc-received") }))
      .filter((entry) => entry.parsed !== null && entry.parsed.timestampMs <= now)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, limit);

    for (const entry of receivedGcKeys) {
      const dedupeKey = entry.parsed!.id;
      await storage.removeItem(entry.key);
      await storage.removeItem(dedupeKey);
      received += 1;
    }

    return { deliveries, received };
  }

  async receiveDedupeKey(receiver: string, eventId: string): Promise<string> {
    const receiverHash = (await sha256Hex(receiver)).slice(0, 16);
    const eventHash = await sha256Hex(eventId);
    return `received:${receiverHash}:${eventHash}`;
  }

  async claimReceivedEvent(
    receiver: string,
    eventId: string,
    ttlMs: number,
    now: number,
  ): Promise<{ duplicate: boolean; key: string; gcKey?: string | undefined }> {
    const key = await this.receiveDedupeKey(receiver, eventId);
    return this.withLock(key, async () => {
      const storage = await this.storage();
      const existing = await storage.getItem<WebhookReceiveDedupeRecord>(key);
      if (
        existing &&
        typeof existing === "object" &&
        existing.v === 1 &&
        existing.expiresAt > now
      ) {
        return { duplicate: true, key };
      }
      const expiresAt = now + ttlMs;
      const gcKey = makeTimedIndexKey("gc-received", expiresAt, key);
      const record: WebhookReceiveDedupeRecord = {
        v: 1,
        receiver,
        eventId,
        receivedAt: new Date(now).toISOString(),
        expiresAt,
        gcKey,
      };
      await storage.setItem(key, record);
      await storage.setItem(gcKey, key);
      return { duplicate: false, key, gcKey };
    });
  }

  async releaseReceivedEvent(key: string, gcKey?: string): Promise<void> {
    await this.withLock(key, async () => {
      const storage = await this.storage();
      await storage.removeItem(key);
      if (gcKey) await storage.removeItem(gcKey);
    });
  }
}
