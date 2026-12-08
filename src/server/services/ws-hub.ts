import type { ServerWebSocket } from 'bun';
import type { WsClientMessage, WsServerMessage } from '../../shared/types.ts';

export interface WsClientData {
  username: string;
  role: string;
  subscriptions: Set<string>;
  proxyNodeId?: string;
  upstreamWs?: WebSocket;
  pendingMessages?: Array<string | Buffer>;
  proxyClosed?: boolean;
}

export class WsHub {
  private readonly clients = new Set<ServerWebSocket<WsClientData>>();
  private readonly pendingLines = new Map<string, string[]>();
  private batchTimer: ReturnType<typeof setInterval> | null = null;
  private getReplayFn?: (serverName: string, limit: number) => Promise<string[]>;

  constructor({ batchIntervalMs = 50 }: { batchIntervalMs?: number } = {}) {
    if (batchIntervalMs > 0) {
      this.batchTimer = setInterval(() => this.flushConsoleBatches(), batchIntervalMs);
      if (typeof this.batchTimer.unref === 'function') {
        this.batchTimer.unref();
      }
    }
  }

  setReplayProvider(fn: (serverName: string, limit: number) => Promise<string[]>): void {
    this.getReplayFn = fn;
  }

  onOpen(ws: ServerWebSocket<WsClientData>): void {
    this.clients.add(ws);
  }

  onClose(ws: ServerWebSocket<WsClientData>): void {
    this.clients.delete(ws);
    ws.data?.subscriptions?.clear();
  }

  async onMessage(ws: ServerWebSocket<WsClientData>, raw: string | Buffer): Promise<void> {
    let msg: WsClientMessage;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')) as WsClientMessage;
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      this.sendTo(ws, { type: 'pong', ts: Date.now() });
      return;
    }

    if (msg.type === 'subscribe' && typeof msg.serverName === 'string' && msg.serverName) {
      if (!/^[a-zA-Z0-9_-]+$/.test(msg.serverName)) return;
      ws.data.subscriptions.add(msg.serverName);
      this.sendTo(ws, { type: 'subscribed', serverName: msg.serverName });
      if (this.getReplayFn) {
        try {
          const lines = await this.getReplayFn(msg.serverName, 500);
          this.sendTo(ws, {
            type: 'console:replay',
            serverName: msg.serverName,
            lines,
          });
        } catch {
          // Ignore replay failure
        }
      }
      return;
    }

    if (msg.type === 'unsubscribe' && typeof msg.serverName === 'string') {
      ws.data.subscriptions.delete(msg.serverName);
    }
  }

  queueConsoleLine(serverName: string, line: string): void {
    if (!this.pendingLines.has(serverName)) {
      this.pendingLines.set(serverName, []);
    }
    this.pendingLines.get(serverName)!.push(line);
  }

  flushConsoleBatches(): void {
    if (this.pendingLines.size === 0) return;
    const nowIso = new Date().toISOString();
    for (const [serverName, lines] of this.pendingLines.entries()) {
      if (lines.length === 0) continue;
      this.pendingLines.set(serverName, []);
      this.broadcastToServer(serverName, {
        type: 'console:lines',
        serverName,
        lines,
        time: nowIso,
      });
    }
    this.pendingLines.clear();
  }

  sendTo(ws: ServerWebSocket<WsClientData>, payload: WsServerMessage): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      this.clients.delete(ws);
    }
  }

  broadcastAll(payload: WsServerMessage): void {
    const encoded = JSON.stringify(payload);
    for (const ws of this.clients) {
      try {
        ws.send(encoded);
      } catch {
        this.clients.delete(ws);
      }
    }
  }

  broadcastToRole(role: string, payload: WsServerMessage): void {
    const encoded = JSON.stringify(payload);
    for (const ws of this.clients) {
      if (ws.data?.role !== role) continue;
      try {
        ws.send(encoded);
      } catch {
        this.clients.delete(ws);
      }
    }
  }

  broadcastToServer(serverName: string, payload: WsServerMessage): void {
    const encoded = JSON.stringify(payload);
    for (const ws of this.clients) {
      if (!ws.data?.subscriptions?.has(serverName)) continue;
      try {
        ws.send(encoded);
      } catch {
        this.clients.delete(ws);
      }
    }
  }

  disconnectUser(username: string): number {
    const target = String(username || '').trim().toLowerCase();
    if (!target) return 0;
    let disconnected = 0;
    for (const ws of [...this.clients]) {
      if ((ws.data?.username || '').toLowerCase() !== target) continue;
      disconnected += 1;
      this.clients.delete(ws);
      ws.data?.subscriptions?.clear();
      try {
        ws.close(4001, 'Session revoked');
      } catch {
        // Ignore already closed sockets
      }
    }
    return disconnected;
  }

  clientCount(): number {
    return this.clients.size;
  }

  closeAll(): void {
    if (this.batchTimer) {
      clearInterval(this.batchTimer);
      this.batchTimer = null;
    }
    this.flushConsoleBatches();
    for (const ws of this.clients) {
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        // Ignore already closed sockets
      }
    }
    this.clients.clear();
  }
}
