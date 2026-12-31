import { createEndpoint as betterCallEndpoint } from "better-call";
import { applyFarmCacheInvalidationTargets, type FarmCacheInvalidationTarget } from "../cache";
import { EndpointFailure } from "./endpoint-failure";
import { isMultipartSchema, type MultipartSchema, type TypedFormData } from "./transport";
import type { RouteSchema, RouteSchemaInput, RouteSchemaOutput } from "./route-schema";
import type { FarmCronContext } from "../cron";
import type { EndpointOpenAPIMetadata, RouteOpenAPIConfig } from "../openapi/types";

// Part of every endpoint's public shape (`openapi` and `__openapi` below). An
// interface cannot be inlined into a consumer's declarations, so it has to be
// nameable from the entry a consumer imports. `export *` in api/index.ts exposes
// it as @farm.js/core/api; plugin.ts re-exports it for plugin authors.
export type { EndpointOpenAPIMetadata, RouteOpenAPIConfig };
export { EndpointFailure, isEndpointFailure } from "./endpoint-failure";

// Share the route factory's Zod and Standard Schema contract.
type AnySchema = RouteSchema;

type MaybePromise<T> = T | Promise<T>;
type Simplify<T> = { [TKey in keyof T]: T[TKey] } & {};
type UnionToIntersection<T> = (T extends unknown ? (value: T) => void : never) extends (
  value: infer TIntersection,
) => void
  ? TIntersection
  : never;

// Handlers receive parsed output; callers supply the schema input.
type InferOutput<T> = RouteSchemaOutput<T>;

type InferInput<T> = T extends { _input: infer I }
  ? I
  : T extends { "~standard": unknown }
    ? RouteSchemaInput<T>
    : T extends { parse: (data: infer I) => unknown }
      ? I
      : unknown;

type InferBodyInput<T> =
  T extends MultipartSchema<AnySchema> ? TypedFormData<InferInput<T>> : InferInput<T>;

type InferHeadersOutput<T> = [T] extends [never]
  ? Record<string, string>
  : T extends AnySchema
    ? InferOutput<T>
    : Record<string, string>;

type InferHeadersInput<T> = [T] extends [never] ? never : InferInput<T>;

export type EndpointErrorSchema = AnySchema & { parse: (data: unknown) => unknown };

type EndpointErrorDefinitionBase<TStatus extends number> = {
  status: TStatus;
  /** Public message safe to expose to API callers. */
  message?: string;
};

export type EndpointErrorDefinition<
  TSchema extends EndpointErrorSchema = EndpointErrorSchema,
  TStatus extends number = number,
> = EndpointErrorDefinitionBase<TStatus> &
  (
    | {
        /** Schema for the public error payload exposed to API callers. */
        data: TSchema;
        schema?: never;
      }
    | {
        data?: never;
        /** @deprecated Use `data` for consistency with server functions. */
        schema: TSchema;
      }
  );

export type EndpointErrorDefinitions = Record<
  string,
  EndpointErrorDefinition<EndpointErrorSchema, number>
>;

type InferEndpointErrorSchema<TDefinition> = TDefinition extends {
  data: infer TSchema extends AnySchema;
}
  ? TSchema
  : TDefinition extends { schema: infer TSchema extends AnySchema }
    ? TSchema
    : never;

export type EndpointErrorContracts<TErrors extends EndpointErrorDefinitions> = {
  [TCode in keyof TErrors]: {
    data: InferOutput<InferEndpointErrorSchema<TErrors[TCode]>>;
    status: TErrors[TCode]["status"];
  };
};

export type EndpointErrorHandler<TErrors extends EndpointErrorDefinitions> = <
  TCode extends keyof TErrors & string,
>(
  code: TCode,
  data: InferInput<InferEndpointErrorSchema<TErrors[TCode]>>,
) => never;

/** @deprecated Use `EndpointErrorHandler`. */
export type EndpointFail<TErrors extends EndpointErrorDefinitions> = EndpointErrorHandler<TErrors>;

export type EndpointParamValue = string | string[];
export type EndpointParams = Record<string, EndpointParamValue>;

export type EndpointMiddlewareContext<
  TContext extends object = {},
  TBody = unknown,
  TQuery = unknown,
  THeaders = Record<string, string>,
> = {
  body: TBody;
  query: TQuery;
  headers: THeaders;
  request: Request;
  /** Context accumulated from middleware that ran earlier in the chain. */
  context: Readonly<TContext>;
  params: EndpointParams;
};

