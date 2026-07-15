import { AuditLogger } from "./audit/logger.js";
import type { YamcpConfig } from "./config/schema.js";
import { loadConfig } from "./config/schema.js";
import { UpstreamExecutor } from "./proxy/executor.js";
import { RateLimiter } from "./security/ratelimit.js";
import { filterByPolicy } from "./security/policy.js";
import type { PipelineDeps } from "./server/build.js";
import { compileValidators } from "./server/build.js";
import { loadSpec } from "./spec/loader.js";
import { mapSpecToTools, type ToolDef } from "./spec/mapper.js";

export interface Assembly {
  config: YamcpConfig;
  /** Every tool derived from the spec, before policy. */
  allTools: ToolDef[];
  /** Tools that survived the policy (allow/deny/readOnly). */
  policyTools: ToolDef[];
  warnings: string[];
}

/** Loads config + spec and derives the tool set. Shared by every CLI command. */
export async function assemble(configPath: string, specOverride?: string): Promise<Assembly> {
  const config = loadConfig(configPath);
  if (specOverride) config.spec = specOverride;
  const spec = await loadSpec(config.spec);
  const { tools, warnings } = mapSpecToTools(spec);
  return { config, allTools: tools, policyTools: filterByPolicy(tools, config.policy), warnings };
}

/** Builds the long-lived pipeline dependencies for a serving assembly. */
export function buildDeps(assembly: Assembly): PipelineDeps {
  const { config, policyTools } = assembly;
  return {
    executor: new UpstreamExecutor(config.upstream),
    audit: new AuditLogger(config.audit.destination, config.audit.redactFields),
    limiter: new RateLimiter(config.rateLimit),
    validators: compileValidators(policyTools),
  };
}
