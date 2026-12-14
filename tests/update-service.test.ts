import { afterEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { registerEmbeddedClientAssets } from '../src/server/lib/embedded-assets.ts';
import { NotificationBus } from '../src/server/services/notification-bus.ts';
import {
  compareSemver,
  redactCredentials,
  sanitizeRemoteUrl,
  UpdateService,
  type RunCommandFn,
} from '../src/server/services/update-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';

function makeTempDirs(): string[] {
  return [];
}

describe('GitHub Auto-Update Engine (UpdateService + /api/update RBAC)', () => {
  const tempDirs = makeTempDirs();
  const cleanups: Array<() => void> = [];

  async function createFakeRepoRoot(options: {
    withGitDir: boolean;
    version?: string;
  }): Promise<string> {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-upd-'));
    tempDirs.push(root);
    await fsp.writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'mc-dashboard-v2', version: options.version ?? '2.1.0' }),
      'utf8',
    );
    if (options.withGitDir) {
      await fsp.mkdir(path.join(root, '.git'), { recursive: true });
    }
    return root;
  }

  function createMockRunner(overrides?: {
    branch?: string;
    remoteUrl?: string;
    porcelain?: string;
    behindCount?: number;
    diffFiles?: string[];
    failBuild?: boolean;
    failGitFetch?: boolean;
  }) {
    const calls: Array<{ cmd: string; args: string[]; cwd: string }> = [];
    const runner: RunCommandFn = async (cmd, args, opts) => {
      calls.push({ cmd, args: [...args], cwd: opts.cwd });
      if (cmd === 'git') {
        const sub = args[0];
        if (sub === '--version') {
          return { stdout: 'git version 2.45.0\n', stderr: '' };
        }
        if (sub === 'rev-parse' && args[1] === '--abbrev-ref') {
          return { stdout: `${overrides?.branch ?? 'main'}\n`, stderr: '' };
        }
        if (sub === 'rev-parse' && args[1] === 'HEAD') {
          return {
            stdout: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n',
            stderr: '',
          };
        }
        if (sub === 'rev-parse' && args[1] === '--short') {
          return { stdout: '2222222\n', stderr: '' };
        }
        if (sub === 'log') {
          const target = args[3];
          if (target && target.startsWith('origin/')) {
            return {
              stdout: '2222222\x1fAdd Radmin update UI\x1f2026-12-08T10:00:00Z\n',
              stderr: '',
            };
          }
          return {
            stdout: '1111111\x1fInitial release\x1f2026-12-07T09:00:00Z\n',
            stderr: '',
          };
        }
        if (sub === 'config') {
          return {
            stdout: `${
              overrides?.remoteUrl ??
              'https://oauth2:ghp_SuperSecretToken@github.com/owner/mc-dashboard-v2.git'
            }\n`,
            stderr: '',
          };
        }
        if (sub === 'status') {
          return { stdout: overrides?.porcelain ?? '', stderr: '' };
        }
        if (sub === 'fetch') {
          if (overrides?.failGitFetch) {
            throw new Error(
              'fatal: could not read from https://user:secret_pass@github.com/owner/repo.git',
            );
          }
          return { stdout: '', stderr: '' };
        }
        if (sub === 'rev-list') {
          return { stdout: `${overrides?.behindCount ?? 2}\n`, stderr: '' };
        }
        if (sub === 'pull') {
          return { stdout: 'Updating 1111111..2222222\n', stderr: '' };
        }
        if (sub === 'diff') {
          return {
            stdout: (overrides?.diffFiles ?? ['src/client/App.tsx']).join('\n'),
            stderr: '',
          };
        }
        if (sub === 'reset') {
          return { stdout: 'HEAD is now at 1111111\n', stderr: '' };
        }
      }

      if (cmd === 'bun') {
        if (args[0] === 'run' && args[1] === 'build' && overrides?.failBuild) {
          throw new Error('Vite bundle failed cleanly');
        }
        return { stdout: 'ok\n', stderr: '' };
      }

      throw new Error(`Unexpected command in mock: ${cmd} ${args.join(' ')}`);
    };
    return { runner, calls };
  }

  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
    for (const dir of tempDirs.splice(0)) {
      try {
        await fsp.rm(dir, { recursive: true, force: true });
      } catch {
        // ignore Windows lock cleanup lag
      }
    }
  });

  test('sanitizeRemoteUrl and redactCredentials remove embedded tokens safely', () => {
    expect(
      sanitizeRemoteUrl('https://user:ghp_secret123@github.com/org/repo.git'),
    ).toBe('https://github.com/org/repo.git');
    expect(
      sanitizeRemoteUrl('https://ghp_onlytoken@github.com/org/repo/'),
    ).toBe('https://github.com/org/repo');
    expect(
      redactCredentials(
        'fatal: unable to access https://x-access-token:abc123@github.com/a/b.git',
      ),
    ).toBe('fatal: unable to access https://github.com/a/b.git');
  });

  test('handles non-git folder gracefully without throwing 500', async () => {
    const rootDir = await createFakeRepoRoot({ withGitDir: false, version: '2.5.0' });
    const { runner } = createMockRunner();
    const service = new UpdateService({
      rootDir,
      processManager: { getActiveServerNames: () => [] },
      runCmdFn: runner,
    });

    const status = await service.getStatus({ fetchRemote: true });
    expect(status.appVersion).toBe('2.5.0');
    expect(status.isGitRepo).toBe(false);
    expect(status.gitAvailable).toBe(true);
    expect(status.updateAvailable).toBe(false);
    expect(status.error).toBeTruthy();

    let applyErr: (Error & { status?: number }) | null = null;
    try {
      await service.applyUpdate();
    } catch (e) {
      applyErr = e as Error & { status?: number };
    }
    expect(applyErr?.status).toBe(400);
  });

  test('detects behindCount > 0, sanitizes URL & fetch errors', async () => {
    const rootDir = await createFakeRepoRoot({ withGitDir: true });
    const { runner } = createMockRunner({ behindCount: 3 });
    const service = new UpdateService({
      rootDir,
      processManager: { getActiveServerNames: () => ['Lobby'] },
      runCmdFn: runner,
    });

    const status = await service.getStatus({ fetchRemote: true });
    expect(status.isGitRepo).toBe(true);
    expect(status.branch).toBe('main');
    expect(status.currentCommit).toBe('1111111');
    expect(status.remoteCommit).toBe('2222222');
    expect(status.remoteCommitMessage).toBe('Add Radmin update UI');
    expect(status.behindCount).toBe(3);
    expect(status.updateAvailable).toBe(true);
    expect(status.remoteUrl).toBe('https://github.com/owner/mc-dashboard-v2.git');
    expect(status.remoteUrl).not.toContain('ghp_SuperSecretToken');
    expect(status.activeServers).toEqual(['Lobby']);

    // Fetch error redacts credentials
    const { runner: failRunner } = createMockRunner({ failGitFetch: true });
    const failSvc = new UpdateService({
      rootDir,
      processManager: { getActiveServerNames: () => [] },
      runCmdFn: failRunner,
    });
    const failStatus = await failSvc.getStatus({ fetchRemote: true });
    expect(failStatus.error).toBeTruthy();
    expect(failStatus.error).not.toContain('secret_pass');
  });

  test('blocks dirty tracked files and running servers with 409 unless allowed', async () => {
    const rootDir = await createFakeRepoRoot({ withGitDir: true });

    // Dirty tracked files -> 409
    const { runner: dirtyRunner } = createMockRunner({
      porcelain: ' M src/server/app.ts\n?? notes.txt\n',
    });
    const dirtySvc = new UpdateService({
      rootDir,
      processManager: { getActiveServerNames: () => [] },
      runCmdFn: dirtyRunner,
    });
    const dirtyStatus = await dirtySvc.getStatus();
    expect(dirtyStatus.dirty).toBe(true);
    expect(dirtyStatus.dirtyFiles).toEqual([' M src/server/app.ts']);

    let dirtyErr: (Error & { status?: number }) | null = null;
    try {
      await dirtySvc.applyUpdate();
    } catch (e) {
      dirtyErr = e as Error & { status?: number };
    }
    expect(dirtyErr?.status).toBe(409);

    // Running servers -> 409 unless allowWhileRunning: true
    const { runner: runningRunner } = createMockRunner({ behindCount: 1 });
    const runningSvc = new UpdateService({
      rootDir,
      processManager: { getActiveServerNames: () => ['Survival'] },
      runCmdFn: runningRunner,
    });

    let runningErr: (Error & { status?: number }) | null = null;
    try {
      await runningSvc.applyUpdate({ allowWhileRunning: false });
    } catch (e) {
      runningErr = e as Error & { status?: number };
    }
    expect(runningErr?.status).toBe(409);

    const okRes = await runningSvc.applyUpdate({
      allowWhileRunning: true,
      restart: false,
    });
    expect(okRes.updated).toBe(true);
    expect(okRes.currentCommit).toBe('2222222');
  });

  test('runs conditional bun install, triggers delayed restart & rolls back on build failure', async () => {
    const rootDir = await createFakeRepoRoot({ withGitDir: true });

    // 1. Without lockfile change -> skips bun install, builds & requests restart
    let restartCalled = 0;
    const bus = new NotificationBus();
    const { runner: noDepsRunner, calls: noDepsCalls } = createMockRunner({
      diffFiles: ['src/client/App.tsx'],
    });
    const svc1 = new UpdateService({
      rootDir,
      processManager: { getActiveServerNames: () => [] },
      notificationBus: bus,
      runCmdFn: noDepsRunner,
      onRequestRestart: () => {
        restartCalled++;
      },
    });
    const res1 = await svc1.applyUpdate({ restart: true });
    expect(res1.updated).toBe(true);
    expect(res1.installedDeps).toBe(false);
    expect(res1.restarting).toBe(true);
    expect(
      noDepsCalls.some(
        (c) => c.cmd === 'bun' && c.args[0] === 'install',
      ),
    ).toBe(false);
    expect(
      noDepsCalls.some(
        (c) => c.cmd === 'bun' && c.args[0] === 'run' && c.args[1] === 'build',
      ),
    ).toBe(true);
    expect(bus.list()[0]?.title).toContain('อัปเดตแดชบอร์ดสำเร็จ');

    await new Promise((r) => setTimeout(r, 950));
    expect(restartCalled).toBe(1);

    // 2. With package.json/bun.lock change -> runs bun install --frozen-lockfile
    const { runner: depsRunner, calls: depsCalls } = createMockRunner({
      diffFiles: ['package.json', 'bun.lock'],
    });
    const svc2 = new UpdateService({
      rootDir,
      processManager: { getActiveServerNames: () => [] },
      runCmdFn: depsRunner,
    });
    const res2 = await svc2.applyUpdate({ restart: false });
    expect(res2.installedDeps).toBe(true);
    expect(
      depsCalls.some(
        (c) =>
          c.cmd === 'bun' &&
          c.args[0] === 'install' &&
          c.args[1] === '--frozen-lockfile',
      ),
    ).toBe(true);

    // 3. Build failure -> rolls back via git reset --hard <previousCommit>
    const { runner: failBuildRunner, calls: failBuildCalls } = createMockRunner({
      failBuild: true,
    });
    const svc3 = new UpdateService({
      rootDir,
      processManager: { getActiveServerNames: () => [] },
      runCmdFn: failBuildRunner,
    });
    let rollbackErr: (Error & { status?: number }) | null = null;
    try {
      await svc3.applyUpdate({ restart: false });
    } catch (e) {
      rollbackErr = e as Error & { status?: number };
    }
    expect(rollbackErr?.status).toBe(500);
    expect(rollbackErr?.message).toContain('1111111');
    expect(
      failBuildCalls.some(
        (c) =>
          c.cmd === 'git' &&
          c.args[0] === 'reset' &&
          c.args[1] === '--hard' &&
          c.args[2] === '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      ),
    ).toBe(true);
  });

  test('HTTP /api/update/status and /api/update/apply enforce strict RBAC and audit log', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-upd-http-'));
    tempDirs.push(tempRoot);
    const repoRoot = path.join(tempRoot, 'repo');
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = path.join(tempRoot, 'dist');
    await fsp.mkdir(path.join(repoRoot, '.git'), { recursive: true });
    await fsp.mkdir(serversPath, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.mkdir(distDir, { recursive: true });
    await fsp.writeFile(
      path.join(repoRoot, 'package.json'),
      JSON.stringify({ name: 'mc-dashboard-v2', version: '2.2.0' }),
      'utf8',
    );
    await fsp.writeFile(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body>OK</body></html>',
      'utf8',
    );

    const { runner } = createMockRunner({ behindCount: 1 });
    let restartCount = 0;

    const config: DashboardConfig = {
      password: 'owner-secret-password',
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
      rootDir: repoRoot,
      updateRunCmdFn: runner,
      onRequestRestart: () => {
        restartCount++;
      },
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      schedulerTickIntervalMs: 0,
    });
    const server: Server<WsClientData> = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    cleanups.push(() => {
      server.stop(true);
      runtime.shutdown();
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    async function login(password: string, username?: string): Promise<string> {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(username ? { username, password } : { password }),
      });
      expect(res.status).toBe(200);
      return (res.headers.get('set-cookie') || '').split(';')[0];
    }

    const ownerCookie = await login('owner-secret-password');

    // Create Staff accounts for Admin, Moderator, Viewer
    for (const [uname, role] of [
      ['adm1', 'admin'],
      ['mod1', 'moderator'],
      ['view1', 'viewer'],
    ] as const) {
      const r = await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: uname, password: 'staff-pass-123', role }),
      });
      expect(r.status).toBe(201);
    }

    const adminCookie = await login('staff-pass-123', 'adm1');
    const modCookie = await login('staff-pass-123', 'mod1');
    const viewerCookie = await login('staff-pass-123', 'view1');

    // GET /api/update/status: Owner & Admin allowed (200); Mod & Viewer rejected (403)
    expect(
      (await fetch(`${baseUrl}/api/update/status`, { headers: { Cookie: ownerCookie } }))
        .status,
    ).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/update/status`, { headers: { Cookie: adminCookie } }))
        .status,
    ).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/update/status`, { headers: { Cookie: modCookie } }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/update/status`, {
          headers: { Cookie: viewerCookie },
        })
      ).status,
    ).toBe(403);

    // POST /api/update/apply: ONLY Owner allowed (Admin/Mod/Viewer -> 403)
    for (const staffCookie of [adminCookie, modCookie, viewerCookie]) {
      const denied = await fetch(`${baseUrl}/api/update/apply`, {
        method: 'POST',
        headers: { Cookie: staffCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ restart: false }),
      });
      expect(denied.status).toBe(403);
    }

    // Owner succeeds & writes audit log
    const okApply = await fetch(`${baseUrl}/api/update/apply`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ restart: false }),
    });
    expect(okApply.status).toBe(200);
    const okData = (await okApply.json()) as {
      success: boolean;
      result: { updated: boolean; currentCommit: string };
    };
    expect(okData.success).toBe(true);
    expect(okData.result.updated).toBe(true);
    expect(okData.result.currentCommit).toBe('2222222');
    expect(restartCount).toBe(0);

    const auditRes = await fetch(
      `${baseUrl}/api/audit?action=system.update_apply`,
      { headers: { Cookie: ownerCookie } },
    );
    expect(auditRes.status).toBe(200);
    const auditData = (await auditRes.json()) as {
      entries: Array<{ action: string }>;
    };
    expect(auditData.entries.some((e) => e.action === 'system.update_apply')).toBe(
      true,
    );
  });

  test('compareSemver compares versions with optional v prefix and prerelease tags', () => {
    expect(compareSemver('2.0.0', 'v2.1.0')).toBe(1);
    expect(compareSemver('v2.0.0', '2.0.0')).toBe(0);
    expect(compareSemver('2.1.0', 'v2.0.0')).toBe(-1);
    expect(compareSemver('2.0.9', 'v2.0.10')).toBe(1);
    expect(compareSemver('2.1.0-beta.1', 'v2.1.0')).toBe(1);
    expect(compareSemver('2.1.0', 'v2.1.0-rc.1')).toBe(-1);
    expect(compareSemver('2.0.0', 'invalid-tag')).toBe(0);
  });

  test('release mode fetches latest GitHub release, verifies SHA-256, swaps binary safely, and triggers restart', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-rel-'));
    tempDirs.push(tempRoot);
    const execPath = path.join(tempRoot, 'mc-dashboard-win-x64.exe');
    const oldBytes = Buffer.from('OLD_BINARY_v2.0.0');
    const newBytes = Buffer.from('NEW_BINARY_v2.1.0_PAYLOAD');
    const expectedSha = crypto.createHash('sha256').update(newBytes).digest('hex');
    await fsp.writeFile(execPath, oldBytes);

    const longBody = 'A'.repeat(1800);
    const fetchCalls: string[] = [];
    const mockFetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push(url);
      if (url === 'https://api.github.com/repos/Purrfect-axf/Minecraft/releases/latest') {
        const headers = new Headers(init?.headers);
        expect(headers.get('Accept')).toBe('application/vnd.github+json');
        expect(headers.get('User-Agent')).toBe('mc-dashboard-v2');
        return new Response(
          JSON.stringify({
            tag_name: 'v2.1.0',
            html_url: 'https://github.com/Purrfect-axf/Minecraft/releases/tag/v2.1.0',
            body: longBody,
            published_at: '2026-12-08T12:00:00Z',
            assets: [
              {
                name: 'mc-dashboard-win-x64.exe',
                browser_download_url: 'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.1.0/mc-dashboard-win-x64.exe',
                size: newBytes.byteLength,
              },
              {
                name: 'mc-dashboard-win-x64.exe.sha256',
                browser_download_url: 'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.1.0/mc-dashboard-win-x64.exe.sha256',
                size: 96,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('.sha256')) {
        return new Response(`${expectedSha}  mc-dashboard-win-x64.exe\n`, { status: 200 });
      }
      if (url.endsWith('.exe')) {
        return new Response(newBytes, { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    let restartCount = 0;
    const bus = new NotificationBus();
    const svc = new UpdateService({
      rootDir: tempRoot,
      mode: 'release',
      appVersion: '2.0.0',
      releaseRepo: 'Purrfect-axf/Minecraft',
      execPath,
      fetchFn: mockFetch,
      processManager: { getActiveServerNames: () => [] },
      notificationBus: bus,
      onRequestRestart: () => {
        restartCount++;
      },
    });
    cleanups.push(() => svc.shutdown());

    const status = await svc.getStatus({ fetchRemote: true });
    expect(status.mode).toBe('release');
    expect(status.appVersion).toBe('2.0.0');
    expect(status.latestVersion).toBe('v2.1.0');
    expect(status.updateAvailable).toBe(true);
    expect(status.assetName).toBe('mc-dashboard-win-x64.exe');
    expect(status.assetSizeBytes).toBe(newBytes.byteLength);
    expect(status.releaseNotes?.length).toBe(1500);
    expect(status.releaseNotes?.endsWith('...')).toBe(true);

    // Cached release metadata is preserved without fetching remote again
    const callsBeforeCached = fetchCalls.length;
    const cachedStatus = await svc.getStatus({ fetchRemote: false });
    expect(fetchCalls.length).toBe(callsBeforeCached);
    expect(cachedStatus.latestVersion).toBe('v2.1.0');
    expect(cachedStatus.updateAvailable).toBe(true);

    // Apply update -> downloads, verifies SHA-256, swaps .exe/.old, cleans .new, requests restart
    const result = await svc.applyUpdate({ restart: true });
    expect(result.updated).toBe(true);
    expect(result.previousCommit).toBe('2.0.0');
    expect(result.currentCommit).toBe('v2.1.0');
    expect(result.restarting).toBe(true);
    expect(fs.readFileSync(execPath).equals(newBytes)).toBe(true);
    expect(fs.readFileSync(`${execPath}.old`).equals(oldBytes)).toBe(true);
    expect(fs.existsSync(`${execPath}.new`)).toBe(false);
    expect(bus.list()[0]?.title).toContain('อัปเดตแดชบอร์ดสำเร็จ');

    await new Promise((r) => setTimeout(r, 950));
    expect(restartCount).toBe(1);
  });

  test('release mode rejects SHA-256 mismatch, deletes .new, and protects existing binary', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-rel-bad-'));
    tempDirs.push(tempRoot);
    const execPath = path.join(tempRoot, 'mc-dashboard-win-x64.exe');
    const originalBytes = Buffer.from('ORIGINAL_UNTOUCHED_EXE');
    await fsp.writeFile(execPath, originalBytes);

    const mockFetch: typeof fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v2.2.0',
            assets: [
              {
                name: 'mc-dashboard-win-x64.exe',
                browser_download_url: 'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.2.0/mc-dashboard-win-x64.exe',
              },
              {
                name: 'mc-dashboard-win-x64.exe.sha256',
                browser_download_url: 'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.2.0/mc-dashboard-win-x64.exe.sha256',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('.sha256')) {
        return new Response(`${'0'.repeat(64)}  mc-dashboard-win-x64.exe\n`, { status: 200 });
      }
      if (url.endsWith('.exe')) {
        return new Response(Buffer.from('CORRUPTED_OR_TAMPERED_EXE'), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const svc = new UpdateService({
      rootDir: tempRoot,
      mode: 'release',
      appVersion: '2.0.0',
      execPath,
      fetchFn: mockFetch,
      processManager: { getActiveServerNames: () => [] },
    });

    let err: (Error & { status?: number }) | null = null;
    try {
      await svc.applyUpdate({ restart: false });
    } catch (e) {
      err = e as Error & { status?: number };
    }
    expect(err?.status).toBe(500);
    expect(err?.message).toContain('SHA-256');
    expect(fs.readFileSync(execPath).equals(originalBytes)).toBe(true);
    expect(fs.existsSync(`${execPath}.new`)).toBe(false);
    expect(fs.existsSync(`${execPath}.old`)).toBe(false);
  });

  test('release mode enforces 409 running-server guard, up-to-date short-circuit, and HTTPS URL check', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-rel-guard-'));
    tempDirs.push(tempRoot);
    const execPath = path.join(tempRoot, 'mc-dashboard-win-x64.exe');
    await fsp.writeFile(execPath, 'EXISTING_EXE');

    let latestTag = 'v2.1.0';
    let exeUrl = 'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.1.0/mc-dashboard-win-x64.exe';
    let fetchHits = 0;

    const mockFetch: typeof fetch = (async (input: string | URL | Request) => {
      fetchHits++;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: latestTag,
            assets: [
              { name: 'mc-dashboard-win-x64.exe', browser_download_url: exeUrl },
              {
                name: 'mc-dashboard-win-x64.exe.sha256',
                browser_download_url: 'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.1.0/mc-dashboard-win-x64.exe.sha256',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    const runningSvc = new UpdateService({
      rootDir: tempRoot,
      mode: 'release',
      appVersion: '2.0.0',
      execPath,
      fetchFn: mockFetch,
      processManager: { getActiveServerNames: () => ['Survival'] },
    });

    let conflictErr: (Error & { status?: number }) | null = null;
    try {
      await runningSvc.applyUpdate({ allowWhileRunning: false });
    } catch (e) {
      conflictErr = e as Error & { status?: number };
    }
    expect(conflictErr?.status).toBe(409);
    expect(fetchHits).toBe(0);

    // Up-to-date check when allowWhileRunning: true
    latestTag = 'v2.0.0';
    const upToDate = await runningSvc.applyUpdate({ allowWhileRunning: true });
    expect(upToDate.updated).toBe(false);
    expect(fetchHits).toBe(1);

    // Non-HTTPS download URL rejected
    latestTag = 'v2.2.0';
    exeUrl = 'http://insecure.example.com/mc-dashboard-win-x64.exe';
    let httpsErr: (Error & { status?: number }) | null = null;
    try {
      await runningSvc.applyUpdate({ allowWhileRunning: true });
    } catch (e) {
      httpsErr = e as Error & { status?: number };
    }
    expect(httpsErr?.status).toBe(400);
    expect(httpsErr?.message).toContain('HTTPS');
  });

  test('embedded client assets serve index, JS bundles, and clean SPA routes without distDir on disk', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-emb-'));
    tempDirs.push(tempRoot);
    const assetDir = path.join(tempRoot, 'embedded');
    await fsp.mkdir(assetDir, { recursive: true });
    const indexPath = path.join(assetDir, 'index.html');
    const jsPath = path.join(assetDir, 'app.js');
    await fsp.writeFile(indexPath, '<!doctype html><html><body>EMBEDDED_OK</body></html>', 'utf8');
    await fsp.writeFile(jsPath, 'console.log("embedded");', 'utf8');

    registerEmbeddedClientAssets({
      'index.html': indexPath,
      'assets/app.js': jsPath,
    });
    cleanups.push(() => registerEmbeddedClientAssets({}));

    const config: DashboardConfig = {
      password: 'owner-secret-password',
      serversPath: path.join(tempRoot, 'servers'),
      dataDir: path.join(tempRoot, 'data'),
      distDir: path.join(tempRoot, 'nonexistent-dist'),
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
      schedulerTickIntervalMs: 0,
    });
    const server: Server<WsClientData> = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    cleanups.push(() => {
      server.stop(true);
      runtime.shutdown();
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    const rootRes = await fetch(`${baseUrl}/`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get('content-type')).toContain('text/html');
    expect(await rootRes.text()).toContain('EMBEDDED_OK');

    const jsRes = await fetch(`${baseUrl}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('application/javascript');
    expect(await jsRes.text()).toContain('console.log("embedded")');

    const spaRes = await fetch(`${baseUrl}/servers/Lobby`);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain('EMBEDDED_OK');

    const blockedInternal = await fetch(`${baseUrl}/src/server/index.ts`);
    expect(blockedInternal.status).toBe(404);

    const blockedTraversal = await fetch(`${baseUrl}/../.env`);
    expect(blockedTraversal.status).toBe(404);
  });

  test('desktopMode release update prefers -setup.exe, verifies SHA-256, launches installer from temp, and never swaps execPath', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-desk-upd-'));
    tempDirs.push(tempRoot);
    const execPath = path.join(tempRoot, 'mc-dashboard-server.exe');
    const originalExec = Buffer.from('SIDECAR_EXECUTABLE_UNTOUCHED');
    await fsp.writeFile(execPath, originalExec);

    const installerBytes = Buffer.from('NSIS_SETUP_INSTALLER_v2.1.0');
    const expectedSha = crypto
      .createHash('sha256')
      .update(installerBytes)
      .digest('hex');

    const mockFetch: typeof fetch = (async (input: string | URL | Request) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v2.1.0',
            html_url: 'https://github.com/Purrfect-axf/Minecraft/releases/tag/v2.1.0',
            assets: [
              {
                name: 'mc-dashboard-win-x64.exe',
                browser_download_url:
                  'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.1.0/mc-dashboard-win-x64.exe',
                size: 1234,
              },
              {
                name: 'mc-dashboard-win-x64.exe.sha256',
                browser_download_url:
                  'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.1.0/mc-dashboard-win-x64.exe.sha256',
              },
              {
                name: 'MC Server Cockpit_2.1.0_x64-setup.exe',
                browser_download_url:
                  'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.1.0/MC.Server.Cockpit_2.1.0_x64-setup.exe',
                size: installerBytes.byteLength,
              },
              {
                name: 'MC Server Cockpit_2.1.0_x64-setup.exe.sha256',
                browser_download_url:
                  'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.1.0/MC.Server.Cockpit_2.1.0_x64-setup.exe.sha256',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('x64-setup.exe.sha256')) {
        return new Response(
          `${expectedSha}  MC Server Cockpit_2.1.0_x64-setup.exe\n`,
          { status: 200 },
        );
      }
      if (url.endsWith('x64-setup.exe')) {
        return new Response(installerBytes, { status: 200 });
      }
      return new Response('Unexpected URL', { status: 404 });
    }) as typeof fetch;

    const launchedPaths: string[] = [];
    const svc = new UpdateService({
      rootDir: tempRoot,
      mode: 'release',
      desktopMode: true,
      appVersion: '2.0.1',
      execPath,
      fetchFn: mockFetch,
      processManager: { getActiveServerNames: () => [] },
      launchInstallerFn: (installerPath) => {
        launchedPaths.push(installerPath);
      },
    });
    cleanups.push(() => {
      svc.shutdown();
      for (const p of launchedPaths) {
        try {
          fs.unlinkSync(p);
        } catch {}
      }
    });

    const status = await svc.getStatus({ fetchRemote: true });
    expect(status.desktopMode).toBe(true);
    expect(status.assetName).toBe('MC Server Cockpit_2.1.0_x64-setup.exe');
    expect(status.assetSizeBytes).toBe(installerBytes.byteLength);
    expect(status.updateAvailable).toBe(true);

    const res = await svc.applyUpdate({ restart: true });
    expect(res.updated).toBe(true);
    expect(res.restarting).toBe(false);
    expect(res.currentCommit).toBe('v2.1.0');
    expect(launchedPaths.length).toBe(1);
    expect(launchedPaths[0].startsWith(os.tmpdir())).toBe(true);
    expect(fs.readFileSync(launchedPaths[0]).equals(installerBytes)).toBe(true);
    expect(fs.readFileSync(execPath).equals(originalExec)).toBe(true);
    expect(fs.existsSync(`${execPath}.old`)).toBe(false);
    expect(fs.existsSync(`${execPath}.new`)).toBe(false);
  });

  test('desktopMode release update fails clearly with 400 when release lacks -setup.exe installer', async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-desk-noinst-'));
    tempDirs.push(tempRoot);
    const execPath = path.join(tempRoot, 'mc-dashboard-server.exe');
    await fsp.writeFile(execPath, 'SIDECAR_UNTOUCHED');

    const mockFetch: typeof fetch = (async (input: string | URL | Request) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v2.2.0',
            assets: [
              {
                name: 'mc-dashboard-win-x64.exe',
                browser_download_url:
                  'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.2.0/mc-dashboard-win-x64.exe',
              },
              {
                name: 'mc-dashboard-win-x64.exe.sha256',
                browser_download_url:
                  'https://github.com/Purrfect-axf/Minecraft/releases/download/v2.2.0/mc-dashboard-win-x64.exe.sha256',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('Unexpected', { status: 500 });
    }) as typeof fetch;

    const svc = new UpdateService({
      rootDir: tempRoot,
      mode: 'release',
      desktopMode: true,
      appVersion: '2.0.1',
      execPath,
      fetchFn: mockFetch,
      processManager: { getActiveServerNames: () => [] },
    });

    const status = await svc.getStatus({ fetchRemote: true });
    expect(status.desktopMode).toBe(true);
    expect(status.assetName).toBe('mc-dashboard-win-x64.exe');

    let err: (Error & { status?: number }) | null = null;
    try {
      await svc.applyUpdate({ restart: true });
    } catch (e) {
      err = e as Error & { status?: number };
    }
    expect(err?.status).toBe(400);
    expect(err?.message).toContain('-setup.exe');
    expect(fs.readFileSync(execPath, 'utf8')).toBe('SIDECAR_UNTOUCHED');
  });
});