export type EndpointMiddlewareResult<TProvidedContext extends object = object> =
  | TProvidedContext
  | true
  | false
  | Response;

/** A plain async function. No wrapper or `next()` callback is required. */
export type EndpointMiddleware<
  TProvidedContext extends object = object,
  TContext extends object = {},
  TBody = unknown,
  TQuery = unknown,
  THeaders = Record<string, string>,
> = (
  ctx: EndpointMiddlewareContext<TContext, TBody, TQuery, THeaders>,
) => MaybePromise<EndpointMiddlewareResult<TProvidedContext>>;

export type AnyEndpointMiddleware = (ctx: EndpointMiddlewareContext<any, any, any, any>) => unknown;

export type EndpointInvalidationTarget = FarmCacheInvalidationTarget;

export type EndpointInvalidationContext<
  TContext extends object = {},
  TBody = unknown,
  TQuery = unknown,
  THeaders = Record<string, string>,
> = EndpointMiddlewareContext<TContext, TBody, TQuery, THeaders> & {
  /** The raw value returned by the endpoint handler. */
  result: unknown;
};

export type EndpointInvalidations<
  TContext extends object = {},
  TBody = unknown,
  TQuery = unknown,
  THeaders = Record<string, string>,
> =
  | readonly EndpointInvalidationTarget[]
  | ((
      context: EndpointInvalidationContext<TContext, TBody, TQuery, THeaders>,
    ) => readonly EndpointInvalidationTarget[] | Promise<readonly EndpointInvalidationTarget[]>);

