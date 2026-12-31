/**
 * OpenAPI schemas from the schema library itself. Zod 4.2+, ArkType and others implement Standard
 * JSON Schema (`schema["~standard"].jsonSchema`), so Farm.js needs neither their code nor a list
 * of their types.
 */

export type OpenAPISchemaObject = Record<string, any>;

interface JSONSchemaOptions {
  target: string;
  libraryOptions?: Record<string, unknown>;
}

const LIST_KEYWORDS = ["allOf", "anyOf", "oneOf"] as const;
const SCHEMA_KEYWORDS = ["items", "additionalProperties", "not"] as const;

/** The other keywords of an OpenAPI 3.0 Schema Object. Any other one makes the document invalid. */
const VALUE_KEYWORDS = new Set([
  "title",
  "type",
  "format",
  "description",
  "default",
  "enum",
  "nullable",
  "multipleOf",
  "maximum",
  "exclusiveMaximum",
  "minimum",
  "exclusiveMinimum",
  "maxLength",
  "minLength",
  "pattern",
  "maxItems",
  "minItems",
  "uniqueItems",
  "maxProperties",
  "minProperties",
  "required",
  "readOnly",
  "writeOnly",
  "deprecated",
  "example",
  "externalDocs",
  "discriminator",
  "xml",
]);

/** Formats that tools know by name. */
const NAMED_FORMATS = new Set([
  "date",
  "date-time",
  "duration",
  "email",
  "hostname",
  "ipv4",
  "ipv6",
  "uri",
  "uuid",
]);

/** Whether a schema takes a File or Blob, as a `z.instanceof(File)` check does. */
export function acceptsFile(check: unknown): boolean {
  if (typeof check !== "function" || typeof Blob === "undefined") return false;
  try {
    const sample = typeof File === "undefined" ? new Blob([]) : new File([], "farm-openapi-probe");
    return check(sample) === true && check("farm-openapi-probe") !== true;
  } catch {
    return false;
  }
}

/** Zod-only refinements, for types that JSON Schema can't express or describes for a response. */
function describeZodType({ zodSchema, jsonSchema }: { zodSchema: any; jsonSchema: any }): void {
  const definition = zodSchema?._zod?.def;
  switch (definition?.type) {
    case "date":
      jsonSchema.type = "string";
      jsonSchema.format = "date-time";
      break;
    case "bigint":
      jsonSchema.type = "integer";
      jsonSchema.format = "int64";
      break;
    case "custom":
      if (acceptsFile(definition.fn)) {
        jsonSchema.type = "string";
        jsonSchema.format = "binary";
      }
      break;
    case "readonly":
      // Zod freezes the parsed value. In OpenAPI, readOnly means "never send this".
      delete jsonSchema.readOnly;
      break;
    case "string": {
      // Zod adds the long pattern it checks a format with, which says no more than the format.
      const checks = [
        definition,
        ...(definition.checks ?? []).map((check: any) => check._zod?.def),
      ];
      if (
        NAMED_FORMATS.has(jsonSchema.format) &&
        !checks.some((check) => check?.format === "regex")
      ) {
        delete jsonSchema.pattern;
      }
      break;
    }
    case "default":
    case "prefault":
      // A default the server computes, such as a new ID or the present time, has no fixed value.
      if (
        JSON.stringify(definition.defaultValue) !== JSON.stringify(definition.defaultValue) ||
        isAboutNow(jsonSchema.default)
      ) {
        delete jsonSchema.default;
      }
      break;
  }
}

function isAboutNow(value: unknown): boolean {
  const time = typeof value === "string" ? Date.parse(value) : value;
  return typeof time === "number" && Math.abs(time - Date.now()) < 48 * 60 * 60 * 1000;
}

