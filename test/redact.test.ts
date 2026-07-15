import { describe, expect, it } from "vitest";
import { REDACTED, redact } from "../src/security/redact.js";

describe("redact", () => {
  it("redacts configured fields case-insensitively, at any depth", () => {
    const input = {
      name: "Rex",
      Secret: "hunter2",
      nested: { ssn: "123-45-6789", keep: "ok" },
      list: [{ ssn: "999" }, "plain"],
    };
    const out = redact(input, ["ssn"]) as Record<string, unknown>;
    expect(out.Secret).toBe(REDACTED); // built-in default, case-insensitive
    expect((out.nested as Record<string, unknown>).ssn).toBe(REDACTED);
    expect((out.nested as Record<string, unknown>).keep).toBe("ok");
    expect((out.list as unknown[])[0]).toEqual({ ssn: REDACTED });
    expect((out.list as unknown[])[1]).toBe("plain");
    expect(out.name).toBe("Rex");
  });

  it("always applies built-in defaults even with no configured fields", () => {
    const out = redact({ authorization: "Bearer x", api_key: "k", data: 1 }) as Record<
      string,
      unknown
    >;
    expect(out.authorization).toBe(REDACTED);
    expect(out.api_key).toBe(REDACTED);
    expect(out.data).toBe(1);
  });

  it("does not mutate the input", () => {
    const input = { password: "p" };
    redact(input);
    expect(input.password).toBe("p");
  });

  it("passes primitives through", () => {
    expect(redact("hello")).toBe("hello");
    expect(redact(42)).toBe(42);
    expect(redact(null)).toBe(null);
  });
});