/** Metadata used when an installed MCP transport exposes this endpoint as a tool. */
export interface EndpointMCPMetadata {
  /** Optional MCP tool name. Farm derives one from the method and path when omitted. */
  name?: string;
  title?: string;
  description?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** Opt an endpoint into MCP discovery with derived or explicit tool metadata. */
export type EndpointMCPOptions = true | EndpointMCPMetadata;

type ValidateEndpointMiddlewares<TMiddlewares extends readonly AnyEndpointMiddleware[]> = {
  readonly [TIndex in keyof TMiddlewares]: TMiddlewares[TIndex] extends AnyEndpointMiddleware
    ? [Awaited<ReturnType<TMiddlewares[TIndex]>>] extends [EndpointMiddlewareResult<object>]
      ? TMiddlewares[TIndex]
      : never
    : never;
};

type ContextFromMiddlewareResult<TResult> =
  Exclude<TResult, Response | boolean> extends infer TContext
    ? [TContext] extends [never]
      ? {}
      : TContext extends object
        ? TContext
        : {}
    : {};

type ContextFromMiddleware<TMiddleware> = TMiddleware extends (...args: any[]) => infer TResult
  ? ContextFromMiddlewareResult<Awaited<TResult>>
  : {};

export type InferEndpointMiddlewareContext<
  TMiddlewares extends readonly ((...args: any[]) => any)[],
  TContext extends object = {},
> = TMiddlewares extends readonly [infer TMiddleware, ...infer TRest]
  ? TMiddleware extends (...args: any[]) => any
    ? TRest extends readonly ((...args: any[]) => any)[]
      ? InferEndpointMiddlewareContext<
          TRest,
          Simplify<TContext & ContextFromMiddleware<TMiddleware>>
        >
      : Simplify<TContext>
    : Simplify<TContext>
  : number extends TMiddlewares["length"]
    ? Simplify<TContext & UnionToIntersection<ContextFromMiddleware<TMiddlewares[number]>>>
    : Simplify<TContext>;

export type EndpointOptions<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TMiddlewares extends readonly AnyEndpointMiddleware[] = readonly [],
  TErrors extends EndpointErrorDefinitions = {},
> = {
  method?: "GET" | "HEAD" | "QUERY" | "POST" | "PUT" | "DELETE" | "PATCH" | "OPTIONS";
  body?: TBody;
  query?: TQuery;
  headers?: THeaders;
  middleware?: TMiddlewares;
  /**
   * Cache keys, tags, and route paths made stale after a successful handler result.
   * The resolver receives validated input and middleware context.
   */
  invalidates?: EndpointInvalidations<
    InferEndpointMiddlewareContext<TMiddlewares>,
    InferOutput<TBody>,
    InferOutput<TQuery>,
    InferHeadersOutput<THeaders>
  >;
  errors?: TErrors;
  /** OpenAPI-only operation metadata. This does not enforce authentication at runtime. */
  openapi?: EndpointOpenAPIMetadata;
  /**
   * Opt this endpoint into an installed MCP transport. This is discovery metadata only;
   * transport and endpoint authorization remain required separately.
   */
  mcp?: EndpointMCPOptions;
  /**
   * @deprecated Not supported: Farm never ran `use` middleware, so `createEndpoint` throws
   * when it is set. Put plain functions in `middleware` instead.
   */
  use?: never;
};

export type EndpointHandler<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
  TContext extends object = {},
  TErrors extends EndpointErrorDefinitions = {},
> = (ctx: {
  body: InferOutput<TBody>;
  query: InferOutput<TQuery>;
  headers: InferHeadersOutput<THeaders>;
  request: Request;
  context: Readonly<TContext>;
  params: EndpointParams;
  error: EndpointErrorHandler<TErrors>;
  /** @deprecated Use `error`. */
  fail: EndpointFail<TErrors>;
}) => Promise<TResponse> | TResponse;

// Type to represent an endpoint with its input/output types
export type TypedEndpoint<
  TBody = never,
  TQuery = never,
  TResponse = any,
  THeaders = Record<string, string>,
  TErrors = never,
  TBodyInput = TBody,
  TQueryInput = TQuery,
  THeadersInput = THeaders,
> = {
  __types: {
    body: TBody;
    inputBody: TBodyInput;
    query: TQuery;
    inputQuery: TQueryInput;
    headers: THeaders;
    inputHeaders: THeadersInput;
    response: TResponse;
    errors: TErrors;
  };
  __path?: string;
  __method?: string;
  __openapi?: EndpointOpenAPIMetadata;
  __mcp?: EndpointMCPOptions;
} & ((options?: {
  body?: TBodyInput;
  query?: TQueryInput;
  headers?: THeadersInput;
}) => Promise<TResponse>);

/** What a function around an endpoint can add to the `context` of its handler. */
export type EndpointWrapperContext = {
  /** Added by `cronRoute()`. */
  cron?: FarmCronContext;
};

/**
 * Types only: names the context that the function around an endpoint adds. A handler written
 * inside the call of that function gets it from there: `cronRoute(createEndpoint(handler))`.
 */
export type EndpointInWrapper<TWrapperContext extends EndpointWrapperContext> = {
  __wrapperContext?: (context: TWrapperContext) => void;
};

type CreatedEndpoint<
  TBody extends AnySchema,
  TQuery extends AnySchema,
  THeaders extends AnySchema,
  TResponse,
  TErrors extends EndpointErrorDefinitions = {},
> = TypedEndpoint<
  InferOutput<TBody>,
  InferOutput<TQuery>,
  Awaited<TResponse>,
  InferHeadersOutput<THeaders>,
  EndpointErrorContracts<TErrors>,
  InferBodyInput<TBody>,
  InferInput<TQuery>,
  InferHeadersInput<THeaders>
>;

type AnyEndpointOptions = EndpointOptions<
  AnySchema,
  AnySchema,
  AnySchema,
  readonly AnyEndpointMiddleware[],
  EndpointErrorDefinitions
>;
type EndpointBodyFromOptions<TOptions> = TOptions extends {
  body: infer TBody extends AnySchema;
}
  ? TBody
  : never;
type EndpointQueryFromOptions<TOptions> = TOptions extends {
  query: infer TQuery extends AnySchema;
}
  ? TQuery
  : never;
type EndpointHeadersFromOptions<TOptions> = TOptions extends {
  headers: infer THeaders extends AnySchema;
}
  ? THeaders
  : never;
type EndpointMiddlewaresFromOptions<TOptions> = TOptions extends {
  middleware: infer TMiddlewares extends readonly AnyEndpointMiddleware[];
}
  ? TMiddlewares
  : readonly [];
type EndpointErrorsFromOptions<TOptions> = TOptions extends {
  errors: infer TErrors extends EndpointErrorDefinitions;
}
  ? TErrors
  : {};
type MethodlessEndpointOptions = Omit<AnyEndpointOptions, "method">;
type EndpointHandlerFromOptions<
  TOptions,
  TResponse,
  TWrapperContext extends EndpointWrapperContext = {},
> = EndpointHandler<
  EndpointBodyFromOptions<TOptions>,
  EndpointQueryFromOptions<TOptions>,
  EndpointHeadersFromOptions<TOptions>,
  TResponse,
  InferEndpointMiddlewareContext<EndpointMiddlewaresFromOptions<TOptions>> & TWrapperContext,
  EndpointErrorsFromOptions<TOptions>
>;
type ValidatedEndpointHandlerFromOptions<
  TOptions,
  TResponse,
  TWrapperContext extends EndpointWrapperContext = {},
> = EndpointHandlerFromOptions<TOptions, TResponse, TWrapperContext> &
  (EndpointMiddlewaresFromOptions<TOptions> extends ValidateEndpointMiddlewares<
    EndpointMiddlewaresFromOptions<TOptions>
  >
    ? unknown
    : never);
type CreatedEndpointFromOptions<TOptions, TResponse> = CreatedEndpoint<
  EndpointBodyFromOptions<TOptions>,
  EndpointQueryFromOptions<TOptions>,
  EndpointHeadersFromOptions<TOptions>,
  TResponse,
  EndpointErrorsFromOptions<TOptions>
>;

/**
 * Create a Farm.js API endpoint
 *
 * Supports two patterns:
 * 1. File-based routing (path auto-inferred from file location). The export name
 *    (`GET`, `POST`, ...) is the HTTP method, so `method` can be omitted:
 *    `export const GET = createEndpoint(handler)`
 *    `export const POST = createEndpoint({ body: schema }, handler)`
 *
 * 2. Explicit path (for routes.ts at project root), where `method` selects the
 *    HTTP method and defaults to GET:
 *    `createEndpoint('/api/hello', { method: 'POST', body: schema }, handler)`
 */
export function createEndpoint<
  TResponse = any,
  TWrapperContext extends EndpointWrapperContext = {},
>(
  handler: EndpointHandler<never, never, never, TResponse, TWrapperContext>,
): CreatedEndpoint<never, never, never, TResponse> & EndpointInWrapper<TWrapperContext>;
export function createEndpoint<
  const TOptions extends AnyEndpointOptions,
  TResponse = any,
  TWrapperContext extends EndpointWrapperContext = {},
>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse, TWrapperContext>,
): CreatedEndpointFromOptions<TOptions, TResponse> & EndpointInWrapper<TWrapperContext>;
export function createEndpoint<
  const TOptions extends AnyEndpointOptions,
  TResponse = any,
  TWrapperContext extends EndpointWrapperContext = {},
