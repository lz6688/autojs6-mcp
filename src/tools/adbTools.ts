import { z } from "zod";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { AppConfig } from "../lib/config.js";
import { buildCommandEnv, getAdbBinary } from "../lib/config.js";
import { runExecFile, runShellCommand } from "../lib/command.js";
import { resolveDevice } from "../lib/device.js";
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

const pushDirectorySchema = z.object({
  device: z.string().optional(),
  localPath: z.string().min(1),
  remotePath: z.string().min(1),
  exclude: z.array(z.string()).optional(),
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
    {
      definition: {
        name: "push_directory",
        description:
          "把本地目录递归 push 到设备，自动 mkdir -p 远程父目录，逐文件上传以避免 `adb push dir dir/` 在目标已存在时嵌套成 dir/dir/ 的坑。返回每个文件的 push 结果。",
        inputSchema: {
          type: "object",
          properties: {
            device: { type: "string", description: "设备序列号或 ip[:port]，可选；未提供时使用默认设备。" },
            localPath: { type: "string", description: "本地目录绝对路径。" },
            remotePath: { type: "string", description: "设备上目标目录绝对路径（如 /sdcard/my_proj/）。" },
            exclude: {
              type: "array",
              items: { type: "string" },
              description: "要跳过的顶层子目录/文件名（如 [\"node_modules\",\"web\"]），可选。",
            },
          },
          required: ["localPath", "remotePath"],
        },
      },
      handler: async (args) => {
        const parsed = pushDirectorySchema.parse(args);
        const device = resolveDevice(parsed.device, config);
        const env = buildCommandEnv(config);
        const adb = getAdbBinary(config);
        const excludeSet = new Set(parsed.exclude ?? []);

        const localRoot = path.resolve(parsed.localPath);
        const remoteRoot = parsed.remotePath.replace(/\/+$/, "");

        // Collect (relPosixPath, absLocalPath) for every file to push.
        const files: { rel: string; abs: string }[] = [];
        const walk = (abs: string, rel: string) => {
          for (const entry of readdirSync(abs)) {
            if (excludeSet.has(entry)) continue;
            const full = path.join(abs, entry);
            const relPath = rel ? `${rel}/${entry}` : entry;
            const st = statSync(full);
            if (st.isDirectory()) {
              walk(full, relPath);
            } else if (st.isFile()) {
              files.push({ rel: relPath.split(path.sep).join("/"), abs: full });
            }
          }
        };
        try {
          walk(localRoot, "");
        } catch (err) {
          return textResult({ success: false, error: `Failed to walk ${localRoot}: ${(err as Error).message}` });
        }

        if (files.length === 0) {
          return textResult({ success: false, error: `No files found under ${localRoot}` });
        }

        // Ensure the remote root exists. mkdir -p is idempotent and safe.
        await runExecFile(adb, ["-s", device, "shell", "mkdir", "-p", remoteRoot], env);

        const results: { rel: string; remote: string; ok: boolean; bytes: number; error?: string }[] = [];
        let okCount = 0;
        for (const f of files) {
          const remoteFile = `${remoteRoot}/${f.rel}`;
          // Ensure parent dir exists for nested files.
          const slash = remoteFile.lastIndexOf("/");
          if (slash > remoteRoot.length) {
            const parent = remoteFile.slice(0, slash);
            await runExecFile(adb, ["-s", device, "shell", "mkdir", "-p", parent], env);
          }
          const r = await runExecFile(adb, ["-s", device, "push", f.abs, remoteFile], env);
          const ok = r.exitCode === 0;
          if (ok) okCount += 1;
          let bytes = 0;
          try {
            bytes = statSync(f.abs).size;
          } catch {
            /* ignore */
          }
          results.push({ rel: f.rel, remote: remoteFile, ok, bytes, error: ok ? undefined : r.stderr.trim() || r.stdout.trim() });
        }

        return textResult({
          success: okCount === files.length,
          device,
          localPath: localRoot,
          remotePath: remoteRoot,
          totalFiles: files.length,
          pushedFiles: okCount,
          results,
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
