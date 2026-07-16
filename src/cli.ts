#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { assemble, buildDeps } from "./assemble.js";
import { ConfigError, YamcpError } from "./errors.js";
import { HttpAuthenticator } from "./security/auth.js";
import { isToolAllowed } from "./security/policy.js";
import { serveHttp } from "./server/http.js";
import { serveStdio } from "./server/stdio.js";
import { loadSpec } from "./spec/loader.js";
import { mapSpecToTools } from "./spec/mapper.js";
import { VERSION } from "./version.js";

const MANY_TOOLS_WARNING_THRESHOLD = 50;

const program = new Command();

program.name("yamcp").description("Serve any OpenAPI spec as a secure MCP server").version(VERSION);

program
  .command("init")
  .description("Generate a yamcp config scaffold from an OpenAPI spec")
  .requiredOption("--spec <path>", "path to the OpenAPI document")
  .option("--out <path>", "where to write the config", "yamcp.config.json")
  .option("--force", "overwrite an existing config file", false)
  .action(
    withErrorHandling(async (opts: { spec: string; out: string; force: boolean }) => {
      if (existsSync(opts.out) && !opts.force) {
        throw new ConfigError(`${opts.out} already exists; use --force to overwrite.`);
      }
      const spec = await loadSpec(opts.spec);
      const { tools, warnings } = mapSpecToTools(spec);
      printWarnings(warnings);

      const config = {
        spec: relativeToConfig(opts.out, opts.spec),
        upstream: { baseUrl: guessBaseUrl(spec) },
        policy: {
          mode: "allowlist",
          allow: tools.map((t) => t.name),
          deny: [],
          readOnly: false,
        },
        rateLimit: { global: { rps: 5 } },
        audit: { destination: "./audit.jsonl", redactFields: [] },
      };
      writeFileSync(opts.out, JSON.stringify(config, null, 2) + "\n", "utf8");
      console.error(`Wrote ${opts.out} with ${tools.length} tools in the allowlist.`);
      console.error("Review the allowlist and trim it to what agents actually need.");
      if (tools.length > MANY_TOOLS_WARNING_THRESHOLD) {
        console.error(
          `Warning: ${tools.length} tools is a lot for MCP clients — a narrow allowlist improves both security and model accuracy.`,
        );
      }
    }),
  );

program
  .command("validate")
  .description("Validate the config and spec without starting a server")
  .requiredOption("--config <path>", "path to yamcp.config.json")
  .action(
    withErrorHandling(async (opts: { config: string }) => {
      const { allTools, policyTools, warnings } = await assemble(opts.config);
      printWarnings(warnings);
      console.error(
        `OK: ${allTools.length} operations mapped, ${policyTools.length} exposed by policy.`,
      );
    }),
  );

program
  .command("list")
  .description("List derived tools and the effective policy decision for each")
  .requiredOption("--config <path>", "path to yamcp.config.json")
  .action(
    withErrorHandling(async (opts: { config: string }) => {
      const { config, allTools, warnings } = await assemble(opts.config);
      printWarnings(warnings);
      const nameWidth = Math.max(...allTools.map((t) => t.name.length), 4);
      for (const tool of allTools) {
        const allowed = isToolAllowed(tool, config.policy) ? "allowed" : "DENIED ";
        const route = `${tool.method.toUpperCase().padEnd(6)} ${tool.path}`;
        console.log(`${allowed}  ${tool.name.padEnd(nameWidth)}  ${route}`);
      }
    }),
  );

program
  .command("serve")
  .description("Start the MCP server (stdio by default)")
  .requiredOption("--config <path>", "path to yamcp.config.json")
  .option("--spec <path>", "override the spec path from the config")
  .option("--http", "serve over Streamable HTTP instead of stdio", false)
  .option("--port <number>", "HTTP port", "3000")
  .action(
    withErrorHandling(
      async (opts: { config: string; spec?: string; http: boolean; port: string }) => {
        const assembly = await assemble(opts.config, opts.spec);
        const { config, policyTools, allTools, warnings } = assembly;
        printWarnings(warnings);

        if (opts.http) {
          if (!config.auth.http) {
            throw new ConfigError(
              "Refusing to serve HTTP without inbound authentication. Configure auth.http (tokens + scopeMap) — yamcp is secure by default.",
            );
          }
          const authenticator = new HttpAuthenticator(config.auth.http);
          // Strict digits-only parse: parseInt would silently accept "3000abc".
          const port = /^\d+$/.test(opts.port) ? Number(opts.port) : NaN;
          if (Number.isNaN(port) || port > 65535) {
            throw new ConfigError(`Invalid --port value: ${opts.port}`);
          }
          const server = await serveHttp({
            port,
            policyTools,
            deps: buildDeps(assembly),
            authenticator,
          });
          const address = server.address();
          const boundPort = typeof address === "object" && address ? address.port : port;
          console.error(
            `yamcp listening on http://localhost:${boundPort}/mcp — ${policyTools.length}/${allTools.length} tools exposed by policy (scopes narrow further per caller).`,
          );
          return;
        }

        if (config.audit.destination === "stdout") {
          throw new ConfigError(
            'audit.destination "stdout" would corrupt the stdio MCP protocol stream; use "stderr" or a file path.',
          );
        }
        // All operational logging goes to stderr: stdout is the MCP channel.
        console.error(
          `yamcp serving on stdio — ${policyTools.length}/${allTools.length} tools exposed by policy.`,
        );
        await serveStdio(policyTools, buildDeps(assembly));
      },
    ),
  );

program.parseAsync().catch(handleFatal);

function withErrorHandling<T>(action: (opts: T) => Promise<void>): (opts: T) => Promise<void> {
  return async (opts: T) => {
    try {
      await action(opts);
    } catch (err) {
      handleFatal(err);
    }
  };
}

function handleFatal(err: unknown): void {
  if (err instanceof YamcpError) {
    console.error(`Error: ${err.message}`);
  } else {
    console.error(err);
  }
  process.exitCode = 1;
}

function printWarnings(warnings: string[]): void {
  for (const w of warnings) console.error(`Warning: ${w}`);
}

function relativeToConfig(configOut: string, specPath: string): string {
  const rel = path.relative(path.dirname(path.resolve(configOut)), path.resolve(specPath));
  return rel.startsWith(".") ? rel : `./${rel}`;
}

/** Best-effort upstream base URL from the spec (3.x `servers` or 2.0 host/basePath). */
function guessBaseUrl(spec: unknown): string {
  const doc = spec as {
    servers?: Array<{ url?: string }>;
    host?: string;
    basePath?: string;
    schemes?: string[];
  };
  const serverUrl = doc.servers?.[0]?.url;
  if (serverUrl && /^https?:\/\//.test(serverUrl)) return serverUrl;
  if (doc.host) {
    const scheme = doc.schemes?.includes("https") ? "https" : (doc.schemes?.[0] ?? "https");
    return `${scheme}://${doc.host}${doc.basePath ?? ""}`;
  }
  return "https://api.example.com";
}
