import path from "node:path";

export interface AppConfig {
  host?: string;
  port: number;
  adbPath?: string;
  defaultDevice?: string;
  connectTimeoutMs: number;
}

export function loadConfig(): AppConfig {
  return {
    host: process.env.AUTOJS6_HOST || undefined,
    port: parseInt(process.env.AUTOJS6_PORT || "7347", 10),
    adbPath: process.env.AUTOJS6_ADB_PATH || undefined,
    defaultDevice: process.env.AUTOJS6_DEFAULT_DEVICE || undefined,
    connectTimeoutMs: parseInt(process.env.AUTOJS6_CONNECT_TIMEOUT_MS || "6400", 10),
  };
}

export function buildCommandEnv(config: AppConfig): NodeJS.ProcessEnv {
  if (!config.adbPath) {
    return { ...process.env };
  }

  const adbDir = path.dirname(config.adbPath);
  const currentPath = process.env.PATH || "";

  return {
    ...process.env,
    PATH: currentPath ? `${adbDir}${path.delimiter}${currentPath}` : adbDir,
  };
}

export function getAdbBinary(config: AppConfig): string {
  return config.adbPath || "adb";
}
