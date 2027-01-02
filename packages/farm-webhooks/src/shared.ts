export type WebhookVerificationErrorCode =
  | "INVALID_SECRET"
  | "MISSING_HEADERS"
  | "INVALID_TIMESTAMP"
  | "TIMESTAMP_OUT_OF_RANGE"
  | "INVALID_SIGNATURE"
  | "INVALID_BODY"
  | "INVALID_PAYLOAD";

/** A Standard Schema validator, such as a Zod, Valibot or ArkType schema. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
  };
}

export type StandardSchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<StandardSchemaIssue> };

export interface StandardSchemaIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
}

export type SchemaOutput<TSchema> =
  TSchema extends StandardSchemaV1<unknown, infer Output> ? Output : unknown;

export function formatStandardSchemaIssue(issue: StandardSchemaIssue): string {
  const path = issue.path
    ?.map((segment) => String(typeof segment === "object" ? segment.key : segment))
    .join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

/**
 * Why a webhook was refused. Answer the sender with a 4xx status: it retries a 5xx, and a
 * forged or stale message shouldn't be retried.
 */
export class WebhookVerificationError extends Error {
  readonly code: WebhookVerificationErrorCode;
  /** The schema's issues, for `INVALID_PAYLOAD`. */
  readonly issues: ReadonlyArray<{ readonly message: string }> | undefined;
  declare readonly cause?: unknown;

  constructor(
    code: WebhookVerificationErrorCode,
    message: string,
    options: {
      cause?: unknown;
      issues?: ReadonlyArray<{ readonly message: string }> | undefined;
    } = {},
  ) {
    super(message);
    if (options.cause !== undefined) this.cause = options.cause;
    this.name = "WebhookVerificationError";
    this.code = code;
    this.issues = options.issues;
  }
}

export interface WebhookSchemeInput {
  /** The raw body bytes, exactly as received. */
  body: Uint8Array;
  headers: Headers;
  /** Every accepted secret; a signature made with any of them passes. */
  secrets: readonly string[];
  toleranceSeconds: number;
  /** The current time, in milliseconds. */
  now: number;
}

export interface WebhookSchemeResult {
  id: string;
  type?: string | undefined;
  timestamp?: Date | undefined;
}

/**
 * How one sender signs its webhooks. `verify` throws `WebhookVerificationError` unless the
 * signature is valid, and returns the message's id. Write one for a sender with its own scheme.
 */
export interface WebhookScheme {
  name: string;
  verify(input: WebhookSchemeInput): Promise<WebhookSchemeResult>;
}

const encoder = new TextEncoder();

export function utf8(value: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(value) as Uint8Array<ArrayBuffer>;
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function decodeBase64(value: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return undefined;
  }
}

const SECRET_PREFIX = "whsec_";

/**
 * A Standard Webhooks secret is `whsec_` plus the base64 key. Any other string is used as its
 * UTF-8 bytes, as Farm's Polar and Autumn integrations already do.
 */
export function secretKeyBytes(secret: string): Uint8Array<ArrayBuffer> {
  if (!secret.startsWith(SECRET_PREFIX)) return utf8(secret);
  const key = decodeBase64(secret.slice(SECRET_PREFIX.length));
  if (!key || key.length === 0) {
    throw new WebhookVerificationError(
      "INVALID_SECRET",
      "A secret that starts with `whsec_` must continue with a base64 key. Copy the whole secret from the sender.",
    );
  }
  return key;
}

export function hmacKey(
  key: Uint8Array<ArrayBuffer>,
  usage: "sign" | "verify",
): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

/** Constant-time for equal lengths; a signature's length is no secret. */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

/**
 * True when any of `signatures` is the HMAC-SHA256 of `content` with any secret. The body is
 * hashed once per secret, not once per listed signature: the sender chooses how many entries a
 * header lists, and before checking any of them, so each one must cost a compare, not a hash.
 */
export async function matchesAnySecret(
  secrets: readonly Uint8Array<ArrayBuffer>[],
  signatures: readonly Uint8Array<ArrayBuffer>[],
  content: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (signatures.length === 0) return false;
  for (const secret of secrets) {
    const expected = new Uint8Array(
      await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), content),
    );
    if (signatures.some((signature) => equalBytes(signature, expected))) return true;
  }
  return false;
}

/** Generate a fresh 32-byte Standard Webhooks signing secret (`whsec_<base64>`). */
export function generateSigningSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `${SECRET_PREFIX}${encodeBase64(bytes)}`;
}

/** Lowercase hex SHA-256 digest of a UTF-8 string using Web Crypto. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", utf8(value));
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** Random 16-byte lowercase hex id using Web Crypto. */
export function randomHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
