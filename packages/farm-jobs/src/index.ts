import type { FarmIntegrationHandlerContext, FarmIntegrationLogger } from "@farm.js/core";
import {
  api,
  defineIntegration,
  defineIntegrationAPI,
  FARM_INTEGRATION_INTERNAL_DISPATCH_CONTEXT_KEY,
  integrationRoute,
} from "@farm.js/core/integrations";
import type { FarmIntegrationAPIOperation } from "@farm.js/core/client";
import { integrationConfig } from "@farm.js/integration-utils";
import { JobsRuntimeError } from "./errors.js";
import {
  adaptCustomRuntime,
  isCustomJobsRuntimeDefinition,
  type CustomJobsRuntimeDefinition,
} from "./runtime.js";
import { resolveScheduledTimestamp } from "./time.js";

export { JobsRuntimeError } from "./errors.js";
export {
  defineJobsRuntime,
  JOBS_RUNTIME_CONTRACT,
  type CustomJobsRuntimeDefinition,
  type DefineJobsRuntimeInput,
  type JobsExecuteInput,
  type JobsExecuteResult,
  type JobsRuntime,
  type JobsRuntimeBatchLaunch,
  type JobsRuntimeContext,
  type JobsRuntimeLaunch,
  type JobsRuntimeLogger,
  type JobsRuntimeRoute,
  type JobsRuntimeRouteVerdict,
  type JobsRuntimeRunStatus,
  type JobsRuntimeTask,
  type JobsSerializedError,
} from "./runtime.js";
export {
  local,
  type JobsKeyValueStorage,
  type LocalJobsRuntimeOptions,
  type LocalJobsTickResult,
} from "./local.js";

/**
 * The provider runtimes `jobs()` builds itself. `local()` is made with
 * `defineJobsRuntime()`, so its results report the literal `"local"`.
 */
export type JobsRuntimeKind = "trigger" | "inngest";

/** A built-in runtime kind, or the `kind` of a runtime made with `defineJobsRuntime()`. */
export type JobsRuntimeName = JobsRuntimeKind | (string & {});

export type JobsRunStatus =
  | "queued"
  | "delayed"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "canceled"
  | "expired"
  | "unknown";

export interface JobsRuntimeCapabilities {
  readonly delay: boolean;
  readonly schedule: boolean;
  readonly debounce: boolean;
  readonly tags: boolean;
  readonly cancel: boolean;
  readonly batchTrigger: boolean;
  readonly queue: boolean;
  readonly retry: boolean;
  readonly ttl: boolean;
  readonly concurrencyKey: boolean;
  readonly idempotencyKey: boolean;
}

export type JobsRuntimeCapability = keyof JobsRuntimeCapabilities;

/** Narrows runtime metadata after checking a provider-dependent capability. */
export function supportsJobsRuntimeCapability<TCapability extends JobsRuntimeCapability>(
  capabilities: JobsRuntimeCapabilities,
  capability: TCapability,
): capabilities is JobsRuntimeCapabilities & Record<TCapability, true> {
  return capabilities[capability];
}

export interface JobsTaskQueueDefinition {
  name: string;
  concurrencyLimit?: number;
}

export interface JobsTaskRetryDefinition {
  attempts?: number;
}

export interface JobsTaskScheduleDefinition {
  cron: string;
  timezone?: string;
}

export type JobsTaskSchedule = string | JobsTaskScheduleDefinition;

export interface JobsTaskContext {
  runtime: JobsRuntimeName;
  task: {
    key: string;
    id: string;
  };
  logger: Pick<Console, "debug" | "info" | "warn" | "error">;
  /** The run being executed. Set when a runtime such as `local()` calls `run`. */
  run?: {
    id: string;
    attempt: number;
  };
  /** Aborts when the runtime gives up on this attempt, for example when its lease ends. */
  signal?: AbortSignal;
}

export interface JobsTaskDefaults<TInput> {
  queue?: string | JobsTaskQueueDefinition;
  retry?: false | JobsTaskRetryDefinition;
  ttl?: string | number;
  concurrencyKey?: string | ((input: TInput) => string);
  idempotencyKey?: string | ((input: TInput) => string);
  tags?: readonly string[];
}

export interface JobsTaskInput<TInput, TOutput> {
  id?: string;
  description?: string;
  schedule?: JobsTaskSchedule;
  defaults?: JobsTaskDefaults<TInput>;
  run(input: TInput, context: JobsTaskContext): Promise<TOutput> | TOutput;
}

export interface JobsTaskDefinition<TInput, TOutput> extends JobsTaskInput<TInput, TOutput> {
  readonly kind: "farm-jobs-task";
}

export type JobsTaskMap = Record<string, JobsTaskDefinition<any, any>>;

export type InferJobsTaskInput<TTask> =
  TTask extends JobsTaskDefinition<infer TInput, any> ? TInput : never;

export type InferJobsTaskOutput<TTask> =
  TTask extends JobsTaskDefinition<any, infer TOutput> ? TOutput : never;

/**
 * An unambiguous input envelope for object payloads that collide with the
 * legacy `{ input, options }` trigger form.
 */
export type JobsExplicitInputBody<TInput> = [TInput] extends [void]
  ? {
      $input?: undefined;
      $options?: JobsTriggerOptions;
    }
  : {
      $input: TInput;
      $options?: JobsTriggerOptions;
    };

export type JobsTriggerBody<TInput> = [TInput] extends [void]
  ? {
      $options?: JobsTriggerOptions;
    }
  :
      | JobsExplicitInputBody<TInput>
      | (TInput extends object
          ? TInput & {
              $options?: JobsTriggerOptions;
            }
          : {
              $value: TInput;
              $options?: JobsTriggerOptions;
            })
      | JobsLegacyTriggerBody<TInput>;

export type JobsBatchTriggerItem<TInput> = [TInput] extends [void]
  ? {
      $options?: JobsTriggerOptions;
    }
  : JobsTriggerBody<TInput>;

export interface JobsBatchTriggerBody<TInput> {
  items: JobsBatchTriggerItem<TInput>[];
}

export interface JobsScheduleOptions {
  debounce?: JobsDebounceOptions;
  idempotencyKey?: string;
  tags?: readonly string[];
}

export interface JobsScheduleConfig extends JobsScheduleOptions {
  at?: string | Date;
  after?: string | number;
}

export type JobsScheduleBody<TInput> = [TInput] extends [void]
  ? {
      $schedule: JobsScheduleConfig;
    }
  :
      | (JobsExplicitInputBody<TInput> & {
          $schedule: JobsScheduleConfig;
        })
      | (TInput extends object
          ? TInput & {
              $schedule: JobsScheduleConfig;
            }
          : {
              $value: TInput;
              $schedule: JobsScheduleConfig;
            })
      | JobsLegacyScheduleBody<TInput>;

export type JobsLegacyTriggerBody<TInput> = [TInput] extends [void]
  ? {
      input?: undefined;
      options?: JobsTriggerOptions;
    }
  : {
      input: TInput;
      options?: JobsTriggerOptions;
    };

export type JobsLegacyScheduleBody<TInput> = [TInput] extends [void]
  ? {
      input?: undefined;
      at?: string | Date;
      after?: string | number;
      options?: JobsScheduleOptions;
    }
  : {
      input: TInput;
      at?: string | Date;
      after?: string | number;
      options?: JobsScheduleOptions;
    };

export interface JobsDebounceOptions {
  key: string;
  delay: string | number | Date;
}

export interface JobsTriggerOptions {
  delay?: string | number | Date;
  debounce?: JobsDebounceOptions;
  idempotencyKey?: string;
  tags?: readonly string[];
}

export interface JobsTriggerResult<TKind extends string = JobsRuntimeKind> {
  handleId: string;
  task: string;
  runtime: TKind;
  queuedAt: string;
  providerTaskId: string;
}

export interface JobsScheduleResult<
  TKind extends string = JobsRuntimeKind,
> extends JobsTriggerResult<TKind> {
  scheduledFor: string | number;
}

export interface JobsBatchTriggerRunResult {
  index: number;
  handleId: string;
  queuedAt: string;
}

export interface JobsBatchTriggerResult<TKind extends string = JobsRuntimeKind> {
  batchId: string | null;
  task: string;
  runtime: TKind;
  providerTaskId: string;
  runs: JobsBatchTriggerRunResult[];
}

export interface JobsStatusQuery {
  handleId: string;
}

export interface JobsCancelBody {
  handleId: string;
}