const hasOwn = (record: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const isSchemaObject = (value: unknown): value is OpenAPISchemaObject =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Reduces a JSON Schema to what OpenAPI 3.0 allows. `renameRef` maps each `$ref`. */
function toOpenAPISchema(schema: unknown, renameRef: (ref: string) => string): any {
  if (!isSchemaObject(schema)) return schema;
  // OpenAPI 3.0 ignores everything beside a $ref.
  if (typeof schema.$ref === "string") return { $ref: renameRef(schema.$ref) };

  const result: OpenAPISchemaObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (value === undefined) continue;
    if (VALUE_KEYWORDS.has(key) || key.startsWith("x-")) result[key] = value;
  }
  if (isSchemaObject(schema.properties)) {
    result.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, value]) => [
        name,
        toOpenAPISchema(value, renameRef),
      ]),
    );
  }
  for (const key of LIST_KEYWORDS) {
    if (Array.isArray(schema[key])) {
      result[key] = schema[key].map((value: unknown) => toOpenAPISchema(value, renameRef));
    }
  }
  for (const key of SCHEMA_KEYWORDS) {
    if (schema[key] !== undefined) result[key] = toOpenAPISchema(schema[key], renameRef);
  }

  if ("const" in schema) result.enum = [schema.const];
  if (result.example === undefined && Array.isArray(schema.examples) && schema.examples.length) {
    result.example = schema.examples[0];
  }
  // JSON Schema has a null type. OpenAPI 3.0 marks another type as nullable.
  if (Array.isArray(result.type)) {
    const types = result.type.filter((type: string) => type !== "null");
    if (types.length < result.type.length) result.nullable = true;
    if (types.length === 1) result.type = types[0];
    else {
      delete result.type;
      if (types.length > 1 && !result.anyOf) result.anyOf = types.map((type) => ({ type }));
    }
  } else if (result.type === "null") {
    Object.assign(result, { type: "string", nullable: true, enum: [null] });
  }
  // Exclusive bounds are numbers in JSON Schema and flags in OpenAPI 3.0.
  for (const [exclusive, bound] of [
    ["exclusiveMinimum", "minimum"],
    ["exclusiveMaximum", "maximum"],
  ] as const) {
    if (typeof result[exclusive] !== "number") continue;
    result[bound] = result[exclusive];
    result[exclusive] = true;
  }
  // The bounds Zod's int() implies. Nobody declared them.
  if (result.minimum === Number.MIN_SAFE_INTEGER) delete result.minimum;
  if (result.maximum === Number.MAX_SAFE_INTEGER) delete result.maximum;
  return result;
}

/**
 * What a client may send for `schema`, or undefined when its library can't describe it. A schema
 * that refers to itself, or that has an ID, is added to `components` and referenced.
 */
export function describeInputSchema(
  schema: unknown,
  components: Record<string, OpenAPISchemaObject>,
): OpenAPISchemaObject | undefined {
  const standard = (schema as any)?.["~standard"];
  const input = standard?.jsonSchema?.input as
    | ((options: JSONSchemaOptions) => OpenAPISchemaObject)
    | undefined;
  if (typeof input !== "function") return undefined;

  let document: OpenAPISchemaObject | undefined;
  for (const target of ["openapi-3.0", "draft-07"]) {
    try {
      document = input.call(standard.jsonSchema, {
        target,
        ...(standard.vendor === "zod"
          ? { libraryOptions: { unrepresentable: "any", override: describeZodType } }
          : {}),
      });
      break;
    } catch {
      // The library doesn't know this target, or can't express this schema in it.
    }
  }
  if (!isSchemaObject(document)) return undefined;

  const { definitions, $defs, ...root } = document;
  const local = new Map<string, unknown>();
  for (const [prefix, group] of [
    ["#/definitions/", definitions],
    ["#/$defs/", $defs],
  ] as const) {
    if (!isSchemaObject(group)) continue;
    for (const [name, value] of Object.entries(group)) local.set(prefix + name, value);
  }
  let refersToRoot = false;
  toOpenAPISchema(root, (ref) => {
    if (ref === "#") refersToRoot = true;
    return ref;
  });
  if (refersToRoot) local.set("#", root);
  if (local.size === 0) return toOpenAPISchema(root, (ref) => ref);

  // Name them. One schema keeps one name across operations, and two schemas never share one.
  const attempts = new Map([...local.keys()].map((ref) => [ref, 1]));
  const nameOf = (ref: string) => {
    const id = ref.slice(ref.lastIndexOf("/") + 1).replace(/[^\w.-]/g, "_");
    const base = ref === "#" || id.startsWith("__schema") ? "Schema" : id;
    const attempt = attempts.get(ref)!;
    return attempt === 1 ? base : `${base}_${attempt}`;
  };
  const renameRef = (ref: string) => (local.has(ref) ? `#/components/schemas/${nameOf(ref)}` : ref);
  for (;;) {
    const described: Record<string, OpenAPISchemaObject> = {};
    const conflict = [...local].find(([ref, value]) => {
      const name = nameOf(ref);
      if (hasOwn(described, name)) return true;
      described[name] = toOpenAPISchema(value, renameRef);
      return (
        hasOwn(components, name) &&
        JSON.stringify(components[name]) !== JSON.stringify(described[name])
      );
    });
    if (!conflict) {
      Object.assign(components, described);
      break;
    }
    attempts.set(conflict[0], attempts.get(conflict[0])! + 1);
  }
  return refersToRoot ? { $ref: renameRef("#") } : toOpenAPISchema(root, renameRef);
}

/** Follows a reference to `components`. */
export function resolveSchema(
  schema: OpenAPISchemaObject,
  components: Record<string, OpenAPISchemaObject>,
): OpenAPISchemaObject {
  const name = /^#\/components\/schemas\/(.+)$/.exec(schema.$ref ?? "")?.[1];
  return name === undefined ? schema : (components[name] ?? {});
}