>(
  path: string,
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse, TWrapperContext>,
): CreatedEndpointFromOptions<TOptions, TResponse> & EndpointInWrapper<TWrapperContext>;
export function createEndpoint<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: EndpointOptions<TBody, TQuery, THeaders, readonly []>,
  handler: EndpointHandler<TBody, TQuery, THeaders, TResponse>,
): CreatedEndpoint<TBody, TQuery, THeaders, TResponse>;
export function createEndpoint<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  path: string,
  options: EndpointOptions<TBody, TQuery, THeaders, readonly []>,
  handler: EndpointHandler<TBody, TQuery, THeaders, TResponse>,
): CreatedEndpoint<TBody, TQuery, THeaders, TResponse>;
export function createEndpoint(
  pathOrOptions:
    | string
    | EndpointOptions<any, any, any, readonly AnyEndpointMiddleware[], EndpointErrorDefinitions>
    | EndpointHandler<any, any, any, any, any, any>,
  optionsOrHandler?:
    | EndpointOptions<any, any, any, readonly AnyEndpointMiddleware[], EndpointErrorDefinitions>
    | EndpointHandler<any, any, any, any, any, EndpointErrorDefinitions>,
  maybeHandler?: EndpointHandler<any, any, any, any, any, EndpointErrorDefinitions>,
): any {
  // Determine if first arg is path or options
  let path: string;
  let options: EndpointOptions<
    any,
    any,
    any,
    readonly AnyEndpointMiddleware[],
    EndpointErrorDefinitions
  >;
  let handler: EndpointHandler<any, any, any, any, any, EndpointErrorDefinitions>;

  if (typeof pathOrOptions === "function") {
    // createEndpoint(handler) - no options; the route file's export name picks the method
    path = "";
    options = {};
    handler = pathOrOptions as typeof handler;
  } else if (typeof pathOrOptions === "string") {
    // createEndpoint('/path', options, handler)
    path = pathOrOptions;
    options = optionsOrHandler as typeof options;
    handler = maybeHandler as typeof handler;
  } else {
    // createEndpoint(options, handler) - path will be set by API plugin from file location
    path = "";
    options = pathOrOptions;
    handler = optionsOrHandler as typeof handler;
  }

  if (typeof handler !== "function") {
    throw new TypeError("createEndpoint requires a handler function");
  }
  // better-call's `use` never ran in Farm's route runtime, so a guard put there
  // was silently skipped. Fail at definition time instead of serving unguarded.
  if ((options as { use?: unknown }).use !== undefined) {
    throw new TypeError(
      "createEndpoint does not support the `use` option. Move these functions to `middleware`: " +
        "each receives the endpoint context and returns an object, true, false, or a Response.",
    );
  }

  const middleware = normalizeEndpointMiddleware(options.middleware);
  const errors = normalizeEndpointErrors(options.errors);
  const error = createEndpointErrorHandler(errors);
  const wrappedHandler = (async (ctx: EndpointMiddlewareContext<any, any, any, any>) => {
    const execution = await runEndpointMiddleware(
      middleware,
      ctx,
      handler,
      error,
      options.invalidates,
    );
    return execution.result;
  }) as typeof handler;
  const {
    middleware: _middleware,
    errors: _errors,
    invalidates: _invalidates,
    openapi: _openapi,
    mcp: _mcp,
    ...betterCallOptions
  } = options;

  // Create the endpoint - path will be set later by API plugin if not provided
  // We use a temporary path that will be replaced when the router is created
  const endpoint = betterCallEndpoint(
    path || "/__farm_auto_path__",
    betterCallOptions as any,
    wrappedHandler as any,
  ) as any;

  // Store the path and type information on the endpoint for later access
  // Empty/undefined path means it will be inferred from file location by the API plugin
  endpoint.__path = path || undefined;
  // An explicit path is mounted as GET when no method is given. A path-inferred endpoint
  // takes its method from the route file's export name, which the endpoint can't know.
  endpoint.__method = options.method || (path ? "GET" : undefined);
  endpoint.__autoPath = !path; // Flag to indicate path should be auto-inferred
  endpoint.__handler = wrappedHandler; // Used by Farm's route runtime.
  endpoint.__farmInvoke = (ctx: EndpointMiddlewareContext<any, any, any, any>) =>
    runEndpointMiddleware(middleware, ctx, handler, error, options.invalidates);
  endpoint.__middleware = middleware;
  endpoint.__sourceHandler = handler;
  endpoint.__invalidates = options.invalidates;
  endpoint.__errors = errors;
  endpoint.__openapi = options.openapi;
  endpoint.__mcp = options.mcp;

  // Store type information for inference
  endpoint.__types = {
    body: options.body,
    inputBody: isMultipartSchema(options.body) ? "form-data" : options.body,
    query: options.query,
    inputQuery: options.query,
    headers: options.headers,
    response: null as any,
    errors,
  };

  return endpoint as any;
}

