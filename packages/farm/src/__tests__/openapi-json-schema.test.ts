// @vitest-environment node
import os from "node:os";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { createEndpoint } from "../api/endpoint";
import { OpenAPIGenerator } from "../openapi/generator";
import { describeInputSchema } from "../openapi/json-schema";

const describeSchema = (schema: unknown) => describeInputSchema(schema, {});
const property = (schema: z.ZodType) =>
  describeSchema(z.object({ field: schema }))!.properties.field;

type Bodies = Record<string, z.ZodType>;
async function generate(bodies: Bodies, query?: z.ZodType) {
  const routes = Object.entries(bodies).map(([path, body]) => ({
    path,
    methods: ["POST"],
    endpoints: { POST: createEndpoint({ method: "POST", body, query }, async () => null) },
  }));
  const spec = await new OpenAPIGenerator(os.tmpdir(), { title: "Test API" }).generateSpec(routes);
  const body = (path: string) =>
    spec.paths[path].post.requestBody.content["application/json"].schema;
  return { body, spec, schemas: spec.components!.schemas! };
}

describe("OpenAPI schemas of request input", () => {
  it("describes types that were documented as a string", () => {
    const user = { type: "object", properties: { name: { type: "string" } }, required: ["name"] };
    expect(property(z.object({ name: z.string() }).readonly())).toEqual(user);
    expect(property(z.lazy(() => z.object({ name: z.string() })))).toEqual(user);
    expect(property(z.object({ name: z.string() }).and(z.object({ age: z.number() })))).toEqual({
      type: "object",
      properties: { name: { type: "string" }, age: { type: "number" } },
      required: ["name", "age"],
    });
    expect(property(z.any())).toEqual({});
    expect(property(z.unknown())).toEqual({});
    expect(property(z.null())).toEqual({ type: "string", nullable: true, enum: [null] });
    expect(property(z.literal(null))).toEqual({ type: "string", nullable: true, enum: [null] });
    expect(property(z.enum({ Low: 1, High: 2 }))).toEqual({ type: "number", enum: [1, 2] });
    expect(property(z.coerce.date())).toEqual({ type: "string", format: "date-time" });
    expect(property(z.coerce.bigint())).toEqual({ type: "integer", format: "int64" });
  });

  it("keeps formats, limits, and defaults", () => {
    expect(property(z.email())).toEqual({ type: "string", format: "email" });
    expect(property(z.uuid().optional())).toEqual({ type: "string", format: "uuid" });
    expect(property(z.iso.datetime())).toEqual({ type: "string", format: "date-time" });
    expect(property(z.string().regex(/^[a-z]+$/))).toEqual({
      type: "string",
      pattern: "^[a-z]+$",
    });
    expect(property(z.number().int().positive().default(20))).toEqual({
      type: "integer",
      minimum: 0,
      exclusiveMinimum: true,
      default: 20,
    });
    expect(property(z.number().multipleOf(5).max(100))).toEqual({
      type: "number",
      multipleOf: 5,
      maximum: 100,
    });
    expect(property(z.array(z.string()).min(1).max(3))).toEqual({
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 3,
    });
    expect(describeSchema(z.strictObject({ a: z.string() }))).toMatchObject({
      additionalProperties: false,
    });
  });

  it("leaves out a default that the server computes", () => {
    const schema = describeSchema(
      z.object({
        id: z.string().default(() => crypto.randomUUID()),
        date: z.date().default(() => new Date()),
        day: z.iso.date().default(() => new Date().toISOString().slice(0, 10)),
        time: z.number().default(() => Date.now()),
        since: z.iso.date().default("2020-01-01"),
        name: z.string().prefault("guest"),
      }),
    )!;
    expect(schema.properties).toEqual({
      id: { type: "string" },
      date: { type: "string", format: "date-time" },
      day: { type: "string", format: "date" },
      time: { type: "number" },
      since: { type: "string", format: "date", default: "2020-01-01" },
      name: { type: "string", default: "guest" },
    });
    expect(schema.required).toBeUndefined();
  });

  it("references recursive and named schemas from every operation that uses them", async () => {
    const User = z.object({ id: z.string() }).meta({ id: "User" });
    const Folder = z.object({
      name: z.string(),
      get folders() {
        return z.array(Folder);
      },
    });
    const Comment = z.object({
      text: z.string(),
      get replies() {
        return z.array(Comment);
      },
    });
    const { body, schemas } = await generate({
      "/api/users": User,
      "/api/teams": z.object({ owner: User }),
      "/api/folders": Folder,
      "/api/comments": z.object({ comment: Comment, folder: Folder }),
    });

    expect(body("/users")).toEqual({ $ref: "#/components/schemas/User" });
    expect(body("/teams").properties.owner).toEqual({ $ref: "#/components/schemas/User" });
    expect(body("/folders")).toEqual({ $ref: "#/components/schemas/Schema" });
    expect(body("/comments").properties).toEqual({
      comment: { $ref: "#/components/schemas/Schema_2" },
      folder: { $ref: "#/components/schemas/Schema" },
    });
    expect(Object.keys(schemas)).toEqual(["User", "Schema", "Schema_2"]);
    expect(schemas.Schema!.properties.folders.items).toEqual({
      $ref: "#/components/schemas/Schema",
    });
    expect(schemas.Schema_2!.properties.replies.items).toEqual({
      $ref: "#/components/schemas/Schema_2",
    });
  });

  it("does not mix up two schemas that have the same ID", () => {
    const [a, b] = ["string", "number"].map((type) =>
      withStandardSchema(() => ({
        type: "object",
        properties: { item: { $ref: "#/$defs/Item" } },
        $defs: { Item: { type } },
      })),
    );
    const components = {};
    expect(describeInputSchema(a, components)!.properties.item.$ref).toBe(
      "#/components/schemas/Item",
    );
    expect(describeInputSchema(b, components)!.properties.item.$ref).toBe(
      "#/components/schemas/Item_2",
    );
    expect(components).toMatchObject({ Item: { type: "string" }, Item_2: { type: "number" } });
  });

  it("lists query parameters with their limits", async () => {
    const { spec } = await generate(
      { "/api/search": z.object({}) },
      z.object({
        limit: z.coerce.number().int().max(100).default(20),
        sort: z.enum(["asc", "desc"]),
      }),
    );
    expect(spec.paths["/search"].post.parameters).toEqual([
      {
        name: "limit",
        in: "query",
        required: false,
        schema: { type: "integer", maximum: 100, default: 20 },
      },
      {
        name: "sort",
        in: "query",
        required: true,
        schema: { type: "string", enum: ["asc", "desc"] },
      },
    ]);
  });

  it("converts the JSON Schema of a library that doesn't know OpenAPI 3.0", () => {
    const schema = withStandardSchema((target) => {
      if (target !== "draft-07") throw new Error(`Unsupported target ${target}`);
      return {
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        properties: {
          kind: { const: "a" },
          age: { type: ["integer", "null"], exclusiveMinimum: 0 },
          code: { type: ["string", "number"], examples: ["A1", 2] },
        },
        required: ["kind"],
      };
    });
    expect(describeSchema(schema)).toEqual({
      type: "object",
      properties: {
        kind: { enum: ["a"] },
        age: { type: "integer", nullable: true, minimum: 0, exclusiveMinimum: true },
        code: { anyOf: [{ type: "string" }, { type: "number" }], example: "A1" },
      },
      required: ["kind"],
    });
  });
});

function withStandardSchema(input: (target: string) => unknown) {
  return {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: (options: { target: string }) => input(options.target) },
    },
  };
}
