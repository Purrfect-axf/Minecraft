import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ServerPaths } from '../src/server/lib/server-paths.ts';
import { RconService } from '../src/server/services/rcon-service.ts';

function encodeRconPacket(id: number, type: number, body: string): Buffer {
  const payload = Buffer.from(body, 'utf8');
  const size = 4 + 4 + payload.length + 2;
  const buf = Buffer.alloc(4 + size);
  buf.writeInt32LE(size, 0);
  buf.writeInt32LE(id, 4);
  buf.writeInt32LE(type, 8);
  payload.copy(buf, 12);
  buf.writeUInt16LE(0, 12 + payload.length);
  return buf;
}

describe('RconService ECONNRESET resilience (real TCP socket)', () => {
  const cleanupFns: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanupFns.length) {
      const fn = cleanupFns.pop();
      if (fn) await fn();
    }
  });

  test('does not crash on TCP reset during auth handshake or while idle in pool, and reconnects cleanly', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-rcon-rst-'));
    cleanupFns.push(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    let connCount = 0;
    let activeSocket: net.Socket | null = null;

    const tcpServer = net.createServer((socket) => {
      connCount += 1;
      activeSocket = socket;
      socket.on('error', () => {});

      // Connection 1: immediately RST right after accepting/receiving auth packet (simulates ECONNRESET mid-handshake)
      if (connCount === 1) {
        socket.once('data', () => {
          if (typeof socket.resetAndDestroy === 'function') {
            socket.resetAndDestroy();
          } else {
            socket.destroy();
          }
        });
        return;
      }

      // Connections 2 & 3: speak valid RCON auth + command response
      let buf: Buffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        const piece = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        buf = Buffer.concat([buf, piece]);
        while (buf.length >= 4) {
          const len = buf.readInt32LE(0);
          if (buf.length < 4 + len) break;
          const pkt = buf.subarray(4, 4 + len);
          buf = buf.subarray(4 + len);
          const id = pkt.readInt32LE(0);
          const type = pkt.readInt32LE(4);
          if (type === 3) {
            // Auth response
            socket.write(encodeRconPacket(id, 2, ''));
          } else if (type === 2) {
            // Command response
            socket.write(
              encodeRconPacket(id, 0, 'There are 0 of a max of 20 players online:'),
            );
          }
        }
      });
    });

    await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', resolve));
    const addr = tcpServer.address() as net.AddressInfo;
    cleanupFns.push(
      () =>
        new Promise<void>((resolve) => {
          activeSocket?.destroy();
          tcpServer.close(() => resolve());
        }),
    );

    const srvDir = path.join(tmpRoot, 'ResetSrv');
    fs.mkdirSync(srvDir, { recursive: true });
    fs.writeFileSync(
      path.join(srvDir, 'server.properties'),
      `enable-rcon=true\nrcon.port=${addr.port}\nrcon.password=secret\nserver-ip=127.0.0.1\n`,
      'utf8',
    );

    const rcon = new RconService({
      serverPaths: new ServerPaths(tmpRoot),
      timeoutMs: 1500,
      idleTimeoutMs: 60_000,
    });
    cleanupFns.push(() => rcon.closeAll());

    // 1. Mid-handshake ECONNRESET -> must reject cleanly without crashing Bun process
    const first = await rcon.getOnlinePlayersInfo('ResetSrv');
    expect(first).toBeNull();

    // 2. Next call connects cleanly and pools the socket
    const second = await rcon.getOnlinePlayersInfo('ResetSrv');
    expect(second).not.toBeNull();
    expect(second?.max).toBe(20);
    expect(connCount).toBe(2);

    // 3. Abruptly reset the idle pooled socket from server side (ECONNRESET while idle)
    const sock = activeSocket as net.Socket | null;
    if (sock && typeof sock.resetAndDestroy === 'function') {
      sock.resetAndDestroy();
    } else {
      sock?.destroy();
    }
    await new Promise((r) => setTimeout(r, 80));

    // 4. Subsequent command must survive and transparently reconnect
    const third = await rcon.getOnlinePlayersInfo('ResetSrv');
    expect(third).not.toBeNull();
    expect(third?.max).toBe(20);
    expect(connCount).toBe(3);
  });
});
