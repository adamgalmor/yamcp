import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { redact } from "../security/redact.js";

export type AuditDecision = "ok" | "denied" | "rate_limited" | "invalid_args" | "upstream_error";

export interface AuditEntry {
  tool: string;
  /** Who made the call: "stdio", or the HTTP token's env-var name. */
  caller: string;
  decision: AuditDecision;
  args?: Record<string, unknown>;
  upstreamStatus?: number;
  latencyMs?: number;
  /** Short human-readable context (validation errors, rate-limit scope, ...). */
  detail?: string;
}

/**
 * Append-only JSONL audit log. Arguments are redacted before serialization so
 * secrets never touch disk. Writes are synchronous — call volume on an MCP
 * server is human/agent-paced, and losing the tail of an audit trail on crash
 * is worse than the micro-latency.
 */
export class AuditLogger {
  constructor(
    private readonly destination: string,
    private readonly redactFields: string[],
  ) {
    if (destination !== "stderr" && destination !== "stdout") {
      mkdirSync(path.dirname(destination), { recursive: true });
    }
  }

  log(entry: AuditEntry): void {
    const record = {
      ts: new Date().toISOString(),
      ...entry,
      args: entry.args === undefined ? undefined : redact(entry.args, this.redactFields),
    };
    const line = JSON.stringify(record) + "\n";
    if (this.destination === "stderr") {
      process.stderr.write(line);
    } else if (this.destination === "stdout") {
      process.stdout.write(line);
    } else {
      appendFileSync(this.destination, line, "utf8");
    }
  }
}
