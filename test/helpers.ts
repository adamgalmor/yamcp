import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { YamcpConfig } from "../src/config/schema.js";
import { configSchema } from "../src/config/schema.js";

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

export interface MockUpstream {
  server: Server;
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

/**
 * Minimal upstream stub: records every request and answers via the provided
 * responder (defaults to 200 {"ok":true}).
 */
export async function startMockUpstream(
  respond: (req: RecordedRequest) => { status: number; body: string } = () => ({
    status: 200,
    body: JSON.stringify({ ok: true }),
  }),
): Promise<MockUpstream> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const recorded: RecordedRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(recorded);
      const { status, body } = respond(recorded);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

/** A fully-defaulted config for tests; override what the test cares about. */
export function testConfig(overrides: {
  baseUrl: string;
  policy?: Partial<YamcpConfig["policy"]>;
  rateLimit?: YamcpConfig["rateLimit"];
  auth?: YamcpConfig["auth"];
  audit?: Partial<YamcpConfig["audit"]>;
  upstreamAuth?: YamcpConfig["upstream"]["auth"];
}): YamcpConfig {
  return configSchema.parse({
    spec: "unused.yaml",
    upstream: { baseUrl: overrides.baseUrl, auth: overrides.upstreamAuth },
    policy: overrides.policy,
    rateLimit: overrides.rateLimit,
    auth: overrides.auth,
    audit: overrides.audit,
  });
}

export function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), `${prefix}-`));
}

export const PETSTORE_FIXTURE = path.join(import.meta.dirname, "fixtures", "petstore.yaml");
