import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { ChatMessageEntry } from '../../shared/types.ts';
import type { ServerPaths } from '../lib/server-paths.ts';
import type { ProcessManager } from './process-manager.ts';
import type { WsHub } from './ws-hub.ts';

const MAX_BUFFER_MESSAGES = 300;
const INITIAL_HISTORY_LIMIT = 200;
const MAX_CHAT_LENGTH = 240;
const LOG_READ_BYTES = 512 * 1024;
const OUTBOUND_DEDUP_WINDOW_MS = 3000;

const DEATH_PATTERNS: RegExp[] = [
  /^([A-Za-z0-9_]{1,32})\s+(was slain by|was shot by|was blown up by|was killed by|was pummeled by|was fireballed by|was stung to death|was poked to death|was impaled|was squashed|was roasted|was frozen|was struck by lightning|was obliterated|fell from|fell off|fell out of|fell into|fell while|hit the ground too hard|drowned|burned to death|went up in flames|walked into fire|tried to swim in lava|suffocated in a wall|squished too much|starved to death|died because of|withered away|experienced kinetic energy|discovered the floor was lava|froze to death|went off with a bang)\b/i,
  /^([A-Za-z0-9_]{1,32})\s+(died|blew up)\.?$/i,
];

function stripFormatting(raw: string): string {
  return raw
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/§[0-9a-fklmnor]/gi, '')
    .trim();
}

function buildTimestampFromLog(hhmmss: string | undefined, fallbackIso?: string): string {
  if (!hhmmss) {
    return fallbackIso ?? new Date().toISOString();
  }
  const [hStr, mStr, sStr] = hhmmss.split(':');
  const h = Number.parseInt(hStr, 10);
  const m = Number.parseInt(mStr, 10);
  const s = Number.parseInt(sStr, 10);
  if (
    !Number.isFinite(h) ||
    !Number.isFinite(m) ||
    !Number.isFinite(s) ||
    h > 23 ||
    m > 59 ||
    s > 59
  ) {
    return fallbackIso ?? new Date().toISOString();
  }
  const dt = new Date();
  dt.setHours(h, m, s, 0);
  return dt.toISOString();
}

function extractLogPayload(line: string): { time: string; payload: string } {
  const cleaned = stripFormatting(line);
  if (!cleaned) return { time: new Date().toISOString(), payload: '' };

  // Match [12:34:56] [Server thread/INFO]: message
  // or [2026-12-08 12:34:56] [Server thread/INFO] [minecraft/MinecraftServer]: message
  // or [12:34:56 INFO]: message
  const headerMatch = cleaned.match(
    /^\[(?:\d{4}-\d{2}-\d{2}\s+)?(\d{2}:\d{2}:\d{2})(?:\.\d+)?[^\]]*\](?:\s+\[[^\]]+\](?:\s+\[[^\]]+\])?)?:\s*(.+)$/,
  );
  if (headerMatch) {
    return {
      time: buildTimestampFromLog(headerMatch[1]),
      payload: headerMatch[2].trim(),
    };
  }

  return {
    time: new Date().toISOString(),
    payload: cleaned,
  };
}

export function parseMinecraftChatLine(line: string): ChatMessageEntry | null {
  if (!line) return null;
  if (line.includes('RCON Client') || line.includes('RCON Listener')) {
    return null;
  }

  const { time, payload } = extractLogPayload(line);
  if (!payload) return null;

  // Player chat: optionally prefixed by [Not Secure] in MC 1.19+
  const chatMatch = payload.match(
    /^(?:\[Not Secure\]\s+)?<([A-Za-z0-9_]{1,32})>\s+(.+)$/,
  );
  if (chatMatch) {
    return {
      id: crypto.randomUUID(),
      time,
      kind: 'player',
      sender: chatMatch[1],
      message: chatMatch[2],
      raw: line,
    };
  }

  // Server broadcast / /say output
  const serverSayMatch = payload.match(/^\[(?:Server|Rcon)\]\s+(.+)$/);
  if (serverSayMatch) {
    const body = serverSayMatch[1].trim();
    const webTag = body.match(/^\[Web:([^\]]{1,32})\]\s+(.+)$/);
    if (webTag) {
      return {
        id: crypto.randomUUID(),
        time,
        kind: 'server',
        sender: `Web:${webTag[1]}`,
        message: webTag[2],
        raw: line,
      };
    }
    return {
      id: crypto.randomUUID(),
      time,
      kind: 'server',
      sender: 'Server',
      message: body,
      raw: line,
    };
  }

  // Player join (supports optional IP suffix on legacy Paper: Name[/1.2.3.4:1234] joined the game)
  const joinMatch = payload.match(
    /^([A-Za-z0-9_]{1,32})(?:\[\/[^\]]+\])?\s+joined the game\.?$/,
  );
  if (joinMatch) {
    return {
      id: crypto.randomUUID(),
      time,
      kind: 'join',
      sender: joinMatch[1],
      message: payload,
      raw: line,
    };
  }

  // Player leave
  const leaveMatch = payload.match(
    /^([A-Za-z0-9_]{1,32})\s+left the game\.?$/,
  );
  if (leaveMatch) {
    return {
      id: crypto.randomUUID(),
      time,
      kind: 'leave',
      sender: leaveMatch[1],
      message: payload,
      raw: line,
    };
  }

  // Advancement / Challenge / Goal
  const advMatch = payload.match(
    /^([A-Za-z0-9_]{1,32})\s+has (?:made the advancement|completed the challenge|reached the goal)\s+\[(.+)\]$/,
  );
  if (advMatch) {
    return {
      id: crypto.randomUUID(),
      time,
      kind: 'advancement',
      sender: advMatch[1],
      message: payload,
      raw: line,
    };
  }

  // Death messages
  for (const re of DEATH_PATTERNS) {
    const deathMatch = payload.match(re);
    if (deathMatch) {
      return {
        id: crypto.randomUUID(),
        time,
        kind: 'death',
        sender: deathMatch[1],
        message: payload,
        raw: line,
      };
    }
  }

  return null;
}

