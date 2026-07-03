import type { AppConfig } from "./config.js";

export function resolveDevice(device: string | undefined, config: AppConfig): string {
  const resolved = device || config.defaultDevice;

  if (!resolved) {
    throw new Error("Missing device. Please provide device or configure AUTOJS6_DEFAULT_DEVICE.");
  }

  return resolved;
}

/**
 * Decide where the AutoJs6 DevPlugin (TCP 7347) is reachable for a given device.
 *
 * - WiFi devices given as `ip` or `ip:adbport` (e.g. `192.168.1.100:5555`) →
 *   connect directly to `<ip>:7347` on the device's network.
 * - Local/emulator/usb-serial devices (e.g. `emulator-5554`, `1234567890abcdef`,
 *   `127.0.0.1:5555`) → require `adb forward tcp:<port> tcp:<port>` first; the
 *   caller should ensure the forward exists, then connect to `127.0.0.1:<port>`.
 */
export interface DevTarget {
  host: string;
  port: number;
  needsForward: boolean;
}

export function resolveDevTarget(device: string, config: AppConfig): DevTarget {
  const port = config.port;

  // `192.168.1.100` or `192.168.1.100:5555` → direct wifi to <ip>:<port>
  const wifiMatch = device.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::\d+)?$/);
  if (wifiMatch && !device.startsWith("127.0.0.1") && !device.startsWith("0.0.0.0")) {
    return { host: wifiMatch[1]!, port, needsForward: false };
  }

  // everything else (emulator-*, serials, 127.0.0.1:*, localhost) → forward to local
  return { host: "127.0.0.1", port, needsForward: true };
}
