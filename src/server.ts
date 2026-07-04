import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { loadConfig } from "./lib/config.js";
import { ConnectionManager } from "./lib/connectionManager.js";
import { SessionStore } from "./lib/sessionStore.js";
import { createAdbTools } from "./tools/adbTools.js";
import { createScriptTools } from "./tools/scriptTools.js";
import { createProjectTools } from "./tools/projectTools.js";
import { createSessionTools } from "./tools/sessionTools.js";
import { createDocsTools } from "./tools/docsTools.js";

type ToolHandler = (args: unknown) => Promise<CallToolResult>;

export function createServer() {
  const packageVersion = getPackageVersion();
  const config = loadConfig();
  const connections = new ConnectionManager(config);
  const sessions = new SessionStore();
  const handlers = new Map<string, ToolHandler>();

  const server = new Server(
    { name: "autojs6-mcp", version: packageVersion },
    { capabilities: { tools: {} } },
  );

  const toolsets = [
    createAdbTools(config),
    createScriptTools(config, connections, sessions),
    createProjectTools(config, connections, sessions),
    createSessionTools(sessions),
    createDocsTools(),
  ];

  const tools: Tool[] = [];
  for (const toolset of toolsets) {
    for (const tool of toolset) {
      tools.push(tool.definition);
      handlers.set(tool.definition.name, tool.handler);
    }
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const handler = handlers.get(request.params.name);
    if (!handler) {
      throw new Error(`Unknown tool: ${request.params.name}`);
    }
    return await handler(request.params.arguments ?? {});
  });

  return {
    async start() {
      const transport = new StdioServerTransport();
      await server.connect(transport);
    },
  };
}

function getPackageVersion() {
  try {
    const content = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(content) as { version?: string };
    return parsed.version ?? "0.1.0";
  } catch {
    return "0.1.0";
  }
}
