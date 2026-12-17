import { _runWithCurrentRequest } from "../server/request";
import {
  decodeFarmCacheInvalidations,
  encodeFarmCacheInvalidations,
  FARM_CACHE_INVALIDATION_HEADER,
} from "../cache-invalidation";
import { isEndpointFailure, type EndpointFailure } from "./endpoint";
import {
  bufferFarmRequestBody,
  cloneFarmRequest,
  createFarmRequestBodyErrorResponse,
  DEFAULT_FARM_SERVER_BODY_SIZE_LIMIT,
} from "../server-http";
import { DEFAULT_FARM_API_BASE_PATH, normalizeFarmAPIBasePath } from "./config";
import { resolveFarmAPICanonicalPathname } from "./server-path";
import { parseRouteSchema, toPublicValidationIssues } from "./route-schema";
import { omitFarmResponseBody } from "../response-body";
import { getFarmRedirectError, isFarmNotFoundError } from "../navigation-errors";

export { registerAPIRouteShape, type APIRouteShapeSource } from "./route-shape";
export { parseRouteSchema } from "./route-schema";
export { isEndpointFailure } from "./endpoint";
export { mergePluginAPIRoutes } from "./plugin-route-runtime";

export {
  matchAPIRoute,
  type APIRouteParams,
  type APIRouteParamValue,
  type APIRouteMatch,
} from "./route-pattern";
import {
  createStaticAPIRouteMatcher,
  matchAPIRoute,
  type APIRouteParams,
  type APIRouteMatch,
} from "./route-pattern";
import {
  rejectCrossSiteNonJSONBody,
  validateIntegrationRequestOrigin,
} from "../integration-request-security";
import { isMultipartSchema } from "./transport";
import { getZodArrayFieldKeys, wrapZodArrayFieldValues } from "../zod-schema";

const CROSS_SITE_JSON_BODY_MESSAGE =
  "This endpoint reads a JSON body, so a request from another origin must send Content-Type: " +
  "application/json. To accept form posts from other origins, wrap the body schema in multipart().";

/**
 * Every method an API route module can export. Route discovery in core and in
 * the plain-Vite plugin reads this list, so a handler exported under any of
 * these names is served wherever the route is.
 */
export const API_ROUTE_METHODS = [
  "GET",
  "HEAD",
  "QUERY",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "OPTIONS",
] as const;

interface APIRouteMethodTable {
  methods: string[];
  endpoints: Record<string, any>;
}

export function resolveAPIRouteEndpoint(
  route: APIRouteMethodTable,
  method: string,
): any | undefined {
  const normalizedMethod = method.toUpperCase();
  return (
    route.endpoints[normalizedMethod] ??
    (normalizedMethod === "HEAD" ? route.endpoints.GET : undefined)
  );
}

export function getAllowedAPIRouteMethods(route: APIRouteMethodTable): string[] {
  const methods = [...route.methods];
  const getIndex = methods.indexOf("GET");
  if (getIndex >= 0 && !methods.includes("HEAD")) {
    methods.splice(getIndex + 1, 0, "HEAD");
  }
  return methods;
}

/** Match canonical routes through a configurable same-origin public API path. */
export function matchAPIRouteAtBasePath<T extends { path: string }>(
  routes: Map<string, T>,
  pathname: string,
  serverBasePath = DEFAULT_FARM_API_BASE_PATH,
): APIRouteMatch<T> | null {
  const directMatch = matchAPIRoute(routes, pathname);
  if (directMatch) return directMatch;

  const canonicalPathname = resolveFarmAPICanonicalPathname(pathname, serverBasePath);
  return canonicalPathname === pathname ? null : matchAPIRoute(routes, canonicalPathname);
}

/** @internal Prepare the fixed API table owned by a generated production bundle. */
export function createStaticAPIRouteMatcherAtBasePath<T extends { path: string }>(
  routes: readonly T[],
  serverBasePath = DEFAULT_FARM_API_BASE_PATH,
): (pathname: string) => APIRouteMatch<T> | null {
  const match = createStaticAPIRouteMatcher(routes);
  return (pathname) => {
    const directMatch = match(pathname);
    if (directMatch) return directMatch;
    const canonicalPathname = resolveFarmAPICanonicalPathname(pathname, serverBasePath);
    return canonicalPathname === pathname ? null : match(canonicalPathname);
  };
}

/** Test whether a pathname belongs to the configured local API surface. */
export function isFarmAPIPathname(
  pathname: string,
  serverBasePath = DEFAULT_FARM_API_BASE_PATH,
): boolean {
  const basePath = normalizeFarmAPIBasePath(serverBasePath);
  return basePath !== "/" && (pathname === basePath || pathname.startsWith(`${basePath}/`));
}

