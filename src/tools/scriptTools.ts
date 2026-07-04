import { z } from "zod";
import type { AppConfig } from "../lib/config.js";
import { buildCommandEnv, getAdbBinary } from "../lib/config.js";
import { runExecFile } from "../lib/command.js";
import { resolveDevice, resolveDevTarget } from "../lib/device.js";
import type { RegisteredTool } from "../lib/mcp.js";
import { textResult } from "../lib/mcp.js";
import type { ConnectionManager } from "../lib/connectionManager.js";
import type { SessionStore } from "../lib/sessionStore.js";
import { docsHint } from "./docsTools.js";

const runSchema = z.object({
  device: z.string().optional(),
  name: z.string().optional(),
  script: z.string().min(1),
});

const stopSchema = z.object({
  sessionId: z.string().min(1),
});

const saveSchema = z.object({
  device: z.string().optional(),
  name: z.string().min(1),
  script: z.string().min(1),
});

export function createScriptTools(
  config: AppConfig,
  connections: ConnectionManager,
  sessions: SessionStore,
): RegisteredTool[] {
  return [
    {
      definition: {
        name: "run_script",
        description:
          "在设备上运行一段内联 JavaScript 代码（通过 AutoJs6 DevPlugin TCP 协议）。返回 sessionId，可用 read_logs 读取日志、stop_script 停止。" + docsHint,
        inputSchema: {
          type: "object",
          properties: {
            device: { type: "string", description: "设备序列号或 ip[:port]，可选；未提供时使用默认设备。" },
            name: { type: "string", description: "脚本名（仅用于显示），可选。" },
            script: { type: "string", description: "要运行的 JavaScript 源码。" },
          },
          required: ["script"],
        },
      },
      handler: async (args) => {
        const parsed = runSchema.parse(args);
        const device = resolveDevice(parsed.device, config);
        const target = resolveDevTarget(device, config);

        if (target.needsForward) {
          const env = buildCommandEnv(config);
          const adb = getAdbBinary(config);
          const fwdArgs = ["-s", device, "forward", `tcp:${target.port}`, `tcp:${target.port}`];
          await runExecFile(adb, fwdArgs, env);
        }

        try {
          const sock = await connections.get(target.host, target.port);
          const sessionId = sessions.newSessionId();
          sessions.create({ sessionId, device, name: parsed.name, host: target.host, port: target.port, script: parsed.script });
          connections.setLogListener(target.host, target.port, (line) => sessions.appendLog(sessionId, line));

          sock.writeJson("command", { command: "run", id: sessionId, name: parsed.name ?? `${sessionId}.js`, script: parsed.script });

          return textResult({
            success: true,
            sessionId,
            device,
            host: target.host,
            port: target.port,
            hello: connections.getHello(target.host, target.port),
          });
        } catch (err) {
          return textResult({
            success: false,
            device,
            host: target.host,
            port: target.port,
            error: (err as Error).message,
            hint: "请确认 AutoJs6 App 已开启「远程服务 / Remote」开关；USB 设备需要先 adb forward tcp:7347 tcp:7347。",
          });
        }
      },
    },
    {
      definition: {
        name: "stop_script",
        description: "停止指定会话的脚本。",
        inputSchema: {
          type: "object",
          properties: {
            sessionId: { type: "string", description: "run_script 返回的 sessionId。" },
          },
          required: ["sessionId"],
        },
      },
      handler: async (args) => {
        const parsed = stopSchema.parse(args);
        const session = sessions.get(parsed.sessionId);
        try {
          const sock = await connections.get(session.host, session.port);
          sock.writeJson("command", { command: "stop", id: parsed.sessionId });
          sessions.markStopped(parsed.sessionId);
          return textResult({ success: true, sessionId: parsed.sessionId });
        } catch (err) {
          return textResult({ success: false, sessionId: parsed.sessionId, error: (err as Error).message });
        }
      },
    },
    {
      definition: {
        name: "stop_all",
        description: "停止设备上所有正在运行的 AutoJs6 脚本。",
        inputSchema: {
          type: "object",
          properties: {
            device: { type: "string", description: "设备序列号或 ip[:port]，可选；未提供时使用默认设备。" },
          },
        },
      },
      handler: async (args) => {
        const device = resolveDevice((args as { device?: string }).device, config);
        const target = resolveDevTarget(device, config);
        try {
          const sock = await connections.get(target.host, target.port);
          sock.writeJson("command", { command: "stopAll" });
          return textResult({ success: true, device });
        } catch (err) {
          return textResult({ success: false, device, error: (err as Error).message });
        }
      },
    },
    {
      definition: {
        name: "save_script",
        description: "把一段脚本内容保存到设备上 AutoJs6 的工作目录。" + docsHint,
        inputSchema: {
          type: "object",
          properties: {
            device: { type: "string", description: "设备序列号或 ip[:port]，可选；未提供时使用默认设备。" },
            name: { type: "string", description: "文件名（含扩展名，例如 main.js）。" },
            script: { type: "string", description: "脚本源码内容。" },
          },
          required: ["name", "script"],
        },
      },
      handler: async (args) => {
        const parsed = saveSchema.parse(args);
        const device = resolveDevice(parsed.device, config);
        const target = resolveDevTarget(device, config);
        try {
          const sock = await connections.get(target.host, target.port);
          sock.writeJson("command", { command: "save", name: parsed.name, script: parsed.script });
          return textResult({ success: true, device, name: parsed.name });
        } catch (err) {
          return textResult({ success: false, device, error: (err as Error).message });
        }
      },
    },
  ];
}
