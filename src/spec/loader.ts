import SwaggerParser from "@apidevtools/swagger-parser";
import type { OpenAPI } from "openapi-types";
import { SpecError } from "../errors.js";

/**
 * Parses, validates, and fully dereferences an OpenAPI 2.0/3.x document.
 * Dereferencing up front means the mapper and validators work with plain,
 * self-contained JSON Schemas (no `$ref` resolution at request time).
 */
export async function loadSpec(specPath: string): Promise<OpenAPI.Document> {
  try {
    return await SwaggerParser.dereference(specPath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SpecError(`Failed to load OpenAPI spec ${specPath}: ${message}`);
  }
}
