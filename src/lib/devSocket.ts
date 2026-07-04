import net from "node:net";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";

/**
 * AutoJs6 DevPlugin wire protocol (verified from AutoJs6 source).
 *
 * Frame: [ 8-byte big-endian header ][ payload ]
 *   header = int32 dataLength + int32 dataType
 *   dataType: 1 = JSON (UTF-8), 2 = BYTES (raw)
 *
 * JSON payload shape: { "type": "...", "data": { ... } }
 * Commands are routed on `data.command`.
 *
 * Device pushes:
 *   - { type: "hello", data: { device_name, app_version, app_version_code, device_id } }
 *   - { type: "log",   data: { log: "..." } }   (no per-script id; multiplexed)
 *
 * PC sends:
 *   - { type: "command", data: { command: "run"|"stop"|"stopAll"|"save", id, name, script } }
 *   - bytes_command: a JSON frame { type: "bytes_command", data: { command, id, name, md5 } }
 *     followed by a BYTES frame whose payload is the zip; md5 = md5hex(id) per device side.
 */

export const HEADER_SIZE = 8;
export const TYPE_JSON = 1;
export const TYPE_BYTES = 2;

export interface HelloInfo {
  deviceName?: string;
  appVersion?: string;
  appVersionCode?: number;
  deviceId?: string;
  raw: Record<string, unknown>;
}

export type DevSocketEvents = {
  hello: (info: HelloInfo) => void;
  log: (line: string) => void;
  close: () => void;
  error: (err: Error) => void;
};

export class DevSocket extends EventEmitter {
  private sock: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private closed = false;

  on<E extends keyof DevSocketEvents>(event: E, listener: DevSocketEvents[E]): this {
    return super.on(event, listener as (...args: unknown[]) => void);
  }

  emit<E extends keyof DevSocketEvents>(event: E, ...args: Parameters<DevSocketEvents[E]>): boolean {
    return super.emit(event, ...args);
  }

  async connect(host: string, port: number, timeoutMs: number): Promise<HelloInfo> {
    return await new Promise<HelloInfo>((resolve, reject) => {
      const sock = net.createConnection({ host, port });
      this.sock = sock;

      const onHello = (info: HelloInfo) => {
        cleanup();
        resolve(info);
      };

      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };

      const onTimeout = () => {
        cleanup();
        sock.destroy();
        reject(new Error(`DevPlugin connect/handshake timeout after ${timeoutMs}ms`));
      };

      const cleanup = () => {
        clearTimeout(timer);
        this.off("hello", onHello);
        this.off("error", onError);
      };

      const timer = setTimeout(onTimeout, timeoutMs);

      this.once("hello", onHello);
      this.once("error", onError);

      sock.on("connect", () => {
        // begin reading frames
      });

      sock.on("data", (chunk: Buffer) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.tryConsumeFrames();
      });

      sock.on("error", (err: Error) => {
        if (!this.closed) {
          this.emit("error", err);
        }
      });

      sock.on("close", () => {
        this.closed = true;
        this.emit("close");
      });
    });
  }

  private tryConsumeFrames(): void {
    while (this.buffer.length >= HEADER_SIZE) {
      const dataLength = this.buffer.readInt32BE(0);
      const dataType = this.buffer.readInt32BE(4);

      if (dataLength < 0) {
        this.emit("error", new Error(`Invalid frame dataLength: ${dataLength}`));
        this.destroy();
        return;
      }

      const total = HEADER_SIZE + dataLength;
      if (this.buffer.length < total) {
        // wait for more bytes
        return;
      }

      const payload = this.buffer.subarray(HEADER_SIZE, total);
      this.buffer = this.buffer.subarray(total);

      if (dataType === TYPE_JSON) {
        this.handleJsonFrame(payload.toString("utf8"));
      } else if (dataType === TYPE_BYTES) {
        // PC side does not currently expect inbound BYTES frames; ignore.
      } else {
        this.emit("error", new Error(`Unknown frame dataType: ${dataType}`));
        this.destroy();
        return;
      }
    }
  }

  private handleJsonFrame(text: string): void {
    let parsed: { type?: string; data?: Record<string, unknown> };
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      this.emit("error", new Error(`Failed to parse JSON frame: ${(err as Error).message}`));
      return;
    }

    const type = parsed.type;
    const data = parsed.data ?? {};

    if (type === "hello") {
      this.emit("hello", {
        deviceName: typeof data.device_name === "string" ? data.device_name : undefined,
        appVersion: typeof data.app_version === "string" ? data.app_version : undefined,
        appVersionCode: typeof data.app_version_code === "number" ? data.app_version_code : undefined,
        deviceId: typeof data.device_id === "string" ? data.device_id : undefined,
        raw: data,
      });
      return;
    }

    if (type === "log") {
      const line = typeof data.log === "string" ? data.log : JSON.stringify(data);
      this.emit("log", line);
      return;
    }

    // Other types (e.g. responses) are not currently acted upon.
  }

  writeJson(type: string, data: Record<string, unknown>): void {
    if (!this.sock || this.closed) {
      throw new Error("DevSocket is not connected");
    }
    const body = Buffer.from(JSON.stringify({ type, data }), "utf8");
    const header = Buffer.alloc(HEADER_SIZE);
    header.writeInt32BE(body.length, 0);
    header.writeInt32BE(TYPE_JSON, 4);
    this.sock.write(header);
    this.sock.write(body);
  }

  /**
   * Send a bytes_command: a JSON frame carrying the command metadata (with md5 of
   * the zip payload), followed by a BYTES frame carrying the zip payload.
   *
   * The device side (JsonSocketServer.onSocketData) reads `md5` from the TOP
   * LEVEL of the JSON frame (obj["md5"]), and matches it against the md5 of the
   * raw bytes payload (bytes.md5().hex()). So:
   *   - md5 MUST be at the top level (not nested under data)
   *   - md5 MUST be md5(zipBytes), not md5(id)
   * Otherwise the device throws NPE on obj["md5"].asString, or the bytes frame
   * never matches a pending command and the project never launches.
   */
  writeBytesCommand(data: Record<string, unknown>, zip: Buffer): void {
    if (!this.sock || this.closed) {
      throw new Error("DevSocket is not connected");
    }
    const md5 = crypto.createHash("md5").update(zip).digest("hex");
    const metaJson = Buffer.from(
      JSON.stringify({ type: "bytes_command", md5, data: { ...data } }),
      "utf8",
    );

    const metaHeader = Buffer.alloc(HEADER_SIZE);
    metaHeader.writeInt32BE(metaJson.length, 0);
    metaHeader.writeInt32BE(TYPE_JSON, 4);

    const bytesHeader = Buffer.alloc(HEADER_SIZE);
    bytesHeader.writeInt32BE(zip.length, 0);
    bytesHeader.writeInt32BE(TYPE_BYTES, 4);

    this.sock.write(metaHeader);
    this.sock.write(metaJson);
    this.sock.write(bytesHeader);
    this.sock.write(zip);
  }

  isClosed(): boolean {
    return this.closed;
  }

  destroy(): void {
    this.closed = true;
    this.sock?.destroy();
    this.sock = null;
  }
}
