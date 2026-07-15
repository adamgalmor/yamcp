import type { RateSpec } from "../config/schema.js";

type Clock = () => number;

/**
 * Classic token bucket: capacity `burst` (default ceil(rps)), refilled
 * continuously at `rps` tokens per second. In-memory and per-process by
 * design — an MCP server typically serves one client process.
 */
export class TokenBucket {
  private readonly capacity: number;
  private readonly rps: number;
  private tokens: number;
  private lastRefillMs: number;

  constructor(
    spec: RateSpec,
    private readonly now: Clock = Date.now,
  ) {
    this.rps = spec.rps;
    this.capacity = spec.burst ?? Math.max(1, Math.ceil(spec.rps));
    this.tokens = this.capacity;
    this.lastRefillMs = this.now();
  }

  tryRemove(): boolean {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  private refill(): void {
    const nowMs = this.now();
    const elapsedSec = (nowMs - this.lastRefillMs) / 1000;
    if (elapsedSec <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.rps);
    this.lastRefillMs = nowMs;
  }
}

export type RateDecision = { ok: true } | { ok: false; scope: "global" | "tool" };

export class RateLimiter {
  private readonly global?: TokenBucket;
  private readonly perToolSpecs: Record<string, RateSpec>;
  private readonly perToolBuckets = new Map<string, TokenBucket>();

  constructor(
    config: { global?: RateSpec; perTool: Record<string, RateSpec> },
    private readonly now: Clock = Date.now,
  ) {
    this.global = config.global ? new TokenBucket(config.global, now) : undefined;
    this.perToolSpecs = config.perTool;
  }

  check(toolName: string): RateDecision {
    if (this.global && !this.global.tryRemove()) {
      return { ok: false, scope: "global" };
    }
    const spec = this.perToolSpecs[toolName];
    if (spec) {
      let bucket = this.perToolBuckets.get(toolName);
      if (!bucket) {
        bucket = new TokenBucket(spec, this.now);
        this.perToolBuckets.set(toolName, bucket);
      }
      if (!bucket.tryRemove()) {
        return { ok: false, scope: "tool" };
      }
    }
    return { ok: true };
  }
}
