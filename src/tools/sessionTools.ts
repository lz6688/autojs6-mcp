import { z } from "zod";
import type { RegisteredTool } from "../lib/mcp.js";
import { textResult } from "../lib/mcp.js";
import type { SessionStore } from "../lib/sessionStore.js";

const readLogsSchema = z.object({
  sessionId: z.string(),
  fromOffset: z.number().int().min(0).optional().default(0),
  limit: z.number().int().min(1).max(1000).optional().default(200),
});

export function createSessionTools(sessionStore: SessionStore): RegisteredTool[] {
  return [
    {
      definition: {
        name: "read_logs",
        description:
          "读取某会话的增量日志。注意：AutoJs6 DevPlugin 在单连接上复用日志流，多个脚本并发运行时日志可能交错。",
        inputSchema: {
          type: "object",
          properties: {
            sessionId: { type: "string", description: "run_script / run_project 返回的 sessionId。" },
            fromOffset: { type: "number", description: "从哪个日志偏移开始读取，默认 0。" },
            limit: { type: "number", description: "最多返回多少条日志，默认 200。" },
          },
          required: ["sessionId"],
        },
      },
      handler: async (args) => {
        const parsed = readLogsSchema.parse(args);
        const { session, entries, nextOffset } = sessionStore.readLogs(parsed.sessionId, parsed.fromOffset, parsed.limit);

        return textResult({
          success: true,
          sessionId: session.sessionId,
          device: session.device,
          status: session.status,
          nextOffset,
          logs: entries.map((e) => e.message),
        });
      },
    },
  ];
}
