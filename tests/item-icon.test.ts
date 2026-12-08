import { afterEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MinecraftItemIcon } from '../src/client/components/MinecraftItemIcon.tsx';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import {
  ItemIconService,
  hasValidPngSignature,
  normalizeItemIconId,
} from '../src/server/services/item-icon-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

function buildMinimalPngBuffer(): Buffer {
  // Valid 8-byte PNG signature + minimal mock bytes
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('IHDR_MOCK_DATA'),
  ]);
}

describe('ItemIconService & /api/items/icon/:itemId', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()!();
    }
  });

  test('validates item IDs strictly and verifies PNG signatures', () => {
    expect(normalizeItemIconId('minecraft:diamond_sword')).toBe('diamond_sword');
    expect(normalizeItemIconId('NETHERITE_PICKAXE')).toBe('netherite_pickaxe');
    expect(normalizeItemIconId('create:cogwheel')).toBeNull();
    expect(normalizeItemIconId('../secret')).toBeNull();
    expect(normalizeItemIconId('diamond/sword')).toBeNull();
    expect(normalizeItemIconId('diamond sword')).toBeNull();
    expect(normalizeItemIconId('')).toBeNull();

    expect(hasValidPngSignature(buildMinimalPngBuffer())).toBe(true);
    expect(hasValidPngSignature(Buffer.from('<html>not a png</html>'))).toBe(false);
  });

  test('falls back through URL chain, writes local disk cache, serves cache hits offline, and negatively caches 404s', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-icons-'));
    cleanups.push(() =>
      fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {}),
    );

    const pngBytes = buildMinimalPngBuffer();
    const fetchedUrls: string[] = [];

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);

      // 1) Simulate primary returning non-PNG (invalid), item texture 404, block texture returning valid PNG!
      if (url === 'https://mc.nerothe.com/img/1.21.4/minecraft_oak_log.png') {
        return new Response('not-a-png-payload', { status: 200 });
      }
      if (
        url ===
        'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/item/oak_log.png'
      ) {
        return new Response('Missing', { status: 404 });
      }
      if (
        url ===
        'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/block/oak_log.png'
      ) {
        return new Response(new Uint8Array(pngBytes), { status: 200 });
      }

      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const service = new ItemIconService({
      dataDir: tempDir,
      fetchFn: mockFetch,
      negativeTtlMs: 60_000,
    });

    // Rejects invalid / modded / traversal item IDs without calling fetch
    expect(await service.getItemIcon('../etc/passwd')).toBeNull();
    expect(await service.getItemIcon('create:cogwheel')).toBeNull();
    expect(fetchedUrls).toHaveLength(0);

    // Block fallback succeeds and caches locally on disk
    const res1 = await service.getItemIcon('minecraft:oak_log');
    expect(res1).toEqual(pngBytes);
    expect(fetchedUrls).toEqual([
      'https://mc.nerothe.com/img/1.21.4/minecraft_oak_log.png',
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/item/oak_log.png',
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/block/oak_log.png',
    ]);

    const cachedFilePath = path.join(tempDir, 'item-icons', 'oak_log.png');
    expect(fs.existsSync(cachedFilePath)).toBe(true);

    // Second fetch hits local disk cache with zero network requests
    const countAfterFirst = fetchedUrls.length;
    const res2 = await service.getItemIcon('oak_log');
    expect(res2).toEqual(pngBytes);
    expect(fetchedUrls).toHaveLength(countAfterFirst);

    // Non-existent item triggers negative cache (second call makes no new fetches)
    expect(await service.getItemIcon('minecraft:missing_custom_item')).toBeNull();
    const countAfterMiss = fetchedUrls.length;
    expect(countAfterMiss).toBe(countAfterFirst + 3);
    expect(await service.getItemIcon('missing_custom_item')).toBeNull();
    expect(fetchedUrls).toHaveLength(countAfterMiss);
  });

  test('GET /api/items/icon/:itemId enforces auth, serves cached PNG with cache headers, and returns 404 on invalid ID', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-icon-api-'));
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = path.join(tempRoot, 'dist');
    await fsp.mkdir(serversPath, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.mkdir(distDir, { recursive: true });

    const pngBytes = buildMinimalPngBuffer();
    const config: DashboardConfig = {
      password: 'icon-test-password',
      serversPath,
      dataDir,
      distDir,
      host: '127.0.0.1',
      port: 0,
      publicHost: '127.0.0.1',
      maxUploadMb: 10,
      maxUploadBytes: 10 * 1024 * 1024,
      discordWebhookUrl: '',
    };

    const runtime = createDashboardRuntime(config, {
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      itemIconFetchFn: (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('minecraft_diamond_sword.png')) {
          return new Response(new Uint8Array(pngBytes), { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch,
    });

    const server: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });

    cleanups.push(async () => {
      runtime.shutdown();
      server.stop(true);
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    // Requires authentication
    expect(
      (await fetch(`${baseUrl}/api/items/icon/diamond_sword`)).status,
    ).toBe(401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'icon-test-password' }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get('set-cookie') || '').match(
      /dashboard_session=([^;]+)/,
    )![1];
    const headers = { Cookie: `dashboard_session=${cookie}` };

    const validRes = await fetch(
      `${baseUrl}/api/items/icon/minecraft%3Adiamond_sword`,
      { headers },
    );
    expect(validRes.status).toBe(200);
    expect(validRes.headers.get('content-type')).toBe('image/png');
    expect(validRes.headers.get('cache-control')).toContain('max-age=604800');
    const bodyBuf = Buffer.from(await validRes.arrayBuffer());
    expect(crypto.createHash('sha256').update(bodyBuf).digest('hex')).toBe(
      crypto.createHash('sha256').update(pngBytes).digest('hex'),
    );

    // Modded or invalid path rejected with 404
    expect(
      (
        await fetch(`${baseUrl}/api/items/icon/${encodeURIComponent('create:cogwheel')}`, {
          headers,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/items/icon/${encodeURIComponent('..%2Fsecret')}`, {
          headers,
        })
      ).status,
    ).toBe(404);
  });

  test('MinecraftItemIcon renders proxy <img> with glint for enchanted vanilla items and inline SVG fallback for modded items', () => {
    const vanillaHtml = renderToStaticMarkup(
      React.createElement(MinecraftItemIcon, {
        itemId: 'minecraft:diamond_sword',
        size: 28,
        enchanted: true,
      }),
    );
    expect(vanillaHtml).toContain('/api/items/icon/diamond_sword');
    expect(vanillaHtml).toContain('mc-enchant-glint');
    expect(vanillaHtml).toContain('pixel-art');

    const moddedHtml = renderToStaticMarkup(
      React.createElement(MinecraftItemIcon, {
        itemId: 'create:wrench',
        size: 28,
      }),
    );
    expect(moddedHtml).toContain('<svg');
    expect(moddedHtml).not.toContain('/api/items/icon/');
  });
});