const EMPTY_ENDPOINT_MIDDLEWARE = Object.freeze([]) as readonly AnyEndpointMiddleware[];
const EMPTY_ENDPOINT_CONTEXT = Object.freeze(Object.create(null)) as Readonly<
  Record<string | symbol, unknown>
>;
const UNSAFE_ENDPOINT_CONTEXT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function normalizeEndpointErrors(
  definitions: EndpointErrorDefinitions | undefined,
): Readonly<EndpointErrorDefinitions> {
  if (definitions === undefined) return Object.freeze({});
  if (!isPlainEndpointContext(definitions)) {
    throw new TypeError("createEndpoint errors must be an object");
  }

  const normalized: EndpointErrorDefinitions = Object.create(null);
  for (const [code, definition] of Object.entries(definitions)) {
    if (!code.trim()) {
      throw new TypeError("Endpoint error codes cannot be empty");
    }
    if (!definition || typeof definition !== "object") {
      throw new TypeError(`Endpoint error "${code}" must be an object`);
    }
    if (
      !Number.isInteger(definition.status) ||
      definition.status < 400 ||
      definition.status > 599
    ) {
      throw new TypeError(`Endpoint error "${code}" status must be an integer between 400 and 599`);
    }
    const dataSchema = resolveEndpointErrorSchema(definition);
    if (!dataSchema || typeof dataSchema.parse !== "function") {
      throw new TypeError(`Endpoint error "${code}" requires a data schema with parse()`);
    }
    if (definition.message !== undefined && typeof definition.message !== "string") {
      throw new TypeError(`Endpoint error "${code}" message must be a string`);
    }

    normalized[code] = Object.freeze({ ...definition });
  }

  return Object.freeze(normalized);
}