export interface JobsRunStatusResult<TOutput = unknown, TKind extends string = JobsRuntimeKind> {
  handleId: string;
  providerRunId: string | null;
  task: string;
  runtime: TKind;
  status: JobsRunStatus;
  providerStatus: string | null;
  queuedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  output: TOutput | null;
  error: unknown;
  tags: string[];
  raw: unknown;
}

export interface JobsCancelResult<TKind extends string = JobsRuntimeKind> {
  handleId: string;
  task: string;
  runtime: TKind;
  canceled: true;
}

export interface JobsTaskMetadata<TKind extends string = JobsRuntimeKind> {
  key: string;
  id: string;
  remoteId: string;
  description: string | null;
  schedule: JobsTaskSchedule | null;
  runtime: TKind;
  configured: boolean;
  capabilities: JobsRuntimeCapabilities;
  paths: {
    trigger: string;
    schedule: string;
    batchTrigger: string;
    status: string;
    cancel: string;
  };
  defaults: {
    queue: JobsTaskQueueDefinition | null;
    retryAttempts: number | null;
    ttl: string | number | null;
    tags: string[];
    hasConcurrencyKey: boolean;
    hasIdempotencyKey: boolean;
  };
}

export interface TriggerJobsRuntimeConfig {
  projectRef?: string;
  apiKey?: string;
  webhookSecret?: string;
  apiBaseUrl?: string;
}

export interface InngestJobsRuntimeConfig {
  appId?: string;
  eventKey?: string;
  signingKey?: string;
  eventBaseUrl?: string;
  apiBaseUrl?: string;
  eventNamePrefix?: string;
}

export interface TriggerJobsRuntimeDefinition {
  kind: "trigger";
  config: TriggerJobsRuntimeConfig;
}

export interface InngestJobsRuntimeDefinition {
  kind: "inngest";
  config: InngestJobsRuntimeConfig;
}

export type JobsRuntimeDefinition = TriggerJobsRuntimeDefinition | InngestJobsRuntimeDefinition;

/** Anything `jobs({ runtime })` accepts: a built-in runtime or one made with `defineJobsRuntime()`. */
export type JobsRuntimeInput = JobsRuntimeDefinition | CustomJobsRuntimeDefinition<string>;

/** The `runtime` field results carry for a given runtime input. Built-in runtimes keep `JobsRuntimeKind`. */
export type InferJobsRuntimeKind<TRuntime> =
  TRuntime extends CustomJobsRuntimeDefinition<infer TKind> ? TKind : JobsRuntimeKind;

interface ResolvedTriggerJobsConfig {
  kind: "trigger";
  projectRef: string;
  apiKey: string;
  webhookSecret: string;
  apiBaseUrl: string;
}

interface ResolvedInngestJobsConfig {
  kind: "inngest";
  appId: string;
  eventKey: string;
  signingKey: string;
  eventBaseUrl: string;
  apiBaseUrl: string;
  eventNamePrefix: string;
}

type ResolvedJobsConfig = ResolvedTriggerJobsConfig | ResolvedInngestJobsConfig;

export type JobsRouteOperation =
  | "tasks"
  | "trigger"
  | "batchTrigger"
  | "schedule"
  | "status"
  | "cancel";

export interface JobsAuthorizeContext {
  /** The task key, or `null` for the task list. */
  task: string | null;
  operation: JobsRouteOperation;
}

/**
 * Allows an HTTP request and names who sent it. An `idempotencyKey` the caller
 * passes is then kept to that caller, so one user can never claim another's key.
 */
export interface JobsAuthorizeCaller {
  caller: string;
}

export type JobsAuthorizeDecision = boolean | Response | JobsAuthorizeCaller;

/**
 * Decides whether an HTTP request may use a job route. Return `true` to allow
 * it, `{ caller }` to allow it and name the caller, `false` to answer 403, or a
 * Response to answer with. The request is a clone, so its body can be read.
 */
export type JobsAuthorize = (
  request: Request,
  context: JobsAuthorizeContext,
) => JobsAuthorizeDecision | Promise<JobsAuthorizeDecision>;

/** Who launched a run: trusted server code, or an HTTP caller `authorize` let in. */
type JobsCaller = { kind: "server" } | { kind: "http"; id?: string };

export interface JobsIntegrationInputBase<TTasks extends JobsTaskMap> {
  basePath?: string;
  tasks: TTasks;
  log?: FarmIntegrationLogger;
  /**
   * Job routes answer only server calls (`api`) by default. Set this to let
   * HTTP requests, such as `apiClient` in the browser, reach them.
   */
  authorize?: JobsAuthorize;
}

type JobsIntegrationRuntimeInput<
  TTasks extends JobsTaskMap,
  TRuntime extends JobsRuntimeInput,
> = JobsIntegrationInputBase<TTasks> & {
  runtime: TRuntime;
  trigger?: never;
  inngest?: never;
};

type JobsIntegrationLegacyInput<TTasks extends JobsTaskMap> =
  | (JobsIntegrationInputBase<TTasks> & {
      trigger: TriggerJobsRuntimeConfig;
      inngest?: never;
      runtime?: never;
    })
  | (JobsIntegrationInputBase<TTasks> & {
      inngest: InngestJobsRuntimeConfig;
      trigger?: never;
      runtime?: never;
    });

export type JobsIntegrationInput<
  TTasks extends JobsTaskMap,
  TRuntime extends JobsRuntimeInput = JobsRuntimeDefinition,
> = JobsIntegrationRuntimeInput<TTasks, TRuntime> | JobsIntegrationLegacyInput<TTasks>;

type JobsAPI<TTasks extends JobsTaskMap, TKind extends string = JobsRuntimeKind> = {
  [TKey in keyof TTasks & string]: {
    trigger: FarmIntegrationAPIOperation<
      JobsTriggerBody<InferJobsTaskInput<TTasks[TKey]>>,
      never,
      JobsTriggerResult<TKind>,
      false,
      "POST"
    >;
    schedule: FarmIntegrationAPIOperation<
      JobsScheduleBody<InferJobsTaskInput<TTasks[TKey]>>,
      never,
      JobsScheduleResult<TKind>,
      false,
      "POST"
    >;
    batchTrigger: FarmIntegrationAPIOperation<
      JobsBatchTriggerBody<InferJobsTaskInput<TTasks[TKey]>>,
      never,
      JobsBatchTriggerResult<TKind>,
      false,
      "POST"
    >;
    status: FarmIntegrationAPIOperation<
      never,
      JobsStatusQuery,
      JobsRunStatusResult<InferJobsTaskOutput<TTasks[TKey]>, TKind>,
      false,
      "GET"
    >;
    cancel: FarmIntegrationAPIOperation<
      JobsCancelBody,
      never,
      JobsCancelResult<TKind>,
      false,
      "POST"
    >;
  };
} & {
  tasks: {
    list: FarmIntegrationAPIOperation<never, never, JobsTaskMetadata<TKind>[], false, "GET">;
  };
};

/**
 * Launch options after Farm merged task defaults with the call's options,
 * as a runtime's `trigger` receives them. `delayMode` is set by `schedule`:
 * `"at"` for an absolute time and `"after"` for a relative one.
 */
export type JobsResolvedLaunchOptions = {
  queue?: JobsTaskQueueDefinition;
  retryAttempts?: number;
  ttl?: string | number;
  concurrencyKey?: string;
  idempotencyKey?: string;
  tags?: string[];
  delay?: string | number;
  delayMode?: "at" | "after";
  debounce?: {
    key: string;
    delay: string | number;
  };
};

export type JobsResolvedBatchItem = {
  input: unknown;
  options: JobsResolvedLaunchOptions;
};

type JobsNormalizedTask = {
  key: string;
  id: string;
  pathSegment: string;
  remoteId: string;
  definition: JobsTaskDefinition<any, any>;
  metadata: JobsTaskMetadata<string>;
};

type JobsRuntimeStatusResult = Omit<JobsRunStatusResult<unknown, string>, "task" | "runtime">;

type JobsRuntimeAdapter = {
  kind: string;
  capabilities: JobsRuntimeCapabilities;
  isConfigured(): boolean;
  resolveRemoteId(taskId: string): string;
  validateTask(task: JobsNormalizedTask): void;
  trigger(
    task: JobsNormalizedTask,
    input: unknown,
    options: JobsResolvedLaunchOptions,
  ): Promise<{
    handleId: string;
    queuedAt: string;
  }>;
  batchTrigger(
    task: JobsNormalizedTask,
    items: readonly JobsResolvedBatchItem[],
  ): Promise<{
    batchId: string | null;
    runs: JobsBatchTriggerRunResult[];
  }>;
  status(task: JobsNormalizedTask, handleId: string): Promise<JobsRuntimeStatusResult>;
  cancel(task: JobsNormalizedTask, handleId: string): Promise<JobsCancelResult<string>>;
  routes?: ReturnType<typeof adaptCustomRuntime>["routes"];
  start?(): Promise<void>;
  dispose?(): Promise<void>;
};

