import { after } from "@farm.js/core/after";
import type { SafeFetchLookup } from "@farm.js/core/safe-fetch";
import { deliverHttpRequest } from "./destination.js";
import {
  makeTimedIndexKey,
  toPublicDelivery,
  toPublicEndpoint,
  type WebhookDelivery,
  type WebhookDeliveryAttempt,
  type WebhookDeliveryRecord,
  type WebhookEndpoint,
  type WebhookEndpointRecord,
  type WebhookStore,
} from "./store.js";
import { signWebhook } from "./verify-sign.js";

export const DEFAULT_MAX_ATTEMPTS = 6;
export const DEFAULT_DELIVERY_TIMEOUT_MS = 10_000;
export const DEFAULT_RETENTION_DAYS = 7;
export const DEFAULT_DISABLE_AFTER_FAILURES = 10;
export const DEFAULT_ROTATION_GRACE_SECONDS = 24 * 60 * 60;
export const DEFAULT_RETRY_BATCH_SIZE = 50;
export const DEFAULT_RETRY_BACKOFF_MS: readonly number[] = [
  60_000, // 1 minute
  300_000, // 5 minutes
  1_800_000, // 30 minutes
  7_200_000, // 2 hours
  28_800_000, // 8 hours
];

export interface WebhookEndpointDisabledEvent {
  endpoint: WebhookEndpoint;
  reason: string;
  consecutiveFailures: number;
  lastDelivery: WebhookDelivery;
}

export interface WebhookRetryTickResult {
  attempted: number;
  delivered: number;
  retried: number;
  failed: number;
  prunedDeliveries: number;
  prunedReceived: number;
}

export interface WebhookDeliveryEngineOptions {
  store: WebhookStore;
  maxAttempts?: number | undefined;
  timeoutMs?: number | undefined;
  retentionDays?: number | undefined;
  disableAfterFailures?: number | undefined;
  retryBatchSize?: number | undefined;
  retryBackoffMs?: readonly number[] | ((attempt: number) => number) | undefined;
  allowLocalUrls?: boolean | undefined;
  fetch?: typeof globalThis.fetch | undefined;
  lookup?: SafeFetchLookup | undefined;
  now?: (() => number) | undefined;
  onEndpointDisabled?: ((event: WebhookEndpointDisabledEvent) => void | Promise<void>) | undefined;
}

function activeEndpointSecrets(
  endpoint: WebhookEndpointRecord,
  nowMs: number,
): { secrets: string[]; expiredPrevious: boolean } {
  if (!endpoint.previousSecret) {
    return { secrets: [endpoint.secret], expiredPrevious: false };
  }
  if (!endpoint.previousSecretExpiresAt) {
    return { secrets: [endpoint.secret, endpoint.previousSecret], expiredPrevious: false };
  }
  const expiresAt = Date.parse(endpoint.previousSecretExpiresAt);
  if (Number.isFinite(expiresAt) && expiresAt > nowMs) {
    return { secrets: [endpoint.secret, endpoint.previousSecret], expiredPrevious: false };
  }
  return { secrets: [endpoint.secret], expiredPrevious: true };
}

export class WebhookDeliveryEngine {
  readonly maxAttempts: number;
  readonly timeoutMs: number;
  readonly retentionMs: number;
  readonly disableAfterFailures: number;
  readonly retryBatchSize: number;
  private readonly store: WebhookStore;
  private readonly retryBackoffMs: readonly number[] | ((attempt: number) => number);
  private readonly allowLocalUrls: boolean;
  private readonly customFetch: typeof globalThis.fetch | undefined;
  private readonly customLookup: SafeFetchLookup | undefined;
  private readonly nowFn: () => number;
  private readonly onEndpointDisabled:
    | ((event: WebhookEndpointDisabledEvent) => void | Promise<void>)
    | undefined;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(options: WebhookDeliveryEngineOptions) {
    this.store = options.store;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_DELIVERY_TIMEOUT_MS;
    this.retentionMs = (options.retentionDays ?? DEFAULT_RETENTION_DAYS) * 86_400_000;
    this.disableAfterFailures = options.disableAfterFailures ?? DEFAULT_DISABLE_AFTER_FAILURES;
    this.retryBatchSize = options.retryBatchSize ?? DEFAULT_RETRY_BATCH_SIZE;
    this.retryBackoffMs = options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
    this.allowLocalUrls = options.allowLocalUrls === true;
    this.customFetch = options.fetch;
    this.customLookup = options.lookup;
    this.nowFn = options.now ?? (() => Date.now());
    this.onEndpointDisabled = options.onEndpointDisabled;
  }

