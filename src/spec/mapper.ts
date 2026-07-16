import type { OpenAPI } from "openapi-types";

const HTTP_METHODS = ["get", "put", "post", "delete", "patch", "head", "options"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** MCP tool names must match this shape; longer/odd operationIds are sanitized to fit. */
const TOOL_NAME_MAX_LENGTH = 64;

export interface ToolParam {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  schema: Record<string, unknown>;
}

export interface JsonObjectSchema {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
  additionalProperties: false;
}

/** One OpenAPI operation, mapped to an MCP tool plus everything needed to proxy it. */
export interface ToolDef {
  name: string;
  description: string;
  method: HttpMethod;
  path: string;
  params: ToolParam[];
  hasBody: boolean;
  inputSchema: JsonObjectSchema;
}

export interface MapResult {
  tools: ToolDef[];
  /** Human-readable notes about skipped or adjusted operations. */
  warnings: string[];
}

// Loose structural types for walking a dereferenced document. The openapi-types
// unions (2.0 | 3.0 | 3.1) make exhaustive typing noisier than runtime guards.
interface RawParameter {
  name?: string;
  in?: string;
  required?: boolean;
  description?: string;
  schema?: Record<string, unknown>;
  // OpenAPI 2.0 puts the type inline on the parameter instead of under `schema`.
  type?: string;
  format?: string;
  enum?: unknown[];
  items?: Record<string, unknown>;
}

interface RawOperation {
  operationId?: string;
  summary?: string;
  description?: string;
  deprecated?: boolean;
  parameters?: RawParameter[];
  requestBody?: {
    required?: boolean;
    content?: Record<string, { schema?: Record<string, unknown> }>;
  };
}

/**
 * Maps every operation in a dereferenced OpenAPI document to a ToolDef.
 * Operations that cannot be represented (non-JSON bodies, cookie-only auth
 * inputs, name conflicts with the reserved `body` property) are skipped with
 * a warning rather than failing the whole spec.
 */
export function mapSpecToTools(spec: OpenAPI.Document): MapResult {
  const doc = spec as unknown as {
    paths?: Record<string, Record<string, unknown> | undefined>;
  };
  const tools: ToolDef[] = [];
  const warnings: string[] = [];
  const usedNames = new Set<string>();

  for (const [pathKey, pathItem] of Object.entries(doc.paths ?? {})) {
    if (!pathItem || typeof pathItem !== "object") continue;
    const pathLevelParams = asParameterList(pathItem["parameters"]);

    for (const method of HTTP_METHODS) {
      const op = pathItem[method] as RawOperation | undefined;
      if (!op || typeof op !== "object") continue;

      const label = `${method.toUpperCase()} ${pathKey}`;
      const merged = mergeParameters(pathLevelParams, asParameterList(op.parameters));

      const params: ToolParam[] = [];
      let bodySchema: Record<string, unknown> | undefined;
      let bodyRequired = false;
      let skip: string | undefined;

      for (const p of merged) {
        if (!p.name || !p.in) continue;
        if (p.in === "body") {
          // OpenAPI 2.0 style body parameter.
          bodySchema = p.schema ?? {};
          bodyRequired = p.required === true;
          continue;
        }
        if (p.in === "formData") {
          skip = `${label}: form-encoded request bodies are not supported`;
          break;
        }
        if (p.in === "cookie") {
          warnings.push(`${label}: ignoring cookie parameter "${p.name}"`);
          continue;
        }
        if (p.in !== "path" && p.in !== "query" && p.in !== "header") continue;
        if (p.in === "header" && p.name.toLowerCase() === "authorization") {
          // Upstream credentials are injected server-side; the model never supplies them.
          continue;
        }
        params.push({
          name: p.name,
          in: p.in,
          required: p.in === "path" ? true : p.required === true,
          schema: parameterSchema(p),
        });
      }

      if (!skip && op.requestBody && method !== "get" && method !== "head") {
        const content = op.requestBody.content ?? {};
        const jsonKey = Object.keys(content).find((key) => isJsonMediaType(key));
        if (jsonKey) {
          bodySchema = content[jsonKey].schema ?? {};
          bodyRequired = op.requestBody.required === true;
        } else if (Object.keys(content).length > 0) {
          skip = `${label}: only JSON request bodies are supported (found: ${Object.keys(content).join(", ")})`;
        }
      }

      if (!skip && bodySchema && params.some((p) => p.name === "body")) {
        skip = `${label}: a parameter named "body" conflicts with the request-body property`;
      }

      if (skip) {
        warnings.push(`Skipped ${skip}`);
        continue;
      }

      const name = uniqueName(toolName(op.operationId, method, pathKey), usedNames);
      tools.push({
        name,
        description: toolDescription(op, method, pathKey),
        method,
        path: pathKey,
        params,
        hasBody: bodySchema !== undefined,
        inputSchema: buildInputSchema(params, bodySchema, bodyRequired),
      });
    }
  }

  return { tools, warnings };
}

/**
 * Matches any JSON media type: application/json with optional parameters
 * (charset, arbitrary casing/spacing) and +json suffix types like
 * application/vnd.api+json.
 */
function isJsonMediaType(contentTypeKey: string): boolean {
  const mediaType = contentTypeKey.split(";")[0].trim().toLowerCase();
  return mediaType === "application/json" || mediaType.endsWith("+json");
}

function asParameterList(value: unknown): RawParameter[] {
  return Array.isArray(value) ? (value as RawParameter[]) : [];
}

/** Operation-level parameters override path-level ones with the same name+location. */
function mergeParameters(pathLevel: RawParameter[], opLevel: RawParameter[]): RawParameter[] {
  const merged = new Map<string, RawParameter>();
  for (const p of [...pathLevel, ...opLevel]) {
    if (!p.name || !p.in) continue;
    merged.set(`${p.in}:${p.name}`, p);
  }
  return [...merged.values()];
}

function parameterSchema(p: RawParameter): Record<string, unknown> {
  if (p.schema && typeof p.schema === "object") {
    return withDescription(p.schema, p.description);
  }
  // OpenAPI 2.0 inline parameter typing.
  const schema: Record<string, unknown> = {};
  if (p.type) schema.type = p.type;
  if (p.format) schema.format = p.format;
  if (p.enum) schema.enum = p.enum;
  if (p.items) schema.items = p.items;
  return withDescription(schema, p.description);
}

function withDescription(
  schema: Record<string, unknown>,
  description: string | undefined,
): Record<string, unknown> {
  if (description && schema.description === undefined) {
    return { ...schema, description };
  }
  return schema;
}

function toolName(operationId: string | undefined, method: HttpMethod, pathKey: string): string {
  const raw = operationId?.trim() ? operationId : `${method}_${pathSlug(pathKey)}`;
  const sanitized = raw
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, TOOL_NAME_MAX_LENGTH);
  return sanitized || "operation";
}