const TRIGGER_CAPABILITIES: JobsRuntimeCapabilities = {
  delay: true,
  schedule: true,
  debounce: true,
  tags: true,
  cancel: true,
  batchTrigger: true,
  queue: true,
  retry: true,
  ttl: true,
  concurrencyKey: true,
  idempotencyKey: true,
};

const INNGEST_CAPABILITIES: JobsRuntimeCapabilities = {
  delay: true,
  schedule: true,
  debounce: false,
  tags: false,
  cancel: false,
  batchTrigger: true,
  queue: false,
  retry: false,
  ttl: false,
  concurrencyKey: false,
  idempotencyKey: true,
};

export function task<TInput, TOutput>(
  input: JobsTaskInput<TInput, TOutput>,
): JobsTaskDefinition<TInput, TOutput> {
  return {
    kind: "farm-jobs-task",
    ...input,
  };
}

export function defineTasks<const TTasks extends JobsTaskMap>(tasks: TTasks): TTasks {
  return tasks;
}

export function trigger(config: TriggerJobsRuntimeConfig): TriggerJobsRuntimeDefinition {
  return {
    kind: "trigger",
    config,
  };
}

export function inngest(config: InngestJobsRuntimeConfig): InngestJobsRuntimeDefinition {
  return {
    kind: "inngest",
    config,
  };
}

function normalizeBasePath(input: string | undefined) {
  const value = (input || "/api/jobs").trim() || "/api/jobs";
  const withLeadingSlash = value.startsWith("/") ? value : `/${value}`;
  const normalized = withLeadingSlash.replace(/\/+$/g, "");
  return normalized || "/api/jobs";
}

function joinPath(...parts: string[]) {
  const [head, ...tail] = parts.filter(Boolean);
  if (!head) {
    return "/";
  }

  const base = head.replace(/\/+$/g, "");
  const suffix = tail
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");

  return suffix ? `${base}/${suffix}` : base;
}

function toKebabCase(value: string) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[_\s]+/g, "-")
    .replace(/[^a-zA-Z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

function readJsonBody(value: unknown) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new JobsRuntimeError("Jobs request body must be a JSON object.", 400);
}

function readTriggerJsonBody(value: unknown) {
  // A bare array is the task payload itself: it cannot carry reserved keys.
  return Array.isArray(value) ? (value as unknown[]) : readJsonBody(value);
}

function hasOwn(value: Record<string, unknown>, key: string) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function stripReservedKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const clone: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!keys.includes(key)) {
      clone[key] = entry;
    }
  }
  return clone;
}

function isLegacyTriggerBody(value: Record<string, unknown>) {
  const keys = Object.keys(value);
  return (
    (hasOwn(value, "input") || hasOwn(value, "options")) &&
    keys.every((key) => key === "input" || key === "options")
  );
}

function isLegacyScheduleBody(value: Record<string, unknown>) {
  const keys = Object.keys(value);
  return (
    (hasOwn(value, "input") ||
      hasOwn(value, "options") ||
      hasOwn(value, "at") ||
      hasOwn(value, "after")) &&
    keys.every((key) => key === "input" || key === "options" || key === "at" || key === "after")
  );
}

function readInlinePayload(value: Record<string, unknown>, reservedKeys: readonly string[]) {
  // Scalar task inputs are wrapped as { $value: TInput } so run() receives the
  // scalar itself. The marker is reserved and $-prefixed like $options and
  // $schedule, which keeps it distinguishable from payload data: an object
  // input that happens to carry a "value" key used to be indistinguishable
  // from the wrapper and was silently unwrapped into its own property. It is
  // only the wrapper when it is the sole payload key; an object input that
  // also carries "$value" is delivered whole.
  const payload = stripReservedKeys(value, reservedKeys);
  const keys = Object.keys(payload);
  if (keys.length === 1 && keys[0] === "$value") {
    return payload.$value;
  }
  // An object body is an object payload, including an empty one.
  return payload;
}

async function parseRequestBody(request: Request): Promise<unknown> {
  let source: string;
  try {
    source = await request.text();
  } catch {
    throw new JobsRuntimeError("Jobs request body could not be read.", 400);
  }
  if (!source.trim()) return undefined;

  let body: unknown;
  try {
    body = JSON.parse(source);
  } catch {
    throw new JobsRuntimeError("Jobs request body must contain valid JSON.", 400);
  }
  return body;
}

function normalizeQueue(queue: JobsTaskDefaults<any>["queue"]) {
  if (!queue) {
    return undefined;
  }

  return typeof queue === "string" ? { name: queue } : queue;
}

function evaluateComputedValue<TInput>(
  input: string | ((payload: TInput) => string) | undefined,
  payload: TInput,
) {
  if (typeof input === "function") {
    return input(payload);
  }

  return input;
}

function dedupeTags(values: readonly string[]) {
  return Array.from(new Set(values.filter((value) => value.trim().length > 0)));
}

function resolveRetryAttempts(retry: false | JobsTaskRetryDefinition | undefined) {
  if (retry === false) {
    return 1;
  }

  return retry?.attempts;
}

function normalizeDelayValue(
  value: string | number | Date | undefined,
  fieldName: string,
): string | number | undefined {
  if (value == null) {
    return undefined;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === "number") {
    return value;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      throw new JobsRuntimeError(`${fieldName} must not be empty.`, 400);
    }
    return trimmed;
  }

  throw new JobsRuntimeError(`${fieldName} must be a string, number, or Date.`, 400);
}

function resolveDebounceOptions(input: JobsDebounceOptions | undefined) {
  if (!input) {
    return undefined;
  }

  const key = input.key.trim();
  if (!key) {
    throw new JobsRuntimeError("debounce.key is required.", 400);
  }

  const delay = normalizeDelayValue(input.delay, "debounce.delay");
  if (delay == null) {
    throw new JobsRuntimeError("debounce.delay is required.", 400);
  }

  return {
    key,
    delay,
  };
}

/**
 * The idempotency key a launch runs under. Server code is trusted with any key.
 * An HTTP caller cannot override the task's own key, and a key it picks is
 * namespaced to the task and to the caller `authorize` named: on Inngest the
 * key is the event id and on Trigger.dev it returns the existing run, so a raw
 * caller key could suppress, or read the handle of, someone else's run.
 */
function resolveIdempotencyKey(
  task: JobsNormalizedTask,
  payload: unknown,
  requested: string | undefined,
  caller: JobsCaller,
): string | undefined {
  const taskKey = evaluateComputedValue(
    task.definition.defaults?.idempotencyKey as string | ((value: unknown) => string) | undefined,
    payload,
  );
  if (caller.kind === "server") return requested || taskKey;
  if (taskKey) return taskKey;
  if (!requested) return undefined;
  // encodeURIComponent never emits ":", and an unnamed caller is empty, so no
  // caller id can forge another caller's namespace.
  return `farm-http:${task.id}:${caller.id ? encodeURIComponent(caller.id) : ""}:${requested}`;
}

function resolveLaunchOptions(
  task: JobsNormalizedTask,
  payload: unknown,
  options: JobsTriggerOptions | undefined,
  caller: JobsCaller,
): JobsResolvedLaunchOptions {
  const defaults = task.definition.defaults;
  const resolvedTags = dedupeTags([...(defaults?.tags || []), ...(options?.tags || [])]);

  return {
    queue: normalizeQueue(defaults?.queue),
    retryAttempts: resolveRetryAttempts(defaults?.retry),
    ttl: defaults?.ttl,
    concurrencyKey: evaluateComputedValue(
      defaults?.concurrencyKey as string | ((value: unknown) => string) | undefined,
      payload,
    ),
    idempotencyKey: resolveIdempotencyKey(task, payload, options?.idempotencyKey, caller),
    tags: resolvedTags.length > 0 ? resolvedTags : undefined,
    delay: normalizeDelayValue(options?.delay, "delay"),
    debounce: resolveDebounceOptions(options?.debounce),
  };
}

