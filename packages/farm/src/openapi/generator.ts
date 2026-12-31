import type { OpenAPIConfig } from "../config";
import {
  acceptsFile,
  describeInputSchema,
  resolveSchema,
  type OpenAPISchemaObject,
} from "./json-schema";
import { resolveRouteOpenAPIConfig } from "./route-config";
import { isMultipartSchema } from "../api/transport";
import { toFileModuleUrl } from "../utils/file-module";
import {
  getZodKind,
  getZodObjectShape,
  getZodTransformInput,
  unwrapZodTransforms,
} from "../zod-schema";
import type {
  EndpointOpenAPIMetadata,
  EndpointOpenAPIResponseMetadata,
  OpenAPISecurityMode,
  RouteOpenAPIConfig,
} from "./types";

/**
 * A route to document. Mounted routes carry their loaded `endpoints`, which
 * include plugin routes and need no import. A scanned route only has a file,
 * which is imported to read its metadata.
 */
export interface OpenAPIRouteInput {
  path: string;
  methods: readonly string[];
  filePath?: string;
  endpoints?: Record<string, unknown>;
  /** The route file's `openapi` export, under each method that file defines. */
  openapi?: Record<string, RouteOpenAPIConfig | undefined>;
}

export interface OpenAPISpec {
  openapi: string;
  info: {
    title: string;
    description?: string;
    version: string;
    contact?: {
      name?: string;
      email?: string;
      url?: string;
    };
    license?: {
      name: string;
      url?: string;
    };
  };
  servers?: Array<{
    url: string;
    description?: string;
  }>;
  paths: Record<string, any>;
  components?: {
    schemas?: Record<string, any>;
    securitySchemes?: Record<string, any>;
  };
}

export interface OpenAPIGeneratorContext {
  mode?: "development" | "production";
  /** Resolved Farm `api.baseURL`, including its API path. */
  apiBaseURL?: string;
  /**
   * Loads a route module the way the app's server does (Vite's module runner), so extensionless
   * and aliased imports resolve and the spec reads the instance that serves requests.
   */
  loadModule?: (filePath: string) => Promise<Record<string, any>>;
}

type AllowedType = "string" | "number" | "boolean" | "array" | "object";
const allowedType = new Set(["string", "number", "boolean", "array", "object"]);
/** Whether a schema takes a File or Blob: Zod 4's z.file(), or a z.instanceof(File) check. */
function isZodFileSchema(schema: unknown, kind: string | undefined): boolean {
  return kind === "file" || (kind === "custom" && acceptsFile((schema as any)?._def?.fn));
}

/**
 * OpenAPI requires each operationId to be unique. Path separators become underscores, so
 * `/api/a_b` and `/api/a/b` would share one; a later operation gets a numbered suffix.
 */
function makeOperationIdsUnique(paths: Record<string, any>): void {
  const used = new Set<string>();
  for (const pathItem of Object.values(paths)) {
    const operations = [
      ...Object.values(pathItem ?? {}),
      ...Object.values(pathItem?.["x-oai-additionalOperations"] ?? {}),
    ];
    for (const operation of operations) {
      if (!operation || typeof operation !== "object") continue;
      const operationId = (operation as { operationId?: unknown }).operationId;
      if (typeof operationId !== "string") continue;
      let unique = operationId;
      for (let index = 2; used.has(unique); index += 1) unique = `${operationId}_${index}`;
      (operation as { operationId: string }).operationId = unique;
      used.add(unique);
    }
  }
}

function isStandardSchema(schema: unknown): boolean {
  return (
    !!schema &&
    typeof schema === "object" &&
    typeof (schema as any)["~standard"]?.validate === "function"
  );
}

/**
 * OpenAPI `type` for a literal's value(s). A single-type literal keeps its JS
 * type; mixed-type literal sets fall back to string (the enum still carries the
 * exact values). bigint maps to integer.
 */
