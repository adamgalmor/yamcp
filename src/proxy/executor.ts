import type { UpstreamConfig } from "../config/schema.js";
import { resolveEnv } from "../config/schema.js";
import { YamcpError } from "../errors.js";
import type { ToolDef } from "../spec/mapper.js";

/** Upstream responses are truncated beyond this to keep tool results model-sized. */
const MAX_RESPONSE_CHARS = 100_000;

export interface ExecResult {
  ok: boolean;
  status?: number;
  bodyText: string;
  latencyMs: number;
  errorKind?: "network";
}

type FetchLike = typeof fetch;

/**
 * Builds and executes the upstream HTTP request for a tool call. Upstream
 * credentials are resolved from the environment per request and injected
 * here, server-side — the model only ever supplies business arguments.
 */
export class UpstreamExecutor {
  private readonly baseUrl: string;

  constructor(
    private readonly config: UpstreamConfig,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
  }

  async execute(tool: ToolDef, args: Record<string, unknown>): Promise<ExecResult> {
    const url = new URL(this.baseUrl + renderPath(tool.path, args));
    const headers: Record<string, string> = { accept: "application/json, text/*;q=0.5" };

    for (const param of tool.params) {
      const value = args[param.name];
      if (value === undefined) continue;
      if (param.in === "query") {
        appendQueryValue(url.searchParams, param.name, value);
      } else if (param.in === "header") {
        headers[param.name] = String(value);
      }
    }

    this.injectAuth(headers);

    let body: string | undefined;
    const sendBody = tool.hasBody && tool.method !== "get" && tool.method !== "head";
    if (sendBody && args.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(args.body);
    }

    const startedAt = Date.now();
    try {
      const response = await this.fetchImpl(url, {
        method: tool.method.toUpperCase(),
        headers,
        body,
      });
      const bodyText = truncate(await response.text());
      return {
        ok: response.ok,
        status: response.status,
        bodyText,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      const message =
        err instanceof Error
          ? err.cause instanceof Error
            ? `${err.message}: ${err.cause.message}`
            : err.message
          : String(err);
      return {
        ok: false,
        errorKind: "network",
        bodyText: message,
        latencyMs: Date.now() - startedAt,
      };
    }
  }

  private injectAuth(headers: Record<string, string>): void {
    const auth = this.config.auth;
    if (!auth) return;
    if (auth.type === "bearer") {
      headers["authorization"] = `Bearer ${resolveEnv(auth.tokenEnv)}`;
    } else {
      headers[auth.header] = resolveEnv(auth.tokenEnv);
    }
  }
}

function renderPath(pathTemplate: string, args: Record<string, unknown>): string {
  return pathTemplate.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = args[name];
    if (value === undefined || value === null) {
      // Required path params are schema-enforced upstream of the executor;
      // reaching this means the tool definition and schema disagree.
      throw new YamcpError(`Missing required path parameter "${name}"`);
    }
    return encodeURIComponent(String(value));
  });
}

function appendQueryValue(params: URLSearchParams, name: string, value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) params.append(name, String(item));
  } else if (value !== null && typeof value === "object") {
    params.append(name, JSON.stringify(value));
  } else {
    params.append(name, String(value));
  }
}

function truncate(text: string): string {
  if (text.length <= MAX_RESPONSE_CHARS) return text;
  return `${text.slice(0, MAX_RESPONSE_CHARS)}\n... [truncated ${text.length - MAX_RESPONSE_CHARS} characters]`;
}
