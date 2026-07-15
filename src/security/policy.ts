import type { PolicyConfig } from "../config/schema.js";
import type { ToolDef } from "../spec/mapper.js";

/** Converts a `*`-wildcard pattern (e.g. "get*", "*_admin") to an anchored RegExp. */
export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

export function matchesAny(name: string, patterns: string[]): boolean {
  return patterns.some((p) => globToRegExp(p).test(name));
}

/**
 * Policy decision for a single tool. Precedence: readOnly filter, then deny
 * (deny always wins), then mode — allowlist requires a positive match,
 * denylist permits by default.
 */
export function isToolAllowed(
  tool: Pick<ToolDef, "name" | "method">,
  policy: PolicyConfig,
): boolean {
  if (policy.readOnly && tool.method !== "get" && tool.method !== "head") return false;
  if (matchesAny(tool.name, policy.deny)) return false;
  if (policy.mode === "allowlist") return matchesAny(tool.name, policy.allow);
  return true;
}

export function filterByPolicy(tools: ToolDef[], policy: PolicyConfig): ToolDef[] {
  return tools.filter((t) => isToolAllowed(t, policy));
}

/** Restricts tools to those granted by the caller's scopes (used by the HTTP transport). */
export function filterByScopes(
  tools: ToolDef[],
  scopes: string[],
  scopeMap: Record<string, string[]>,
): ToolDef[] {
  const patterns = scopes.flatMap((scope) => scopeMap[scope] ?? []);
  return tools.filter((t) => matchesAny(t.name, patterns));
}
