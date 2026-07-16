import { afterEach, describe, expect, it } from "vitest";
import { UpstreamExecutor } from "../src/proxy/executor.js";
import type { ToolDef } from "../src/spec/mapper.js";
import { startMockUpstream, type MockUpstream } from "./helpers.js";

function makeTool(overrides: Partial<ToolDef>): ToolDef {
  return {
    name: "tool",
    description: "",
    method: "get",
    path: "/things",
    params: [],
    hasBody: false,
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    ...overrides,
  };
}

let upstream: MockUpstream | undefined;
afterEach(async () => {
  await upstream?.close();
  upstream = undefined;
  delete process.env.YAMCP_TEST_UPSTREAM_TOKEN;
});

describe("UpstreamExecutor", () => {
  it("renders path templates, query params, and header params", async () => {
    upstream = await startMockUpstream();
    const executor = new UpstreamExecutor({ baseUrl: upstream.baseUrl });
    const tool = makeTool({
      path: "/pets/{petId}",
      params: [
        { name: "petId", in: "path", required: true, schema: {} },
        { name: "limit", in: "query", required: false, schema: {} },
        { name: "X-Request-Id", in: "header", required: false, schema: {} },
      ],
    });

    const result = await executor.execute(tool, {
      petId: "a/b c",
      limit: 5,
      "X-Request-Id": "req-1",
    });

    expect(result.ok).toBe(true);
    const req = upstream.requests[0];
    expect(req.url).toBe("/pets/a%2Fb%20c?limit=5");
    expect(req.headers["x-request-id"]).toBe("req-1");
  });

  it('omits null query and header params instead of sending the string "null"', async () => {
    upstream = await startMockUpstream();
    const executor = new UpstreamExecutor({ baseUrl: upstream.baseUrl });
    const tool = makeTool({
      params: [
        { name: "status", in: "query", required: false, schema: {} },
        { name: "X-Trace", in: "header", required: false, schema: {} },
      ],
    });

    await executor.execute(tool, { status: null, "X-Trace": null });

    const req = upstream.requests[0];
    expect(req.url).toBe("/things");
    expect(req.headers["x-trace"]).toBeUndefined();
  });

  it("repeats query params for array values", async () => {
    upstream = await startMockUpstream();
    const executor = new UpstreamExecutor({ baseUrl: upstream.baseUrl });
    const tool = makeTool({
      params: [{ name: "tag", in: "query", required: false, schema: {} }],
    });

    await executor.execute(tool, { tag: ["a", "b"] });
    expect(upstream.requests[0].url).toBe("/things?tag=a&tag=b");
  });

  it("sends the JSON body with content-type for mutating methods", async () => {
    upstream = await startMockUpstream();
    const executor = new UpstreamExecutor({ baseUrl: upstream.baseUrl });
    const tool = makeTool({ method: "post", hasBody: true });

    await executor.execute(tool, { body: { name: "Rex" } });

    const req = upstream.requests[0];
    expect(req.method).toBe("POST");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(req.body)).toEqual({ name: "Rex" });
  });

  it("injects bearer credentials from the environment", async () => {
    upstream = await startMockUpstream();
    process.env.YAMCP_TEST_UPSTREAM_TOKEN = "tok-123";
    const executor = new UpstreamExecutor({
      baseUrl: upstream.baseUrl,
      auth: { type: "bearer", tokenEnv: "YAMCP_TEST_UPSTREAM_TOKEN" },
    });

    await executor.execute(makeTool({}), {});
    expect(upstream.requests[0].headers.authorization).toBe("Bearer tok-123");
  });

  it("injects API-key credentials into the configured header", async () => {
    upstream = await startMockUpstream();
    process.env.YAMCP_TEST_UPSTREAM_TOKEN = "key-9";
    const executor = new UpstreamExecutor({
      baseUrl: upstream.baseUrl,
      auth: { type: "apiKey", tokenEnv: "YAMCP_TEST_UPSTREAM_TOKEN", header: "X-API-Key" },
    });

    await executor.execute(makeTool({}), {});
    expect(upstream.requests[0].headers["x-api-key"]).toBe("key-9");
  });

  it("reports upstream error statuses without throwing", async () => {
    upstream = await startMockUpstream(() => ({
      status: 404,
      body: JSON.stringify({ message: "no such pet" }),
    }));
    const executor = new UpstreamExecutor({ baseUrl: upstream.baseUrl });

    const result = await executor.execute(makeTool({}), {});
    expect(result.ok).toBe(false);
    expect(result.status).toBe(404);
    expect(result.bodyText).toContain("no such pet");
  });

  it("reports network failures as errors, not exceptions", async () => {
    // Port 9 (discard) on localhost is reliably refused.
    const executor = new UpstreamExecutor({ baseUrl: "http://127.0.0.1:9" });
    const result = await executor.execute(makeTool({}), {});
    expect(result.ok).toBe(false);
    expect(result.errorKind).toBe("network");
  });
});
