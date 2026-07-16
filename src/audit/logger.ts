import { mkdirSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import path from "node:path";
import { errorMessage } from "../errors.js";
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
 * secrets never touch disk. File writes are chained on a single promise queue:
 * entries stay strictly ordered without blocking the event loop, which matters
 * in HTTP mode where one process serves many concurrent callers.
 */
export class AuditLogger {
  private tail: Promise<void> = Promise.resolve();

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
      // A failed audit write must not crash serving, but it should be visible.
      this.tail = this.tail
        .then(() => appendFile(this.destination, line, "utf8"))
        .catch((err) => {
          process.stderr.write(`yamcp: audit write failed: ${errorMessage(err)}\n`);
        });
    }
  }

  /** Resolves once every entry logged so far has been written. */
  async flush(): Promise<void> {
    await this.tail;
  }
}
