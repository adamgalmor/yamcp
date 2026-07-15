import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { PipelineDeps } from "./build.js";
import { createMcpServer } from "./build.js";
import type { ToolDef } from "../spec/mapper.js";

/** Serves the MCP protocol over stdin/stdout (the local / Claude Code transport). */
export async function serveStdio(visibleTools: ToolDef[], deps: PipelineDeps): Promise<void> {
  const server = createMcpServer(visibleTools, deps, "stdio");
  await server.connect(new StdioServerTransport());
}