export class ChatService {
  private readonly serverPaths: ServerPaths;
  private readonly processManager: ProcessManager;
  private readonly wsHub?: WsHub;

  private readonly buffers = new Map<string, ChatMessageEntry[]>();
  private readonly seededServers = new Set<string>();
  private readonly recentWebOutgoing = new Map<
    string,
    Array<{ sender: string; message: string; at: number }>
  >();

  constructor({
    serverPaths,
    processManager,
    wsHub,
  }: {
    serverPaths: ServerPaths;
    processManager: ProcessManager;
    wsHub?: WsHub;
  }) {
    this.serverPaths = serverPaths;
    this.processManager = processManager;
    this.wsHub = wsHub;
  }

  private pushEntry(serverName: string, entry: ChatMessageEntry): void {
    let list = this.buffers.get(serverName);
    if (!list) {
      list = [];
      this.buffers.set(serverName, list);
    }
    list.push(entry);
    if (list.length > MAX_BUFFER_MESSAGES) {
      list.splice(0, list.length - MAX_BUFFER_MESSAGES);
    }
  }

  private isDuplicateRecentWebEcho(
    serverName: string,
    entry: ChatMessageEntry,
  ): boolean {
    if (entry.kind !== 'server' || !entry.sender?.startsWith('Web:')) {
      return false;
    }
    const recent = this.recentWebOutgoing.get(serverName);
    if (!recent?.length) return false;
    const now = Date.now();
    const filtered = recent.filter(
      (item) => now - item.at < OUTBOUND_DEDUP_WINDOW_MS,
    );
    this.recentWebOutgoing.set(serverName, filtered);
    return filtered.some(
      (item) =>
        item.sender === entry.sender && item.message === entry.message,
    );
  }

  ingestConsoleLine(serverName: string, line: string): ChatMessageEntry | null {
    const entry = parseMinecraftChatLine(line);
    if (!entry) return null;
    if (this.isDuplicateRecentWebEcho(serverName, entry)) {
      return null;
    }
    this.pushEntry(serverName, entry);
    this.wsHub?.broadcastToServer(serverName, {
      type: 'chat:message',
      serverName,
      entry,
    });
    return entry;
  }

  private async seedFromLatestLog(serverName: string): Promise<void> {
    if (this.seededServers.has(serverName)) return;
    this.seededServers.add(serverName);

    const logPath = this.serverPaths.resolveServerFile(
      serverName,
      'logs/latest.log',
    );
    if (!fs.existsSync(logPath)) return;

    try {
      const stat = await fsp.stat(logPath);
      let text: string;
      if (stat.size > LOG_READ_BYTES) {
        const handle = await fsp.open(logPath, 'r');
        try {
          const buf = Buffer.alloc(LOG_READ_BYTES);
          await handle.read(buf, 0, LOG_READ_BYTES, stat.size - LOG_READ_BYTES);
          text = buf.toString('utf8');
        } finally {
          await handle.close();
        }
      } else {
        text = await fsp.readFile(logPath, 'utf8');
      }

      const historical: ChatMessageEntry[] = [];
      for (const rawLine of text.split(/\r?\n/)) {
        const entry = parseMinecraftChatLine(rawLine);
        if (entry) historical.push(entry);
      }

      const seeded = historical.slice(-INITIAL_HISTORY_LIMIT);
      if (!seeded.length) return;

      const existing = this.buffers.get(serverName) ?? [];
      const existingRawSet = new Set(
        existing.map((e) => e.raw || `${e.kind}:${e.sender}:${e.message}`),
      );
      const uniqueHistorical = seeded.filter(
        (e) => !existingRawSet.has(e.raw || `${e.kind}:${e.sender}:${e.message}`),
      );
      const merged = [...uniqueHistorical, ...existing].slice(
        -MAX_BUFFER_MESSAGES,
      );
      this.buffers.set(serverName, merged);
    } catch {
      // Non-fatal history read failure
    }
  }

