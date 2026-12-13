import { afterEach, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import { createDashboardRuntime } from '../src/server/app.ts';
import { type DashboardConfig, loadEnvFile } from '../src/server/config.ts';
import { hashPassword } from '../src/server/middleware/auth.ts';
import type { RconConstructorLike } from '../src/server/services/rcon-service.ts';
import type { WsClientData } from '../src/server/services/ws-hub.ts';
import type { SystemSettingsInfo } from '../src/shared/types.ts';

interface Fixture {
  server: Server<WsClientData>;
  baseUrl: string;
  tempRoot: string;
  envPath: string;
  serversPath: string;
  runtime: ReturnType<typeof createDashboardRuntime>;
  stopped: boolean;
}

const FAKE_RCON: RconConstructorLike = {
  async connect() {
    return {
      async send(cmd: string) {
        return `Executed: ${cmd}`;
      },
      async end() {},
    };
  },
};

const FAKE_SYSINFO = {
  async currentLoad() {
    return { currentLoad: 10.0 };
  },
  async fsSize() {
    return [
      { mount: 'C:', available: 200 * 1024 ** 3, size: 500 * 1024 ** 3 },
    ];
  },
};

describe('System Settings & Password Change API', () => {
  const fixtures: Fixture[] = [];

  async function startFixture(): Promise<Fixture> {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'mc-v2-sys-'));
    const serversPath = path.join(tempRoot, 'servers');
    const dataDir = path.join(tempRoot, 'data');
    const distDir = path.join(tempRoot, 'dist-client');
    const envPath = path.join(tempRoot, '.env');

    await fsp.mkdir(serversPath, { recursive: true });
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.mkdir(distDir, { recursive: true });
    await fsp.writeFile(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body>OK</body></html>',
      'utf8',
    );
    await fsp.writeFile(
      envPath,
      'PORT=3090\nDASHBOARD_PASSWORD=initial-pass-123\n',
      'utf8',
    );

    const config: DashboardConfig = {
      password: 'initial-pass-123',
      serversPath,
      dataDir,
      distDir,
      host: '127.0.0.1',
      port: 0,
      publicHost: '',
      maxUploadMb: 500,
      maxUploadBytes: 500 * 1024 * 1024,
      discordWebhookUrl:
        'https://discord.com/api/webhooks/123456789012345678/super-secret-webhook-token-xyz',
      curseforgeApiKey: '$2a$10$secretCurseForgeKeyExample12345',
      appRoot: tempRoot,
      envPath,
      setupRequired: false,
      compiledBinary: false,
      nodeName: 'InitialNode',
      discoveryEnabled: false,
      discoveryPort: 3091,
    };

    const runtime = createDashboardRuntime(config, {
      systemInfo: FAKE_SYSINFO,
      rconClass: FAKE_RCON,
      sampleIntervalMs: 0,
      externalScanIntervalMs: 0,
      wsBatchIntervalMs: 10,
      schedulerTickIntervalMs: 0,
    });

    const server = Bun.serve<WsClientData>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        return runtime.handleFetch(req, srv);
      },
      websocket: runtime.websocket,
    });
    if (server.port) {
      runtime.setListeningPort(server.port);
    }

    const f: Fixture = {
      server,
      baseUrl: `http://127.0.0.1:${server.port}`,
      tempRoot,
      envPath,
      serversPath,
      runtime,
      stopped: false,
    };
    fixtures.push(f);
    return f;
  }

  async function loginCookie(
    baseUrl: string,
    password: string,
    username?: string,
  ): Promise<string> {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(username ? { username, password } : { password }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie') || '';
    const m = /dashboard_session=([^;]+)/.exec(cookie);
    if (!m) throw new Error('Missing cookie');
    return `dashboard_session=${m[1]}`;
  }

  afterEach(async () => {
    for (const f of fixtures) {
      if (!f.stopped) {
        f.stopped = true;
        try {
          f.server.stop(true);
        } catch {}
        try {
          f.runtime.shutdown();
        } catch {}
      }
      await fsp.rm(f.tempRoot, { recursive: true, force: true }).catch(() => {});
    }
    fixtures.length = 0;
  });

  test('GET /api/system/settings masks secrets and blocks Staff/Viewer (403)', async () => {
    const f = await startFixture();
    const ownerCookie = await loginCookie(f.baseUrl, 'initial-pass-123');

    const getRes = await fetch(`${f.baseUrl}/api/system/settings`, {
      headers: { Cookie: ownerCookie },
    });
    expect(getRes.status).toBe(200);
    const rawBody = await getRes.text();
    expect(rawBody).not.toContain('super-secret-webhook-token-xyz');
    expect(rawBody).not.toContain('secretCurseForgeKeyExample12345');

    const json = JSON.parse(rawBody) as { settings: SystemSettingsInfo };
    expect(json.settings.nodeName).toBe('InitialNode');
    expect(json.settings.discordWebhookConfigured).toBe(true);
    expect(json.settings.discordWebhookPreview).toBe(
      'https://discord.com/api/webhooks/123456...',
    );
    expect(json.settings.curseforgeApiKeyConfigured).toBe(true);
    expect(json.settings.maxUploadMb).toBe(500);

    // RBAC: Staff admin & viewer blocked with 403
    f.runtime.services.db.createDashboardUser({
      username: 'adminuser',
      passwordHash: hashPassword('admin-pass-123'),
      role: 'admin',
    });
    f.runtime.services.db.createDashboardUser({
      username: 'vieweruser',
      passwordHash: hashPassword('viewer-pass-123'),
      role: 'viewer',
    });
    const adminCookie = await loginCookie(
      f.baseUrl,
      'admin-pass-123',
      'adminuser',
    );
    const viewerCookie = await loginCookie(
      f.baseUrl,
      'viewer-pass-123',
      'vieweruser',
    );

    for (const cookie of [adminCookie, viewerCookie]) {
      expect(
        (
          await fetch(`${f.baseUrl}/api/system/settings`, {
            headers: { Cookie: cookie },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${f.baseUrl}/api/system/settings`, {
            method: 'PUT',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ nodeName: 'Hack' }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${f.baseUrl}/api/system/password`, {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              currentPassword: 'initial-pass-123',
              newPassword: 'new-pass-456',
            }),
          })
        ).status,
      ).toBe(403);
    }
  });

  test('PUT /api/system/settings updates .env, hot-updates services, validates inputs, and blocks serversPath change (409) when server is running', async () => {
    const f = await startFixture();
    const ownerCookie = await loginCookie(f.baseUrl, 'initial-pass-123');

    // Validation errors -> 400
    const badWebhook = await fetch(`${f.baseUrl}/api/system/settings`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        discordWebhookUrl: 'http://evil.com/api/webhooks/1/2',
      }),
    });
    expect(badWebhook.status).toBe(400);

    const badUpload = await fetch(`${f.baseUrl}/api/system/settings`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxUploadMb: 5 }),
    });
    expect(badUpload.status).toBe(400);

    // Valid update including new serversPath (no active servers)
    const nextServersPath = path.join(f.tempRoot, 'servers-v2');
    const newWebhook =
      'https://discordapp.com/api/webhooks/998877665544/new-secret-token-abc';
    const newCfKey = '$2a$10$updatedCurseForgeApiKeyXYZ';

    const putRes = await fetch(`${f.baseUrl}/api/system/settings`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeName: 'RenamedNode',
        serversPath: nextServersPath,
        discordWebhookUrl: newWebhook,
        curseforgeApiKey: newCfKey,
        maxUploadMb: 1024,
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { settings: SystemSettingsInfo };
    expect(putJson.settings.nodeName).toBe('RenamedNode');
    expect(putJson.settings.serversPath).toBe(path.resolve(nextServersPath));
    expect(putJson.settings.maxUploadMb).toBe(1024);
    expect(putJson.settings.discordWebhookPreview).toBe(
      'https://discordapp.com/api/webhooks/998877...',
    );

    // Verify .env persisted & hot-updated services
    const envLoaded = loadEnvFile(f.envPath, { mutateProcessEnv: false });
    expect(envLoaded.NODE_NAME).toBe('RenamedNode');
    expect(envLoaded.MC_SERVERS_PATH).toBe(path.resolve(nextServersPath));
    expect(envLoaded.DISCORD_WEBHOOK_URL).toBe(newWebhook);
    expect(envLoaded.CURSEFORGE_API_KEY).toBe(newCfKey);
    expect(envLoaded.MAX_UPLOAD_MB).toBe('1024');
    expect(f.runtime.services.discordService.webhookUrl).toBe(newWebhook);
    expect(f.runtime.services.curseforgeProvider.isConfigured()).toBe(true);
    expect(f.runtime.services.serverPaths.root).toBe(
      path.resolve(nextServersPath),
    );
    const snap = await f.runtime.services.telemetryService.getCurrentSnapshot();
    expect(snap.maxUploadMb).toBe(1024);
    expect(snap.discordWebhookConfigured).toBe(true);

    // Audit log must not leak secret token or API key
    const auditLogs = f.runtime.services.db.queryAuditLogs({
      action: 'system.settings_update',
      limit: 5,
    });
    expect(auditLogs).toHaveLength(1);
    const auditText = JSON.stringify(auditLogs[0]);
    expect(auditText).not.toContain('new-secret-token-abc');
    expect(auditText).not.toContain('updatedCurseForgeApiKeyXYZ');

    // Clear webhook and CurseForge key
    const clearRes = await fetch(`${f.baseUrl}/api/system/settings`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ discordWebhookUrl: '', curseforgeApiKey: '' }),
    });
    expect(clearRes.status).toBe(200);
    const clearJson = (await clearRes.json()) as {
      settings: SystemSettingsInfo;
    };
    expect(clearJson.settings.discordWebhookConfigured).toBe(false);
    expect(clearJson.settings.discordWebhookPreview).toBeNull();
    expect(clearJson.settings.curseforgeApiKeyConfigured).toBe(false);
    expect(f.runtime.services.curseforgeProvider.isConfigured()).toBe(false);

    // Simulate active running server -> changing serversPath must return 409
    const pm = f.runtime.services.processManager as unknown as {
      getActiveServerNames: () => string[];
      hasAnyActiveServer: () => boolean;
    };
    pm.getActiveServerNames = () => ['Survival'];
    pm.hasAnyActiveServer = () => true;

    const blockedPathRes = await fetch(`${f.baseUrl}/api/system/settings`, {
      method: 'PUT',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serversPath: path.join(f.tempRoot, 'servers-v3'),
      }),
    });
    expect(blockedPathRes.status).toBe(409);
    expect(f.runtime.services.serverPaths.root).toBe(
      path.resolve(nextServersPath),
    );
  });

  test('POST /api/system/password verifies current password, persists .env, and allows immediate login with new password', async () => {
    const f = await startFixture();
    const ownerCookie = await loginCookie(f.baseUrl, 'initial-pass-123');

    // Wrong current password -> 401
    const wrongRes = await fetch(`${f.baseUrl}/api/system/password`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'wrong-password',
        newPassword: 'new-owner-pass-999',
      }),
    });
    expect(wrongRes.status).toBe(401);

    // Too short new password -> 400
    const shortRes = await fetch(`${f.baseUrl}/api/system/password`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'initial-pass-123',
        newPassword: '123',
      }),
    });
    expect(shortRes.status).toBe(400);

    // Valid password change -> 200
    const okRes = await fetch(`${f.baseUrl}/api/system/password`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'initial-pass-123',
        newPassword: 'new-owner-pass-999',
      }),
    });
    expect(okRes.status).toBe(200);

    // .env updated
    const envLoaded = loadEnvFile(f.envPath, { mutateProcessEnv: false });
    expect(envLoaded.DASHBOARD_PASSWORD).toBe('new-owner-pass-999');

    // Old password rejected, new password succeeds immediately
    const oldLogin = await fetch(`${f.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'initial-pass-123' }),
    });
    expect(oldLogin.status).toBe(401);

    const newCookie = await loginCookie(f.baseUrl, 'new-owner-pass-999');
    expect(newCookie).toContain('dashboard_session=');

    // Audit log does not leak password
    const auditLogs = f.runtime.services.db.queryAuditLogs({
      action: 'system.password_change',
      limit: 5,
    });
    expect(auditLogs).toHaveLength(1);
    const auditText = JSON.stringify(auditLogs[0]);
    expect(auditText).not.toContain('initial-pass-123');
    expect(auditText).not.toContain('new-owner-pass-999');
  });
});
