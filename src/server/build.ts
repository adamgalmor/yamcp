import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { Ajv, type ValidateFunction } from "ajv";
import addFormatsImport, { type FormatsPlugin } from "ajv-formats";

// CJS/ESM interop: under NodeNext the default import of ajv-formats may be the
// module namespace rather than the plugin function itself.
const addFormats: FormatsPlugin = (
  typeof addFormatsImport === "function"
    ? addFormatsImport
    : (addFormatsImport as { default: FormatsPlugin }).default
) as FormatsPlugin;
import type { AuditLogger } from "../audit/logger.js";
import { errorMessage } from "../errors.js";
import type { ExecResult, UpstreamExecutor } from "../proxy/executor.js";
import type { RateLimiter } from "../security/ratelimit.js";
import type { ToolDef } from "../spec/mapper.js";
import { VERSION } from "../version.js";

/** Long-lived dependencies shared across every MCP session/connection. */
export interface PipelineDeps {
  executor: UpstreamExecutor;
  audit: AuditLogger;
  limiter: RateLimiter;
  validators: Map<string, ValidateFunction>;
}

/**
 * Compiles one argument validator per tool. `coerceTypes` tolerates the common
 * LLM slip of sending "5" for an integer query param; `strict: false` accepts
 * spec-authored schemas that use OpenAPI extensions ajv doesn't know.
 */
export function compileValidators(tools: ToolDef[]): Map<string, ValidateFunction> {
  const ajv = new Ajv({ strict: false, coerceTypes: true, allErrors: true });
  addFormats(ajv);
  const validators = new Map<string, ValidateFunction>();
  for (const tool of tools) {
    validators.set(tool.name, ajv.compile(tool.inputSchema));
  }
  return validators;
}

/**
 * Creates an MCP server exposing exactly `visibleTools`. Every call runs the
 * fixed pipeline: existence → rate limit → argument validation → upstream
 * execution, with an audit entry for every outcome. Failures are returned as
 * MCP tool errors (isError) so the model can react, never as protocol faults.
 */
export function createMcpServer(
  visibleTools: ToolDef[],
  deps: PipelineDeps,
  caller: string,
): Server {
  const toolsByName = new Map(visibleTools.map((t) => [t.name, t]));

  const server = new Server({ name: "yamcp", version: VERSION }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: visibleTools.map((t): Tool => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema as unknown as Tool["inputSchema"],
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const tool = toolsByName.get(name);

    if (!tool) {
      deps.audit.log({ tool: name, caller, decision: "denied" });
      return toolError(`Tool "${name}" is not available.`);
    }

    const rate = deps.limiter.check(name);
    if (!rate.ok) {
      deps.audit.log({ tool: name, caller, decision: "rate_limited", detail: rate.scope });
      return toolError(
        `Rate limit exceeded (${rate.scope === "global" ? "server-wide" : "for this tool"}). Retry later.`,
      );
    }

    const validate = deps.validators.get(name);
    if (validate && !validate(args)) {
      const detail = (validate.errors ?? [])
        .map((e) => `${e.instancePath || "arguments"} ${e.message ?? "is invalid"}`)
        .join("; ");
      deps.audit.log({ tool: name, caller, decision: "invalid_args", args, detail });
      return toolError(`Invalid arguments: ${detail}`);
    }

    // Exception boundary: a throw here (e.g. a missing upstream credential env
    // var resolved at request time) must surface as an audited tool error, not
    // as an unaudited JSON-RPC protocol fault.
    let result: ExecResult;
    try {
      result = await deps.executor.execute(tool, args);
    } catch (err) {
      const detail = errorMessage(err);
      deps.audit.log({ tool: name, caller, decision: "upstream_error", args, detail });
      return toolError(`Upstream request failed: ${detail}`);
    }
    deps.audit.log({
      tool: name,
      caller,
      decision: result.ok ? "ok" : "upstream_error",
      args,
      upstreamStatus: result.status,
      latencyMs: result.latencyMs,
      detail: result.ok ? undefined : (result.errorKind ?? `HTTP ${result.status}`),
    });

    if (!result.ok) {
      const reason =
        result.errorKind === "network"
          ? `Upstream request failed: ${result.bodyText}`
          : `Upstream responded with HTTP ${result.status}: ${result.bodyText || "(empty body)"}`;
      return toolError(reason);
    }
    return {
      content: [{ type: "text", text: result.bodyText || "(empty response)" }],
    };
  });

  return server;
}

function toolError(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}
