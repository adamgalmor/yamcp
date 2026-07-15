import type { Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AuditLogger } from "../src/audit/logger.js";
import { UpstreamExecutor } from "../src/proxy/executor.js";
import { HttpAuthenticator } from "../src/security/auth.js";
import { filterByPolicy } from "../src/security/policy.js";
import { RateLimiter } from "../src/security/ratelimit.js";
import { compileValidators } from "../src/server/build.js";
import { serveHttp } from "../src/server/http.js";
import { loadSpec } from "../src/spec/loader.js";
import { mapSpecToTools, type ToolDef } from "../src/spec/mapper.js";
import {
  PETSTORE_FIXTURE,
  startMockUpstream,
  tempDir,
  testConfig,
  type MockUpstream,
} from "./helpers.js";

const READ_TOKEN = "read-token-abc";
const ADMIN_TOKEN = "admin-token-xyz";

let policyTools: ToolDef[];
let upstream: MockUpstream;
let httpServer: HttpServer;
let baseUrl: URL;
const clients: Client[] = [];

beforeAll(async () => {
  const spec = await loadSpec(PETSTORE_FIXTURE);
  policyTools = mapSpecToTools(spec).tools;
});

beforeEach(async () => {
  process.env.YAMCP_TEST_READ_TOKEN = READ_TOKEN;
  process.env.YAMCP_TEST_ADMIN_TOKEN = ADMIN_TOKEN;
  upstream = await startMockUpstream();

  const config = testConfig({
    baseUrl: upstream.baseUrl,
    audit: { destination: path.join(tempDir("yamcp-http"), "audit.jsonl") },
    auth: {
      http: {
        tokens: [
          { tokenEnv: "YAMCP_TEST_READ_TOKEN", scopes: ["read"] },
          { tokenEnv: "YAMCP_TEST_ADMIN_TOKEN", scopes: ["read", "write"] },
        ],
        scopeMap: { read: ["get*", "list*"], write: ["create*", "delete*"] },
      },
    },
  });

  const visible = filterByPolicy(policyTools, config.policy);
  httpServer = await serveHttp({
    port: 0,
    policyTools: visible,
    deps: {
      executor: new UpstreamExecutor(config.upstream),
      audit: new AuditLogger(config.audit.destination, config.audit.redactFields),
      limiter: new RateLimiter(config.rateLimit),
      validators: compileValidators(visible),
    },
    authenticator: new HttpAuthenticator(config.auth.http!),
  });
  const port = (httpServer.address() as AddressInfo).port;
  baseUrl = new URL(`http://127.0.0.1:${port}/mcp`);
});

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await new Promise<void>((resolve, reject) =>
    httpServer.close((e) => (e ? reject(e) : resolve())),
  );
  await upstream.close();
});

async function connect(token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(baseUrl, {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "http-test", version: "0.0.0" });
  await client.connect(transport);
  clients.push(client);
  return client;
}

describe("Streamable HTTP transport with scoped bearer auth", () => {
  it("rejects missing or invalid tokens with 401", async () => {
    const noAuth = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }),
    });
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer wrong-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }),
    });
    expect(badAuth.status).toBe(401);
  });

  it("scopes the visible tool set per caller", async () => {
    const reader = await connect(READ_TOKEN);
    const readerTools = (await reader.listTools()).tools.map((t) => t.name).sort();
    expect(readerTools).toEqual(["getPet", "get_health", "listPets"]);

    const admin = await connect(ADMIN_TOKEN);
    const adminTools = (await admin.listTools()).tools.map((t) => t.name).sort();
    expect(adminTools).toEqual(["createPet", "deletePet", "getPet", "get_health", "listPets"]);
  });

  it("blocks a scoped-out tool for one caller while another can call it", async () => {
    const reader = await connect(READ_TOKEN);
    const denied = (await reader.callTool({
      name: "deletePet",
      arguments: { petId: "1" },
    })) as { isError?: boolean };
    expect(denied.isError).toBe(true);

    const admin = await connect(ADMIN_TOKEN);
    const allowed = (await admin.callTool({
      name: "deletePet",
      arguments: { petId: "1" },
    })) as { isError?: boolean };
    expect(allowed.isError).toBeFalsy();
    expect(upstream.requests.some((r) => r.method === "DELETE" && r.url === "/pets/1")).toBe(true);
  });

  it("answers non-POST methods with 405 (stateless mode has no sessions)", async () => {
    const res = await fetch(baseUrl, {
      method: "GET",
      headers: { authorization: `Bearer ${READ_TOKEN}` },
    });
    expect(res.status).toBe(405);
  });
});