export async function invokeAPIRouteEndpoint(
  endpoint: any,
  request: Request,
  params: APIRouteParams = {},
  bodySizeLimit = DEFAULT_FARM_SERVER_BODY_SIZE_LIMIT,
): Promise<Response> {
  try {
    request = await bufferFarmRequestBody(request, bodySizeLimit);
  } catch (error) {
    const response = createFarmRequestBodyErrorResponse(error);
    if (response) return response;
    throw error;
  }

  const response = await _runWithCurrentRequest(request, async () => {
    try {
      return await invokeAPIRouteEndpointInContext(endpoint, request, params);
    } catch (error) {
      // A handler, or a helper it calls such as auth.user({ required: true }), may end the request
      // by throwing a Response. It is the answer, as it is for a page, not a failure.
      if (isWebResponse(error)) return error;
      // redirect() and notFound() end it too, as they do in a page or middleware. An API route
      // answers notFound() like an API path that matches no route.
      const redirect = getFarmRedirectError(error);
      if (redirect) {
        return new Response(null, { status: redirect.status, headers: { Location: redirect.url } });
      }
      if (isFarmNotFoundError(error)) return Response.json({ error: "Not Found" }, { status: 404 });
      throw error;
    }
  });

  if (request.method.toUpperCase() !== "HEAD") {
    return response;
  }

  return omitFarmResponseBody(response);
}

async function invokeAPIRouteEndpointInContext(
  endpoint: any,
  request: Request,
  params: APIRouteParams,
): Promise<Response> {
  const queryContentTypeError = validateQueryContentType(request);
  if (queryContentTypeError) {
    return queryContentTypeError;
  }

  // `createEndpoint` brands its parsed-context handler explicitly. Plain route
  // exports always receive the Web Request regardless of their parameter name;
  // inferring a calling convention from `Function#toString()` misclassified
  // valid handlers named `context`, `ctx`, or using destructuring.
  const farmHandler = endpoint.__handler || null;

  if (!farmHandler) {
    const result = await endpoint(request, {
      params: Promise.resolve(params),
    });
    return normalizeRouteResponse(result);
  }

  const url = new URL(request.url);
  // Repeated keys collect into arrays, the same representation the rest of the
  // framework hands to routes, and the same helper this path already uses for
  // urlencoded and multipart bodies. Spread back onto a normal object so an
  // endpoint without a query schema still receives the object shape it did
  // before; `entriesToObject` has already dropped the prototype-poisoning keys.
  const query: Record<string, string | string[]> = {
    ...searchParamsToObject(url.searchParams),
  };

  const types = endpoint.__types || {};
  // A query string names one value the same way for a string field and a one-element array, so
  // a field the query schema declares as an array gets its single value as an array, as the
  // generated client and the OpenAPI document send it.
  for (const key of getZodArrayFieldKeys(types.query)) {
    const value = query[key];
    if (typeof value === "string") query[key] = [value];
  }
  let body: any = undefined;
  if (request.method.toUpperCase() !== "GET" && request.method.toUpperCase() !== "HEAD") {
    // A JSON body schema is the contract the generated client sends. Form bodies stay readable
    // from the app's own pages (a native `<fetcher.Form>` submission before hydration), but
    // another site posting one is refused; `multipart()` declares form input instead.
    if (types.body && !isMultipartSchema(types.body)) {
      const rejection = rejectCrossSiteNonJSONBody(request, CROSS_SITE_JSON_BODY_MESSAGE);
      if (rejection) return rejection;
    }
    const parsedBody = await readRequestBody(request);
    if (parsedBody.error) return parsedBody.error;
    body = parsedBody.body;
    if (parsedBody.form && body) wrapZodArrayFieldValues(body, types.body);
  }

  const headers = Object.fromEntries(request.headers.entries());

  const queryValidation = types.query
    ? await validateInput(types.query, query, "Invalid query parameters")
    : query;
  if (queryValidation instanceof Response) {
    return queryValidation;
  }

  const bodyValidation = types.body
    ? await validateInput(types.body, body, "Invalid request body")
    : body;
  if (bodyValidation instanceof Response) {
    return bodyValidation;
  }

  const headersValidation = types.headers
    ? await validateInput(types.headers, headers, "Invalid request headers")
    : headers;
  if (headersValidation instanceof Response) {
    return headersValidation;
  }

  const paramsValidation = types.params
    ? await validateInput(types.params, params, "Invalid route parameters")
    : params;
  if (paramsValidation instanceof Response) return paramsValidation;

  const handlerContext = {
    query: queryValidation,
    body: bodyValidation,
    headers: headersValidation,
    request,
    context: {},
    params: paramsValidation,
  };
  let execution: {
    result: unknown;
    context: unknown;
    handlerExecuted: boolean;
    invalidations: readonly string[];
  };
  try {
    execution =
      typeof endpoint.__farmInvoke === "function"
        ? await endpoint.__farmInvoke(handlerContext)
        : {
            result: await farmHandler(handlerContext),
            context: handlerContext.context,
            handlerExecuted: true,
            invalidations: [],
          };
  } catch (error) {
    if (isEndpointFailure(error)) {
      return createEndpointFailureResponse(error);
    }
    throw error;
  }

  if (execution.handlerExecuted && endpoint.__output && !isWebResponse(execution.result)) {
    try {
      execution.result = await parseRouteSchema(endpoint.__output, execution.result);
    } catch {
      throw new Error("API route returned a value that does not match its output schema.");
    }
  }
  const response = normalizeRouteResponse(execution.result);
  return attachEndpointInvalidations(response, execution.invalidations);
}

