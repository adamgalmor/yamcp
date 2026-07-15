/**
 * Field names scrubbed from audit output even when the config lists none.
 * Matching is case-insensitive on the exact key name.
 */
export const DEFAULT_REDACT_FIELDS = [
  "authorization",
  "cookie",
  "password",
  "secret",
  "token",
  "apikey",
  "api_key",
  "access_token",
  "refresh_token",
];

export const REDACTED = "[REDACTED]";

/**
 * Returns a deep copy of `value` with every property whose key matches one of
 * `fields` (case-insensitive, merged with the built-in defaults) replaced by
 * "[REDACTED]". Arrays and nested objects are walked recursively.
 */
export function redact(value: unknown, fields: string[] = []): unknown {
  const blocked = new Set([...DEFAULT_REDACT_FIELDS, ...fields].map((f) => f.toLowerCase()));
  return walk(value, blocked);
}

function walk(value: unknown, blocked: Set<string>): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => walk(item, blocked));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = blocked.has(key.toLowerCase()) ? REDACTED : walk(val, blocked);
    }
    return out;
  }
  return value;
}