function resolveScheduleLaunchOptions(
  task: JobsNormalizedTask,
  payload: unknown,
  body: {
    at?: string | Date;
    after?: string | number;
    options?: JobsScheduleOptions;
  },
  caller: JobsCaller,
) {
  const hasAt = body.at != null;
  const hasAfter = body.after != null;

  if (hasAt === hasAfter) {
    throw new JobsRuntimeError("Schedule requests must include exactly one of at or after.", 400);
  }

  const scheduledFor = hasAt
    ? normalizeDelayValue(body.at, "at")
    : normalizeDelayValue(body.after, "after");

  if (scheduledFor == null) {
    throw new JobsRuntimeError("Schedule requests must include exactly one of at or after.", 400);
  }

  const launch = resolveLaunchOptions(
    task,
    payload,
    {
      delay: scheduledFor,
      debounce: body.options?.debounce,
      idempotencyKey: body.options?.idempotencyKey,
      tags: body.options?.tags,
    },
    caller,
  );
  launch.delayMode = hasAt ? "at" : "after";

  return {
    scheduledFor,
    launch,
  };
}

function buildTriggerProviderOptions(options: JobsResolvedLaunchOptions) {
  const providerOptions: Record<string, unknown> = {};

  if (options.idempotencyKey) {
    providerOptions.idempotencyKey = options.idempotencyKey;
  }
  if (options.concurrencyKey) {
    providerOptions.concurrencyKey = options.concurrencyKey;
  }
  if (options.queue) {
    providerOptions.queue = options.queue;
  }
  if (options.retryAttempts != null) {
    providerOptions.maxAttempts = options.retryAttempts;
  }
  if (options.ttl != null) {
    providerOptions.ttl = options.ttl;
  }
  if (options.tags?.length) {
    providerOptions.tags = options.tags;
  }
  if (options.delay != null) {
    providerOptions.delay = options.delay;
  }
  if (options.debounce) {
    providerOptions.debounce = options.debounce;
  }

  return providerOptions;
}

function createMetadata(task: JobsNormalizedTask, runtime: JobsRuntimeAdapter) {
  const queue = normalizeQueue(task.definition.defaults?.queue) || null;
  return {
    key: task.key,
    id: task.id,
    remoteId: task.remoteId,
    description: task.definition.description || null,
    schedule: task.definition.schedule || null,
    runtime: runtime.kind,
    configured: runtime.isConfigured(),
    capabilities: runtime.capabilities,
    paths: {
      trigger: joinPath(task.metadata.paths.trigger),
      schedule: joinPath(task.metadata.paths.schedule),
      batchTrigger: joinPath(task.metadata.paths.batchTrigger),
      status: joinPath(task.metadata.paths.status),
      cancel: joinPath(task.metadata.paths.cancel),
    },
    defaults: {
      queue,
      retryAttempts: resolveRetryAttempts(task.definition.defaults?.retry) ?? null,
      ttl: task.definition.defaults?.ttl ?? null,
      tags: [...(task.definition.defaults?.tags || [])],
      hasConcurrencyKey: !!task.definition.defaults?.concurrencyKey,
      hasIdempotencyKey: !!task.definition.defaults?.idempotencyKey,
    },
  } satisfies JobsTaskMetadata<string>;
}

function normalizeStatus(status: string | null | undefined) {
  const value = (status || "").trim().toUpperCase();
  switch (value) {
    case "PENDING_VERSION":
    case "QUEUED":
    case "DEQUEUED":
      return "queued" satisfies JobsRunStatus;
    case "DELAYED":
      return "delayed" satisfies JobsRunStatus;
    case "EXECUTING":
    case "RUNNING":
      return "running" satisfies JobsRunStatus;
    case "WAITING":
      return "waiting" satisfies JobsRunStatus;
    case "COMPLETED":
      return "completed" satisfies JobsRunStatus;
    case "FAILED":
    case "TIMED_OUT":
    case "CRASHED":
    case "SYSTEM_FAILURE":
      return "failed" satisfies JobsRunStatus;
    case "CANCELED":
    case "CANCELLED":
      return "canceled" satisfies JobsRunStatus;
    case "EXPIRED":
      return "expired" satisfies JobsRunStatus;
    default:
      return "unknown" satisfies JobsRunStatus;
  }
}

async function parseJsonResponse(response: Response) {
  const text = await response.text();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function requestJSON(url: string, init: RequestInit) {
  const response = await fetch(url, init);
  const data = await parseJsonResponse(response);
  if (!response.ok) {
    const message =
      typeof data === "string"
        ? data
        : typeof data === "object" && data
          ? String(
              (data as { error?: string; message?: string }).error ||
                (data as { error?: string; message?: string }).message ||
                response.statusText ||
                "Jobs provider request failed.",
            )
          : response.statusText || "Jobs provider request failed.";
    throw new JobsRuntimeError(message, response.status, data);
  }

  return data;
}

function inngestCapabilityError(
  capability: JobsRuntimeCapability,
  message: string,
): JobsRuntimeError {
  return new JobsRuntimeError(message, 400, {
    code: "JOBS_RUNTIME_CAPABILITY_UNSUPPORTED",
    runtime: "inngest",
    capability,
  });
}

const INNGEST_SCHEDULE_RUNTIME = { kind: "inngest", label: "Inngest" } as const;

function resolveInngestEventTimestamp(
  options: JobsResolvedLaunchOptions,
  now = Date.now(),
): number | undefined {
  return resolveScheduledTimestamp(options, now, INNGEST_SCHEDULE_RUNTIME);
}

function createInngestEvent(
  task: JobsNormalizedTask,
  input: unknown,
  options: JobsResolvedLaunchOptions,
  now = Date.now(),
) {
  if (options.debounce) {
    throw inngestCapabilityError(
      "debounce",
      "Inngest does not support per-call debounce; configure debounce on the Inngest function and check task metadata capabilities before sending.",
    );
  }
  if (options.tags?.length) {
    throw inngestCapabilityError(
      "tags",
      "Inngest event sends do not support Farm tags; check task metadata capabilities before sending.",
    );
  }

  const event: Record<string, unknown> = {
    name: task.remoteId,
    data: input ?? {},
  };
  if (options.idempotencyKey) event.id = options.idempotencyKey;
  const timestamp = resolveInngestEventTimestamp(options, now);
  if (timestamp != null) event.ts = timestamp;
  return event;
}

function createTriggerRuntime(config: TriggerJobsRuntimeConfig): JobsRuntimeAdapter {
  function resolve() {
    return {
      projectRef: config.projectRef ?? process.env.TRIGGER_PROJECT_REF ?? "",
      apiKey: config.apiKey ?? process.env.TRIGGER_SECRET_KEY ?? "",
      webhookSecret: config.webhookSecret ?? process.env.TRIGGER_WEBHOOK_SECRET ?? "",
      apiBaseUrl: (config.apiBaseUrl ?? "https://api.trigger.dev").replace(/\/+$/g, ""),
    };
  }

  // The secret key reaches every run in the project, so a task's status and
  // cancel routes only act on that task's own runs.
  async function retrieveRun(
    resolved: ReturnType<typeof resolve>,
    task: JobsNormalizedTask,
    handleId: string,
  ) {
    const data = await requestJSON(
      `${resolved.apiBaseUrl}/api/v3/runs/${encodeURIComponent(handleId)}`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${resolved.apiKey}`,
          accept: "application/json",
        },
      },
    );
    const taskIdentifier =
      typeof data === "object" && data ? (data as Record<string, unknown>).taskIdentifier : null;
    if (typeof taskIdentifier === "string" && taskIdentifier !== task.remoteId) {
      throw new JobsRuntimeError(`Run ${handleId} was not found for task "${task.key}".`, 404);
    }
    return data;
  }
  return {
    kind: "trigger",
    capabilities: TRIGGER_CAPABILITIES,
    isConfigured() {
      return resolve().apiKey.length > 0;
    },
    resolveRemoteId(taskId: string) {
      return taskId;
    },
    validateTask() {},
    async trigger(task, input, options) {
      const resolved = resolve();
      if (!resolved.apiKey) {
        throw new JobsRuntimeError(
          "Trigger runtime requires TRIGGER_SECRET_KEY or trigger.apiKey.",
          500,
        );
      }

      const payload: Record<string, unknown> = {};
      if (input !== undefined) {
        payload.payload = input;
      }
      payload.context = {
        source: "farmjs/jobs",
        task: task.key,
        projectRef: resolved.projectRef || undefined,
      };

      const providerOptions = buildTriggerProviderOptions(options);
      if (Object.keys(providerOptions).length > 0) {
        payload.options = providerOptions;
      }

      const data = await requestJSON(
        `${resolved.apiBaseUrl}/api/v1/tasks/${encodeURIComponent(task.remoteId)}/trigger`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${resolved.apiKey}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(payload),
        },
      );

      const handleId =
        typeof data === "object" && data ? String((data as { id?: string }).id || "") : "";

      if (!handleId) {
        throw new JobsRuntimeError("Trigger runtime did not return a run id.", 502, data);
      }

      return {
        handleId,
        queuedAt: new Date().toISOString(),
      };
    },
    async batchTrigger(task, items) {
      const resolved = resolve();
      if (!resolved.apiKey) {
        throw new JobsRuntimeError(
          "Trigger runtime requires TRIGGER_SECRET_KEY or trigger.apiKey.",
          500,
        );
      }

      const body = {
        items: items.map((item) => {
          const entry: Record<string, unknown> = {
            options: buildTriggerProviderOptions(item.options),
          };

          if (item.input !== undefined) {
            entry.payload = item.input;
          }

          if (Object.keys(entry.options as Record<string, unknown>).length === 0) {
            delete entry.options;
          }

          return entry;
        }),
      };

      const data = await requestJSON(
        `${resolved.apiBaseUrl}/api/v1/tasks/${encodeURIComponent(task.remoteId)}/batch`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${resolved.apiKey}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(body),
        },
      );

      const runs =
        typeof data === "object" && data && Array.isArray((data as { runs?: unknown[] }).runs)
          ? (data as { runs: unknown[] }).runs
          : [];
      const queuedAt = new Date().toISOString();
      const normalizedRuns = runs
        .map((run, index) => ({
          index,
          handleId: typeof run === "string" ? run : "",
          queuedAt,
        }))
        .filter((run) => run.handleId);

      if (normalizedRuns.length === 0) {
        throw new JobsRuntimeError("Trigger runtime did not return any batch run ids.", 502, data);
      }

      return {
        batchId:
          typeof data === "object" &&
          data &&
          typeof (data as { batchId?: unknown }).batchId === "string"
            ? ((data as { batchId: string }).batchId ?? null)
            : null,
        runs: normalizedRuns,
      };
    },
    async status(task, handleId) {
      const resolved = resolve();
      if (!resolved.apiKey) {
        throw new JobsRuntimeError(
          "Trigger runtime requires TRIGGER_SECRET_KEY or trigger.apiKey.",
          500,
        );
      }

      const data = await retrieveRun(resolved, task, handleId);
      const run = typeof data === "object" && data ? (data as Record<string, unknown>) : {};
      return {
        handleId,
        providerRunId: typeof run.id === "string" ? run.id : handleId,
        status: normalizeStatus(typeof run.status === "string" ? run.status : null),
        providerStatus: typeof run.status === "string" ? run.status : null,
        queuedAt: typeof run.createdAt === "string" ? run.createdAt : null,
        startedAt: typeof run.startedAt === "string" ? run.startedAt : null,
        finishedAt: typeof run.finishedAt === "string" ? run.finishedAt : null,
        output: (run.output as unknown) ?? null,
        error: (run.error as unknown) ?? null,
        tags: Array.isArray(run.tags)
          ? run.tags.filter((value): value is string => typeof value === "string")
          : [],
        raw: data,
      };
    },
    async cancel(task, handleId) {
      const resolved = resolve();
      if (!resolved.apiKey) {
        throw new JobsRuntimeError(
          "Trigger runtime requires TRIGGER_SECRET_KEY or trigger.apiKey.",
          500,
        );
      }

      await retrieveRun(resolved, task, handleId);
      await requestJSON(
        `${resolved.apiBaseUrl}/api/v2/runs/${encodeURIComponent(handleId)}/cancel`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${resolved.apiKey}`,
            accept: "application/json",
          },
        },
      );

      return {
        handleId,
        task: task.key,
        runtime: "trigger" as const,
        canceled: true as const,
      };
    },
  };
}