function validateQueryContentType(request: Request): Response | null {
  if (request.method.toUpperCase() !== "QUERY" || request.headers.has("content-type")) {
    return null;
  }

  return new Response(
    JSON.stringify({
      error: "Invalid QUERY request",
      message: "QUERY requests must include a Content-Type header.",
    }),
    {
      status: 400,
      headers: { "Content-Type": "application/json" },
    },
  );
}

export function normalizeRouteResponse(result: unknown): Response {
  if (isWebResponse(result)) {
    return result;
  }

  if (result === undefined) {
    return new Response(null, { status: 204 });
  }

  let body: string | undefined;
  try {
    body = JSON.stringify(result);
  } catch (error) {
    const serializationError = new TypeError(
      "API route result must be a JSON-serializable value or a Response.",
    );
    (serializationError as TypeError & { cause?: unknown }).cause = error;
    throw serializationError;
  }

  if (body === undefined) {
    throw new TypeError("API route result must be a JSON-serializable value or a Response.");
  }

  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export function isWebResponse(value: unknown): value is Response {
  return (
    value instanceof Response ||
    (typeof value === "object" &&
      value !== null &&
      "headers" in value &&
      "status" in value &&
      typeof (value as Response).arrayBuffer === "function")
  );
}

function attachEndpointInvalidations(response: Response, keys: readonly string[]): Response {
  const existing = decodeFarmCacheInvalidations(
    response.headers.get(FARM_CACHE_INVALIDATION_HEADER),
  );
  const encoded = encodeFarmCacheInvalidations([...existing, ...keys]);
  if (!encoded) return response;

  const headers = new Headers(response.headers);
  headers.set(FARM_CACHE_INVALIDATION_HEADER, encoded);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * @internal The JSON body of the generic `500` Farm answers when an API route, a docs API
 * route, or app middleware throws. It is the production entry's body, so `farm dev` sends the
 * same one. Typed endpoint failures answer {@link createEndpointFailureResponse} instead.
 */
export const FARM_INTERNAL_SERVER_ERROR_BODY = JSON.stringify({ error: "Internal Server Error" });

/** @internal The generic `500` response, with {@link FARM_INTERNAL_SERVER_ERROR_BODY}. */
export function createFarmInternalServerErrorResponse(): Response {
  return new Response(FARM_INTERNAL_SERVER_ERROR_BODY, {
    status: 500,
    headers: { "Content-Type": "application/json" },
  });
}

export function createEndpointFailureResponse(failure: EndpointFailure<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: failure.code,
        message: failure.message,
        data: failure.data,
      },
    }),
    {
      status: failure.status,
      headers: {
        "cache-control": "no-store",
        "content-type": "application/json",
      },
    },
  );
}

interface RequestBodyParseResult {
  body?: unknown;
  error?: Response;
  /** Parsed from multipart or URL-encoded form data, where one value and a list look alike. */
  form?: true;
}