  async getMessages(
    serverName: string,
    limit = INITIAL_HISTORY_LIMIT,
  ): Promise<ChatMessageEntry[]> {
    this.serverPaths.assertServerName(serverName);
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      const err = new Error('ไม่พบโฟลเดอร์เซิร์ฟเวอร์') as Error & {
        status?: number;
      };
      err.status = 404;
      throw err;
    }

    await this.seedFromLatestLog(serverName);
    const buf = this.buffers.get(serverName) ?? [];
    const safeLimit = Math.min(MAX_BUFFER_MESSAGES, Math.max(1, limit));
    return buf.slice(-safeLimit).map((item) => ({
      id: item.id,
      time: item.time,
      kind: item.kind,
      sender: item.sender,
      message: item.message,
    }));
  }

  async sendChat(
    serverName: string,
    username: string,
    rawMessage: unknown,
  ): Promise<{ entry: ChatMessageEntry; method: 'tellraw' | 'say' }> {
    this.serverPaths.assertServerName(serverName);
    const serverDir = this.serverPaths.resolveServer(serverName);
    if (!fs.existsSync(serverDir)) {
      const err = new Error('ไม่พบโฟลเดอร์เซิร์ฟเวอร์') as Error & {
        status?: number;
      };
      err.status = 404;
      throw err;
    }

    const sanitized = String(rawMessage ?? '')
      .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, MAX_CHAT_LENGTH);
    if (!sanitized) {
      const err = new Error('กรุณาระบุข้อความแชต') as Error & {
        status?: number;
      };
      err.status = 400;
      throw err;
    }

    const status = await this.processManager.getStatus(serverName);
    if (!status.isRunning) {
      const err = new Error(
        'เซิร์ฟเวอร์ต้องออนไลน์อยู่จึงจะส่งข้อความแชตได้',
      ) as Error & { status?: number };
      err.status = 400;
      throw err;
    }

    const safeUser =
      String(username || 'Staff')
        .replace(/[\r\n\0\[\]"]/g, '')
        .trim()
        .slice(0, 32) || 'Staff';

    const tellrawPayload = [
      { text: `[Web:${safeUser}] `, color: 'aqua', bold: true },
      { text: sanitized, color: 'white', bold: false },
    ];
    const tellrawCmd = `tellraw @a ${JSON.stringify(tellrawPayload)}`;
    const sayCmd = `say [Web:${safeUser}] ${sanitized}`;

    let method: 'tellraw' | 'say' = 'tellraw';
    try {
      const res = await this.processManager.sendCommand(serverName, tellrawCmd);
      if (
        res.via === 'rcon' &&
        typeof res.response === 'string' &&
        /Unknown|Expected|Malformed|Can't parse|Syntax|Incorrect argument/i.test(
          res.response,
        )
      ) {
        method = 'say';
        await this.processManager.sendCommand(serverName, sayCmd);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/Unknown|Expected|Malformed|Can't parse|Syntax/i.test(msg)) {
        method = 'say';
        await this.processManager.sendCommand(serverName, sayCmd);
      } else {
        throw err;
      }
    }

    const senderLabel = `Web:${safeUser}`;
    const existingRecent = this.recentWebOutgoing.get(serverName) ?? [];
    existingRecent.push({
      sender: senderLabel,
      message: sanitized,
      at: Date.now(),
    });
    this.recentWebOutgoing.set(serverName, existingRecent.slice(-10));

    const entry: ChatMessageEntry = {
      id: crypto.randomUUID(),
      time: new Date().toISOString(),
      kind: 'server',
      sender: senderLabel,
      message: sanitized,
    };

    this.pushEntry(serverName, entry);
    this.wsHub?.broadcastToServer(serverName, {
      type: 'chat:message',
      serverName,
      entry,
    });

    return { entry, method };
  }

  renameServer(oldName: string, newName: string): void {
    if (this.buffers.has(oldName)) {
      this.buffers.set(newName, this.buffers.get(oldName)!);
      this.buffers.delete(oldName);
    }
    if (this.seededServers.has(oldName)) {
      this.seededServers.add(newName);
      this.seededServers.delete(oldName);
    }
    this.recentWebOutgoing.delete(oldName);
  }

  deleteServer(serverName: string): void {
    this.buffers.delete(serverName);
    this.seededServers.delete(serverName);
    this.recentWebOutgoing.delete(serverName);
  }
}