function openAPITypeForLiteralValues(values: readonly unknown[]): AllowedType {
  if (values.length === 0) return "string";
  const jsType = typeof values[0];
  if (!values.every((value) => typeof value === jsType)) return "string";
  switch (jsType) {
    case "number":
      return "number";
    case "bigint":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return "string";
  }
}

export class OpenAPIGenerator {
  private config: OpenAPIConfig;
  private appDir: string;
  private context: OpenAPIGeneratorContext;

  constructor(appDir: string, config: OpenAPIConfig, context: OpenAPIGeneratorContext = {}) {
    this.appDir = appDir;
    this.config = config;
    this.context = context;
  }

  /**
   * Get type from Zod type
   */
  private getTypeFromZodType(zodType: unknown): AllowedType {
    const tag = getZodKind(zodType);
    return typeof tag === "string" && allowedType.has(tag) ? (tag as AllowedType) : "string";
  }

  /**
   * Whether a schema field must be supplied by the caller. A field with a
   * default is supplied by the server when omitted, so — like an explicitly
   * optional field — it is not required. Only ZodOptional was excluded before,
   * which documented every `.default()` field as required.
   */
  private isRequiredField(value: unknown): boolean {
    const kind = getZodKind(unwrapZodTransforms(value));
    return kind !== "optional" && kind !== "default" && kind !== "prefault";
  }

  /**
   * The OpenAPI schema of what a client sends. The schema's own library describes it when it can;
   * reading the Zod type covers Zod 3 and Zod 4 before 4.2.
   */
  private describeSchema(
    schema: unknown,
    components: Record<string, OpenAPISchemaObject>,
  ): OpenAPISchemaObject {
    return describeInputSchema(schema, components) ?? this.processZodType(schema);
  }

