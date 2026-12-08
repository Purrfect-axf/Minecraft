import type { WsClientMessage, WsServerMessage } from '../../shared/types.ts';

export type WsConnectionState = 'open' | 'reconnecting' | 'closed';

export interface DashboardWsClientOptions {
  onStateChange: (state: WsConnectionState) => void;
  onMessage: (msg: WsServerMessage) => void;
}

export class DashboardWsClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private attempt = 0;
  private closedManually = false;
  private activeServer: string | null = null;
  private activeNode = 'local';
  private readonly options: DashboardWsClientOptions;

  constructor(options: DashboardWsClientOptions) {
    this.options = options;
  }

  connect(): void {
    this.closedManually = false;
    this.clearTimers();

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs =
      this.activeNode && this.activeNode !== 'local'
        ? `?node=${encodeURIComponent(this.activeNode)}`
        : '';
    const wsUrl = `${protocol}//${window.location.host}/ws${qs}`;

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.attempt = 0;
        this.options.onStateChange('open');
        if (this.activeServer) {
          this.send({ type: 'subscribe', serverName: this.activeServer });
        }
        this.startPing();
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        try {
          const parsed = JSON.parse(String(event.data)) as WsServerMessage;
          this.options.onMessage(parsed);
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.stopPing();
        this.ws = null;
        if (this.closedManually) {
          this.options.onStateChange('closed');
          return;
        }
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        // Triggered before onclose
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  reconnectNow(): void {
    this.attempt = 0;
    this.disconnect(false);
    this.connect();
  }

  disconnect(manual = true): void {
    this.closedManually = manual;
    this.clearTimers();
    if (this.ws) {
      const stale = this.ws;
      this.ws = null;
      try {
        stale.close();
      } catch {
        // Ignore close errors
      }
    }
    this.options.onStateChange(manual ? 'closed' : 'reconnecting');
  }

  setActiveNode(nodeId: string, reconnect = true): void {
    const clean = String(nodeId || '').trim();
    const next = clean && clean !== 'local' ? clean : 'local';
    if (this.activeNode === next) return;
    this.activeNode = next;
    this.activeServer = null;
    if (reconnect) {
      this.reconnectNow();
    }
  }

  setActiveServer(serverName: string | null): void {
    const prev = this.activeServer;
    if (prev && prev !== serverName) {
      this.send({ type: 'unsubscribe', serverName: prev });
    }
    this.activeServer = serverName;
    if (serverName) {
      this.send({ type: 'subscribe', serverName });
    }
  }

  send(msg: WsClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.send({ type: 'ping' });
    }, 25_000);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.options.onStateChange(this.attempt >= 5 ? 'closed' : 'reconnecting');
    const delayMs = Math.min(10_000, 500 * Math.pow(2, this.attempt));
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      if (!this.closedManually) {
        this.connect();
      }
    }, delayMs);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPing();
  }
}
