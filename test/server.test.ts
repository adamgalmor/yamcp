import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLogger } from "../src/audit/logger.js";
import { UpstreamExecutor } from "../src/proxy/executor.js";
import { filterByPolicy } from "../src/security/policy.js";
import { RateLimiter } from "../src/security/ratelimit.js";
import { REDACTED } from "../src/security/redact.js";
import { compileValidators, createMcpServer } from "../src/server/build.js";
import { loadSpec } from "../src/spec/loader.js";
import { mapSpecToTools } from "../src/spec/mapper.js";
import {
  PETSTORE_FIXTURE,
  startMockUpstream,
  tempDir,
  testConfig,
  type MockUpstream,
} from "./helpers.js";

interface TextResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

let upstream: MockUpstream;
let auditFile: string;
let auditLogger: AuditLogger;
let client: Client;

async function connectClient(configOverrides: {
  policy?: Parameters<typeof testConfig>[0]["policy"];
  rateLimit?: Parameters<typeof testConfig>[0]["rateLimit"];
  upstreamAuth?: Parameters<typeof testConfig>[0]["upstreamAuth"];
}): Promise<Client> {
  const config = testConfig({
    baseUrl: upstream.baseUrl,
    policy: configOverrides.policy,
    rateLimit: configOverrides.rateLimit,
    upstreamAuth: configOverrides.upstreamAuth,
    audit: { destination: auditFile, redactFields: ["tag"] },
  });
  const spec = await loadSpec(PETSTORE_FIXTURE);
  const { tools } = mapSpecToTools(spec);
  const visible = filterByPolicy(tools, config.policy);
  auditLogger = new AuditLogger(config.audit.destination, config.audit.redactFields);
  const server = createMcpServer(
    visible,
    {
      executor: new UpstreamExecutor(config.upstream),
      audit: auditLogger,
      limiter: new RateLimiter(config.rateLimit),
      validators: compileValidators(visible),
    },
    "stdio",
  );

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const c = new Client({ name: "test-client", version: "0.0.0" });
  await c.connect(clientTransport);
  return c;
}

async function auditEntries(): Promise<Array<Record<string, unknown>>> {
  await auditLogger.flush();
  return readFileSync(auditFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

beforeEach(async () => {
  upstream = await startMockUpstream((req) =>
    req.url.startsWith("/pets")
      ? { status: 200, body: JSON.stringify([{ id: 1, name: "Rex" }]) }
      : { status: 404, body: JSON.stringify({ message: "not found" }) },
  );
  auditFile = path.join(tempDir("yamcp-server"), "audit.jsonl");
});

afterEach(async () => {
  await client?.close();
  await upstream.close();
});

describe("MCP server pipeline (in-memory transport)", () => {
  it("lists only policy-allowed tools and denies calls to hidden ones", async () => {
    client = await connectClient({ policy: { deny: ["deletePet"] } });

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain("listPets");
    expect(names).not.toContain("deletePet");

    const result = (await client.callTool({
      name: "deletePet",
      arguments: { petId: "1" },
    })) as TextResult;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("not available");

    const denied = (await auditEntries()).find((e) => e.tool === "deletePet");
    expect(denied?.decision).toBe("denied");
  });

  it("proxies an allowed call to the upstream and audits it", async () => {
    client = await connectClient({});

    const result = (await client.callTool({
      name: "listPets",
      arguments: { limit: 10 },
    })) as TextResult;

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toEqual([{ id: 1, name: "Rex" }]);
    expect(upstream.requests[0].url).toBe("/pets?limit=10");

    const entry = (await auditEntries())[0];
    expect(entry).toMatchObject({ tool: "listPets", caller: "stdio", decision: "ok" });
    expect(entry.upstreamStatus).toBe(200);
    expect(typeof entry.latencyMs).toBe("number");
  });

  it("rejects invalid arguments before they reach the upstream", async () => {
    client = await connectClient({});

    const result = (await client.callTool({
      name: "getPet",
      arguments: {},
    })) as TextResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Invalid arguments/);
    expect(result.content[0].text).toMatch(/petId/);
    expect(upstream.requests).toHaveLength(0);
    expect((await auditEntries())[0].decision).toBe("invalid_args");
  });

  it("enforces per-tool rate limits and reports them as tool errors", async () => {
    client = await connectClient({
      rateLimit: { perTool: { listPets: { rps: 1, burst: 2 } } },
    });

    const first = (await client.callTool({ name: "listPets", arguments: {} })) as TextResult;
    const second = (await client.callTool({ name: "listPets", arguments: {} })) as TextResult;
    const third = (await client.callTool({ name: "listPets", arguments: {} })) as TextResult;

    expect(first.isError).toBeFalsy();
    expect(second.isError).toBeFalsy();
    expect(third.isError).toBe(true);
    expect(third.content[0].text).toMatch(/Rate limit exceeded/);
    expect((await auditEntries()).at(-1)?.decision).toBe("rate_limited");
  });

  it("surfaces upstream errors as tool errors with the status", async () => {
    client = await connectClient({});

    const result = (await client.callTool({
      name: "get_health",
      arguments: {},
    })) as TextResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("HTTP 404");
    expect((await auditEntries())[0].decision).toBe("upstream_error");
  });

  it("returns an audited tool error when the upstream credential env var is missing", async () => {
    delete process.env.YAMCP_TEST_MISSING_UPSTREAM;
    client = await connectClient({
      upstreamAuth: { type: "bearer", tokenEnv: "YAMCP_TEST_MISSING_UPSTREAM" },
    });

    // Must be an isError tool result, not a JSON-RPC protocol error (which
    // callTool would surface as a thrown McpError).
    const result = (await client.callTool({
      name: "listPets",
      arguments: {},
    })) as TextResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("YAMCP_TEST_MISSING_UPSTREAM");
    expect(upstream.requests).toHaveLength(0);

    // The failed call is still on the audit record.
    const entry = (await auditEntries())[0];
    expect(entry.decision).toBe("upstream_error");
    expect(entry.detail).toContain("YAMCP_TEST_MISSING_UPSTREAM");
  });

  it("redacts sensitive fields in the audit log but not in the upstream request", async () => {
    client = await connectClient({});

    await client.callTool({
      name: "createPet",
      arguments: { body: { name: "Rex", tag: "vip", secret: "hunter2" } },
    });

    // Upstream received the real values...
    expect(JSON.parse(upstream.requests[0].body)).toEqual({
      name: "Rex",
      tag: "vip",
      secret: "hunter2",
    });
    // ...the audit log did not.
    const entry = (await auditEntries())[0] as { args: { body: Record<string, string> } };
    expect(entry.args.body).toEqual({ name: "Rex", tag: REDACTED, secret: REDACTED });
  });
});
