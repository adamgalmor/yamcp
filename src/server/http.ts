import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { errorMessage } from "../errors.js";
import type { HttpAuthenticator } from "../security/auth.js";
import { filterByScopes } from "../security/policy.js";
import type { ToolDef } from "../spec/mapper.js";
import type { PipelineDeps } from "./build.js";
import { createMcpServer } from "./build.js";

export interface HttpServeOptions {
  port: number;
  /** Tools that survived the server-side policy; scopes narrow further per caller. */
  policyTools: ToolDef[];
  deps: PipelineDeps;
  authenticator: HttpAuthenticator;
}

const MCP_PATH = "/mcp";
const MAX_BODY_BYTES = 4 * 1024 * 1024;

// JSON-RPC has no codes for HTTP-layer outcomes (auth, routing). These live in
// the implementation-defined server-error range, deliberately avoiding the
// SDK's reserved ConnectionClosed (-32000) and RequestTimeout (-32001).
const JSONRPC_UNAUTHORIZED = -32002;
const JSONRPC_NOT_FOUND = -32003;
const JSONRPC_METHOD_NOT_ALLOWED = -32004;

/**
 * Serves MCP over Streamable HTTP in stateless mode: each POST is
 * authenticated, then handled by a short-lived Server instance whose tool set
 * is filtered to the caller's scopes. Stateless mode keeps the security model
 * simple — there is no session state to leak across callers.
 */
export async function serveHttp(options: HttpServeOptions): Promise<HttpServer> {
  const { policyTools, deps, authenticator } = options;

  const httpServer = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, jsonRpcError(ErrorCode.InternalError, "Internal server error"));
      }
      process.stderr.write(`yamcp http error: ${errorMessage(err)}\n`);
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== MCP_PATH) {
      sendJson(res, 404, jsonRpcError(JSONRPC_NOT_FOUND, "Not found. MCP endpoint is POST /mcp"));
      return;
    }
    if (req.method !== "POST") {
      // Stateless mode: no SSE resumption (GET) and no sessions to delete.
      res.writeHead(405, { allow: "POST" });
      res.end(JSON.stringify(jsonRpcError(JSONRPC_METHOD_NOT_ALLOWED, "Method not allowed")));
      return;
    }

    const caller = authenticator.authenticate(req.headers.authorization);
    if (!caller) {
      sendJson(
        res,
        401,
        jsonRpcError(JSONRPC_UNAUTHORIZED, "Unauthorized: missing or invalid bearer token"),
      );
      return;
    }

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      sendJson(
        res,
        400,
        jsonRpcError(ErrorCode.ParseError, "Parse error: request body is not valid JSON"),
      );
      return;
    }

    const visibleTools = filterByScopes(policyTools, caller.scopes, authenticator.scopeMap);
    const server = createMcpServer(visibleTools, deps, caller.id);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    try {
      await transport.handleRequest(req, res, body);
    } catch (err) {
      // A client abort fires the close handler's teardown while handleRequest
      // is still awaiting; that interruption is not a server fault.
      if (!res.destroyed) throw err;
    }
  }

  await new Promise<void>((resolve) => httpServer.listen(options.port, resolve));
  return httpServer;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function jsonRpcError(code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}
