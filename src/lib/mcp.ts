import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export interface RegisteredTool {
  definition: Tool;
  handler: (args: unknown) => Promise<CallToolResult>;
}

export function textResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}
