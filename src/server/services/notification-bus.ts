import crypto from 'node:crypto';
import type { NotificationItem } from '../../shared/types.ts';
import type { WsHub } from './ws-hub.ts';

export class NotificationBus {
  private readonly maxItems: number;
  private items: NotificationItem[] = [];
  private wsHub?: WsHub;

  constructor(maxItems = 50, wsHub?: WsHub) {
    this.maxItems = maxItems;
    this.wsHub = wsHub;
  }

  setWsHub(wsHub: WsHub): void {
    this.wsHub = wsHub;
  }

  push(type: string, title: string, message: string): NotificationItem {
    const entry: NotificationItem = {
      id: `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      type,
      title,
      message,
      time: new Date().toISOString(),
    };
    this.items.unshift(entry);
    if (this.items.length > this.maxItems) {
      this.items = this.items.slice(0, this.maxItems);
    }
    this.wsHub?.broadcastAll({ type: 'notification:new', notification: entry });
    return entry;
  }

  list(): NotificationItem[] {
    return this.items;
  }

  clear(): void {
    this.items = [];
  }
}
