import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AuditLogger } from "../src/audit/logger.js";
import { REDACTED } from "../src/security/redact.js";
import { tempDir } from "./helpers.js";

describe("AuditLogger", () => {
  it("appends one JSON line per entry with a timestamp", async () => {
    const file = path.join(tempDir("yamcp-audit"), "audit.jsonl");
    const logger = new AuditLogger(file, []);

    logger.log({ tool: "listPets", caller: "stdio", decision: "ok", upstreamStatus: 200 });
    logger.log({ tool: "deletePet", caller: "stdio", decision: "denied" });
    await logger.flush();

    const lines = readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0]);
    expect(first).toMatchObject({ tool: "listPets", decision: "ok", upstreamStatus: 200 });
    expect(new Date(first.ts).getTime()).not.toBeNaN();
  });

  it("redacts configured and default fields in logged arguments", async () => {
    const file = path.join(tempDir("yamcp-audit"), "audit.jsonl");
    const logger = new AuditLogger(file, ["tag"]);

    logger.log({
      tool: "createPet",
      caller: "stdio",
      decision: "ok",
      args: { body: { name: "Rex", tag: "private", secret: "hunter2" } },
    });
    await logger.flush();

    const entry = JSON.parse(readFileSync(file, "utf8").trim());
    expect(entry.args.body).toEqual({ name: "Rex", tag: REDACTED, secret: REDACTED });
  });

  it("creates missing parent directories for the destination file", async () => {
    const file = path.join(tempDir("yamcp-audit"), "deep", "nested", "audit.jsonl");
    const logger = new AuditLogger(file, []);
    logger.log({ tool: "t", caller: "stdio", decision: "ok" });
    await logger.flush();
    expect(readFileSync(file, "utf8")).toContain('"tool":"t"');
  });
});
