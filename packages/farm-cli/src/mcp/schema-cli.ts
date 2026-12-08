import { FarmMcpError, type FarmMcpToolEntry } from "./types";

interface JsonSchemaLike {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  default?: unknown;
  properties?: Record<string, JsonSchemaLike>;
  required?: string[];
  items?: JsonSchemaLike;
  anyOf?: JsonSchemaLike[];
  oneOf?: JsonSchemaLike[];
}

export interface ToolFlagSpec {
  flagPath: string;
  segments: string[];
  type: "string" | "number" | "integer" | "boolean" | "array" | "object" | "any";
  required: boolean;
  description?: string;
  enumValues?: unknown[];
  defaultValue?: unknown;
}

function unwrapSchema(schema: JsonSchemaLike | undefined): JsonSchemaLike {
  if (!schema || typeof schema !== "object") return {};
  const variants = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(variants) && variants.length > 0 && !schema.type) {
    const nonNull = variants.find((v) => v && v.type !== "null");
    if (nonNull) return { ...schema, ...nonNull };
  }
  return schema;
}

function resolveSchemaType(schema: JsonSchemaLike): ToolFlagSpec["type"] {
  const raw = schema.type;
  const primary = Array.isArray(raw) ? raw.find((t) => t !== "null") : raw;
  if (
    primary === "string" ||
    primary === "number" ||
    primary === "integer" ||
    primary === "boolean" ||
    primary === "array" ||
    primary === "object"
  ) {
    return primary;
  }
  if (schema.properties) return "object";
  if (schema.items) return "array";
  return "any";
}

export function extractToolFlagSpecs(tool: FarmMcpToolEntry): ToolFlagSpec[] {
  const root = unwrapSchema(tool.inputSchema as JsonSchemaLike | undefined);
  const specs: ToolFlagSpec[] = [];

  const visit = (node: JsonSchemaLike, prefix: string[], parentRequired: boolean) => {
    const props = node.properties;
    if (!props || typeof props !== "object") return;
    const reqSet = new Set(Array.isArray(node.required) ? node.required : []);
    for (const [key, rawChild] of Object.entries(props)) {
      const child = unwrapSchema(rawChild);
      const childType = resolveSchemaType(child);
      const isRequired = parentRequired && reqSet.has(key);
      const segments = [...prefix, key];
      if (childType === "object" && child.properties && Object.keys(child.properties).length > 0) {
        // Also allow passing the nested object itself as JSON, plus flatten its leaf flags.
        specs.push({
          flagPath: segments.join("."),
          segments,
          type: "object",
          required: isRequired,
          description: child.description,
          defaultValue: child.default,
        });
        visit(child, segments, isRequired);
      } else {
        specs.push({
          flagPath: segments.join("."),
          segments,
          type: childType,
          required: isRequired,
          description: child.description,
          enumValues: Array.isArray(child.enum) ? child.enum : undefined,
          defaultValue: child.default,
        });
      }
    }
  };

  visit(root, [], true);
  return specs;
}

export function isToolReadOnly(tool: FarmMcpToolEntry): boolean {
  return tool.annotations?.readOnlyHint === true;
}

export function isToolDestructive(tool: FarmMcpToolEntry): boolean {
  if (tool.annotations?.readOnlyHint === true) return false;
  return tool.annotations?.destructiveHint === true;
}