async function readRequestBody(request: Request): Promise<RequestBodyParseResult> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();

  if (contentType === "multipart/form-data") {
    try {
      return {
        body: formDataToObject(await cloneFarmRequest(request).formData()),
        form: true,
      };
    } catch {
      return invalidRequestBody("The request body is not valid multipart form data.");
    }
  }

  let text: string;
  try {
    text = await cloneFarmRequest(request).text();
  } catch {
    if (contentType === "application/json" || contentType?.endsWith("+json")) {
      return invalidRequestBody("The request body is not valid JSON.");
    }
    if (contentType === "application/x-www-form-urlencoded") {
      return invalidRequestBody("The request body is not valid URL-encoded form data.");
    }
    return { body: undefined };
  }

  if (contentType === "application/json" || contentType?.endsWith("+json")) {
    // QUERY requires a Content-Type header even when it carries no body, and
    // generated clients intentionally send application/json for that case.
    // Preserve the bodyless representation so optional or schema-less QUERY
    // endpoints can validate and run as they did before.
    if (!text && request.method.toUpperCase() === "QUERY") {
      return { body: undefined };
    }
    try {
      return { body: JSON.parse(text) };
    } catch {
      return invalidRequestBody("The request body is not valid JSON.");
    }
  }

  if (contentType === "application/x-www-form-urlencoded") {
    return { body: searchParamsToObject(new URLSearchParams(text)), form: true };
  }

  if (!text) return { body: undefined };

  // A body is only parsed as JSON when the request says it is JSON, or when it
  // declares no type at all (the permissive path kept for non-browser callers
  // that omit the header). A browser omits it too, for a Blob or byte body, and
  // will send that cross-site in a no-cors fetch with the visitor's cookies, so
  // a typeless body from another origin is not read as JSON either.
  //
  // Parsing a *declared* non-JSON type as JSON removed the barrier that keeps
  // browsers from reaching this surface cross-origin: `text/plain`,
  // `application/x-www-form-urlencoded`, and `multipart/form-data` are the
  // CORS "simple" types that a cross-site page may send with credentials and
  // without a preflight. Honouring the declared type means such a request no
  // longer arrives as a parsed JSON object.
  if (contentType === undefined) {
    if (!validateIntegrationRequestOrigin(request, { requireOriginMetadata: false }).ok) {
      return { body: undefined };
    }
    try {
      return { body: JSON.parse(text) };
    } catch {
      return { body: undefined };
    }
  }

  return { body: undefined };
}

function invalidRequestBody(message: string): RequestBodyParseResult {
  return {
    error: new Response(
      JSON.stringify({
        error: "Invalid request body",
        message,
      }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    ),
  };
}

function formDataToObject(
  formData: FormData,
): Record<string, FormDataEntryValue | FormDataEntryValue[]> {
  return entriesToObject(formData.entries());
}

function searchParamsToObject(searchParams: URLSearchParams): Record<string, string | string[]> {
  return entriesToObject(searchParams.entries());
}

function entriesToObject<TValue>(
  entries: IterableIterator<[string, TValue]>,
): Record<string, TValue | TValue[]> {
  const output: Record<string, TValue | TValue[]> = Object.create(null);
  for (const [key, value] of entries) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const current = output[key];
    if (current === undefined) {
      output[key] = value;
    } else if (Array.isArray(current)) {
      current.push(value);
    } else {
      output[key] = [current, value];
    }
  }
  return output;
}

async function validateInput(
  schema: any,
  value: unknown,
  error: string,
): Promise<unknown | Response> {
  try {
    return await parseRouteSchema(schema, value);
  } catch (validationError) {
    return Response.json(
      {
        error,
        details: toPublicValidationIssues(validationError),
      },
      { status: 400 },
    );
  }
}

// The MCP tool registry, published by @farm.js/mcp, and the AI catalog's list of MCP
// servers Farm does not serve. They live behind this edge-safe entry so a plugin or
// docs runtime never pulls core's main index into a worker.
export {
  _findFarmMCPEndpointTool,
  _publishFarmMCPCatalog,
  computeFarmMCPCatalogETag,
  FARM_MCP_CACHE_TTL_HEADER,
  FARM_MCP_CATALOG_ETAG_HEADER,
  registerFarmMCPServer,
  type FarmMCPCatalogDetails,
  type FarmMCPServerRegistration,
} from "../mcp-catalog";

export {
  buildFarmAgentSkillsIndex,
  computeFarmSha256Digest,
  computeFarmSha256DigestSync,
  createFarmAgentSkillsResponse,
  FARM_AGENT_SKILLS_INDEX_PATH,
  FARM_AGENT_SKILLS_SCHEMA,
  FARM_SKILL_URI_SCHEME,
  inferFarmSkillMimeType,
  parseFarmSkillMarkdown,
  parseFarmSkillResourceUri,
  toFarmSkillResourceUri,
  validateFarmSha256Digest,
  validateFarmSkillFilePath,
  validateFarmSkillName,
  verifyFarmSha256Digest,
  type FarmAgentSkillIndexEntry,
  type FarmAgentSkillsIndex,
  type FarmStaticSkill,
  type FarmStaticSkillFile,
} from "../agent-skills";