function resolveEndpointErrorSchema(
  definition: EndpointErrorDefinition<EndpointErrorSchema, number>,
): EndpointErrorSchema | undefined {
  if (definition.data && definition.schema) {
    throw new TypeError("Endpoint errors cannot define both data and schema");
  }
  return definition.data ?? definition.schema;
}

function createEndpointErrorHandler(
  definitions: Readonly<EndpointErrorDefinitions>,
): EndpointErrorHandler<EndpointErrorDefinitions> {
  return ((code: string, data: unknown): never => {
    const definition = definitions[code];
    if (!definition) {
      throw new TypeError(`Endpoint error "${code}" is not declared`);
    }

    const parsed = resolveEndpointErrorSchema(definition)!.parse(data);
    throw new EndpointFailure(code, parsed, {
      status: definition.status,
      message: definition.message ?? "Request failed",
    });
  }) as EndpointErrorHandler<EndpointErrorDefinitions>;
}

function normalizeEndpointMiddleware(
  middleware: readonly AnyEndpointMiddleware[] | undefined,
): readonly AnyEndpointMiddleware[] {
  if (middleware === undefined) return EMPTY_ENDPOINT_MIDDLEWARE;
  if (!Array.isArray(middleware)) {
    throw new TypeError("createEndpoint middleware must be an array of functions");
  }

  const normalized = [...middleware];
  for (const entry of normalized) {
    if (typeof entry !== "function") {
      throw new TypeError("createEndpoint middleware entries must be functions");
    }
  }

  return Object.freeze(normalized);
}

async function runEndpointMiddleware(
  middleware: readonly AnyEndpointMiddleware[],
  handlerContext: EndpointMiddlewareContext<any, any, any, any>,
  handler: EndpointHandler<any, any, any, any, any, EndpointErrorDefinitions>,
  error: EndpointErrorHandler<EndpointErrorDefinitions>,
  invalidations: EndpointInvalidations<any, any, any, any> | undefined,
): Promise<{
  result: unknown;
  context: Readonly<Record<string | symbol, unknown>>;
  handlerExecuted: boolean;
  invalidations: readonly string[];
}> {
  let context = createInitialEndpointContext(handlerContext.context);

  for (let index = 0; index < middleware.length; index++) {
    const result = await middleware[index]({ ...handlerContext, context });

    if (isEndpointResponse(result)) {
      return {
        result,
        context,
        handlerExecuted: false,
        invalidations: [],
      };
    }
    if (result === false) {
      return {
        result: forbiddenEndpointResponse(),
        context,
        handlerExecuted: false,
        invalidations: [],
      };
    }
    if (result === true) continue;

    if (!isPlainEndpointContext(result)) {
      throw new TypeError(
        `Endpoint middleware ${index + 1} must return an object, true, false, or a Response`,
      );
    }

    context = mergeEndpointContext(context, result, index);
  }

  const result = await handler({ ...handlerContext, context, error, fail: error });
  return {
    result,
    context,
    handlerExecuted: true,
    invalidations: await applyEndpointInvalidations(
      invalidations,
      {
        ...handlerContext,
        context,
        result,
      },
      result,
    ),
  };
}

async function applyEndpointInvalidations(
  declaration: EndpointInvalidations<any, any, any, any> | undefined,
  context: EndpointInvalidationContext<any, any, any, any>,
  result: unknown,
): Promise<readonly string[]> {
  if (!declaration || (isEndpointResponse(result) && result.status >= 400)) {
    return [];
  }

  const targets = typeof declaration === "function" ? await declaration(context) : declaration;
  if (!Array.isArray(targets)) {
    throw new TypeError(
      "Endpoint invalidates must resolve to an array of { key }, { path }, or { tag } targets",
    );
  }

  return applyFarmCacheInvalidationTargets(targets);
}

function createInitialEndpointContext(value: unknown) {
  if (value === undefined || value === null) return EMPTY_ENDPOINT_CONTEXT;
  if (!isPlainEndpointContext(value)) {
    throw new TypeError("Endpoint context must be a plain object");
  }

  return mergeEndpointContext(EMPTY_ENDPOINT_CONTEXT, value);
}

