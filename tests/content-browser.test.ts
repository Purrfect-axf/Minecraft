import { afterEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { DashboardDatabase } from '../src/server/db/sqlite.ts';
import { PathValidationError, ServerPaths } from '../src/server/lib/server-paths.ts';
import { CurseForgeProvider } from '../src/server/services/content-providers/curseforge-provider.ts';
import {
  MODRINTH_USER_AGENT,
  ModrinthProvider,
} from '../src/server/services/content-providers/modrinth-provider.ts';
import { ContentProviderError } from '../src/server/services/content-providers/types.ts';
import {
  ContentConflictError,
  ContentService,
} from '../src/server/services/content-service.ts';
import { ModService } from '../src/server/services/mod-service.ts';
import { ServerInstaller } from '../src/server/services/server-installer.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

function sha1Hex(buf: Buffer | string): string {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function sha512Hex(buf: Buffer | string): string {
  return crypto.createHash('sha512').update(buf).digest('hex');
}

function makeFakeJar(modId: string, version: string, env = '*'): Buffer {
  const zip = new AdmZip();
  zip.addFile(
    'fabric.mod.json',
    Buffer.from(JSON.stringify({ id: modId, version, environment: env })),
  );
  return zip.toBuffer();
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Content Browser Phase 1B (Modrinth + ContentService + .mrpack + Installed Manager)', () => {
  const tempDirs: string[] = [];
  const dbs: DashboardDatabase[] = [];
  const cleanups: Array<() => void> = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-content-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (cleanups.length) {
      cleanups.pop()?.();
    }
    while (dbs.length) {
      dbs.pop()?.close();
    }
    while (tempDirs.length) {
      await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('ModrinthProvider sends User-Agent, builds facets, resolves dependencies, uses bounded TTL cache, and enforces CDN + hash security', async () => {
    const jarBytes = makeFakeJar('sodium', '0.6.0');
    const seenRequests: Array<{ url: string; userAgent: string | null }> = [];
    let now = 1_000_000;

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const ua = new Headers(init?.headers).get('User-Agent');
      seenRequests.push({ url, userAgent: ua });

      if (url.startsWith('https://api.modrinth.com/v2/search?')) {
        return jsonResponse({
          total_hits: 1,
          hits: [
            {
              project_id: 'AANobbMI',
              slug: 'sodium',
              title: 'Sodium',
              description: 'Fast rendering engine',
              author: 'jellysquid3',
              icon_url: 'https://cdn.modrinth.com/icon.png',
              downloads: 5000000,
              follows: 12000,
              categories: ['fabric', 'optimization'],
              project_type: 'mod',
              client_side: 'required',
              server_side: 'optional',
              date_modified: '2026-01-01T00:00:00Z',
            },
          ],
        });
      }

      if (url === 'https://api.modrinth.com/v2/project/AANobbMI') {
        return jsonResponse({
          id: 'AANobbMI',
          slug: 'sodium',
          title: 'Sodium',
          description: 'Fast rendering',
          body: '# Sodium\nFast mod',
          team: 'team1',
          downloads: 5000000,
          followers: 12000,
          categories: ['optimization'],
          loaders: ['fabric'],
          game_versions: ['1.21.1'],
          project_type: 'mod',
          client_side: 'required',
          server_side: 'optional',
          gallery: [{ url: 'https://cdn.modrinth.com/shot1.png', featured: true, ordering: 1 }],
        });
      }

      if (url.startsWith('https://api.modrinth.com/v2/projects?')) {
        return jsonResponse([
          {
            id: 'P7dR8mSH',
            slug: 'fabric-api',
            title: 'Fabric API',
            project_type: 'mod',
            client_side: 'optional',
            server_side: 'required',
          },
        ]);
      }

      if (url.startsWith('https://api.modrinth.com/v2/project/AANobbMI/version')) {
        return jsonResponse([
          {
            id: 'ver-sodium-1',
            project_id: 'AANobbMI',
            name: 'Sodium 0.6.0',
            version_number: '0.6.0',
            version_type: 'release',
            loaders: ['fabric'],
            game_versions: ['1.21.1'],
            featured: true,
            downloads: 1000,
            date_published: '2026-01-01T00:00:00Z',
            files: [
              {
                url: 'https://cdn.modrinth.com/data/AANobbMI/versions/1/sodium-0.6.0.jar',
                filename: 'sodium-0.6.0.jar',
                size: jarBytes.length,
                primary: true,
                hashes: { sha1: sha1Hex(jarBytes), sha512: sha512Hex(jarBytes) },
              },
            ],
            dependencies: [{ project_id: 'P7dR8mSH', dependency_type: 'required' }],
          },
        ]);
      }

      if (url === 'https://cdn.modrinth.com/data/AANobbMI/versions/1/sodium-0.6.0.jar') {
        return new Response(new Uint8Array(jarBytes), { status: 200 });
      }

      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const provider = new ModrinthProvider({
      cacheTtlMs: 60_000,
      maxCacheEntries: 2,
      fetchFn: mockFetch,
      nowFn: () => now,
    });

    const searchRes = await provider.search({
      query: 'sodium',
      type: 'mod',
      loader: 'fabric',
      gameVersion: '1.21.1',
      category: 'optimization',
      sort: 'downloads',
      hideClientOnly: true,
      page: 2,
      limit: 10,
    });

    expect(searchRes.hits).toHaveLength(1);
    expect(searchRes.page).toBe(2);
    expect(seenRequests[0].userAgent).toBe(MODRINTH_USER_AGENT);

    const parsedSearchUrl = new URL(seenRequests[0].url);
    expect(parsedSearchUrl.searchParams.get('index')).toBe('downloads');
    expect(parsedSearchUrl.searchParams.get('offset')).toBe('10');
    const facets = JSON.parse(parsedSearchUrl.searchParams.get('facets') || '[]');
    expect(facets).toContainEqual(['project_type:mod']);
    expect(facets).toContainEqual(['categories:fabric']);
    expect(facets).toContainEqual(['categories:optimization']);
    expect(facets).toContainEqual(['versions:1.21.1']);
    expect(facets).toContainEqual(['server_side:required', 'server_side:optional']);

    // Second search call hits TTL cache (no new HTTP request)
    await provider.search({
      query: 'sodium',
      type: 'mod',
      loader: 'fabric',
      gameVersion: '1.21.1',
      category: 'optimization',
      sort: 'downloads',
      hideClientOnly: true,
      page: 2,
      limit: 10,
    });
    expect(seenRequests).toHaveLength(1);

    // Expiring cache forces fresh fetch
    now += 61_000;
    await provider.search({
      query: 'sodium',
      type: 'mod',
      loader: 'fabric',
      gameVersion: '1.21.1',
      category: 'optimization',
      sort: 'downloads',
      hideClientOnly: true,
      page: 2,
      limit: 10,
    });
    expect(seenRequests).toHaveLength(2);

    // Bounded maxEntries eviction check
    await provider.getProject('AANobbMI');
    const versions = await provider.getVersions('AANobbMI', {
      loader: 'fabric',
      gameVersion: '1.21.1',
    });
    expect(provider.getCacheSize()).toBeLessThanOrEqual(2);
    expect(versions[0].dependencies[0].title).toBe('Fabric API');

    // Valid download + SHA-1/SHA-512 verification succeeds
    const downloaded = await provider.downloadFile(
      'https://cdn.modrinth.com/data/AANobbMI/versions/1/sodium-0.6.0.jar',
      { sha1: sha1Hex(jarBytes), sha512: sha512Hex(jarBytes) },
    );
    expect(downloaded.equals(jarBytes)).toBe(true);

    // Rejects non-https and untrusted domains BEFORE fetching
    await expect(
      provider.downloadFile('http://cdn.modrinth.com/a.jar'),
    ).rejects.toThrow(ContentProviderError);
    await expect(
      provider.downloadFile('https://evil.example/a.jar'),
    ).rejects.toThrow(ContentProviderError);

    // Rejects SHA-1 hash mismatch
    await expect(
      provider.downloadFile(
        'https://cdn.modrinth.com/data/AANobbMI/versions/1/sodium-0.6.0.jar',
        { sha1: '0'.repeat(40) },
      ),
    ).rejects.toThrow(ContentProviderError);
  });

  test('ContentService installs mods with required & circular deps, datapacks into custom level-name, resource packs into server.properties, and manages installed content', async () => {
    const tempRoot = await makeTempDir();
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const serverName = 'FabricTest';
    const srvDir = path.join(serversPath, serverName);

    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(
      path.join(srvDir, 'server.properties'),
      'server-port=25565\nlevel-name=skyblock_world\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(srvDir, '.panel-meta.json'),
      JSON.stringify({ loader: 'fabric', gameVersion: '1.21.1' }),
      'utf8',
    );

    const modMainJar = makeFakeJar('main-mod', '1.2.0');
    const depAJar = makeFakeJar('dep-a', '2.0.0');
    const depBJar = makeFakeJar('dep-b', '3.0.0');
    const dpZip = new AdmZip();
    dpZip.addFile('pack.mcmeta', Buffer.from('{}'));
    const dpBytes = dpZip.toBuffer();
    const rpBytes = Buffer.from('PK-resourcepack-bytes');

    let latestMainVersion = 'main-v1';

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();

      // Project metadata endpoints
      if (url.endsWith('/project/mainMod')) {
        return jsonResponse({ id: 'mainMod', slug: 'main-mod', title: 'Main Mod', project_type: 'mod', client_side: 'optional', server_side: 'required' });
      }
      if (url.endsWith('/project/depA')) {
        return jsonResponse({ id: 'depA', slug: 'dep-a', title: 'Dep A', project_type: 'mod', client_side: 'optional', server_side: 'required' });
      }
      if (url.endsWith('/project/depB')) {
        return jsonResponse({ id: 'depB', slug: 'dep-b', title: 'Dep B', project_type: 'mod', client_side: 'optional', server_side: 'required' });
      }
      if (url.endsWith('/project/skyPack')) {
        return jsonResponse({ id: 'skyPack', slug: 'sky-pack', title: 'Sky Datapack', project_type: 'datapack' });
      }
      if (url.endsWith('/project/myRp')) {
        return jsonResponse({ id: 'myRp', slug: 'my-rp', title: 'Server Pack', project_type: 'resourcepack' });
      }

      if (url.startsWith('https://api.modrinth.com/v2/projects?')) {
        return jsonResponse([
          { id: 'depA', slug: 'dep-a', title: 'Dep A', project_type: 'mod' },
          { id: 'depB', slug: 'dep-b', title: 'Dep B', project_type: 'mod' },
          { id: 'mainMod', slug: 'main-mod', title: 'Main Mod', project_type: 'mod' },
        ]);
      }

      // Versions endpoints
      if (url.startsWith('https://api.modrinth.com/v2/project/mainMod/version')) {
        return jsonResponse([
          {
            id: latestMainVersion,
            project_id: 'mainMod',
            version_number: latestMainVersion === 'main-v2' ? '1.3.0' : '1.2.0',
            version_type: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/main-mod.jar',
                filename: 'main-mod-1.2.0.jar',
                size: modMainJar.length,
                primary: true,
                hashes: { sha1: sha1Hex(modMainJar) },
              },
            ],
            dependencies: [{ project_id: 'depA', dependency_type: 'required' }],
          },
        ]);
      }
      if (url.startsWith('https://api.modrinth.com/v2/project/depA/version')) {
        return jsonResponse([
          {
            id: 'depa-v1',
            project_id: 'depA',
            version_number: '2.0.0',
            version_type: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/dep-a.jar',
                filename: 'dep-a.jar',
                size: depAJar.length,
                primary: true,
                hashes: { sha1: sha1Hex(depAJar) },
              },
            ],
            // Circular + transitive dependency to depB
            dependencies: [{ project_id: 'depB', dependency_type: 'required' }],
          },
        ]);
      }
      if (url.startsWith('https://api.modrinth.com/v2/project/depB/version')) {
        return jsonResponse([
          {
            id: 'depb-v1',
            project_id: 'depB',
            version_number: '3.0.0',
            version_type: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/dep-b.jar',
                filename: 'dep-b.jar',
                size: depBJar.length,
                primary: true,
                hashes: { sha1: sha1Hex(depBJar) },
              },
            ],
            // Circular dependency back to depA and mainMod!
            dependencies: [
              { project_id: 'depA', dependency_type: 'required' },
              { project_id: 'mainMod', dependency_type: 'required' },
            ],
          },
        ]);
      }
      if (url.startsWith('https://api.modrinth.com/v2/project/skyPack/version')) {
        return jsonResponse([
          {
            id: 'dp-v1',
            project_id: 'skyPack',
            version_number: '1.0.0',
            version_type: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/skypack.zip',
                filename: 'skypack.zip',
                size: dpBytes.length,
                primary: true,
                hashes: { sha1: sha1Hex(dpBytes) },
              },
            ],
            dependencies: [],
          },
        ]);
      }
      if (url.startsWith('https://api.modrinth.com/v2/project/myRp/version')) {
        return jsonResponse([
          {
            id: 'rp-v1',
            project_id: 'myRp',
            version_number: '1.0.0',
            version_type: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/server-rp.zip',
                filename: 'server-rp.zip',
                size: rpBytes.length,
                primary: true,
                hashes: { sha1: sha1Hex(rpBytes) },
              },
            ],
            dependencies: [],
          },
        ]);
      }

      if (url === 'https://cdn.modrinth.com/main-mod.jar') return new Response(new Uint8Array(modMainJar));
      if (url === 'https://cdn.modrinth.com/dep-a.jar') return new Response(new Uint8Array(depAJar));
      if (url === 'https://cdn.modrinth.com/dep-b.jar') return new Response(new Uint8Array(depBJar));
      if (url === 'https://cdn.modrinth.com/skypack.zip') return new Response(new Uint8Array(dpBytes));

      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const serverPaths = new ServerPaths(serversPath);
    const db = new DashboardDatabase(path.join(dataDir, 'test.sqlite'));
    dbs.push(db);
    const modrinthProvider = new ModrinthProvider({ fetchFn: mockFetch, cacheTtlMs: 0 });
    const modService = new ModService({ serverPaths });
    const serverInstaller = new ServerInstaller({ serverPaths, modService });
    const contentService = new ContentService({
      serverPaths,
      db,
      modrinthProvider,
      modService,
      serverInstaller,
    });

    // 1. Install Mod + transitive + circular required deps (mainMod -> depA -> depB -> depA/mainMod)
    const modRes = await contentService.installContent({
      serverName,
      projectId: 'mainMod',
      installDependencies: true,
    });
    expect(modRes.installedFiles.map((f) => f.fileName).sort()).toEqual([
      'dep-a.jar',
      'dep-b.jar',
      'main-mod-1.2.0.jar',
    ]);
    expect(fs.existsSync(path.join(srvDir, 'mods', 'dep-b.jar'))).toBe(true);

    // Reinstalling when deps already exist should skip deps
    const reinstallRes = await contentService.installContent({
      serverName,
      projectId: 'mainMod',
      installDependencies: true,
    });
    expect(reinstallRes.skippedDependencies).toContain('depA');

    // 2. Datapack installs into <level-name>/datapacks/ (`skyblock_world/datapacks/`)
    await contentService.installContent({
      serverName,
      projectId: 'skyPack',
    });
    expect(
      fs.existsSync(path.join(srvDir, 'skyblock_world', 'datapacks', 'skypack.zip')),
    ).toBe(true);

    // 3. Resource Pack writes URL + SHA-1 to server.properties without dropping zip into mods/
    const rpRes = await contentService.installContent({
      serverName,
      projectId: 'myRp',
      requireResourcePack: true,
    });
    expect(rpRes.contentType).toBe('resourcepack');
    const propsText = await fsp.readFile(path.join(srvDir, 'server.properties'), 'utf8');
    expect(propsText).toContain('resource-pack=https://cdn.modrinth.com/server-rp.zip');
    expect(propsText).toContain(`resource-pack-sha1=${sha1Hex(rpBytes)}`);
    expect(propsText).toContain('require-resource-pack=true');

    // 4. Installed manager: list -> toggle (.jar <-> .jar.disabled) -> checkUpdates -> delete
    const listed1 = await contentService.listInstalled(serverName);
    expect(listed1.resourcePack?.url).toBe('https://cdn.modrinth.com/server-rp.zip');
    const mainItem = listed1.items.find((i) => i.fileName === 'main-mod-1.2.0.jar');
    expect(mainItem?.enabled).toBe(true);
    expect(mainItem?.detectedModId).toBe('main-mod');
    expect(mainItem?.projectId).toBe('mainMod');

    const toggled = await contentService.toggleInstalled(
      serverName,
      'mods',
      'main-mod-1.2.0.jar',
    );
    expect(toggled.enabled).toBe(false);
    expect(toggled.fileName).toBe('main-mod-1.2.0.jar.disabled');
    expect(fs.existsSync(path.join(srvDir, 'mods', 'main-mod-1.2.0.jar.disabled'))).toBe(true);

    latestMainVersion = 'main-v2';
    const updates = await contentService.checkUpdates(serverName);
    const mainUpdate = updates.find((u) => u.projectId === 'mainMod');
    expect(mainUpdate?.hasUpdate).toBe(true);
    expect(mainUpdate?.latestVersionNumber).toBe('1.3.0');

    const toggledBack = await contentService.toggleInstalled(
      serverName,
      'mods',
      'main-mod-1.2.0.jar.disabled',
    );
    expect(toggledBack.enabled).toBe(true);

    await contentService.deleteInstalled(serverName, 'mods', 'dep-b.jar');
    expect(fs.existsSync(path.join(srvDir, 'mods', 'dep-b.jar'))).toBe(false);
    expect(
      db.listInstalledContent(serverName, 'mods').some((r) => r.fileName === 'dep-b.jar'),
    ).toBe(false);
  });

  test('installModpackAsNewServer extracts .mrpack, installs loader, skips client-only files, copies server-overrides, rejects duplicates and path traversal', async () => {
    const tempRoot = await makeTempDir();
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');

    // Create an existing server to test collision guard
    await fsp.mkdir(path.join(serversPath, 'ExistingSrv'), { recursive: true });

    const serverModJar = makeFakeJar('ferritecore', '7.0.0', '*');
    const sneakyClientJar = makeFakeJar('iris', '1.8.0', 'client');
    const fakeServerJar = Buffer.from('FAKE-FABRIC-SERVER-JAR');

    const buildMrpackBuffer = (filesList: unknown[]) => {
      const z = new AdmZip();
      z.addFile(
        'modrinth.index.json',
        Buffer.from(
          JSON.stringify({
            name: 'CoolPack',
            versionId: '1.0.0',
            dependencies: {
              minecraft: '1.21.1',
              'fabric-loader': '0.16.10',
            },
            files: filesList,
          }),
        ),
      );
      z.addFile('overrides/config/common.txt', Buffer.from('from-overrides'));
      z.addFile('server-overrides/config/common.txt', Buffer.from('from-server-overrides'));
      return z.toBuffer();
    };

    const goodMrpack = buildMrpackBuffer([
      {
        path: 'mods/ferritecore.jar',
        hashes: { sha1: sha1Hex(serverModJar), sha512: sha512Hex(serverModJar) },
        env: { client: 'required', server: 'required' },
        downloads: ['https://cdn.modrinth.com/ferritecore.jar'],
      },
      {
        path: 'mods/oculus-client.jar',
        hashes: { sha1: sha1Hex('ignored') },
        env: { client: 'required', server: 'unsupported' },
        downloads: ['https://cdn.modrinth.com/should-not-download.jar'],
      },
      {
        path: 'mods/iris-sneaky.jar',
        hashes: { sha1: sha1Hex(sneakyClientJar) },
        env: { client: 'optional', server: 'optional' },
        downloads: ['https://cdn.modrinth.com/iris.jar'],
      },
    ]);

    const evilMrpack = buildMrpackBuffer([
      {
        path: '../../outside-pwn.jar',
        hashes: { sha1: sha1Hex(serverModJar) },
        env: { server: 'required' },
        downloads: ['https://cdn.modrinth.com/ferritecore.jar'],
      },
    ]);

    // Mock global fetch temporarily for ServerInstaller's Fabric loader calls
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://meta.fabricmc.net/v2/versions/loader/')) {
        return jsonResponse([{ loader: { version: '0.16.10', stable: true } }]);
      }
      if (url === 'https://meta.fabricmc.net/v2/versions/installer') {
        return jsonResponse([{ version: '1.0.1', stable: true }]);
      }
      if (url.endsWith('/server/jar')) {
        return new Response(new Uint8Array(fakeServerJar), { status: 200 });
      }
      return new Response('Unexpected fetch', { status: 500 });
    }) as typeof fetch;
    cleanups.push(() => {
      globalThis.fetch = origFetch;
    });

    const mockContentFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/project/coolPack')) {
        return jsonResponse({ id: 'coolPack', slug: 'coolpack', title: 'Cool Pack', project_type: 'modpack' });
      }
      if (url.endsWith('/project/evilPack')) {
        return jsonResponse({ id: 'evilPack', slug: 'evilpack', title: 'Evil Pack', project_type: 'modpack' });
      }
      if (url.startsWith('https://api.modrinth.com/v2/project/coolPack/version')) {
        return jsonResponse([
          {
            id: 'pack-v1',
            project_id: 'coolPack',
            version_number: '1.0.0',
            version_type: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/coolpack.mrpack',
                filename: 'coolpack.mrpack',
                size: goodMrpack.length,
                primary: true,
                hashes: { sha1: sha1Hex(goodMrpack) },
              },
            ],
            dependencies: [],
          },
        ]);
      }
      if (url.startsWith('https://api.modrinth.com/v2/project/evilPack/version')) {
        return jsonResponse([
          {
            id: 'evil-v1',
            project_id: 'evilPack',
            version_number: '1.0.0',
            version_type: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/evilpack.mrpack',
                filename: 'evilpack.mrpack',
                size: evilMrpack.length,
                primary: true,
                hashes: { sha1: sha1Hex(evilMrpack) },
              },
            ],
            dependencies: [],
          },
        ]);
      }
      if (url === 'https://cdn.modrinth.com/coolpack.mrpack') {
        return new Response(new Uint8Array(goodMrpack));
      }
      if (url === 'https://cdn.modrinth.com/evilpack.mrpack') {
        return new Response(new Uint8Array(evilMrpack));
      }
      if (url === 'https://cdn.modrinth.com/ferritecore.jar') {
        return new Response(new Uint8Array(serverModJar));
      }
      if (url === 'https://cdn.modrinth.com/iris.jar') {
        return new Response(new Uint8Array(sneakyClientJar));
      }
      if (url === 'https://cdn.modrinth.com/should-not-download.jar') {
        throw new Error('Client-only env.server=unsupported must never be downloaded');
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const serverPaths = new ServerPaths(serversPath);
    const db = new DashboardDatabase(path.join(dataDir, 'test.sqlite'));
    dbs.push(db);
    const modrinthProvider = new ModrinthProvider({ fetchFn: mockContentFetch, cacheTtlMs: 0 });
    const modService = new ModService({ serverPaths });
    const serverInstaller = new ServerInstaller({ serverPaths, modService });
    const contentService = new ContentService({
      serverPaths,
      db,
      modrinthProvider,
      modService,
      serverInstaller,
    });

    // Rejects overwriting existing server
    await expect(
      contentService.installModpackAsNewServer({
        newServerName: 'ExistingSrv',
        projectId: 'coolPack',
      }),
    ).rejects.toThrow(ContentConflictError);

    // Rejects ../ traversal in modrinth.index.json and cleans up rolled-back server dir
    await expect(
      contentService.installModpackAsNewServer({
        newServerName: 'EvilAttempt',
        projectId: 'evilPack',
      }),
    ).rejects.toThrow(PathValidationError);
    expect(fs.existsSync(path.join(serversPath, 'EvilAttempt'))).toBe(false);

    // Installs valid .mrpack into a fresh server folder
    const res = await contentService.installModpackAsNewServer({
      newServerName: 'FreshModpackSrv',
      projectId: 'coolPack',
      ram: 6,
    });
    expect(res.loader).toBe('fabric');
    expect(res.gameVersion).toBe('1.21.1');
    expect(res.skippedClientOnlyCount).toBe(1);
    expect(res.installedFilesCount).toBe(2);
    expect(res.quarantinedClientMods).toContain('iris-sneaky.jar');

    const freshDir = path.join(serversPath, 'FreshModpackSrv');
    expect(fs.existsSync(path.join(freshDir, 'server.jar'))).toBe(true);
    expect(fs.existsSync(path.join(freshDir, 'mods', 'ferritecore.jar'))).toBe(true);
    expect(fs.existsSync(path.join(freshDir, 'quarantined-client-mods', 'iris-sneaky.jar'))).toBe(true);
    expect(fs.readFileSync(path.join(freshDir, 'config', 'common.txt'), 'utf8')).toBe(
      'from-server-overrides',
    );
  });

  test('HTTP Content API routes work end-to-end with authentication and SQLite persistence', async () => {
    const tempRoot = await makeTempDir();
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = path.join(tempRoot, 'dist');
    const srvDir = path.join(serversPath, 'PaperSrv');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.mkdir(distDir, { recursive: true });
    await fsp.writeFile(path.join(distDir, 'index.html'), '<html></html>');
    await fsp.writeFile(path.join(srvDir, 'server.properties'), 'server-port=25565\nlevel-name=world\n');
    await fsp.writeFile(path.join(srvDir, '.panel-meta.json'), JSON.stringify({ loader: 'paper', gameVersion: '1.21.1' }));

    const pluginBytes = makeFakeJar('essentials', '1.0.0');

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.modrinth.com/v2/search?')) {
        return jsonResponse({
          total_hits: 1,
          hits: [
            {
              project_id: 'plug1',
              slug: 'essentials',
              title: 'EssentialsX',
              description: 'Essential commands',
              author: 'md678685',
              downloads: 99999,
              categories: ['paper'],
              project_type: 'plugin',
              client_side: 'unsupported',
              server_side: 'required',
            },
          ],
        });
      }
      if (url.endsWith('/project/plug1')) {
        return jsonResponse({
          id: 'plug1',
          slug: 'essentials',
          title: 'EssentialsX',
          description: 'Essential commands',
          body: 'Docs',
          project_type: 'plugin',
          client_side: 'unsupported',
          server_side: 'required',
        });
      }
      if (url.startsWith('https://api.modrinth.com/v2/project/plug1/version')) {
        return jsonResponse([
          {
            id: 'plug1-v1',
            project_id: 'plug1',
            version_number: '2.21.0',
            version_type: 'release',
            files: [
              {
                url: 'https://cdn.modrinth.com/EssentialsX.jar',
                filename: 'EssentialsX.jar',
                size: pluginBytes.length,
                primary: true,
                hashes: { sha1: sha1Hex(pluginBytes) },
              },
            ],
            dependencies: [],
          },
        ]);
      }
      if (url === 'https://cdn.modrinth.com/EssentialsX.jar') {
        return new Response(new Uint8Array(pluginBytes));
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const config: DashboardConfig = {
      password: 'content-test-pass',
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
      contentFetchFn: mockFetch,
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
    });
    const server: Server<WsClientData> = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    cleanups.push(() => {
      runtime.shutdown();
      server.stop(true);
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'content-test-pass' }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get('set-cookie') || '').match(
      /dashboard_session=([^;]+)/,
    )![1];
    const headers = { Cookie: `dashboard_session=${cookie}` };

    const providersJson = (await (
      await fetch(`${baseUrl}/api/content/providers`, { headers })
    ).json()) as {
      providers: Array<{ id: string; name: string; enabled: boolean; configured: boolean }>;
    };
    expect(providersJson.providers).toEqual([
      { id: 'modrinth', name: 'Modrinth', enabled: true, configured: true },
      { id: 'curseforge', name: 'CurseForge', enabled: true, configured: false },
    ]);

    const facetsHttpRes = await fetch(
      `${baseUrl}/api/content/facets?provider=modrinth&type=resourcepack`,
      { headers },
    );
    expect(facetsHttpRes.status).toBe(200);
    const facetsHttpJson = (await facetsHttpRes.json()) as {
      success: boolean;
      categoriesByHeader: Record<string, string[]>;
      loaders: string[];
      gameVersions: Array<{ version: string; type: string; major: boolean }>;
    };
    expect(facetsHttpJson.success).toBe(true);
    expect(facetsHttpJson.categoriesByHeader.resolutions).toContain('16x');
    expect(facetsHttpJson.gameVersions.some((g) => g.version === '1.21.1')).toBe(true);

    const searchRes = await fetch(
      `${baseUrl}/api/content/search?provider=modrinth&type=plugin&query=essentials&loader=paper&sort=follows&limit=12`,
      { headers },
    );
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { hits: Array<{ id: string }> };
    expect(searchJson.hits[0].id).toBe('plug1');

    const installRes = await fetch(`${baseUrl}/api/content/install`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverName: 'PaperSrv', projectId: 'plug1' }),
    });
    expect(installRes.status).toBe(200);
    const installJson = (await installRes.json()) as { jobId: string; folder: string; fileName: string };
    expect(installJson.folder).toBe('plugins');
    expect(installJson.fileName).toBe('EssentialsX.jar');

    const jobRes = await fetch(`${baseUrl}/api/content/jobs/${installJson.jobId}`, {
      headers,
    });
    expect(jobRes.status).toBe(200);
    const jobJson = (await jobRes.json()) as { job: { status: string } };
    expect(jobJson.job.status).toBe('done');

    const installedRes = await fetch(
      `${baseUrl}/api/servers/PaperSrv/content/installed`,
      { headers },
    );
    expect(installedRes.status).toBe(200);
    const installedJson = (await installedRes.json()) as {
      items: Array<{ fileName: string; enabled: boolean; projectId: string }>;
    };
    expect(installedJson.items[0].fileName).toBe('EssentialsX.jar');
    expect(installedJson.items[0].projectId).toBe('plug1');

    const toggleRes = await fetch(`${baseUrl}/api/servers/PaperSrv/content/toggle`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: 'plugins', fileName: 'EssentialsX.jar' }),
    });
    expect(toggleRes.status).toBe(200);
    const toggleJson = (await toggleRes.json()) as { enabled: boolean; fileName: string };
    expect(toggleJson.enabled).toBe(false);
    expect(toggleJson.fileName).toBe('EssentialsX.jar.disabled');

    const updatesRes = await fetch(
      `${baseUrl}/api/servers/PaperSrv/content/check-updates`,
      { method: 'POST', headers },
    );
    expect(updatesRes.status).toBe(200);
    const updatesJson = (await updatesRes.json()) as { updates: Array<{ hasUpdate: boolean }> };
    expect(updatesJson.updates[0].hasUpdate).toBe(false);

    const delRes = await fetch(`${baseUrl}/api/servers/PaperSrv/content/item`, {
      method: 'DELETE',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: 'plugins', fileName: 'EssentialsX.jar.disabled' }),
    });
    expect(delRes.status).toBe(200);
    expect(fs.existsSync(path.join(srvDir, 'plugins', 'EssentialsX.jar.disabled'))).toBe(false);
  });

  test('ModrinthProvider enriches search metadata and resolves real project members with non-fatal fallback', async () => {
    let membersShouldFail = false;
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      requestedUrls.push(url);

      if (url.startsWith('https://api.modrinth.com/v2/search?')) {
        return jsonResponse({
          total_hits: 1,
          hits: [
            {
              project_id: 'AANobbMI',
              slug: 'sodium',
              title: 'Sodium',
              description: 'Fast rendering',
              author: 'jellysquid3',
              icon_url: 'https://cdn.modrinth.com/icon.png',
              downloads: 50_000_000,
              follows: 120_000,
              categories: ['fabric', 'neoforge', 'optimization', 'utility'],
              display_categories: ['optimization', 'utility'],
              versions: ['1.20.4', '1.21.1', '1.21.4'],
              latest_version: 'ver-0.6.5',
              featured_gallery: 'https://cdn.modrinth.com/hero.webp',
              license: 'LGPL-3.0-only',
              project_type: 'mod',
              client_side: 'required',
              server_side: 'unsupported',
              date_created: '2020-07-08T00:00:00Z',
              date_modified: '2026-01-15T00:00:00Z',
            },
          ],
        });
      }

      if (url === 'https://api.modrinth.com/v2/project/AANobbMI') {
        return jsonResponse({
          id: 'AANobbMI',
          slug: 'sodium',
          title: 'Sodium',
          description: 'Fast rendering',
          body: '# Sodium',
          team: 'team-opaque-id',
          downloads: 50_000_000,
          followers: 120_000,
          categories: ['optimization'],
          loaders: ['fabric', 'neoforge'],
          game_versions: ['1.20.4', '1.21.1'],
          project_type: 'mod',
          client_side: 'required',
          server_side: 'unsupported',
          gallery: [],
          published: '2020-07-08T00:00:00Z',
          updated: '2026-01-15T00:00:00Z',
        });
      }

      if (url === 'https://api.modrinth.com/v2/project/AANobbMI/members') {
        if (membersShouldFail) {
          return new Response('Upstream Error', { status: 500 });
        }
        return jsonResponse([
          { role: 'Member', user: { username: 'IMS212', name: 'IMS' } },
          { role: 'Owner', user: { username: 'jellysquid3', name: null } },
        ]);
      }

      if (url === 'https://api.modrinth.com/v2/project/FALLBACK') {
        return jsonResponse({
          id: 'FALLBACK',
          slug: 'fallback-mod',
          title: 'Fallback Mod',
          description: 'No members test',
          body: 'Desc',
          team: 'team-only',
          downloads: 100,
          followers: 5,
          categories: ['utility'],
          loaders: ['fabric'],
          game_versions: ['1.21.1'],
          project_type: 'mod',
          client_side: 'optional',
          server_side: 'required',
          gallery: [],
        });
      }

      if (url === 'https://api.modrinth.com/v2/project/FALLBACK/members') {
        return new Response('Upstream Error', { status: 500 });
      }

      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const provider = new ModrinthProvider({
      cacheTtlMs: 60_000,
      maxCacheEntries: 16,
      fetchFn: mockFetch,
    });

    const searchRes = await provider.search({ query: 'sodium', type: 'mod' });
    expect(searchRes.hits).toHaveLength(1);
    const hit = searchRes.hits[0];
    expect(hit.loaders).toEqual(['fabric', 'neoforge']);
    expect(hit.displayCategories).toEqual(['optimization', 'utility']);
    expect(hit.gameVersions).toEqual(['1.20.4', '1.21.1', '1.21.4']);
    expect(hit.latestVersion).toBe('ver-0.6.5');
    expect(hit.featuredGallery).toBe('https://cdn.modrinth.com/hero.webp');
    expect(hit.license).toBe('LGPL-3.0-only');
    expect(hit.dateCreated).toBe('2020-07-08T00:00:00Z');

    const detail = await provider.getProject('AANobbMI');
    expect(detail.author).toBe('jellysquid3');
    expect(detail.authors).toEqual(['jellysquid3', 'IMS212']);
    expect(detail.websiteUrl).toBe('https://modrinth.com/mod/sodium');

    // Cached second call should not hit HTTP again
    const reqCountBefore = requestedUrls.length;
    await provider.getProject('AANobbMI');
    expect(requestedUrls.length).toBe(reqCountBefore);

    // Non-fatal /members failure falls back cleanly instead of throwing or exposing team ID
    membersShouldFail = true;
    const fallbackDetail = await provider.getProject('FALLBACK');
    expect(fallbackDetail.id).toBe('FALLBACK');
    expect(fallbackDetail.author).toBeNull();
    expect(fallbackDetail.authors).toEqual([]);
    expect(fallbackDetail.websiteUrl).toBe('https://modrinth.com/mod/fallback-mod');
  });

  test('ModrinthProvider.getFacets() groups headers, caches for 1 hour, and falls back gracefully offline', async () => {
    let now = 10_000_000;
    let shouldFail = false;
    let tagCalls = 0;

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v2/tag/')) tagCalls++;
      if (shouldFail) {
        return new Response('Upstream error', { status: 503 });
      }
      if (url.endsWith('/v2/tag/category')) {
        return jsonResponse([
          { name: 'optimization', project_type: 'mod', header: 'categories' },
          { name: 'magic', project_type: 'mod', header: 'categories' },
          { name: 'fabric', project_type: 'mod', header: 'categories' }, // loader excluded from categories
          { name: '16x', project_type: 'resourcepack', header: 'resolutions' },
          { name: 'audio', project_type: 'resourcepack', header: 'features' },
          { name: 'vanilla-like', project_type: 'resourcepack', header: 'categories' },
        ]);
      }
      if (url.endsWith('/v2/tag/loader')) {
        return jsonResponse([
          { name: 'fabric', supported_project_types: ['mod', 'modpack'] },
          { name: 'neoforge', supported_project_types: ['mod'] },
          { name: 'paper', supported_project_types: ['plugin'] },
          { name: 'minecraft', supported_project_types: ['resourcepack', 'datapack'] },
        ]);
      }
      if (url.endsWith('/v2/tag/game_version')) {
        return jsonResponse([
          { version: '1.21.4', version_type: 'release', major: false },
          { version: '25w14a', version_type: 'snapshot', major: false },
          { version: '1.21', version_type: 'release', major: true },
        ]);
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const provider = new ModrinthProvider({
      fetchFn: mockFetch,
      nowFn: () => now,
    });

    const modFacets = await provider.getFacets('mod');
    expect(tagCalls).toBe(3);
    expect(modFacets.categoriesByHeader.categories).toEqual(['optimization', 'magic']);
    expect(modFacets.loaders).toEqual(['fabric', 'neoforge']);
    expect(modFacets.gameVersions).toEqual([
      { version: '1.21.4', type: 'release', major: false },
      { version: '25w14a', type: 'snapshot', major: false },
      { version: '1.21', type: 'release', major: true },
    ]);

    const rpFacets = await provider.getFacets('resourcepack');
    expect(tagCalls).toBe(6);
    expect(rpFacets.categoriesByHeader).toEqual({
      resolutions: ['16x'],
      features: ['audio'],
      categories: ['vanilla-like'],
    });
    expect(rpFacets.loaders).toEqual([]);

    // 30 minutes later: cached (0 new HTTP requests)
    now += 1_800_000;
    await provider.getFacets('mod');
    expect(tagCalls).toBe(6);

    // 1 hour+ later: expires and refreshes
    now += 3_600_000;
    await provider.getFacets('mod');
    expect(tagCalls).toBe(9);

    // Offline / 503 fallback returns built-in catalog cleanly without throwing
    shouldFail = true;
    provider.clearCache();
    const fallbackFacets = await provider.getFacets('plugin');
    expect(fallbackFacets.loaders).toContain('paper');
    expect(fallbackFacets.categoriesByHeader.categories).toContain('economy');
    expect(fallbackFacets.gameVersions.length).toBeGreaterThan(0);

    // CurseForge provider exposes built-in facets too
    const cf = new CurseForgeProvider({ apiKey: '' });
    const cfModFacets = await cf.getFacets('mod');
    expect(cfModFacets.loaders).toContain('forge');
    expect(cfModFacets.categoriesByHeader.categories.length).toBeGreaterThan(0);
  });

  test('ModrinthProvider.search() constructs multi-facets, AND/OR categories, excludes, all 5 environments, openSourceOnly, updatedWithinDays, and post-filters', async () => {
    const fixedNow = Date.UTC(2026, 5, 15, 0, 0, 0);
    const seenUrls: string[] = [];

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      seenUrls.push(url);
      return jsonResponse({
        total_hits: 3,
        hits: [
          {
            project_id: 'hit1',
            slug: 'mod-a',
            title: 'Mod A',
            description: 'High downloads',
            author: 'AliceDev',
            downloads: 250_000,
            follows: 500,
            categories: ['fabric', 'optimization'],
            license: 'GPL-3.0-only',
            project_type: 'mod',
            client_side: 'optional',
            server_side: 'required',
            date_modified: new Date(fixedNow - 5 * 86_400_000).toISOString(),
          },
          {
            project_id: 'hit2',
            slug: 'mod-b',
            title: 'Mod B',
            description: 'Low downloads',
            author: 'BobDev',
            downloads: 500,
            follows: 10,
            categories: ['fabric', 'utility'],
            license: 'MIT',
            project_type: 'mod',
            client_side: 'required',
            server_side: 'optional',
            date_modified: new Date(fixedNow - 5 * 86_400_000).toISOString(),
          },
          {
            project_id: 'hit3',
            slug: 'mod-c',
            title: 'Mod C',
            description: 'ARR license',
            author: 'AliceDev',
            downloads: 150_000,
            follows: 400,
            categories: ['fabric', 'magic'],
            license: 'LicenseRef-All-Rights-Reserved',
            project_type: 'mod',
            client_side: 'unsupported',
            server_side: 'required',
            date_modified: new Date(fixedNow - 5 * 86_400_000).toISOString(),
          },
        ],
      });
    }) as typeof fetch;

    const provider = new ModrinthProvider({
      fetchFn: mockFetch,
      nowFn: () => fixedNow,
    });

    // 1. Multi loaders + multi versions + AND categories + excludeCategories + server_only + openSourceOnly + updatedWithinDays + post-filters
    const filtered = await provider.search({
      type: 'mod',
      loaders: ['fabric', 'quilt'],
      gameVersions: ['1.21.1', '1.21.4'],
      categories: ['optimization', 'utility'],
      categoryMode: 'and',
      excludeCategories: ['library', 'cursed'],
      environment: 'server_only',
      openSourceOnly: true,
      updatedWithinDays: 30,
      minDownloads: 100_000,
      author: 'alice',
      license: 'GPL',
      sort: 'follows',
      limit: 24,
    });

    const u1 = new URL(seenUrls[0]);
    expect(u1.searchParams.get('index')).toBe('follows');
    const facets1 = JSON.parse(u1.searchParams.get('facets') || '[]') as string[][];
    expect(facets1).toContainEqual(['project_type:mod']);
    expect(facets1).toContainEqual(['categories:fabric', 'categories:quilt']);
    expect(facets1).toContainEqual(['versions:1.21.1', 'versions:1.21.4']);
    expect(facets1).toContainEqual(['categories:optimization']);
    expect(facets1).toContainEqual(['categories:utility']);
    expect(facets1).toContainEqual(['categories!=library']);
    expect(facets1).toContainEqual(['categories!=cursed']);
    expect(facets1).toContainEqual(['server_side:required', 'server_side:optional']);
    expect(facets1).toContainEqual(['client_side:unsupported', 'client_side:optional']);
    expect(facets1).toContainEqual(['open_source:true']);
    const expectedCutoff = Math.floor((fixedNow - 30 * 86_400_000) / 1000);
    expect(facets1).toContainEqual([`date_modified>=${expectedCutoff}`]);

    // Post-filtered only hit1 survives (downloads >= 100k, author includes 'alice', license matches GPL)
    expect(filtered.hits.map((h) => h.id)).toEqual(['hit1']);
    expect(filtered.totalHits).toBe(1);

    // 2. OR categories + remaining 4 environment modes ('all', 'server', 'client_only', 'both_required')
    await provider.search({
      type: 'mod',
      categories: ['magic', 'adventure'],
      categoryMode: 'or',
      environment: 'all',
    });
    const facetsAll = JSON.parse(new URL(seenUrls[1]).searchParams.get('facets') || '[]') as string[][];
    expect(facetsAll).toContainEqual(['categories:magic', 'categories:adventure']);
    expect(facetsAll.flat().some((s) => s.startsWith('server_side:') || s.startsWith('client_side:'))).toBe(false);

    await provider.search({ type: 'mod', environment: 'server' });
    const facetsServer = JSON.parse(new URL(seenUrls[2]).searchParams.get('facets') || '[]') as string[][];
    expect(facetsServer).toContainEqual(['server_side:required', 'server_side:optional']);

    await provider.search({ type: 'mod', environment: 'client_only' });
    const facetsClientOnly = JSON.parse(new URL(seenUrls[3]).searchParams.get('facets') || '[]') as string[][];
    expect(facetsClientOnly).toContainEqual(['server_side:unsupported']);

    await provider.search({ type: 'mod', environment: 'both_required' });
    const facetsBoth = JSON.parse(new URL(seenUrls[4]).searchParams.get('facets') || '[]') as string[][];
    expect(facetsBoth).toContainEqual(['server_side:required']);
    expect(facetsBoth).toContainEqual(['client_side:required']);

    // 3. CurseForgeProvider post-filtering check (excludeCategories, minDownloads, updatedWithinDays, author, openSourceOnly)
    const cf = new CurseForgeProvider({
      apiKey: 'cf-test-key',
      nowFn: () => fixedNow,
      fetchFn: (async (_input: RequestInfo | URL) =>
        jsonResponse({
          data: [
            {
              id: 101,
              classId: 6,
              name: 'Allowed Fast Mod',
              slug: 'allowed-fast',
              downloadCount: 50_000,
              authors: [{ name: 'CreatorOne' }],
              categories: [{ name: 'Optimization', slug: 'optimization' }],
              links: { sourceUrl: 'https://github.com/example/mod' },
              dateModified: new Date(fixedNow - 3 * 86_400_000).toISOString(),
            },
            {
              id: 102,
              classId: 6,
              name: 'Excluded Lib',
              slug: 'excluded-lib',
              downloadCount: 90_000,
              authors: [{ name: 'CreatorOne' }],
              categories: [{ name: 'Library', slug: 'library' }],
              links: { sourceUrl: 'https://github.com/example/lib' },
              dateModified: new Date(fixedNow - 3 * 86_400_000).toISOString(),
            },
            {
              id: 103,
              classId: 6,
              name: 'Stale Closed Mod',
              slug: 'stale-mod',
              downloadCount: 90_000,
              authors: [{ name: 'CreatorOne' }],
              categories: [{ name: 'Optimization' }],
              dateModified: new Date(fixedNow - 120 * 86_400_000).toISOString(),
            },
          ],
          pagination: { totalCount: 3 },
        })) as typeof fetch,
    });

    const cfRes = await cf.search({
      type: 'mod',
      excludeCategories: ['library'],
      minDownloads: 10_000,
      updatedWithinDays: 30,
      author: 'creatorone',
      openSourceOnly: true,
    });
    expect(cfRes.hits.map((h) => h.id)).toEqual(['101']);
  });
});