  now(): number {
    return this.nowFn();
  }

  computeBackoffMs(failedAttempt: number): number {
    if (typeof this.retryBackoffMs === "function") {
      const value = this.retryBackoffMs(failedAttempt);
      return Number.isFinite(value) && value >= 0 ? value : 0;
    }
    if (this.retryBackoffMs.length === 0) return 0;
    const index = Math.min(Math.max(0, failedAttempt - 1), this.retryBackoffMs.length - 1);
    const value = this.retryBackoffMs[index] ?? 0;
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }

  /** Create and persist one delivery record for a single endpoint. */
  async enqueueDelivery(input: {
    owner: string;
    endpoint: WebhookEndpointRecord;
    eventKey: string;
    eventType: string;
    body: string;
    maxAttempts?: number | undefined;
    replayedFrom?: string | null | undefined;
  }): Promise<WebhookDeliveryRecord> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const id = `msg_${crypto.randomUUID()}`;
    const { ownerIndexKey, endpointIndexKey } = await this.store.createDeliveryIndexKeys(
      input.owner,
      input.endpoint.id,
      nowMs,
      id,
    );
    const dueKey = makeTimedIndexKey("due", nowMs, id);
    const record: WebhookDeliveryRecord = {
      v: 1,
      id,
      owner: input.owner,
      endpointId: input.endpoint.id,
      endpointUrl: input.endpoint.url,
      eventKey: input.eventKey,
      eventType: input.eventType,
      body: input.body,
      status: "pending",
      attemptCount: 0,
      maxAttempts: input.maxAttempts ?? this.maxAttempts,
      replayedFrom: input.replayedFrom ?? null,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastAttemptAt: null,
      nextAttemptAt: nowIso,
      deliveredAt: null,
      lastStatusCode: null,
      lastError: null,
      dueKey,
      gcKey: null,
      ownerIndexKey,
      endpointIndexKey,
      attempts: [],
    };
    await this.store.putDelivery(record);
    return record;
  }

  /**
   * Schedule the first delivery attempts in Farm.js `after()` so the HTTP response finishes
   * promptly and serverless adapters keep the invocation alive via `waitUntil`. Outside an
   * active request lifecycle, runs the attempts asynchronously and tracks them for disposal.
   */
  scheduleAfterResponse(deliveryIds: readonly string[]): void {
    if (deliveryIds.length === 0) return;
    const work = async () => {
      await Promise.allSettled(deliveryIds.map((id) => this.attemptDelivery(id)));
    };
    const track = () => {
      const promise = work().finally(() => {
        this.inFlight.delete(promise);
      });
      this.inFlight.add(promise);
      return promise;
    };
    try {
      after(async () => {
        await track();
      });
    } catch {
      // Called outside a Farm.js request (for example in a script or unit test).
      void track();
    }
  }

  async waitForInFlight(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled(this.inFlight);
    }
  }

  /**
   * Run one delivery attempt for `deliveryId`, signing with Standard Webhooks v1 headers
   * (including any active previous secret during rotation) and applying the destination guard.
   */
  async attemptDelivery(
    deliveryId: string,
    options: { expectedDueKey?: string | undefined; force?: boolean | undefined } = {},
  ): Promise<WebhookDeliveryRecord | null> {
    let disabledNotification: WebhookEndpointDisabledEvent | undefined;

    const updated = await this.store.withLock(`delivery:${deliveryId}`, async () => {
      const record = await this.store.getDelivery(deliveryId);
      if (!record) {
        if (options.expectedDueKey) await this.store.removeDueKey(options.expectedDueKey);
        return null;
      }

      if (record.status === "delivered" || record.status === "failed") {
        if (options.expectedDueKey) await this.store.removeDueKey(options.expectedDueKey);
        return record;
      }

      const nowMs = this.now();
      if (!options.force && options.expectedDueKey && record.dueKey !== options.expectedDueKey) {
        await this.store.removeDueKey(options.expectedDueKey);
        return null;
      }

      if (!options.force && record.nextAttemptAt) {
        const scheduledMs = Date.parse(record.nextAttemptAt);
        if (Number.isFinite(scheduledMs) && scheduledMs > nowMs) {
          return record;
        }
      }

      const endpoint = await this.store.getEndpoint(record.endpointId);
      if (!endpoint || !endpoint.enabled) {
        const reason = !endpoint
          ? "Endpoint was deleted before delivery completed."
          : (endpoint.disabledReason ?? "Endpoint is disabled.");
        const nowIso = new Date(nowMs).toISOString();
        const failed: WebhookDeliveryRecord = {
          ...record,
          status: "failed",
          updatedAt: nowIso,
          nextAttemptAt: null,
          lastError: reason,
          dueKey: null,
          gcKey: makeTimedIndexKey("gc", nowMs + this.retentionMs, record.id),
        };
        await this.store.updateDelivery(record, failed);
        if (options.expectedDueKey && options.expectedDueKey !== record.dueKey) {
          await this.store.removeDueKey(options.expectedDueKey);
        }
        return failed;
      }

      const { secrets, expiredPrevious } = activeEndpointSecrets(endpoint, nowMs);
      const startedAtIso = new Date(nowMs).toISOString();
      const headers = await signWebhook({
        secret: secrets,
        body: record.body,
        id: record.id,
        timestamp: new Date(nowMs),
      });

      const outcome = await deliverHttpRequest(
        endpoint.url,
        { headers, body: record.body, timeoutMs: this.timeoutMs },
        {
          allowLocalUrls: this.allowLocalUrls,
          fetch: this.customFetch,
          lookup: this.customLookup,
        },
      );

      const finishedMs = this.now();
      const finishedIso = new Date(finishedMs).toISOString();
      const attemptNumber = record.attemptCount + 1;
      const attempt: WebhookDeliveryAttempt = {
        attempt: attemptNumber,
        startedAt: startedAtIso,
        finishedAt: finishedIso,
        durationMs: outcome.durationMs,
        statusCode: outcome.statusCode,
        responseBody: outcome.responseBody,
        error: outcome.error,
        succeeded: outcome.succeeded,
      };

      // Refresh endpoint under lock in case it changed concurrently while HTTP request ran.
      const currentEndpoint = (await this.store.getEndpoint(endpoint.id)) ?? endpoint;
      let endpointNext: WebhookEndpointRecord = expiredPrevious
        ? {
            ...currentEndpoint,
            previousSecret: null,
            previousSecretExpiresAt: null,
            updatedAt: finishedIso,
          }
        : currentEndpoint;

      if (outcome.succeeded) {
        const delivered: WebhookDeliveryRecord = {
          ...record,
          endpointUrl: endpoint.url,
          status: "delivered",
          attemptCount: attemptNumber,
          updatedAt: finishedIso,
          lastAttemptAt: finishedIso,
          nextAttemptAt: null,
          deliveredAt: finishedIso,
          lastStatusCode: outcome.statusCode,
          lastError: null,
          dueKey: null,
          gcKey: makeTimedIndexKey("gc", finishedMs + this.retentionMs, record.id),
          attempts: [...record.attempts, attempt],
        };
        await this.store.updateDelivery(record, delivered);
        if (endpointNext.consecutiveFailures !== 0 || expiredPrevious) {
          endpointNext = {
            ...endpointNext,
            consecutiveFailures: 0,
            updatedAt: finishedIso,
          };
          await this.store.putEndpoint(endpointNext);
        }
        return delivered;
      }

      // Failed attempt: update consecutive failures and auto-disable if threshold reached.
      const nextFailures = endpointNext.consecutiveFailures + 1;
      let justDisabled = false;
      let disabledReason = endpointNext.disabledReason;
      if (
        this.disableAfterFailures > 0 &&
        endpointNext.enabled &&
        nextFailures >= this.disableAfterFailures
      ) {
        justDisabled = true;
        disabledReason = `Disabled automatically after ${nextFailures} consecutive delivery failures.`;
        endpointNext = {
          ...endpointNext,
          enabled: false,
          disabledAt: finishedIso,
          disabledReason,
          consecutiveFailures: nextFailures,
          updatedAt: finishedIso,
        };
      } else {
        endpointNext = {
          ...endpointNext,
          consecutiveFailures: nextFailures,
          updatedAt: finishedIso,
        };
      }

      const canRetry = !justDisabled && endpointNext.enabled && attemptNumber < record.maxAttempts;
      let nextDelivery: WebhookDeliveryRecord;
      if (canRetry) {
        const nextRunMs = finishedMs + this.computeBackoffMs(attemptNumber);
        nextDelivery = {
          ...record,
          endpointUrl: endpoint.url,
          status: "retrying",
          attemptCount: attemptNumber,
          updatedAt: finishedIso,
          lastAttemptAt: finishedIso,
          nextAttemptAt: new Date(nextRunMs).toISOString(),
          lastStatusCode: outcome.statusCode,
          lastError: outcome.error,
          dueKey: makeTimedIndexKey("due", nextRunMs, record.id),
          gcKey: null,
          attempts: [...record.attempts, attempt],
        };
      } else {
        nextDelivery = {
          ...record,
          endpointUrl: endpoint.url,
          status: "failed",
          attemptCount: attemptNumber,
          updatedAt: finishedIso,
          lastAttemptAt: finishedIso,
          nextAttemptAt: null,
          lastStatusCode: outcome.statusCode,
          lastError: outcome.error,
          dueKey: null,
          gcKey: makeTimedIndexKey("gc", finishedMs + this.retentionMs, record.id),
          attempts: [...record.attempts, attempt],
        };
      }

      await this.store.putEndpoint(endpointNext);
      await this.store.updateDelivery(record, nextDelivery);

      if (justDisabled) {
        disabledNotification = {
          endpoint: toPublicEndpoint(endpointNext),
          reason: disabledReason!,
          consecutiveFailures: nextFailures,
          lastDelivery: toPublicDelivery(nextDelivery),
        };
      }

      return nextDelivery;
    });

    if (disabledNotification && this.onEndpointDisabled) {
      try {
        await this.onEndpointDisabled(disabledNotification);
      } catch {
        // User hook errors must not break delivery persistence or cron sweeps.
      }
    }

    return updated;
  }

  /** Run one cron-driven sweep: retry due deliveries and prune expired records. */
  async runRetryTick(): Promise<WebhookRetryTickResult> {
    const nowMs = this.now();
    const result: WebhookRetryTickResult = {
      attempted: 0,
      delivered: 0,
      retried: 0,
      failed: 0,
      prunedDeliveries: 0,
      prunedReceived: 0,
    };

    const due = await this.store.listDueDeliveries(nowMs, this.retryBatchSize);
    for (const entry of due) {
      const before = await this.store.getDelivery(entry.id);
      const beforeAttempts = before?.attemptCount ?? 0;
      const beforeStatus = before?.status;
      const afterRecord = await this.attemptDelivery(entry.id, { expectedDueKey: entry.key });
      if (!afterRecord) continue;
      const didAttempt = afterRecord.attemptCount > beforeAttempts;
      if (didAttempt) {
        result.attempted += 1;
        if (afterRecord.status === "delivered") result.delivered += 1;
        else if (afterRecord.status === "retrying") result.retried += 1;
        else if (afterRecord.status === "failed") result.failed += 1;
      } else if (
        (beforeStatus === "pending" || beforeStatus === "retrying") &&
        afterRecord.status === "failed"
      ) {
        result.failed += 1;
      }
    }

    const pruned = await this.store.pruneExpired(this.now());
    result.prunedDeliveries = pruned.deliveries;
    result.prunedReceived = pruned.received;
    return result;
  }
}
