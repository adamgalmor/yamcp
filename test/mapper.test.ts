import type { OpenAPI } from "openapi-types";
import { describe, expect, it } from "vitest";
import { loadSpec } from "../src/spec/loader.js";
import { mapSpecToTools } from "../src/spec/mapper.js";
import { PETSTORE_FIXTURE } from "./helpers.js";

function doc(paths: Record<string, unknown>): OpenAPI.Document {
  return {
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    paths,
  } as unknown as OpenAPI.Document;
}

describe("mapSpecToTools (petstore fixture)", () => {
  it("maps every JSON-representable operation, deriving names for missing operationIds", async () => {
    const spec = await loadSpec(PETSTORE_FIXTURE);
    const { tools, warnings } = mapSpecToTools(spec);

    expect(tools.map((t) => t.name).sort()).toEqual([
      "createPet",
      "deletePet",
      "getPet",
      "get_health",
      "listPets",
    ]);
    expect(warnings).toEqual([]);
  });

  it("composes the input schema from path/query/header params and body", async () => {
    const spec = await loadSpec(PETSTORE_FIXTURE);
    const { tools } = mapSpecToTools(spec);

    const listPets = tools.find((t) => t.name === "listPets")!;
    expect(listPets.inputSchema.properties).toHaveProperty("limit");
    expect(listPets.inputSchema.properties).toHaveProperty("X-Request-Id");
    expect(listPets.inputSchema.required).toEqual([]);
    expect(listPets.inputSchema.additionalProperties).toBe(false);

    const getPet = tools.find((t) => t.name === "getPet")!;
    expect(getPet.params).toEqual([
      { name: "petId", in: "path", required: true, schema: { type: "string" } },
    ]);
    expect(getPet.inputSchema.required).toEqual(["petId"]);

    const createPet = tools.find((t) => t.name === "createPet")!;
    expect(createPet.hasBody).toBe(true);
    expect(createPet.inputSchema.required).toEqual(["body"]);
    expect(createPet.method).toBe("post");
  });

  it("includes method and path in the description", async () => {
    const spec = await loadSpec(PETSTORE_FIXTURE);
    const { tools } = mapSpecToTools(spec);
    const deletePet = tools.find((t) => t.name === "deletePet")!;
    expect(deletePet.description).toContain("DELETE /pets/{petId}");
    expect(deletePet.description).toContain("Delete a pet");
  });
});

describe("mapSpecToTools (edge cases)", () => {
  it("sanitizes hostile operationIds and dedupes collisions", () => {
    const { tools } = mapSpecToTools(
      doc({
        "/a": { get: { operationId: "get pets!", responses: {} } },
        "/b": { get: { operationId: "get_pets_", responses: {} } },
        "/c": { get: { operationId: "get%pets", responses: {} } },
      }),
    );
    expect(tools.map((t) => t.name)).toEqual(["get_pets", "get_pets_2", "get_pets_3"]);
  });

  it("truncates names longer than 64 characters", () => {
    const longId = "x".repeat(90);
    const { tools } = mapSpecToTools(
      doc({ "/a": { get: { operationId: longId, responses: {} } } }),
    );
    expect(tools[0].name).toHaveLength(64);
  });

  it("skips operations with non-JSON bodies, with a warning", () => {
    const { tools, warnings } = mapSpecToTools(
      doc({
        "/upload": {
          post: {
            operationId: "upload",
            requestBody: { content: { "multipart/form-data": { schema: { type: "object" } } } },
            responses: {},
          },
        },
      }),
    );
    expect(tools).toEqual([]);
    expect(warnings.join(" ")).toMatch(/only JSON request bodies/);
  });

  it("accepts JSON media types with parameters, casing, and +json suffixes", () => {
    const { tools, warnings } = mapSpecToTools(
      doc({
        "/a": {
          post: {
            operationId: "charsetBody",
            requestBody: {
              content: {
                "application/json;charset=UTF-8": { schema: { type: "object" } },
              },
            },
            responses: {},
          },
        },
        "/b": {
          post: {
            operationId: "vendorBody",
            requestBody: {
              content: { "application/vnd.api+json": { schema: { type: "object" } } },
            },
            responses: {},
          },
        },
      }),
    );
    expect(tools.map((t) => t.name).sort()).toEqual(["charsetBody", "vendorBody"]);
    expect(tools.every((t) => t.hasBody)).toBe(true);
    expect(warnings).toEqual([]);
  });

  it("drops authorization header params so the model cannot supply credentials", () => {
    const { tools } = mapSpecToTools(
      doc({
        "/a": {
          get: {
            operationId: "secured",
            parameters: [
              { name: "Authorization", in: "header", required: true, schema: { type: "string" } },
              { name: "q", in: "query", schema: { type: "string" } },
            ],
            responses: {},
          },
        },
      }),
    );
    expect(Object.keys(tools[0].inputSchema.properties)).toEqual(["q"]);
  });

  it("lets operation-level parameters override path-level ones", () => {
    const { tools } = mapSpecToTools(
      doc({
        "/a": {
          parameters: [{ name: "q", in: "query", required: false, schema: { type: "string" } }],
          get: {
            operationId: "op",
            parameters: [{ name: "q", in: "query", required: true, schema: { type: "integer" } }],
            responses: {},
          },
        },
      }),
    );
    expect(tools[0].params).toEqual([
      { name: "q", in: "query", required: true, schema: { type: "integer" } },
    ]);
  });

  it("supports OpenAPI 2.0 body parameters and inline param types", () => {
    const { tools } = mapSpecToTools({
      swagger: "2.0",
      info: { title: "t", version: "1" },
      paths: {
        "/pets": {
          post: {
            operationId: "createPet",
            parameters: [
              { name: "verbose", in: "query", type: "boolean" },
              {
                name: "pet",
                in: "body",
                required: true,
                schema: { type: "object", properties: { name: { type: "string" } } },
              },
            ],
            responses: {},
          },
        },
      },
    } as unknown as OpenAPI.Document);

    const tool = tools[0];
    expect(tool.hasBody).toBe(true);
    expect(tool.inputSchema.required).toEqual(["body"]);
    expect(tool.inputSchema.properties.verbose).toEqual({ type: "boolean" });
  });

  it("skips operations whose params collide with the reserved body property", () => {
    const { tools, warnings } = mapSpecToTools(
      doc({
        "/a": {
          post: {
            operationId: "clash",
            parameters: [{ name: "body", in: "query", schema: { type: "string" } }],
            requestBody: { content: { "application/json": { schema: { type: "object" } } } },
            responses: {},
          },
        },
      }),
    );
    expect(tools).toEqual([]);
    expect(warnings.join(" ")).toMatch(/conflicts with the request-body property/);
  });
});