function mergeEndpointContext(
  current: Readonly<Record<string | symbol, unknown>>,
  added: object,
  middlewareIndex?: number,
) {
  const next = Object.assign(Object.create(null), current) as Record<string | symbol, unknown>;

  for (const key of Reflect.ownKeys(added)) {
    if (!Object.prototype.propertyIsEnumerable.call(added, key)) continue;
    if (typeof key === "string" && UNSAFE_ENDPOINT_CONTEXT_KEYS.has(key)) {
      throw new TypeError(`Endpoint middleware cannot provide the unsafe context key "${key}"`);
    }
    if (Object.prototype.hasOwnProperty.call(current, key)) {
      const source =
        middlewareIndex === undefined
          ? "Endpoint context"
          : `Endpoint middleware ${middlewareIndex + 1}`;
      throw new TypeError(`${source} cannot replace the existing context key "${String(key)}"`);
    }
    next[key] = (added as Record<string | symbol, unknown>)[key];
  }

  return Object.freeze(next);
}

function isPlainEndpointContext(value: unknown): value is object {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isEndpointResponse(value: unknown): value is Response {
  return (
    value instanceof Response ||
    (typeof value === "object" &&
      value !== null &&
      "headers" in value &&
      "status" in value &&
      typeof (value as Response).arrayBuffer === "function")
  );
}

function forbiddenEndpointResponse() {
  return new Response(JSON.stringify({ error: "Forbidden" }), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Convenience method for GET requests
 */
export function GET<T = any, TWrapperContext extends EndpointWrapperContext = {}>(
  handler: EndpointHandler<never, never, never, T, TWrapperContext>,
): CreatedEndpoint<never, never, never, T> & EndpointInWrapper<TWrapperContext>;
export function GET<
  const TOptions extends MethodlessEndpointOptions,
  TResponse = any,
  TWrapperContext extends EndpointWrapperContext = {},
>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse, TWrapperContext>,
): CreatedEndpointFromOptions<TOptions, TResponse> & EndpointInWrapper<TWrapperContext>;
export function GET<
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: Omit<EndpointOptions<never, TQuery, THeaders, readonly []>, "method">,
  handler: EndpointHandler<never, TQuery, THeaders, TResponse>,
): CreatedEndpoint<never, TQuery, THeaders, TResponse>;
export function GET(...args: any[]): any {
  if (args.length === 1) {
    return createEndpoint("", { method: "GET" }, args[0]);
  }
  return createEndpoint("", { ...args[0], method: "GET" }, args[1]);
}

/**
 * Convenience method for HEAD requests
 */
export function HEAD<T = any>(
  handler: EndpointHandler<never, never, never, T>,
): CreatedEndpoint<never, never, never, T>;
export function HEAD<const TOptions extends MethodlessEndpointOptions, TResponse = any>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse>,
): CreatedEndpointFromOptions<TOptions, TResponse>;
export function HEAD<
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: Omit<EndpointOptions<never, TQuery, THeaders, readonly []>, "method">,
  handler: EndpointHandler<never, TQuery, THeaders, TResponse>,
): CreatedEndpoint<never, TQuery, THeaders, TResponse>;
export function HEAD(...args: any[]): any {
  if (args.length === 1) {
    return createEndpoint("", { method: "HEAD" }, args[0]);
  }
  return createEndpoint("", { ...args[0], method: "HEAD" }, args[1]);
}

/**
 * Convenience method for safe, idempotent QUERY requests with a request body
 */
export function QUERY<T = any>(
  handler: EndpointHandler<never, never, never, T>,
): CreatedEndpoint<never, never, never, T>;
export function QUERY<const TOptions extends MethodlessEndpointOptions, TResponse = any>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse>,
): CreatedEndpointFromOptions<TOptions, TResponse>;
export function QUERY<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: Omit<EndpointOptions<TBody, TQuery, THeaders, readonly []>, "method">,
  handler: EndpointHandler<TBody, TQuery, THeaders, TResponse>,
): CreatedEndpoint<TBody, TQuery, THeaders, TResponse>;
export function QUERY(...args: any[]): any {
  if (args.length === 1) {
    return createEndpoint("", { method: "QUERY" }, args[0]);
  }
  return createEndpoint("", { ...args[0], method: "QUERY" }, args[1]);
}

/**
 * Convenience method for POST requests
 */