async function assertInngestEventForTask(
  resolved: { apiBaseUrl: string; signingKey: string },
  task: JobsNormalizedTask,
  handleId: string,
) {
  const notFound = () =>
    new JobsRuntimeError(`Run ${handleId} was not found for task "${task.key}".`, 404);
  let data: unknown;
  try {
    data = await requestJSON(`${resolved.apiBaseUrl}/v1/events/${encodeURIComponent(handleId)}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${resolved.signingKey}`,
        accept: "application/json",
      },
    });
  } catch (error) {
    // Never pass the provider's body for someone else's event through.
    if (error instanceof JobsRuntimeError && error.status === 404) throw notFound();
    throw error;
  }
  const record = typeof data === "object" && data ? (data as { data?: unknown }).data : undefined;
  const event = (Array.isArray(record) ? record[0] : record) as { name?: unknown } | undefined;
  if (!event || typeof event !== "object" || event.name !== task.remoteId) throw notFound();
}

function createInngestRuntime(config: InngestJobsRuntimeConfig): JobsRuntimeAdapter {
  function resolve() {
    return {
      appId: config.appId ?? process.env.INNGEST_APP_ID ?? "",
      eventKey: config.eventKey ?? process.env.INNGEST_EVENT_KEY ?? "",
      signingKey: config.signingKey ?? process.env.INNGEST_SIGNING_KEY ?? "",
      eventBaseUrl: (config.eventBaseUrl ?? "https://inn.gs").replace(/\/+$/g, ""),
      apiBaseUrl: (config.apiBaseUrl ?? "https://api.inngest.com").replace(/\/+$/g, ""),
      eventNamePrefix: config.eventNamePrefix ?? "farm",
    };
  }

  return {
    kind: "inngest",
    capabilities: INNGEST_CAPABILITIES,
    isConfigured() {
      const resolved = resolve();
      return resolved.eventKey.length > 0 && resolved.signingKey.length > 0;
    },
    resolveRemoteId(taskId: string) {
      const resolved = resolve();
      return `${resolved.eventNamePrefix}/${taskId}`;
    },
    validateTask(task) {
      const defaults = task.definition.defaults;
      if (
        defaults?.queue ||
        defaults?.retry !== undefined ||
        defaults?.ttl !== undefined ||
        defaults?.concurrencyKey ||
        (defaults?.tags && defaults.tags.length > 0)
      ) {
        throw new JobsRuntimeError(
          `Task "${task.key}" uses Trigger-style launch defaults that are not supported by the Inngest runtime.`,
          400,
        );
      }
    },
    async trigger(task, input, options) {
      const resolved = resolve();
      const body = createInngestEvent(task, input, options);
      if (!resolved.eventKey) {
        throw new JobsRuntimeError(
          "Inngest runtime requires INNGEST_EVENT_KEY or inngest.eventKey.",
          500,
        );
      }

      const data = await requestJSON(
        `${resolved.eventBaseUrl}/e/${encodeURIComponent(resolved.eventKey)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(body),
        },
      );

      const ids =
        typeof data === "object" && data && Array.isArray((data as { ids?: unknown[] }).ids)
          ? (data as { ids: unknown[] }).ids
          : [];
      const handleId = typeof ids[0] === "string" ? ids[0] : "";
      if (!handleId) {
        throw new JobsRuntimeError("Inngest runtime did not return an event id.", 502, data);
      }

      return {
        handleId,
        queuedAt: new Date().toISOString(),
      };
    },
    async batchTrigger(task, items) {
      const resolved = resolve();
      const now = Date.now();
      const body = items.map((item) => createInngestEvent(task, item.input, item.options, now));
      if (!resolved.eventKey) {
        throw new JobsRuntimeError(
          "Inngest runtime requires INNGEST_EVENT_KEY or inngest.eventKey.",
          500,
        );
      }

      const data = await requestJSON(
        `${resolved.eventBaseUrl}/e/${encodeURIComponent(resolved.eventKey)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(body),
        },
      );

      const ids =
        typeof data === "object" && data && Array.isArray((data as { ids?: unknown[] }).ids)
          ? (data as { ids: unknown[] }).ids
          : [];
      const queuedAt = new Date().toISOString();
      const normalizedRuns = ids
        .map((id, index) => ({
          index,
          handleId: typeof id === "string" ? id : "",
          queuedAt,
        }))
        .filter((run) => run.handleId);

      if (normalizedRuns.length === 0) {
        throw new JobsRuntimeError("Inngest runtime did not return any event ids.", 502, data);
      }

      return {
        batchId: null,
        runs: normalizedRuns,
      };
    },
    async status(task, handleId) {
      const resolved = resolve();
      if (!resolved.signingKey) {
        throw new JobsRuntimeError(
          "Inngest runtime requires INNGEST_SIGNING_KEY or inngest.signingKey.",
          500,
        );
      }

      // The signing key reads every event in the environment, so a task's
      // status route only answers for events this task sent.
      await assertInngestEventForTask(resolved, task, handleId);

      const data = await requestJSON(
        `${resolved.apiBaseUrl}/v1/events/${encodeURIComponent(handleId)}/runs`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${resolved.signingKey}`,
            accept: "application/json",
          },
        },
      );

      const records =
        typeof data === "object" && data && Array.isArray((data as { data?: unknown[] }).data)
          ? (data as { data: unknown[] }).data
          : [];
      const run = records.find((entry) => typeof entry === "object" && entry !== null) as
        | Record<string, unknown>
        | undefined;

      if (!run) {
        return {
          handleId,
          providerRunId: null,
          status: "queued" satisfies JobsRunStatus,
          providerStatus: "EVENT_ACCEPTED",
          queuedAt: null,
          startedAt: null,
          finishedAt: null,
          output: null,
          error: null,
          tags: [],
          raw: data,
        };
      }

      return {
        handleId,
        providerRunId: typeof run.run_id === "string" ? run.run_id : null,
        status: normalizeStatus(typeof run.status === "string" ? run.status : null),
        providerStatus: typeof run.status === "string" ? run.status : null,
        queuedAt: typeof run.run_started_at === "string" ? run.run_started_at : null,
        startedAt: typeof run.run_started_at === "string" ? run.run_started_at : null,
        finishedAt: typeof run.ended_at === "string" ? run.ended_at : null,
        output: (run.output as unknown) ?? null,
        error: (run.error as unknown) ?? null,
        tags: [],
        raw: data,
      };
    },
    async cancel(task, handleId) {
      throw new JobsRuntimeError(
        `Task "${task.key}" is using the Inngest runtime, which does not expose cancel support through this integration yet.`,
        501,
      );
    },
  };
}

function resolveRuntimeDefinition<TTasks extends JobsTaskMap, TRuntime extends JobsRuntimeInput>(
  input: JobsIntegrationInput<TTasks, TRuntime>,
): JobsRuntimeInput {
  if ("runtime" in input && input.runtime) {
    return input.runtime;
  }

  if ("trigger" in input) {
    return trigger(input.trigger as TriggerJobsRuntimeConfig);
  }

  return inngest(input.inngest as InngestJobsRuntimeConfig);
}

/** Where a runtime route is mounted. Task segments are kebab-case, so `_runtime` cannot collide. */
function runtimeRoutePath(basePath: string, kind: string, path: string) {
  return joinPath(basePath, "_runtime", kind, path);
}

function createRuntime(
  runtime: JobsRuntimeInput,
  basePath: string,
  registry: ReadonlyMap<string, JobsNormalizedTask>,
): JobsRuntimeAdapter {
  if (isCustomJobsRuntimeDefinition(runtime)) {
    return adaptCustomRuntime(runtime, {
      basePath,
      routePath: (kind, path) => runtimeRoutePath(basePath, kind, path),
      getTask: (key) => registry.get(key),
    });
  }

  if (runtime.kind === "trigger") {
    return createTriggerRuntime(runtime.config);
  }

  if (runtime.kind === "inngest") {
    return createInngestRuntime(runtime.config);
  }

  throw new TypeError(
    `Unknown jobs runtime ${JSON.stringify((runtime as { kind?: unknown }).kind)}. Pass trigger(), inngest(), local(), or a runtime made with defineJobsRuntime() as \`jobs({ runtime })\`.`,
  );
}

function resolveJobsIntegrationConfig(runtime: JobsRuntimeInput) {
  // A custom runtime reads its own configuration; Farm has no env keys to report for it.
  if (isCustomJobsRuntimeDefinition(runtime)) return undefined;

  if (runtime.kind === "trigger") {
    const resolved = {
      kind: "trigger" as const,
      projectRef: runtime.config.projectRef ?? process.env.TRIGGER_PROJECT_REF ?? "",
      apiKey: runtime.config.apiKey ?? process.env.TRIGGER_SECRET_KEY ?? "",
      webhookSecret: runtime.config.webhookSecret ?? process.env.TRIGGER_WEBHOOK_SECRET ?? "",
      apiBaseUrl: (runtime.config.apiBaseUrl ?? "https://api.trigger.dev").replace(/\/+$/g, ""),
    };

    return integrationConfig<ResolvedTriggerJobsConfig>({
      label: "Trigger jobs runtime",
      env: {
        projectRef: "TRIGGER_PROJECT_REF",
        apiKey: "TRIGGER_SECRET_KEY",
        webhookSecret: "TRIGGER_WEBHOOK_SECRET",
      },
      input: resolved,
    });
  }

  const resolved = {
    kind: "inngest" as const,
    appId: runtime.config.appId ?? process.env.INNGEST_APP_ID ?? "",
    eventKey: runtime.config.eventKey ?? process.env.INNGEST_EVENT_KEY ?? "",
    signingKey: runtime.config.signingKey ?? process.env.INNGEST_SIGNING_KEY ?? "",
    eventBaseUrl: (runtime.config.eventBaseUrl ?? "https://inn.gs").replace(/\/+$/g, ""),
    apiBaseUrl: (runtime.config.apiBaseUrl ?? "https://api.inngest.com").replace(/\/+$/g, ""),
    eventNamePrefix: runtime.config.eventNamePrefix ?? "farm",
  };

  return integrationConfig<ResolvedInngestJobsConfig>({
    label: "Inngest jobs runtime",
    env: {
      appId: "INNGEST_APP_ID",
      eventKey: "INNGEST_EVENT_KEY",
      signingKey: "INNGEST_SIGNING_KEY",
    },
    input: resolved,
  });
}

function createJobsApi<TTasks extends JobsTaskMap, TKind extends string>(
  tasks: readonly JobsNormalizedTask[],
  tasksPath: string,
) {
  const definition: Record<string, unknown> = {
    tasks: {
      list: api.get<JobsTaskMetadata[]>(tasksPath, {
        responseFormat: "json",
      }),
    },
  };

  for (const task of tasks) {
    definition[task.key] = {
      trigger: api.post<
        JobsTriggerBody<InferJobsTaskInput<TTasks[typeof task.key & keyof TTasks]>>,
        JobsTriggerResult
      >(task.metadata.paths.trigger, {
        responseFormat: "json",
      }),
      schedule: api.post<
        JobsScheduleBody<InferJobsTaskInput<TTasks[typeof task.key & keyof TTasks]>>,
        JobsScheduleResult
      >(task.metadata.paths.schedule, {
        responseFormat: "json",
      }),
      batchTrigger: api.post<
        JobsBatchTriggerBody<InferJobsTaskInput<TTasks[typeof task.key & keyof TTasks]>>,
        JobsBatchTriggerResult
      >(task.metadata.paths.batchTrigger, {
        responseFormat: "json",
      }),
      status: api.get<
        JobsStatusQuery,
        JobsRunStatusResult<InferJobsTaskOutput<TTasks[typeof task.key & keyof TTasks]>>
      >(task.metadata.paths.status, {
        responseFormat: "json",
      }),
      cancel: api.post<JobsCancelBody, JobsCancelResult>(task.metadata.paths.cancel, {
        responseFormat: "json",
      }),
    };
  }

  return defineIntegrationAPI(definition as any) as unknown as JobsAPI<TTasks, TKind>;
}

function normalizeTasks<TTasks extends JobsTaskMap>(
  tasks: TTasks,
  basePath: string,
  runtime: JobsRuntimeAdapter,
) {
  const taskList: JobsNormalizedTask[] = [];
  const seenIds = new Set<string>();
  const seenSegments = new Set<string>();

  for (const [key, definition] of Object.entries(tasks)) {
    if (key === "tasks") {
      throw new Error('Jobs integration reserves the "tasks" key for metadata APIs.');
    }

    if (!definition || definition.kind !== "farm-jobs-task") {
      throw new Error(`Jobs integration entry "${key}" must be created with task(...).`);
    }

    const pathSegment = toKebabCase(key);
    if (!pathSegment) {
      throw new Error(`Jobs integration entry "${key}" could not be converted into a route path.`);
    }
    if (seenSegments.has(pathSegment)) {
      throw new Error(`Jobs integration path "${pathSegment}" is duplicated.`);
    }
    seenSegments.add(pathSegment);

    const id = definition.id?.trim() || pathSegment;
    if (seenIds.has(id)) {
      throw new Error(`Jobs integration id "${id}" is duplicated.`);
    }
    seenIds.add(id);

    const metadata: JobsTaskMetadata<string> = {
      key,
      id,
      remoteId: runtime.resolveRemoteId(id),
      description: definition.description || null,
      schedule: definition.schedule || null,
      runtime: runtime.kind,
      configured: runtime.isConfigured(),
      capabilities: runtime.capabilities,
      paths: {
        trigger: joinPath(basePath, pathSegment, "trigger"),
        schedule: joinPath(basePath, pathSegment, "schedule"),
        batchTrigger: joinPath(basePath, pathSegment, "batch-trigger"),
        status: joinPath(basePath, pathSegment, "status"),
        cancel: joinPath(basePath, pathSegment, "cancel"),
      },
      defaults: {
        queue: normalizeQueue(definition.defaults?.queue) || null,
        retryAttempts: resolveRetryAttempts(definition.defaults?.retry) ?? null,
        ttl: definition.defaults?.ttl ?? null,
        tags: [...(definition.defaults?.tags || [])],
        hasConcurrencyKey: !!definition.defaults?.concurrencyKey,
        hasIdempotencyKey: !!definition.defaults?.idempotencyKey,
      },
    };

    const task: JobsNormalizedTask = {
      key,
      id,
      pathSegment,
      remoteId: runtime.resolveRemoteId(id),
      definition,
      metadata,
    };
    runtime.validateTask(task);
    taskList.push({
      ...task,
      metadata: createMetadata(task, runtime),
    });
  }

  return taskList;
}

function errorResponse(error: unknown) {
  if (error instanceof JobsRuntimeError) {
    return Response.json(
      {
        error: error.message,
        details: error.data ?? null,
      },
      {
        status: error.status,
      },
    );
  }

  return Response.json(
    {
      error: error instanceof Error ? error.message : "Jobs integration request failed.",
    },
    {
      status: 500,
    },
  );
}

const warnedLegacyEnvelopes = new Set<string>();

/**
 * Warn, in development only, that a request used the deprecated
 * `{ input, options }` envelope.
 *
 * The envelope cannot be told apart from an object input that happens to carry
 * one of its own keys: a payload of `{ input: "abc" }` is read as the envelope
 * and silently unwrapped to `"abc"`. `$input` is collision-free because the
 * `$` prefix is reserved.
 *
 * Deliberately logs no part of the body, not even its key names. The shape is
 * already implied by taking this branch, and a job payload can carry user data.
 * Warns once per operation so a busy dev server is not flooded.
 */
function warnDeprecatedLegacyEnvelope(operation: "trigger" | "schedule"): void {
  if (process.env.NODE_ENV === "production") return;
  if (warnedLegacyEnvelopes.has(operation)) return;
  warnedLegacyEnvelopes.add(operation);
  console.warn(
    `[farm:jobs] A ${operation} request used the deprecated { input, options } envelope. ` +
      `That shape is ambiguous with an object input carrying its own "input" key, which is ` +
      `read as the envelope and unwrapped. Send { $input: ... } instead, which cannot ` +
      `collide with payload data.`,
  );
}

/**
 * Reads launch options a caller sent as JSON. A field of the wrong type answers 400: a string
 * where `tags` takes an array was spread into its characters, and a number for a key threw a
 * TypeError that answered 500. `delay` and `debounce.delay` are checked where they are resolved.
 */
function readLaunchOptions<T extends JobsTriggerOptions | JobsScheduleOptions>(
  value: unknown,
  field: string,
): T | undefined {
  if (value == null) return undefined;
  const invalid = (message: string) => new JobsRuntimeError(`${field}${message}`, 400);
  if (typeof value !== "object" || Array.isArray(value)) throw invalid(" must be an object.");
  const { tags, idempotencyKey, debounce } = value as Record<string, unknown>;
  if (tags != null && (!Array.isArray(tags) || !tags.every((tag) => typeof tag === "string"))) {
    throw invalid(".tags must be an array of strings.");
  }
  if (idempotencyKey != null && typeof idempotencyKey !== "string") {
    throw invalid(".idempotencyKey must be a string.");
  }
  if (debounce != null) {
    if (typeof debounce !== "object" || Array.isArray(debounce)) {
      throw invalid(".debounce must be an object with key and delay.");
    }
    if (typeof (debounce as { key?: unknown }).key !== "string") {
      throw invalid(".debounce.key must be a string.");
    }
  }
  return value as T;
}

function normalizeTriggerInput(body: Record<string, unknown> | unknown[] | undefined) {
  if (body === undefined) return { input: undefined, options: undefined };
  if (Array.isArray(body)) return { input: body, options: undefined };
  const value = body;
  if (hasOwn(value, "$input")) {
    return {
      input: value.$input,
      options: readLaunchOptions<JobsTriggerOptions>(value.$options, "$options"),
    };
  }

  if (isLegacyTriggerBody(value)) {
    warnDeprecatedLegacyEnvelope("trigger");
    return {
      input: value.input,
      options: readLaunchOptions<JobsTriggerOptions>(value.options, "options"),
    };
  }

  return {
    input: readInlinePayload(value, ["$options"]),
    options: readLaunchOptions<JobsTriggerOptions>(value.$options, "$options"),
  };
}

function mergeScheduleOptions(
  options: unknown,
  schedule: JobsScheduleConfig | undefined,
): JobsScheduleOptions | undefined {
  const launch = readLaunchOptions<JobsTriggerOptions>(options, "$options");
  if (!launch) return schedule;
  // $options carries the same launch options as on trigger; its timing is
  // superseded by $schedule, and values set on $schedule win.
  const tags = [
    ...(Array.isArray(launch.tags) ? launch.tags : []),
    ...(Array.isArray(schedule?.tags) ? schedule.tags : []),
  ];
  return {
    debounce: schedule?.debounce ?? launch.debounce,
    idempotencyKey: schedule?.idempotencyKey ?? launch.idempotencyKey,
    ...(tags.length > 0 ? { tags } : {}),
  };
}

function normalizeScheduleInput(body: Record<string, unknown> | undefined) {
  if (body === undefined) return { input: undefined, at: undefined, after: undefined };
  const value = body;
  if (hasOwn(value, "$input")) {
    const schedule = readLaunchOptions<JobsScheduleConfig>(value.$schedule, "$schedule");

    return {
      input: value.$input,
      at: schedule?.at,
      after: schedule?.after,
      options: mergeScheduleOptions(value.$options, schedule),
    };
  }

  if (isLegacyScheduleBody(value)) {
    warnDeprecatedLegacyEnvelope("schedule");
    return {
      input: value.input,
      at: value.at as string | Date | undefined,
      after: value.after as string | number | undefined,
      options: readLaunchOptions<JobsScheduleOptions>(value.options, "options"),
    };
  }

  const schedule = readLaunchOptions<JobsScheduleConfig>(value.$schedule, "$schedule");

  return {
    input: readInlinePayload(value, ["$schedule", "$options"]),
    at: schedule?.at,
    after: schedule?.after,
    options: mergeScheduleOptions(value.$options, schedule),
  };
}

function normalizeBatchTriggerInput<TTask extends JobsTaskDefinition<any, any>>(body: unknown) {
  return (body === undefined ? {} : readJsonBody(body)) as unknown as JobsBatchTriggerBody<
    InferJobsTaskInput<TTask>
  >;
}

function normalizeBatchTriggerItem(item: unknown, index: number) {
  // An item is read like a trigger body, which refuses a bare scalar or null in the same way.
  if (!item || typeof item !== "object") {
    throw new JobsRuntimeError(
      `Batch item ${index} must be a JSON object or array. Send a scalar input as { "$value": ... }.`,
      400,
    );
  }
  return normalizeTriggerInput(item as Record<string, unknown> | unknown[]);
}

function normalizeCancelInput(body: unknown) {
  return (body === undefined ? {} : readJsonBody(body)) as unknown as JobsCancelBody;
}

async function authorizeJobsRequest(
  authorize: JobsAuthorize | undefined,
  request: Request,
  context: FarmIntegrationHandlerContext,
  authorizeContext: JobsAuthorizeContext,
): Promise<Response | JobsCaller> {
  // Server code calling `api` dispatches in-process and is already trusted.
  if (context.req.get(FARM_INTEGRATION_INTERNAL_DISPATCH_CONTEXT_KEY) === true) {
    return { kind: "server" };
  }
  // A job route starts provider runs with the app's credentials, so an HTTP
  // caller needs the app's say-so.
  if (!authorize) {
    return Response.json(
      {
        error:
          "Job routes answer only server calls. Pass jobs({ authorize }) to allow HTTP requests.",
      },
      { status: 403 },
    );
  }
  const decision = await authorize(request.clone(), authorizeContext);
  if (decision instanceof Response) return decision;
  if (decision === true) return { kind: "http" };
  if (
    typeof decision === "object" &&
    decision !== null &&
    typeof decision.caller === "string" &&
    decision.caller.length > 0
  ) {
    return { kind: "http", id: decision.caller };
  }
  return Response.json({ error: "Forbidden" }, { status: 403 });
}

function createRuntimeRoutes(runtime: JobsRuntimeAdapter) {
  return (runtime.routes ?? []).map((route) => {
    const options = {
      responseFormat: "json" as const,
      async handler(request: Request) {
        try {
          const verdict = await route.verify(request);
          if (verdict instanceof Response) return verdict;
          if (verdict !== true) {
            return Response.json({ error: "Unauthorized jobs runtime request." }, { status: 401 });
          }
          return await route.handler(request);
        } catch (error) {
          return errorResponse(error);
        }
      },
    };
    return route.method === "GET"
      ? integrationRoute.get<string, unknown>(route.fullPath, options)
      : integrationRoute.post<string, unknown, unknown>(route.fullPath, options);
  });
}

export function jobs<
  const TTasks extends JobsTaskMap,
  const TRuntime extends JobsRuntimeInput = JobsRuntimeDefinition,
>(input: JobsIntegrationInput<TTasks, TRuntime>) {
  type TKind = InferJobsRuntimeKind<TRuntime>;
  const basePath = normalizeBasePath(input.basePath);
  const tasksPath = joinPath(basePath, "tasks");
  const runtimeDefinition = resolveRuntimeDefinition(input);
  const registry = new Map<string, JobsNormalizedTask>();
  const runtime = createRuntime(runtimeDefinition, basePath, registry);
  const normalizedTasks = normalizeTasks(input.tasks, basePath, runtime);
  for (const task of normalizedTasks) registry.set(task.key, task);

  return defineIntegration({
    category: "automation",
    type: "jobs",
    instance: {
      runtime: runtime.kind as TKind,
      configured: runtime.isConfigured(),
      tasks: normalizedTasks.map((task) => task.metadata as JobsTaskMetadata<TKind>),
    },
    config: resolveJobsIntegrationConfig(runtimeDefinition),
    api: createJobsApi<TTasks, TKind>(normalizedTasks, tasksPath),
    log: input.log,
    ...(runtime.start ? { ready: () => runtime.start!() } : {}),
    ...(runtime.dispose ? { dispose: () => runtime.dispose!() } : {}),
    routes: [
      ...createRuntimeRoutes(runtime),
      integrationRoute.get<typeof tasksPath, JobsTaskMetadata[]>(tasksPath, {
        responseFormat: "json",
        async handler(request, context) {
          const blocked = await authorizeJobsRequest(input.authorize, request, context, {
            task: null,
            operation: "tasks",
          });
          if (blocked instanceof Response) return blocked;
          return Response.json(normalizedTasks.map((task) => task.metadata));
        },
      }),
      ...normalizedTasks.flatMap((task) => [
        integrationRoute.post<
          typeof task.metadata.paths.trigger,
          JobsTriggerBody<InferJobsTaskInput<TTasks[typeof task.key & keyof TTasks]>>,
          JobsTriggerResult
        >(task.metadata.paths.trigger, {
          responseFormat: "json",
          async handler(request, context) {
            const blocked = await authorizeJobsRequest(input.authorize, request, context, {
              task: task.key,
              operation: "trigger",
            });
            if (blocked instanceof Response) return blocked;
            try {
              const parsed = await parseRequestBody(request);
              const body = normalizeTriggerInput(
                parsed === undefined ? undefined : readTriggerJsonBody(parsed),
              );
              const launch = resolveLaunchOptions(task, body.input, body.options, blocked);
              const triggered = await runtime.trigger(task, body.input, launch);
              return Response.json({
                handleId: triggered.handleId,
                task: task.key,
                runtime: runtime.kind,
                queuedAt: triggered.queuedAt,
                providerTaskId: task.remoteId,
              } satisfies JobsTriggerResult<string>);
            } catch (error) {
              return errorResponse(error);
            }
          },
        }),
        integrationRoute.post<
          typeof task.metadata.paths.batchTrigger,
          JobsBatchTriggerBody<InferJobsTaskInput<TTasks[typeof task.key & keyof TTasks]>>,
          JobsBatchTriggerResult
        >(task.metadata.paths.batchTrigger, {
          responseFormat: "json",
          async handler(request, context) {
            const blocked = await authorizeJobsRequest(input.authorize, request, context, {
              task: task.key,
              operation: "batchTrigger",
            });
            if (blocked instanceof Response) return blocked;
            try {
              const body = normalizeBatchTriggerInput<TTasks[typeof task.key & keyof TTasks]>(
                await parseRequestBody(request),
              );
              const items = Array.isArray(body.items) ? body.items : [];
              if (items.length === 0) {
                return Response.json(
                  {
                    error: "items must contain at least one trigger payload.",
                  },
                  {
                    status: 400,
                  },
                );
              }

              const batchItems = items.map((item, index) => {
                const normalizedItem = normalizeBatchTriggerItem(item, index);
                return {
                  input: normalizedItem.input,
                  options: resolveLaunchOptions(
                    task,
                    normalizedItem.input,
                    normalizedItem.options,
                    blocked,
                  ),
                } satisfies JobsResolvedBatchItem;
              });
              const triggered = await runtime.batchTrigger(task, batchItems);
              return Response.json({
                batchId: triggered.batchId,
                task: task.key,
                runtime: runtime.kind,
                providerTaskId: task.remoteId,
                runs: triggered.runs,
              } satisfies JobsBatchTriggerResult<string>);
            } catch (error) {
              return errorResponse(error);
            }
          },
        }),
        integrationRoute.post<
          typeof task.metadata.paths.schedule,
          JobsScheduleBody<InferJobsTaskInput<TTasks[typeof task.key & keyof TTasks]>>,
          JobsScheduleResult
        >(task.metadata.paths.schedule, {
          responseFormat: "json",
          async handler(request, context) {
            const blocked = await authorizeJobsRequest(input.authorize, request, context, {
              task: task.key,
              operation: "schedule",
            });
            if (blocked instanceof Response) return blocked;
            try {
              const parsed = await parseRequestBody(request);
              const body = normalizeScheduleInput(
                parsed === undefined ? undefined : readJsonBody(parsed),
              );
              const { scheduledFor, launch } = resolveScheduleLaunchOptions(
                task,
                body.input,
                body,
                blocked,
              );
              const triggered = await runtime.trigger(task, body.input, launch);
              return Response.json({
                handleId: triggered.handleId,
                task: task.key,
                runtime: runtime.kind,
                queuedAt: triggered.queuedAt,
                providerTaskId: task.remoteId,
                scheduledFor,
              } satisfies JobsScheduleResult<string>);
            } catch (error) {
              return errorResponse(error);
            }
          },
        }),
        integrationRoute.get<
          typeof task.metadata.paths.status,
          JobsRunStatusResult<InferJobsTaskOutput<TTasks[typeof task.key & keyof TTasks]>>,
          JobsStatusQuery
        >(task.metadata.paths.status, {
          responseFormat: "json",
          async handler(request, context) {
            const blocked = await authorizeJobsRequest(input.authorize, request, context, {
              task: task.key,
              operation: "status",
            });
            if (blocked instanceof Response) return blocked;
            try {
              const handleId = new URL(request.url).searchParams.get("handleId") || "";
              if (!handleId) {
                return Response.json(
                  {
                    error: "handleId is required.",
                  },
                  {
                    status: 400,
                  },
                );
              }

              const status = await runtime.status(task, handleId);
              return Response.json({
                ...status,
                output:
                  (status.output as InferJobsTaskOutput<
                    TTasks[typeof task.key & keyof TTasks]
                  > | null) ?? null,
                task: task.key,
                runtime: runtime.kind,
              } satisfies JobsRunStatusResult<
                InferJobsTaskOutput<TTasks[typeof task.key & keyof TTasks]>,
                string
              >);
            } catch (error) {
              return errorResponse(error);
            }
          },
        }),
        integrationRoute.post<typeof task.metadata.paths.cancel, JobsCancelBody, JobsCancelResult>(
          task.metadata.paths.cancel,
          {
            responseFormat: "json",
            async handler(request, context) {
              const blocked = await authorizeJobsRequest(input.authorize, request, context, {
                task: task.key,
                operation: "cancel",
              });
              if (blocked instanceof Response) return blocked;
              try {
                const body = normalizeCancelInput(await parseRequestBody(request));
                const handleId = typeof body.handleId === "string" ? body.handleId : "";
                if (!handleId) {
                  return Response.json(
                    {
                      error: "handleId is required.",
                    },
                    {
                      status: 400,
                    },
                  );
                }

                const canceled = await runtime.cancel(task, handleId);
                return Response.json(canceled);
              } catch (error) {
                return errorResponse(error);
              }
            },
          },
        ),
      ]),
    ],
  });
}