const EMPTY_INPUT_SCHEMA_KEYWORDS = new Set([
  "type",
  "$schema",
  "$id",
  "$comment",
  "$defs",
  "definitions",
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

/**
 * True when the input schema is a plain object schema that declares no parameters, so a call
 * with no arguments sends `{}`. Matches mcpfs: a schema with any other keyword may need input.
 */
export function isToolParameterless(tool: FarmMcpToolEntry): boolean {
  const schema = tool.inputSchema;
  if (!schema || schema.type !== "object") return false;
  return Object.entries(schema).every(([key, value]) => {
    if (EMPTY_INPUT_SCHEMA_KEYWORDS.has(key)) return true;
    if (key === "properties" || key === "patternProperties") {
      return !!value && typeof value === "object" && Object.keys(value).length === 0;
    }
    if (key === "required") return Array.isArray(value) && value.length === 0;
    if (key === "additionalProperties") return typeof value === "boolean";
    return false;
  });
}

// C0 controls other than tab and newline, DEL, and C1 controls. In a server's names or
// descriptions they could move the cursor to rewrite an earlier line (such as a tool's
// `[destructive]` badge), retitle the terminal, or write the clipboard with OSC 52.
// oxlint-disable-next-line no-control-regex -- matches the control characters it escapes.
const TERMINAL_CONTROL_RX = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Shows control characters in server-provided text as visible `\xNN` escapes. */
export function toTerminalText(text: string): string {
  return text.replace(
    TERMINAL_CONTROL_RX,
    (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
}

export function formatToolSafetyBadge(tool: FarmMcpToolEntry): string {
  if (isToolReadOnly(tool)) return "read-only";
  if (isToolDestructive(tool)) return "destructive";
  return "mutating";
}

export function formatToolHelp(
  tool: FarmMcpToolEntry,
  options: { invocationPrefix?: string; json?: boolean } = {},
): string {
  const specs = extractToolFlagSpecs(tool);
  if (options.json) {
    return JSON.stringify(
      {
        name: tool.name,
        title: tool.title,
        description: tool.description,
        safety: formatToolSafetyBadge(tool),
        annotations: tool.annotations ?? {},
        flags: specs,
        inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
        outputSchema: tool.outputSchema,
      },
      null,
      2,
    );
  }

  const prefix = options.invocationPrefix ?? `farm mcp call ${tool.name}`;
  const lines: string[] = [];
  const safety = formatToolSafetyBadge(tool);
  lines.push(`${tool.name}${tool.title ? ` — ${tool.title}` : ""} [${safety}]`);
  if (tool.description) {
    lines.push("");
    lines.push(tool.description);
  }
  lines.push("");
  lines.push("Usage:");
  lines.push(`  ${prefix} [options]`);
  lines.push(`  ${prefix} --input '<json>'`);
  lines.push(`  echo '<json>' | ${prefix}`);

  const leafSpecs = specs.filter(
    (s) =>
      s.type !== "object" || !specs.some((other) => other.flagPath.startsWith(`${s.flagPath}.`)),
  );
  if (leafSpecs.length > 0) {
    lines.push("");
    lines.push("Parameters:");
    for (const spec of leafSpecs) {
      const valueHint = spec.type === "boolean" ? "" : ` <${spec.type}>`;
      const req = spec.required ? " (required)" : "";
      const enumText = spec.enumValues
        ? ` [choices: ${spec.enumValues.map(String).join(", ")}]`
        : "";
      const defText =
        spec.defaultValue !== undefined ? ` [default: ${JSON.stringify(spec.defaultValue)}]` : "";
      const desc = spec.description ? `  ${spec.description}` : "";
      lines.push(`  --${spec.flagPath}${valueHint}${req}${enumText}${defText}${desc}`);
    }
  } else {
    lines.push("");
    lines.push("Parameters: none");
  }

  lines.push("");
  lines.push("CLI options:");
  lines.push("  --input <json>     Pass full JSON arguments object");
  lines.push("  -                  Read the JSON arguments object from stdin");
  lines.push("  --json             Print raw MCP tool response as JSON");
  lines.push("  --read-only        Refuse to call non-read-only tools");
  lines.push("  --yes, -y          Confirm calling tools marked destructiveHint");
  lines.push("  --help, -h         Show this help without contacting the server");

  return toTerminalText(lines.join("\n"));
}

function coerceValue(raw: string, spec: ToolFlagSpec | undefined): unknown {
  if (!spec) {
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (raw === "null") return null;
    if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
    if ((raw.startsWith("{") && raw.endsWith("}")) || (raw.startsWith("[") && raw.endsWith("]"))) {
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    }
    return raw;
  }

  switch (spec.type) {
    case "boolean": {
      if (raw === "true" || raw === "1" || raw === "yes") return true;
      if (raw === "false" || raw === "0" || raw === "no") return false;
      throw new FarmMcpError(
        "MCP_INVALID_ARGUMENT",
        `Flag --${spec.flagPath} expects a boolean, got "${raw}".`,
      );
    }
    case "integer":
    case "number": {
      const num = Number(raw);
      if (Number.isNaN(num) || (spec.type === "integer" && !Number.isInteger(num))) {
        throw new FarmMcpError(
          "MCP_INVALID_ARGUMENT",
          `Flag --${spec.flagPath} expects a ${spec.type}, got "${raw}".`,
        );
      }
      return num;
    }
    case "object":
    case "array": {
      try {
        const parsed = JSON.parse(raw);
        if (spec.type === "array" && !Array.isArray(parsed)) {
          return [parsed];
        }
        return parsed;
      } catch {
        if (spec.type === "array") {
          return raw.includes(",") ? raw.split(",").map((s) => s.trim()) : [raw];
        }
        throw new FarmMcpError(
          "MCP_INVALID_ARGUMENT",
          `Flag --${spec.flagPath} expects valid JSON ${spec.type}, got "${raw}".`,
        );
      }
    }
    case "string":
      return raw;
    default:
      return coerceValue(raw, undefined);
  }
}

function setNestedValue(
  target: Record<string, unknown>,
  segments: string[],
  value: unknown,
  isArray: boolean,
): void {
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    if (!cursor[seg] || typeof cursor[seg] !== "object" || Array.isArray(cursor[seg])) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const leaf = segments[segments.length - 1]!;
  if (isArray) {
    const prev = cursor[leaf];
    const items = Array.isArray(value) ? value : [value];
    cursor[leaf] = Array.isArray(prev) ? [...prev, ...items] : items;
  } else {
    cursor[leaf] = value;
  }
}

export interface ParsedToolCallArgs {
  help: boolean;
  json: boolean;
  readOnly: boolean;
  yes: boolean;
  profile?: string;
  bearerTokenEnv?: string;
  args: Record<string, unknown>;
  /** True when argv carries tool input: a tool flag, a positional JSON object, or `--input`. */
  hasToolInput: boolean;
  /** True when argv includes `-`, which reads the JSON arguments object from stdin. */
  stdin: boolean;
}

export function parseToolCliArgs(
  tool: FarmMcpToolEntry,
  argv: string[],
  options: { stdinJson?: string } = {},
): ParsedToolCallArgs {
  const specs = extractToolFlagSpecs(tool);
  const specByPath = new Map(specs.map((spec) => [spec.flagPath, spec]));

  let help = false;
  let json = false;
  let readOnly = false;
  let yes = false;
  let profile: string | undefined;
  let bearerTokenEnv: string | undefined;
  let baseInput: Record<string, unknown> = {};
  let hasToolInput = false;
  let stdin = false;

  if (options.stdinJson && options.stdinJson.trim()) {
    try {
      const parsed = JSON.parse(options.stdinJson);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new FarmMcpError("MCP_INVALID_INPUT", "Stdin JSON input must be a JSON object.");
      }
      baseInput = { ...parsed };
    } catch (error) {
      if (error instanceof FarmMcpError) throw error;
      throw new FarmMcpError(
        "MCP_INVALID_INPUT",
        `Invalid JSON on stdin: ${(error as Error).message}`,
      );
    }
  }

  const overrides: Array<{ segments: string[]; value: unknown; isArray: boolean }> = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--help" || token === "-h") {
      help = true;
      continue;
    }
    if (token === "--json") {
      json = true;
      continue;
    }
    if (token === "-") {
      stdin = true;
      continue;
    }
    if (token === "--read-only") {
      readOnly = true;
      continue;
    }
    if (token === "--yes" || token === "-y") {
      yes = true;
      continue;
    }
    if (token === "--profile") {
      profile = argv[++i];
      continue;
    }
    if (token.startsWith("--profile=")) {
      profile = token.slice("--profile=".length);
      continue;
    }
    if (token === "--bearer-token-env") {
      bearerTokenEnv = argv[++i];
      continue;
    }
    if (token.startsWith("--bearer-token-env=")) {
      bearerTokenEnv = token.slice("--bearer-token-env=".length);
      continue;
    }
    if (token === "--input" || token.startsWith("--input=")) {
      const rawJson = token === "--input" ? argv[++i] : token.slice("--input=".length);
      if (!rawJson) {
        throw new FarmMcpError("MCP_INVALID_INPUT", "--input requires a JSON object argument.");
      }
      try {
        const parsed = JSON.parse(rawJson);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new FarmMcpError("MCP_INVALID_INPUT", "--input must be a JSON object.");
        }
        baseInput = { ...baseInput, ...parsed };
      } catch (error) {
        if (error instanceof FarmMcpError) throw error;
        throw new FarmMcpError(
          "MCP_INVALID_INPUT",
          `Invalid JSON for --input: ${(error as Error).message}`,
        );
      }
      hasToolInput = true;
      continue;
    }

    if (token.startsWith("--")) {
      const eqIndex = token.indexOf("=");
      const rawKey = eqIndex === -1 ? token.slice(2) : token.slice(2, eqIndex);
      if (rawKey.startsWith("no-") && eqIndex === -1) {
        const positiveKey = rawKey.slice(3);
        const spec = specByPath.get(positiveKey);
        if (!spec || spec.type === "boolean") {
          overrides.push({ segments: positiveKey.split("."), value: false, isArray: false });
          continue;
        }
      }
      const spec = specByPath.get(rawKey);
      let rawValue: string | undefined;
      if (eqIndex !== -1) {
        rawValue = token.slice(eqIndex + 1);
      } else if (spec?.type === "boolean") {
        const next = argv[i + 1];
        if (next === "true" || next === "false") {
          rawValue = argv[++i];
        } else {
          overrides.push({ segments: rawKey.split("."), value: true, isArray: false });
          continue;
        }
      } else {
        const next = argv[i + 1];
        if (next === undefined) {
          throw new FarmMcpError("MCP_INVALID_ARGUMENT", `Flag --${rawKey} requires a value.`);
        }
        rawValue = argv[++i];
      }
      const coerced = coerceValue(rawValue!, spec);
      overrides.push({
        segments: rawKey.split("."),
        value: coerced,
        isArray: spec?.type === "array",
      });
      continue;
    }

    if (token.startsWith("{") && token.endsWith("}")) {
      try {
        const parsed = JSON.parse(token);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          baseInput = { ...baseInput, ...parsed };
          hasToolInput = true;
          continue;
        }
      } catch {
        // Fall through to error below.
      }
    }

    throw new FarmMcpError(
      "MCP_INVALID_ARGUMENT",
      `Unexpected positional argument "${token}". Pass --<param> <value> or --input '<json>'.`,
    );
  }

  for (const item of overrides) {
    setNestedValue(baseInput, item.segments, item.value, item.isArray);
  }

  return {
    help,
    json,
    readOnly,
    yes,
    profile,
    bearerTokenEnv,
    args: baseInput,
    hasToolInput: hasToolInput || overrides.length > 0,
    stdin,
  };
}