  /**
   * Process Zod type to OpenAPI schema
   */
  private processZodType(zodType: unknown): any {
    const kind = getZodKind(zodType);
    const definition = (zodType as any)?._def;

    if (!kind) {
      return isStandardSchema(zodType)
        ? { description: "Schema metadata is unavailable for this Standard Schema validator." }
        : { description: "Schema metadata is unavailable." };
    }

    // A transform changes what the handler receives, not what the client sends, so the input
    // schema is documented. A description declared on the wrapper still applies to the field.
    const transformInput = getZodTransformInput(zodType);
    if (transformInput) {
      const inputSchema = this.processZodType(transformInput);
      const description = (zodType as any).description;
      return description === undefined || inputSchema.description !== undefined
        ? inputSchema
        : { ...inputSchema, description };
    }

    // Optionality controls whether a value must be supplied; it does not make
    // JSON null valid for the wrapped schema.
    if (kind === "optional") {
      return this.processZodType(definition.innerType);
    }

    // Nullable schemas explicitly accept JSON null.
    if (kind === "nullable") {
      const innerType = definition.innerType;
      const innerSchema = this.processZodType(innerType);
      return {
        ...innerSchema,
        nullable: true,
      };
    }

    // Handle ZodDefault. The value is always present after parsing, so the
    // documented type is the wrapped one.
    if (kind === "default") {
      return this.processZodType(definition.innerType);
    }

    // Handle ZodObject
    if (kind === "object") {
      const shape = getZodObjectShape(zodType);
      if (shape) {
        const properties: Record<string, any> = {};
        const required: string[] = [];
        Object.entries(shape).forEach(([key, value]) => {
          if (getZodKind(value) || isStandardSchema(value)) {
            properties[key] = this.processZodType(value);
            if (this.isRequiredField(value)) {
              required.push(key);
            }
          }
        });
        return {
          type: "object",
          properties,
          ...(required.length > 0 ? { required } : {}),
          description: (zodType as any).description,
        };
      }
    }

    // Handle ZodArray
    if (kind === "array") {
      return {
        type: "array",
        items: this.processZodType(
          definition.element ?? (typeof definition.type === "object" ? definition.type : undefined),
        ),
        description: (zodType as any).description,
      };
    }

    // Handle ZodEnum
    if (kind === "enum") {
      const options =
        (zodType as any).options ??
        (definition.entries ? Object.values(definition.entries) : definition.values);
      return {
        type: "string",
        enum: options,
        description: (zodType as any).description,
      };
    }

    // Handle ZodLiteral: emit the concrete value(s) as an enum rather than
    // dropping the constraint and documenting a bare string.
    if (kind === "literal") {
      const values =
        (definition.values as unknown[]) ??
        (Object.prototype.hasOwnProperty.call(definition, "value") ? [definition.value] : []);
      return {
        type: openAPITypeForLiteralValues(values),
        ...(values.length > 0 ? { enum: [...values] } : {}),
        description: (zodType as any).description,
      };
    }

    // Handle ZodUnion (including discriminated unions): oneOf over the members.
    if (kind === "union") {
      const options = (definition.options as unknown[]) ?? [];
      return {
        oneOf: options.map((option) => this.processZodType(option)),
        description: (zodType as any).description,
      };
    }

    // Handle ZodRecord: an object whose values share a schema.
    if (kind === "record") {
      return {
        type: "object",
        additionalProperties: this.processZodType(definition.valueType),
        description: (zodType as any).description,
      };
    }

    // Handle ZodTuple: a fixed-length (unless variadic) array. OpenAPI 3.0 has no
    // positional items, so the element schemas are unioned; the length is pinned
    // when there is no rest element.
    if (kind === "tuple") {
      const items = (definition.items as unknown[]) ?? [];
      const rest = definition.rest;
      const itemSchemas = [...items, ...(rest ? [rest] : [])].map((item) =>
        this.processZodType(item),
      );
      const tupleSchema: any = {
        type: "array",
        items: itemSchemas.length === 1 ? itemSchemas[0] : { oneOf: itemSchemas },
        description: (zodType as any).description,
      };
      if (!rest) {
        tupleSchema.minItems = items.length;
        tupleSchema.maxItems = items.length;
      }
      return tupleSchema;
    }

    // A file field (z.file(), or z.instanceof(File) / z.instanceof(Blob)) is a binary part.
    if (isZodFileSchema(zodType, kind)) {
      const description = (zodType as any).description;
      return {
        type: "string",
        format: "binary",
        ...(description === undefined ? {} : { description }),
      };
    }

    // For primitive types
    const baseSchema: any = {
      type: this.getTypeFromZodType(zodType),
      description: (zodType as any).description,
    };

    // Add constraints if available. `min`/`max` are methods rather than values, so
    // the bounds are read from `minValue`/`maxValue`. An absent bound is reported as
    // `null` or as an infinity depending on the schema, and neither belongs in the
    // document; a finite check keeps a `0` bound and drops both.
    const constraints: Array<[string, unknown]> = [
      ["minLength", (zodType as any).minLength],
      ["maxLength", (zodType as any).maxLength],
      ["minimum", (zodType as any).minValue],
      ["maximum", (zodType as any).maxValue],
    ];
    for (const check of definition.checks ?? []) {
      if (check?.kind === "min") {
        constraints.push([kind === "string" ? "minLength" : "minimum", check.value]);
      } else if (check?.kind === "max") {
        constraints.push([kind === "string" ? "maxLength" : "maximum", check.value]);
      }
    }
    for (const [key, value] of constraints) {
      // Zod 4's .int() implies bounds of +/-Number.MAX_SAFE_INTEGER; those are
      // implementation details of the safe-integer range, not author-declared
      // constraints, and would otherwise stamp every integer field with
      // maximum: 9007199254740991.
      if (Number.isFinite(value) && Math.abs(value as number) !== Number.MAX_SAFE_INTEGER) {
        baseSchema[key] = value;
      }
    }

    return baseSchema;
  }