export function POST<T = any>(
  handler: EndpointHandler<never, never, never, T>,
): CreatedEndpoint<never, never, never, T>;
export function POST<const TOptions extends MethodlessEndpointOptions, TResponse = any>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse>,
): CreatedEndpointFromOptions<TOptions, TResponse>;
export function POST<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: Omit<EndpointOptions<TBody, TQuery, THeaders, readonly []>, "method">,
  handler: EndpointHandler<TBody, TQuery, THeaders, TResponse>,
): CreatedEndpoint<TBody, TQuery, THeaders, TResponse>;
export function POST(...args: any[]): any {
  if (args.length === 1) {
    return createEndpoint("", { method: "POST" }, args[0]);
  }
  return createEndpoint("", { ...args[0], method: "POST" }, args[1]);
}

/**
 * Convenience method for PUT requests
 */
export function PUT<T = any>(
  handler: EndpointHandler<never, never, never, T>,
): CreatedEndpoint<never, never, never, T>;
export function PUT<const TOptions extends MethodlessEndpointOptions, TResponse = any>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse>,
): CreatedEndpointFromOptions<TOptions, TResponse>;
export function PUT<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: Omit<EndpointOptions<TBody, TQuery, THeaders, readonly []>, "method">,
  handler: EndpointHandler<TBody, TQuery, THeaders, TResponse>,
): CreatedEndpoint<TBody, TQuery, THeaders, TResponse>;
export function PUT(...args: any[]): any {
  if (args.length === 1) {
    return createEndpoint("", { method: "PUT" }, args[0]);
  }
  return createEndpoint("", { ...args[0], method: "PUT" }, args[1]);
}

/**
 * Convenience method for DELETE requests
 */
export function DELETE<T = any>(
  handler: EndpointHandler<never, never, never, T>,
): CreatedEndpoint<never, never, never, T>;
export function DELETE<const TOptions extends MethodlessEndpointOptions, TResponse = any>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse>,
): CreatedEndpointFromOptions<TOptions, TResponse>;
export function DELETE<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: Omit<EndpointOptions<TBody, TQuery, THeaders, readonly []>, "method">,
  handler: EndpointHandler<TBody, TQuery, THeaders, TResponse>,
): CreatedEndpoint<TBody, TQuery, THeaders, TResponse>;
export function DELETE(...args: any[]): any {
  if (args.length === 1) {
    return createEndpoint("", { method: "DELETE" }, args[0]);
  }
  return createEndpoint("", { ...args[0], method: "DELETE" }, args[1]);
}

/**
 * Convenience method for PATCH requests
 */
export function PATCH<T = any>(
  handler: EndpointHandler<never, never, never, T>,
): CreatedEndpoint<never, never, never, T>;
export function PATCH<const TOptions extends MethodlessEndpointOptions, TResponse = any>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse>,
): CreatedEndpointFromOptions<TOptions, TResponse>;
export function PATCH<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: Omit<EndpointOptions<TBody, TQuery, THeaders, readonly []>, "method">,
  handler: EndpointHandler<TBody, TQuery, THeaders, TResponse>,
): CreatedEndpoint<TBody, TQuery, THeaders, TResponse>;
export function PATCH(...args: any[]): any {
  if (args.length === 1) {
    return createEndpoint("", { method: "PATCH" }, args[0]);
  }
  return createEndpoint("", { ...args[0], method: "PATCH" }, args[1]);
}

/**
 * Convenience method for OPTIONS requests
 */
export function OPTIONS<T = any>(
  handler: EndpointHandler<never, never, never, T>,
): CreatedEndpoint<never, never, never, T>;
export function OPTIONS<const TOptions extends MethodlessEndpointOptions, TResponse = any>(
  options: TOptions,
  handler: ValidatedEndpointHandlerFromOptions<TOptions, TResponse>,
): CreatedEndpointFromOptions<TOptions, TResponse>;
export function OPTIONS<
  TBody extends AnySchema = never,
  TQuery extends AnySchema = never,
  THeaders extends AnySchema = never,
  TResponse = any,
>(
  options: Omit<EndpointOptions<TBody, TQuery, THeaders, readonly []>, "method">,
  handler: EndpointHandler<TBody, TQuery, THeaders, TResponse>,
): CreatedEndpoint<TBody, TQuery, THeaders, TResponse>;
export function OPTIONS(...args: any[]): any {
  if (args.length === 1) {
    return createEndpoint("", { method: "OPTIONS" }, args[0]);
  }
  return createEndpoint("", { ...args[0], method: "OPTIONS" }, args[1]);
}