function pathSlug(pathKey: string): string {
  const slug = pathKey.replace(/[{}]/g, "").split("/").filter(Boolean).join("_");
  return slug || "root";
}

function uniqueName(name: string, used: Set<string>): string {
  let candidate = name;
  for (let n = 2; used.has(candidate); n++) {
    const suffix = `_${n}`;
    candidate = name.slice(0, TOOL_NAME_MAX_LENGTH - suffix.length) + suffix;
  }
  used.add(candidate);
  return candidate;
}

function toolDescription(op: RawOperation, method: HttpMethod, pathKey: string): string {
  const parts = [op.summary?.trim(), op.description?.trim()].filter(
    (s): s is string => !!s && s.length > 0,
  );
  const unique = parts[0] === parts[1] ? parts.slice(0, 1) : parts;
  unique.push(`${method.toUpperCase()} ${pathKey}`);
  if (op.deprecated) unique.push("(deprecated)");
  return unique.join(" — ");
}

function buildInputSchema(
  params: ToolParam[],
  bodySchema: Record<string, unknown> | undefined,
  bodyRequired: boolean,
): JsonObjectSchema {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const p of params) {
    properties[p.name] = p.schema;
    if (p.required) required.push(p.name);
  }
  if (bodySchema) {
    properties.body = withDescription(bodySchema, "JSON request body");
    if (bodyRequired) required.push("body");
  }
  return { type: "object", properties, required, additionalProperties: false };
}
