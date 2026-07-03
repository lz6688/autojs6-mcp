import type { AppConfig } from "./config.js";
import { DevSocket, type HelloInfo } from "./devSocket.js";

/**
 * Pool of DevSocket connections keyed by `host:port`.
 *
 * AutoJs6's DevPlugin server accepts one PC connection at a time per listening
 * socket. We keep a long-lived connection per target so that logs keep streaming
 * back across multiple run_script / read_logs calls. Reconnect on close.
 */
export class ConnectionManager {
  private readonly connections = new Map<string, DevSocket>();
  private readonly helloInfos = new Map<string, HelloInfo>();
  private readonly logListeners = new Map<string, (line: string) => void>();

  constructor(private readonly config: AppConfig) {}

  private key(host: string, port: number): string {
    return `${host}:${port}`;
  }

  async get(host: string, port: number): Promise<DevSocket> {
    const k = this.key(host, port);
    const existing = this.connections.get(k);
    if (existing && !existing.isClosed()) {
      return existing;
    }
    return await this.open(host, port, k);
  }

  private async open(host: string, port: number, k: string): Promise<DevSocket> {
    const sock = new DevSocket();
    sock.on("log", (line) => {
      const listener = this.logListeners.get(k);
      if (listener) {
        listener(line);
      }
    });
    sock.on("close", () => {
      this.connections.delete(k);
    });
    sock.on("error", () => {
      // swallowed; callers see rejection via connect() promise or closed socket
    });

    const hello = await sock.connect(host, port, this.config.connectTimeoutMs);
    this.connections.set(k, sock);
    this.helloInfos.set(k, hello);
    return sock;
  }

  setLogListener(host: string, port: number, listener: (line: string) => void): void {
    this.logListeners.set(this.key(host, port), listener);
  }

  getHello(host: string, port: number): HelloInfo | undefined {
    return this.helloInfos.get(this.key(host, port));
  }

  async closeAll(): Promise<void> {
    for (const sock of this.connections.values()) {
      sock.destroy();
    }
    this.connections.clear();
    this.logListeners.clear();
  }
}
