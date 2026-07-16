import { afterEach, describe, expect, it } from "vitest";
import { ConfigError } from "../src/errors.js";
import { HttpAuthenticator } from "../src/security/auth.js";

afterEach(() => {
  delete process.env.YAMCP_TEST_AUTH_TOKEN;
});

describe("HttpAuthenticator", () => {
  it("rejects scopes with no scopeMap entry at construction", () => {
    process.env.YAMCP_TEST_AUTH_TOKEN = "tok";
    expect(
      () =>
        new HttpAuthenticator({
          tokens: [{ tokenEnv: "YAMCP_TEST_AUTH_TOKEN", scopes: ["missing"] }],
          scopeMap: { read: ["get*"] },
        }),
    ).toThrowError(/missing/);
  });

  it("does not let Object.prototype keys satisfy the scopeMap check", () => {
    process.env.YAMCP_TEST_AUTH_TOKEN = "tok";
    // "constructor" exists on Object.prototype; the `in` operator would have
    // accepted it — the check must require an own property.
    expect(
      () =>
        new HttpAuthenticator({
          tokens: [{ tokenEnv: "YAMCP_TEST_AUTH_TOKEN", scopes: ["constructor"] }],
          scopeMap: { read: ["get*"] },
        }),
    ).toThrowError(ConfigError);
  });

  it("fails fast when a token env var is unset", () => {
    delete process.env.YAMCP_TEST_AUTH_TOKEN;
    expect(
      () =>
        new HttpAuthenticator({
          tokens: [{ tokenEnv: "YAMCP_TEST_AUTH_TOKEN", scopes: ["read"] }],
          scopeMap: { read: ["get*"] },
        }),
    ).toThrowError(/YAMCP_TEST_AUTH_TOKEN/);
  });
});
