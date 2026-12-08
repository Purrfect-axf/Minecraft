import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import type { DashboardConfig } from '../src/server/config.ts';
import { NotificationBus } from '../src/server/services/notification-bus.ts';
import {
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
});
