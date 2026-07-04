import { z } from "zod";
import AdmZip from "adm-zip";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import type { AppConfig } from "../lib/config.js";
import { buildCommandEnv, getAdbBinary } from "../lib/config.js";
import { runExecFile } from "../lib/command.js";
import { resolveDevice, resolveDevTarget } from "../lib/device.js";
import type { RegisteredTool } from "../lib/mcp.js";
import { textResult } from "../lib/mcp.js";
import type { ConnectionManager } from "../lib/connectionManager.js";
import type { SessionStore } from "../lib/sessionStore.js";
import { docsHint } from "./docsTools.js";

const runProjectSchema = z.object({
  device: z.string().optional(),
  name: z.string().optional(),
  projectPath: z.string().min(1),
});

// Directories that are never useful on-device and can be huge (node_modules,
// build output, VCS, IDE metadata). AutoJs6's ProjectConfig has no `ignore`
// field, so we apply our own denylist here.
const DEFAULT_EXCLUDED_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "build",
  "dist",
  "out",
  ".idea",
  ".vscode",
  ".gradle",
  "gradle",
  ".DS_Store",
]);

// Hard ceiling on the packed zip size. The DevPlugin protocol loads the whole
// payload into a Java byte[] and unzips in memory; a 42 MB zip blew the device
// heap (OutOfMemoryError in JsonSocket.onMessage). 16 MB is a safe budget that
// still covers any reasonable script-only project.
const MAX_ZIP_BYTES = 16 * 1024 * 1024;

interface IgnoreRules {
  dirs: Set<string>;
  files: Set<string>;
}

function readProjectIgnore(projectDir: string): IgnoreRules {
  const rules: IgnoreRules = { dirs: new Set(), files: new Set() };
  const cfgPath = path.join(projectDir, "project.json");
  if (!existsSync(cfgPath)) {
    return rules;
  }
  try {
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
    // Accept either `ignore` (glob-style list used by some tooling) or
    // `ignored` — both as arrays of strings. We only honor exact segment
    // matches here (e.g. "web", "node_modules"); full glob support is overkill
    // and most users only need directory exclusions.
    const raw = (cfg.ignore ?? cfg.ignored) as unknown;
    if (!Array.isArray(raw)) {
      return rules;
    }
    for (const entry of raw) {
      if (typeof entry !== "string") continue;
      const clean = entry.replace(/^[/\\]+|[/\\]+$/g, "");
      if (!clean) continue;
      const base = clean.split(/[/\\]/)[0]!;
      rules.dirs.add(base);
      rules.files.add(base);
    }
  } catch {
    // ignore malformed project.json
  }
  return rules;
}

function isExcluded(name: string, isDir: boolean, ignore: IgnoreRules): boolean {
  if (DEFAULT_EXCLUDED_DIRS.has(name)) return true;
  if (isDir && ignore.dirs.has(name)) return true;
  if (!isDir && ignore.files.has(name)) return true;
  // skip obvious junk files
  if (!isDir && (name.endsWith(".log") || name === ".DS_Store")) return true;
  return false;
}

function zipDirectory(dir: string): Buffer {
  const root = path.resolve(dir);
  const ignore = readProjectIgnore(root);
  const zip = new AdmZip();
  let totalFiles = 0;

  const walk = (abs: string, rel: string) => {
    for (const entry of readdirSync(abs)) {
      const full = path.join(abs, entry);
      const relPath = rel ? `${rel}/${entry}` : entry;
      const st = statSync(full);
      if (isExcluded(entry, st.isDirectory(), ignore)) {
        continue;
      }
      if (st.isDirectory()) {
        walk(full, relPath);
      } else {
        zip.addLocalFile(full, rel);
        totalFiles += 1;
      }
    }
  };
  walk(root, "");

  if (totalFiles === 0) {
    throw new Error(
      "No files were packed (everything was excluded by default denylist or project.json ignore). " +
        "Refusing to send an empty zip.",
    );
  }

  const buf = zip.toBuffer();
  if (buf.length > MAX_ZIP_BYTES) {
    throw new Error(
      `Packed zip is ${buf.length} bytes which exceeds the ${MAX_ZIP_BYTES} byte safety limit. ` +
        "Exclude large assets (web/, node_modules/, binaries) via project.json \"ignore\" or trim the project.",
    );
  }
  return buf;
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
          "把本地 AutoJs6 项目目录打成 zip 并通过 DevPlugin bytes_command 发到设备运行。返回 sessionId 用于 read_logs。" + docsHint,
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
