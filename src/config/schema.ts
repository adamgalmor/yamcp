import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ConfigError } from "../errors.js";

const rateSpecSchema = z.object({
  /** Sustained requests per second. */
  rps: z.number().positive(),
  /** Maximum burst size. Defaults to ceil(rps), minimum 1. */
  burst: z.number().int().positive().optional(),
});

export const configSchema = z.object({
  /** Path to the OpenAPI document, relative to this config file. */
  spec: z.string().min(1),

  upstream: z.object({
    baseUrl: z.string().url(),
    /**
     * Credentials for the upstream API. Secrets are referenced by environment
     * variable name and resolved at request time — never stored in this file.
     */
    auth: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("bearer"), tokenEnv: z.string().min(1) }),
        z.object({
          type: z.literal("apiKey"),
          tokenEnv: z.string().min(1),
          header: z.string().min(1).default("X-API-Key"),
        }),
      ])
      .optional(),
  }),

  policy: z
    .object({
      /** allowlist: a tool must match an allow pattern. denylist: allowed unless denied. */
      mode: z.enum(["allowlist", "denylist"]).default("denylist"),
      allow: z.array(z.string()).default([]),
      /** Deny always wins over allow. Patterns support `*` wildcards. */
      deny: z.array(z.string()).default([]),
      /** When true, only GET/HEAD operations are exposed. */
      readOnly: z.boolean().default(false),
    })
    .default({}),

  rateLimit: z
    .object({
      global: rateSpecSchema.optional(),
      perTool: z.record(z.string(), rateSpecSchema).default({}),
    })
    .default({}),

  auth: z
    .object({
      /** Inbound authentication for the Streamable HTTP transport. Required with --http. */
      http: z
        .object({
          tokens: z
            .array(
              z.object({
                tokenEnv: z.string().min(1),
                scopes: z.array(z.string().min(1)).min(1),
              }),
            )
            .min(1),
          /** Maps a scope name to the tool-name patterns it grants. */
          scopeMap: z.record(z.string(), z.array(z.string())),
        })
        .optional(),
    })
    .default({}),

  audit: z
    .object({
      /** File path (JSONL), or "stderr" / "stdout". */
      destination: z.string().min(1).default("./audit.jsonl"),
      /** Field names (case-insensitive) scrubbed from logged arguments, merged with built-in defaults. */
      redactFields: z.array(z.string()).default([]),
    })
    .default({}),
});

export type YamcpConfig = z.infer<typeof configSchema>;
export type RateSpec = z.infer<typeof rateSpecSchema>;
export type PolicyConfig = YamcpConfig["policy"];
export type UpstreamConfig = YamcpConfig["upstream"];
export type HttpAuthConfig = NonNullable<YamcpConfig["auth"]["http"]>;

/**
 * Loads and validates a yamcp config file (JSON). Relative paths inside the
 * config (`spec`, `audit.destination`) are resolved against the config file's
 * directory so the server behaves the same regardless of cwd.
 */
export function loadConfig(configPath: string): YamcpConfig {
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch (err) {
    throw new ConfigError(`Cannot read config file ${configPath}: ${errorMessage(err)}`);
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(`Config file ${configPath} is not valid JSON: ${errorMessage(err)}`);
  }

  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new ConfigError(`Invalid config ${configPath}:\n${issues}`);
  }

  const config = parsed.data;
  const baseDir = path.dirname(path.resolve(configPath));
  config.spec = path.resolve(baseDir, config.spec);
  if (config.audit.destination !== "stderr" && config.audit.destination !== "stdout") {
    config.audit.destination = path.resolve(baseDir, config.audit.destination);
  }
  return config;
}

/** Resolves a secret from the environment, failing loudly when it is missing. */
export function resolveEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new ConfigError(
      `Environment variable ${name} is not set. yamcp reads secrets from the environment; export it before starting the server.`,
    );
  }
  return value;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
