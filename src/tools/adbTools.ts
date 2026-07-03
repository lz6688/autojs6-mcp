import { z } from "zod";
import type { AppConfig } from "../lib/config.js";
import { buildCommandEnv, getAdbBinary } from "../lib/config.js";
import { runExecFile, runShellCommand } from "../lib/command.js";
import type { RegisteredTool } from "../lib/mcp.js";
import { textResult } from "../lib/mcp.js";

const connectSchema = z.object({
  address: z.string().min(1),
});

const adbCommandSchema = z.object({
  command: z.string().min(1),
});

const forwardSchema = z.object({
  device: z.string().optional(),
  port: z.number().int().min(1).max(65535).optional(),
});

export function createAdbTools(config: AppConfig): RegisteredTool[] {
  return [
    {
      definition: {
        name: "connect_device",
        description: "连接远程 ADB 设备，例如 192.168.1.100:5555。",
        inputSchema: {
          type: "object",
          properties: {
            address: { type: "string", description: "远程设备地址，通常为 ip:port。" },
          },
          required: ["address"],
        },
      },
      handler: async (args) => {
        const parsed = connectSchema.parse(args);
        const env = buildCommandEnv(config);
        const result = await runExecFile(getAdbBinary(config), ["connect", parsed.address], env);

        return textResult({
          success: result.exitCode === 0,
          address: parsed.address,
          ...result,
        });
      },
    },
    {
      definition: {
        name: "list_devices",
        description: "获取当前 ADB 设备列表。",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      handler: async () => {
        const env = buildCommandEnv(config);
        const result = await runExecFile(getAdbBinary(config), ["devices"], env);

        return textResult({
          success: result.exitCode === 0,
          devices: parseDevicesOutput(result.stdout),
          raw: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
        });
      },
    },
    {
      definition: {
        name: "adb_command",
        description: "执行任意 ADB 命令字符串。",
        inputSchema: {
          type: "object",
          properties: {
            command: { type: "string", description: "完整命令字符串，例如 adb devices。" },
          },
          required: ["command"],
        },
      },
      handler: async (args) => {
        const parsed = adbCommandSchema.parse(args);
        const env = buildCommandEnv(config);
        const command = rewriteAdbCommand(parsed.command, config);
        const result = await runShellCommand(command, env);

        return textResult({
          success: result.exitCode === 0,
          ...result,
        });
      },
    },
    {
      definition: {
        name: "forward_port",
        description:
          "为 USB/模拟器设备建立 ADB 端口转发 tcp:port -> tcp:port，使 PC 可通过 127.0.0.1:port 连到设备上的 AutoJs6 DevPlugin（默认端口 7347）。",
        inputSchema: {
          type: "object",
          properties: {
            device: { type: "string", description: "设备序列号或地址，可选；未提供时使用默认设备。" },
            port: { type: "number", description: "转发的端口，默认 7347。" },
          },
        },
      },
      handler: async (args) => {
        const parsed = forwardSchema.parse(args);
        const port = parsed.port ?? config.port;
        const env = buildCommandEnv(config);
        const adb = getAdbBinary(config);
        const device = parsed.device || config.defaultDevice;

        const fwdArgs = device ? ["-s", device, "forward", `tcp:${port}`, `tcp:${port}`] : ["forward", `tcp:${port}`, `tcp:${port}`];
        const result = await runExecFile(adb, fwdArgs, env);

        return textResult({
          success: result.exitCode === 0,
          device: device ?? "(default)",
          localAddress: `127.0.0.1:${port}`,
          ...result,
        });
      },
    },
  ];
}

function parseDevicesOutput(stdout: string) {
  return stdout
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [serial, state] = line.split(/\s+/);
      return { serial, state };
    });
}

function rewriteAdbCommand(command: string, config: AppConfig) {
  if (!config.adbPath) {
    return command;
  }
  return command.replace(/^adb\b/i, `"${config.adbPath}"`);
}
