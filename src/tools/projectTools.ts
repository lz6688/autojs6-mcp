import { z } from "zod";
import AdmZip from "adm-zip";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { AppConfig } from "../lib/config.js";
import { buildCommandEnv, getAdbBinary } from "../lib/config.js";
import { runExecFile } from "../lib/command.js";
import { resolveDevice, resolveDevTarget } from "../lib/device.js";
import type { RegisteredTool } from "../lib/mcp.js";
import { textResult } from "../lib/mcp.js";
import type { ConnectionManager } from "../lib/connectionManager.js";
import type { SessionStore } from "../lib/sessionStore.js";

const runProjectSchema = z.object({
  device: z.string().optional(),
  name: z.string().optional(),
  projectPath: z.string().min(1),
});

function zipDirectory(dir: string): Buffer {
  const zip = new AdmZip();
  const root = path.resolve(dir);
  const entries: string[] = [];
  const walk = (abs: string, rel: string) => {
    for (const entry of readdirSync(abs)) {
      const full = path.join(abs, entry);
      const relPath = rel ? `${rel}/${entry}` : entry;
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full, relPath);
      } else {
        entries.push(relPath);
        zip.addLocalFile(full, rel);
      }
    }
  };
  walk(root, "");
  return zip.toBuffer();
}

export function createProjectTools(
  config: AppConfig,
  connections: ConnectionManager,
  sessions: SessionStore,
): RegisteredTool[] {
  return [
    {
      definition: {
        name: "run_project",
        description:
          "把本地 AutoJs6 项目目录打成 zip 并通过 DevPlugin bytes_command 发到设备运行。返回 sessionId 用于 read_logs。",
        inputSchema: {
          type: "object",
          properties: {
            device: { type: "string", description: "设备序列号或 ip[:port]，可选；未提供时使用默认设备。" },
            name: { type: "string", description: "项目名，可选。" },
            projectPath: { type: "string", description: "本地项目根目录的绝对路径。" },
          },
          required: ["projectPath"],
        },
      },
      handler: async (args) => {
        const parsed = runProjectSchema.parse(args);
        const device = resolveDevice(parsed.device, config);
        const target = resolveDevTarget(device, config);

        if (target.needsForward) {
          const env = buildCommandEnv(config);
          const adb = getAdbBinary(config);
          await runExecFile(adb, ["-s", device, "forward", `tcp:${target.port}`, `tcp:${target.port}`], env);
        }

        let zip: Buffer;
        try {
          zip = zipDirectory(parsed.projectPath);
        } catch (err) {
          return textResult({ success: false, error: `Failed to zip project: ${(err as Error).message}` });
        }

        try {
          const sock = await connections.get(target.host, target.port);
          const sessionId = sessions.newSessionId();
          sessions.create({ sessionId, device, name: parsed.name, host: target.host, port: target.port });
          connections.setLogListener(target.host, target.port, (line) => sessions.appendLog(sessionId, line));

          sock.writeBytesCommand(
            { command: "run_project", id: sessionId, name: parsed.name ?? `project-${sessionId}` },
            zip,
          );

          return textResult({
            success: true,
            sessionId,
            device,
            host: target.host,
            port: target.port,
            zipSize: zip.length,
          });
        } catch (err) {
          return textResult({
            success: false,
            device,
            error: (err as Error).message,
            hint: "请确认 AutoJs6 App 已开启「远程服务 / Remote」开关。",
          });
        }
      },
    },
  ];
}
