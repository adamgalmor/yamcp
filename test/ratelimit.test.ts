import { describe, expect, it } from "vitest";
import { RateLimiter, TokenBucket } from "../src/security/ratelimit.js";

function fakeClock(startMs = 0) {
  let now = startMs;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("TokenBucket", () => {
  it("allows a burst up to capacity, then refuses", () => {
    const clock = fakeClock();
    const bucket = new TokenBucket({ rps: 1, burst: 3 }, clock.now);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
  });

  it("refills continuously at rps", () => {
    const clock = fakeClock();
    const bucket = new TokenBucket({ rps: 2, burst: 2 }, clock.now);
    bucket.tryRemove();
    bucket.tryRemove();
    expect(bucket.tryRemove()).toBe(false);

    clock.advance(500); // 0.5s * 2rps = 1 token
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
  });

  it("never exceeds capacity after a long idle period", () => {
    const clock = fakeClock();
    const bucket = new TokenBucket({ rps: 10, burst: 2 }, clock.now);
    clock.advance(60_000);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
  });

  it("defaults burst to ceil(rps) with a minimum of 1", () => {
    const clock = fakeClock();
    const slow = new TokenBucket({ rps: 0.5 }, clock.now);
    expect(slow.tryRemove()).toBe(true);
    expect(slow.tryRemove()).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("applies global before per-tool limits and reports which tripped", () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(
      { global: { rps: 1, burst: 10 }, perTool: { hot: { rps: 1, burst: 1 } } },
      clock.now,
    );

    expect(limiter.check("hot")).toEqual({ ok: true });
    expect(limiter.check("hot")).toEqual({ ok: false, scope: "tool" });
    // Other tools only consume the global bucket.
    for (let i = 0; i < 8; i++) expect(limiter.check("cold").ok).toBe(true);
    expect(limiter.check("cold")).toEqual({ ok: false, scope: "global" });
  });

  it("imposes no limits when nothing is configured", () => {
    const limiter = new RateLimiter({ perTool: {} });
    for (let i = 0; i < 100; i++) expect(limiter.check("anything").ok).toBe(true);
  });
});
