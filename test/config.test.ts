import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, resolveEnv } from "../src/config/schema.js";
import { ConfigError } from "../src/errors.js";
import { tempDir } from "./helpers.js";

function writeConfig(dir: string, config: unknown): string {
  const file = path.join(dir, "yamcp.config.json");
  writeFileSync(file, JSON.stringify(config), "utf8");
  return file;
}

describe("loadConfig", () => {
  it("parses a minimal config and applies defaults", () => {
    const dir = tempDir("yamcp-config");
    const file = writeConfig(dir, {
      spec: "./api.yaml",
      upstream: { baseUrl: "https://api.example.com" },
    });

    const config = loadConfig(file);

    expect(config.policy.mode).toBe("denylist");
    expect(config.policy.readOnly).toBe(false);
    expect(config.rateLimit.perTool).toEqual({});
    expect(config.audit.redactFields).toEqual([]);
  });

  it("resolves spec and audit paths relative to the config file", () => {
    const dir = tempDir("yamcp-config");
    mkdirSync(path.join(dir, "nested"));
    const file = writeConfig(path.join(dir, "nested"), {
      spec: "../api.yaml",
      upstream: { baseUrl: "https://api.example.com" },
      audit: { destination: "./logs/audit.jsonl" },
    });

    const config = loadConfig(file);

    expect(config.spec).toBe(path.join(dir, "api.yaml"));
    expect(config.audit.destination).toBe(path.join(dir, "nested", "logs", "audit.jsonl"));
  });

  it("leaves stderr/stdout audit destinations untouched", () => {
    const dir = tempDir("yamcp-config");
    const file = writeConfig(dir, {
      spec: "./api.yaml",
      upstream: { baseUrl: "https://api.example.com" },
      audit: { destination: "stderr" },
    });

    expect(loadConfig(file).audit.destination).toBe("stderr");
  });

  it("rejects an invalid upstream URL with the offending path in the message", () => {
    const dir = tempDir("yamcp-config");
    const file = writeConfig(dir, {
      spec: "./api.yaml",
      upstream: { baseUrl: "not-a-url" },
    });

    expect(() => loadConfig(file)).toThrowError(ConfigError);
    expect(() => loadConfig(file)).toThrowError(/upstream\.baseUrl/);
  });

  it("rejects malformed JSON", () => {
    const dir = tempDir("yamcp-config");
    const file = path.join(dir, "yamcp.config.json");
    writeFileSync(file, "{ nope", "utf8");

    expect(() => loadConfig(file)).toThrowError(/not valid JSON/);
  });

  it("rejects a missing file", () => {
    expect(() => loadConfig("/definitely/missing/yamcp.config.json")).toThrowError(
      /Cannot read config file/,
    );
  });
});

describe("resolveEnv", () => {
  it("returns the value when set", () => {
    process.env.YAMCP_TEST_SECRET = "s3cret";
    expect(resolveEnv("YAMCP_TEST_SECRET")).toBe("s3cret");
    delete process.env.YAMCP_TEST_SECRET;
  });

  it("fails loudly when missing, naming the variable", () => {
    delete process.env.YAMCP_TEST_MISSING;
    expect(() => resolveEnv("YAMCP_TEST_MISSING")).toThrowError(/YAMCP_TEST_MISSING/);
  });
});
