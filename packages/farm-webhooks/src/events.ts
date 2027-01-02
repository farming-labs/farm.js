import {
  formatStandardSchemaIssue,
  type SchemaOutput,
  type StandardSchemaIssue,
  type StandardSchemaV1,
} from "./shared.js";

const RESERVED_EVENT_KEYS = new Set([
  "endpoints",
  "deliveries",
  "retry",
  "receive",
  "events",
  "__proto__",
  "constructor",
  "prototype",
]);

export interface WebhookEventInput<
  TType extends string = string,
  TSchema extends StandardSchemaV1 = StandardSchemaV1,
> {
  /** Wire event type sent in the JSON payload and matched against endpoint subscriptions. */
  type: TType;
  /** Standard Schema validator (Zod, Valibot, ArkType, ...) for the event's `data` payload. */
  schema: TSchema;
  /** Optional human-readable description shown in catalogs or endpoint settings. */
  description?: string | undefined;
}

export interface WebhookEventDefinition<
  TType extends string = string,
  TSchema extends StandardSchemaV1 = StandardSchemaV1,
> {
  readonly kind: "farm-webhooks-event";
  readonly type: TType;
  readonly schema: TSchema;
  readonly description?: string | undefined;
}

export type WebhookEventMap = Record<string, WebhookEventDefinition<any, any>>;

export type InferWebhookEventType<TEvent> =
  TEvent extends WebhookEventDefinition<infer TType, any> ? TType : never;

export type InferWebhookEventData<TEvent> =
  TEvent extends WebhookEventDefinition<any, infer TSchema> ? SchemaOutput<TSchema> : never;

export class WebhookEventValidationError extends Error {
  readonly code = "INVALID_EVENT_DATA" as const;
  readonly status = 400 as const;
  readonly eventType: string;
  readonly issues: ReadonlyArray<StandardSchemaIssue>;

  constructor(eventType: string, issues: ReadonlyArray<StandardSchemaIssue>) {
    super(
      `Invalid data for webhook event "${eventType}": ${issues.map(formatStandardSchemaIssue).join("; ")}`,
    );
    this.name = "WebhookEventValidationError";
    this.eventType = eventType;
    this.issues = issues;
  }
}

/**
 * Define one outgoing webhook event type and its Standard Schema payload validator.
 *
 * ```ts
 * export const events = defineEvents({
 *   invoicePaid: event({
 *     type: "invoice.paid",
 *     schema: z.object({ id: z.string(), amountCents: z.number(), paidAt: z.string() }),
 *   }),
 * });
 * ```
 */
export function event<const TType extends string, TSchema extends StandardSchemaV1>(
  input: WebhookEventInput<TType, TSchema>,
): WebhookEventDefinition<TType, TSchema> {
  if (!input || typeof input !== "object") {
    throw new TypeError("event() expects an object with `type` and `schema`.");
  }
  if (typeof input.type !== "string" || input.type.trim().length === 0) {
    throw new TypeError("event() requires a non-empty `type` string.");
  }
  if (input.type.trim() === "*") {
    throw new TypeError(
      'event() `type` cannot be "*"; "*" is reserved for wildcard subscriptions.',
    );
  }
  if (
    !input.schema ||
    typeof input.schema !== "object" ||
    typeof input.schema["~standard"]?.validate !== "function"
  ) {
    throw new TypeError(
      `event("${input.type}") requires a Standard Schema \`schema\` (such as Zod, Valibot, or ArkType).`,
    );
  }
  return {
    kind: "farm-webhooks-event",
    type: input.type.trim() as TType,
    schema: input.schema,
    ...(input.description !== undefined ? { description: input.description } : {}),
  };
}

/**
 * Validate and preserve the literal types of a webhook event catalog passed to `webhooks({ events })`.
 */
export function defineEvents<const TEvents extends WebhookEventMap>(events: TEvents): TEvents {
  if (!events || typeof events !== "object" || Array.isArray(events)) {
    throw new TypeError(
      "defineEvents() expects an object mapping event keys to event() definitions.",
    );
  }
  const seenTypes = new Map<string, string>();
  for (const [key, definition] of Object.entries(events)) {
    if (!key || !/^[a-zA-Z_$][a-zA-Z0-9_$-]*$/.test(key) || RESERVED_EVENT_KEYS.has(key)) {
      throw new TypeError(
        `Invalid webhook event key ${JSON.stringify(key)}. Choose an identifier that does not collide with reserved webhook namespaces.`,
      );
    }
    if (!definition || definition.kind !== "farm-webhooks-event") {
      throw new TypeError(`Webhook event "${key}" must be created with event({ type, schema }).`);
    }
    const existing = seenTypes.get(definition.type);
    if (existing) {
      throw new TypeError(
        `Duplicate webhook event type ${JSON.stringify(definition.type)} used by both "${existing}" and "${key}".`,
      );
    }
    seenTypes.set(definition.type, key);
  }
  return events;
}

/** Validate `data` against an event definition's Standard Schema validator. */
export async function validateEventData<TEvent extends WebhookEventDefinition>(
  definition: TEvent,
  data: unknown,
): Promise<InferWebhookEventData<TEvent>> {
  const result = await definition.schema["~standard"].validate(data);
  if (result.issues) {
    throw new WebhookEventValidationError(definition.type, result.issues);
  }
  return result.value as InferWebhookEventData<TEvent>;
}