  private getResponses(metadata: EndpointOpenAPIMetadata): Record<string, any> {
    const responses = Object.entries(metadata.responses ?? {}).filter(
      (entry): entry is [string, EndpointOpenAPIResponseMetadata] => entry[1] !== undefined,
    );
    if (responses.length === 0) {
      return {
        default: {
          description: "Response metadata is unavailable.",
        },
      };
    }

    return Object.fromEntries(
      responses.map(([status, response]) => [status, this.getResponse(response)]),
    );
  }

  private getResponse(response: EndpointOpenAPIResponseMetadata): Record<string, any> {
    if (response.body === "empty") {
      return {
        description: response.description ?? "Empty response",
      };
    }

    if (response.body === "binary") {
      return {
        description: response.description ?? "Binary response",
        content: {
          [response.contentType ?? "application/octet-stream"]: {
            schema: { type: "string", format: "binary" },
          },
        },
      };
    }

    const contentType =
      response.body === "json"
        ? (response.contentType ?? "application/json")
        : response.contentType;
    return {
      description:
        response.description ?? (response.body === "json" ? "JSON response" : "Streaming response"),
      content: {
        [contentType]: response.schema ? { schema: response.schema } : {},
      },
    };
  }

  /**
   * Generate OpenAPI spec from API routes
   */
  async generateSpec(
    routes: readonly OpenAPIRouteInput[],
    requestOrigin?: string,
  ): Promise<OpenAPISpec> {
    const components: Record<string, OpenAPISchemaObject> = {};
    const spec: OpenAPISpec = {
      openapi: "3.0.3",
      info: {
        title: this.config.title || "API Documentation",
        description: this.config.description || "Auto-generated API documentation",
        version: this.config.version || "1.0.0",
        ...(this.config.contact && { contact: this.config.contact }),
        ...(this.config.license && { license: this.config.license }),
      },
      servers: this.resolveServers(requestOrigin),
      paths: {},
      components: {
        schemas: components,
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            description: "Bearer token authentication",
          },
          apiKeyCookie: {
            type: "apiKey",
            in: "cookie",
            name: "session",
            description: "API Key authentication via cookie",
          },
        },
      },
    };

    // Group routes by path
    const routeGroups = new Map<string, OpenAPIRouteInput[]>();
    for (const route of routes) {
      // Paths are relative to the API server. A programmatic route outside /api,
      // such as /sitemap-site.xml, is not served beneath it.
      if (route.path !== "/api" && !route.path.startsWith("/api/")) continue;
      const key = route.path;
      if (!routeGroups.has(key)) {
        routeGroups.set(key, []);
      }
      routeGroups.get(key)!.push(route);
    }

    // Generate paths
    for (const [path, routeList] of routeGroups) {
      for (const variant of this.getOpenAPIPathVariants(path)) {
        for (const route of routeList) {
          for (const method of route.methods) {
            if (await this.isHidden(route, method)) continue;
            if (variant.operationIdSuffix === "base") {
              const existingOperation =
                method === "QUERY"
                  ? spec.paths[variant.path]?.["x-oai-additionalOperations"]?.QUERY
                  : spec.paths[variant.path]?.[method.toLowerCase()];
              if (existingOperation) continue;
            }

            const operation = await this.generateOperation(
              route,
              method,
              components,
              variant.path,
              variant.operationIdSuffix,
            );
            // Created with its first operation, so a path whose operations are all
            // hidden leaves no empty entry behind.
            const pathItem = (spec.paths[variant.path] ??= {});
            if (method === "QUERY") {
              const additionalOperations = pathItem["x-oai-additionalOperations"] ?? {};
              additionalOperations.QUERY = operation;
              pathItem["x-oai-additionalOperations"] = additionalOperations;
            } else {
              pathItem[method.toLowerCase()] = operation;
            }
          }
        }
      }
    }

    makeOperationIdsUnique(spec.paths);
    this.addConfiguredPaths(spec);

    return spec;
  }

  /**
   * Adds `openapi.paths`, which describe routes Farm serves without a route file.
   * Neither side silently replaces the other: an operation both describe is an error.
   */
  private addConfiguredPaths(spec: OpenAPISpec): void {
    for (const [path, pathItem] of Object.entries(this.config.paths ?? {})) {
      if (!path.startsWith("/")) {
        throw new Error(`openapi.paths keys must start with "/": received "${path}".`);
      }
      if (!pathItem || typeof pathItem !== "object" || Array.isArray(pathItem)) {
        throw new Error(`openapi.paths["${path}"] must be an OpenAPI Path Item Object.`);
      }
      const generated = spec.paths[path];
      if (generated) {
        for (const key of Object.keys(pathItem)) {
          if (key in generated) {
            throw new Error(
              `openapi.paths["${path}"].${key} describes an operation Farm already generates from an API route. Remove it, or hide the route with openapi: { hidden: true }.`,
            );
          }
        }
      }
      spec.paths[path] = { ...generated, ...pathItem };
    }
  }

  /** Endpoint metadata wins over the route file's `openapi` export. */
  private async isHidden(route: OpenAPIRouteInput, method: string): Promise<boolean> {
    let hidden: boolean | undefined;
    try {
      hidden = (await this.loadEndpoint(route, method))?.__openapi?.hidden;
    } catch {
      // A scanned route that cannot be imported keeps its existing fallback document.
    }
    if (hidden !== undefined) return hidden;
    if (route.endpoints) return route.openapi?.[method]?.hidden === true;
    let routeModule: Record<string, unknown>;
    try {
      routeModule = await import(/* @vite-ignore */ route.filePath!);
    } catch {
      return false;
    }
    const routeOpenAPI = resolveRouteOpenAPIConfig(
      routeModule.openapi,
      `API route "${route.path}"`,
    );
    return routeOpenAPI?.hidden === true;
  }

  /** A mounted route's endpoint, or the export of a scanned route's file. */
  private async loadEndpoint(route: OpenAPIRouteInput, method: string): Promise<any> {
    if (route.endpoints) return route.endpoints[method];
    const routeModule = await this.loadRouteModule(route.filePath!);
    return routeModule[method];
  }

  /**
   * Resolve server entries in decreasing order of authority: explicit OpenAPI
   * servers, Farm's public API base, the current development request origin,
   * and finally a mode-appropriate default.
   */
  resolveServers(requestOrigin?: string): NonNullable<OpenAPISpec["servers"]> {
    if (this.config.servers !== undefined) return this.config.servers;

    const apiBaseURL = this.context.apiBaseURL || "/api";
    if (/^https?:\/\//i.test(apiBaseURL)) {
      return [{ url: apiBaseURL, description: "Farm API server" }];
    }

    if (requestOrigin) {
      return [
        {
          url: new URL(apiBaseURL, `${requestOrigin.replace(/\/$/, "")}/`).toString(),
          description: "Current development server",
        },
      ];
    }

    if (this.context.mode === "production") {
      return [{ url: apiBaseURL, description: "Same-origin API server" }];
    }

    return [
      {
        url: new URL(apiBaseURL, "http://localhost:3000/").toString(),
        description: "Development server",
      },
    ];
  }

  /**
   * Convert a Farm.js API path to OpenAPI path format.
   *
   * Strips the `/api` prefix and rewrites dynamic segments to OpenAPI's
   * `{name}` templating: `[id]` -> `{id}`, `[...slug]` -> `{slug}`, and
   * `[[...slug]]` -> `{slug}`. Leaving the bracket form produces a path key that
   * is invalid OpenAPI, which breaks "try it" and any generated client.
   */
  private convertToOpenAPIPath(path: string): string {
    const converted = path
      .replace(/^\/api/, "")
      .replace(/\[\[\.\.\.([^\]]+)\]\]/g, "{$1}")
      .replace(/\[\.\.\.([^\]]+)\]/g, "{$1}")
      .replace(/\[([^\]]+)\]/g, "{$1}");
    return converted || "/";
  }

  /**
   * OpenAPI does not permit optional path parameters. An optional catch-all
   * therefore becomes two concrete paths: the empty base path and the
   * parameterized catch-all path.
   */
  private getOpenAPIPathVariants(path: string): Array<{
    path: string;
    operationIdSuffix?: string;
  }> {
    if (!/\/\[\[\.\.\.[^\]]+\]\]/.test(path)) {
      return [{ path: this.convertToOpenAPIPath(path) }];
    }

    const basePath = path.replace(/\/\[\[\.\.\.[^\]]+\]\]/g, "") || "/api";
    return [
      { path: this.convertToOpenAPIPath(basePath), operationIdSuffix: "base" },
      { path: this.convertToOpenAPIPath(path) },
    ];
  }

  /**
   * Path parameters implied by a Farm.js API path's dynamic segments. Every
   * path parameter is `required: true` per the OpenAPI spec (a path parameter
   * cannot be optional), including catch-all segments.
   */
  private getPathParameters(openAPIPath: string): any[] {
    return [...openAPIPath.matchAll(/\{([^}]+)\}/g)].map((match) => ({
      name: match[1],
      in: "path",
      required: true,
      schema: { type: "string" },
    }));
  }

  private loadRouteModule(filePath: string): Promise<Record<string, any>> {
    return this.context.loadModule
      ? this.context.loadModule(filePath)
      : import(/* @vite-ignore */ toFileModuleUrl(filePath));
  }

  /**
   * Extract request body schema from endpoint
   */
  private async getRequestBody(
    route: OpenAPIRouteInput,
    method: string,
    components: Record<string, OpenAPISchemaObject>,
  ): Promise<any> {
    if (!["QUERY", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return undefined;
    }

    try {
      const handler = await this.loadEndpoint(route, method);

      const bodySchema = handler?.__types?.body ?? handler?._type?.body;
      if (bodySchema) {
        return {
          required: this.isRequiredField(bodySchema),
          content: {
            // A multipart() body is sent as form data, its files as binary parts.
            [isMultipartSchema(bodySchema) ? "multipart/form-data" : "application/json"]: {
              schema: this.describeSchema(bodySchema, components),
            },
          },
        };
      }

      return undefined;
    } catch (error) {
      // Missing metadata must not make the runtime contract stricter.
      console.warn(`Could not extract schema from ${route.filePath}:`, error);
      return {
        required: false,
        content: {
          "application/json": {
            schema: {
              type: "object",
              description: "Request body",
            },
          },
        },
      };
    }
  }

  /**
   * Extract query parameters from endpoint
   */
  private async getParameters(
    route: OpenAPIRouteInput,
    method: string,
    components: Record<string, OpenAPISchemaObject>,
  ): Promise<any[]> {
    const parameters: any[] = [];

    try {
      const handler = await this.loadEndpoint(route, method);

      const querySchema = handler?.__types?.query ?? handler?._type?.query;
      const described = describeInputSchema(querySchema, components);
      if (described) {
        const { properties = {}, required = [] } = resolveSchema(described, components);
        for (const [name, schema] of Object.entries(properties)) {
          parameters.push({ name, in: "query", required: required.includes(name), schema });
        }
        return parameters;
      }

      const shape = getZodObjectShape(unwrapZodTransforms(querySchema));
      if (shape) {
        Object.entries(shape).forEach(([key, value]) => {
          if (getZodKind(value) || isStandardSchema(value)) {
            parameters.push({
              name: key,
              in: "query",
              required: this.isRequiredField(value),
              schema: this.processZodType(value),
            });
          }
        });
      }
    } catch (error) {
      console.warn(`Could not extract query params from ${route.filePath}:`, error);
    }

    return parameters;
  }

  /**
   * Generate OpenAPI operation from route info
   */
  private async generateOperation(
    route: OpenAPIRouteInput,
    method: string,
    components: Record<string, OpenAPISchemaObject>,
    openAPIPath = this.convertToOpenAPIPath(route.path),
    operationIdSuffix?: string,
  ): Promise<any> {
    const metadata = await this.getEndpointOpenAPIMetadata(route, method);
    const security = this.getSecurityRequirements(
      metadata.security ?? this.config.security ?? "public",
    );
    const operation: any = {
      summary: this.generateSummary(route.path, method),
      description: this.generateDescription(route.path, method),
      operationId: this.generateOperationId(route.path, method, operationIdSuffix),
      tags: this.generateTags(route.path),
      ...(security ? { security } : {}),
      responses: this.getResponses(metadata),
    };

    // Path parameters (from dynamic route segments) precede query parameters.
    const parameters = [
      ...this.getPathParameters(openAPIPath),
      ...(await this.getParameters(route, method, components)),
    ];
    if (parameters.length > 0) {
      operation.parameters = parameters;
    }

    // QUERY and mutation methods can carry typed request content.
    if (["QUERY", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      const requestBody = await this.getRequestBody(route, method, components);
      if (requestBody) {
        operation.requestBody = requestBody;
      }
    }

    return operation;
  }

  private async getEndpointOpenAPIMetadata(
    route: OpenAPIRouteInput,
    method: string,
  ): Promise<EndpointOpenAPIMetadata> {
    try {
      return (await this.loadEndpoint(route, method))?.__openapi ?? {};
    } catch {
      return {};
    }
  }

  private getSecurityRequirements(mode: OpenAPISecurityMode): any[] | undefined {
    if (mode === "public") return undefined;
    if (mode === "bearer") return [{ bearerAuth: [] }];
    if (mode === "cookie") return [{ apiKeyCookie: [] }];
    return [{ bearerAuth: [] }, { apiKeyCookie: [] }];
  }

  /**
   * Generate operation summary
   */
  private generateSummary(path: string, method: string): string {
    const cleanPath = path.replace(/^\/api\//, "");
    const pathParts = cleanPath.split("/");
    const lastPart = pathParts[pathParts.length - 1];

    const action =
      method === "GET"
        ? "Get"
        : method === "QUERY"
          ? "Query"
          : method === "POST"
            ? "Create"
            : method === "PUT"
              ? "Update"
              : method === "DELETE"
                ? "Delete"
                : method === "PATCH"
                  ? "Update"
                  : method;

    return `${action} ${lastPart}`;
  }

  /**
   * Generate operation description
   */
  private generateDescription(path: string, method: string): string {
    const cleanPath = path.replace(/^\/api\//, "");
    return `${method} ${cleanPath} endpoint`;
  }

  /**
   * Generate operation ID
   */
  private generateOperationId(path: string, method: string, suffix?: string): string {
    const cleanPath = path.replace(/^\/api\//, "").replace(/\//g, "_");
    return `${method.toLowerCase()}_${cleanPath}${suffix ? `_${suffix}` : ""}`;
  }

  /**
   * Generate tags for grouping operations
   */
  private generateTags(path: string): string[] {
    const cleanPath = path.replace(/^\/api\//, "");
    const pathParts = cleanPath.split("/");

    if (pathParts.length > 1) {
      return [pathParts[0]]; // Use first part as tag
    }

    return ["default"];
  }

  /**
   * Generate OpenAPI spec file
   */
  async generateSpecFile(routes: readonly OpenAPIRouteInput[], outputPath: string): Promise<void> {
    const spec = await this.generateSpec(routes);
    const fs = require("fs");
    const path = require("path");

    // Ensure directory exists
    const dir = path.dirname(outputPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    // Write spec file
    fs.writeFileSync(outputPath, JSON.stringify(spec, null, 2));
  }
}
