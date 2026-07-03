export interface LogEntry {
  offset: number;
  message: string;
  timestamp: string;
}

export interface RunSession {
  sessionId: string;
  device: string;
  name?: string;
  host: string;
  port: number;
  script?: string;
  status: "running" | "stopped";
  createdAt: string;
  logs: LogEntry[];
}

export class SessionStore {
  private readonly sessions = new Map<string, RunSession>();
  private seed = 0;

  newSessionId(): string {
    this.seed += 1;
    return `run-${new Date().toISOString().replace(/[:.]/g, "-")}-${this.seed}`;
  }

  create(params: {
    sessionId: string;
    device: string;
    name?: string;
    host: string;
    port: number;
    script?: string;
  }): RunSession {
    const session: RunSession = {
      sessionId: params.sessionId,
      device: params.device,
      name: params.name,
      host: params.host,
      port: params.port,
      script: params.script,
      status: "running",
      createdAt: new Date().toISOString(),
      logs: [],
    };
    this.sessions.set(params.sessionId, session);
    return session;
  }

  appendLog(sessionId: string, line: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    const parts = line.split(/\r?\n/).filter((s) => s.length > 0);
    for (const part of parts) {
      session.logs.push({
        offset: session.logs.length,
        message: part,
        timestamp: new Date().toISOString(),
      });
    }
  }

  get(sessionId: string): RunSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Unknown session: ${sessionId}`);
    }
    return session;
  }

  markStopped(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.status = "stopped";
    }
  }

  readLogs(sessionId: string, fromOffset = 0, limit = 200) {
    const session = this.get(sessionId);
    const entries = session.logs.filter((e) => e.offset >= fromOffset).slice(0, limit);
    const nextOffset = entries.length > 0 ? entries[entries.length - 1]!.offset + 1 : fromOffset;
    return { session, entries, nextOffset };
  }
}
