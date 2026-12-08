import { Hono } from 'hono';
import type {
  ContentCategoryFilterMode,
  ContentEnvironmentFilter,
  ContentProviderId,
  ContentSortOption,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import { requireRole } from '../middleware/auth.ts';
import { normalizeContentType } from '../services/content-providers/modrinth-provider.ts';
import { ContentService } from '../services/content-service.ts';
import type { UpgraderService } from '../services/upgrader-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

const VALID_ENV_FILTERS = new Set<ContentEnvironmentFilter>([
  'all',
  'server',
  'server_only',
  'client_only',
  'both_required',
]);

function parseCsvQuery(raw?: string): string[] | undefined {
  if (!raw) return undefined;
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

export function createContentRoutes({
  contentService,
  upgraderService,
  db,
}: {
  contentService: ContentService;
  upgraderService?: UpgraderService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/content/providers', (c) => {
    return c.json({
      success: true,
      providers: contentService.getProviders(),
    });
  });

  router.get('/content/facets', async (c) => {
    const provider = c.req.query('provider') || 'modrinth';
    const type = normalizeContentType(c.req.query('type') || 'mod');
    try {
      const facets = await contentService.getFacets(provider, type);
      return c.json({ success: true, ...facets });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 502),
      );
    }
  });

  router.get('/content/search', async (c) => {
    const provider = c.req.query('provider') || 'modrinth';
    const type = normalizeContentType(c.req.query('type') || 'mod');
    const query = c.req.query('query') || '';
    const loader = c.req.query('loader') || '';
    const loaders = parseCsvQuery(c.req.query('loaders'));
    const gameVersion = c.req.query('gameVersion') || '';
    const gameVersions = parseCsvQuery(c.req.query('gameVersions'));
    const category = c.req.query('category') || '';
    const categories = parseCsvQuery(c.req.query('categories'));
    const rawCatMode = c.req.query('categoryMode');
    const categoryMode: ContentCategoryFilterMode =
      rawCatMode === 'or' ? 'or' : 'and';
    const excludeCategories = parseCsvQuery(c.req.query('excludeCategories'));
    const rawEnv = c.req.query('environment');
    const environment =
      rawEnv && VALID_ENV_FILTERS.has(rawEnv as ContentEnvironmentFilter)
        ? (rawEnv as ContentEnvironmentFilter)
        : undefined;
    const hideClientOnly = c.req.query('hideClientOnly') === 'true';
    const openSourceOnly = c.req.query('openSourceOnly') === 'true';
    const license = c.req.query('license')?.trim() || undefined;
    const author = c.req.query('author')?.trim() || undefined;
    const minDownloads =
      Math.max(0, Number.parseInt(c.req.query('minDownloads') || '0', 10) || 0) ||
      undefined;
    const updatedWithinDays =
      Math.max(
        0,
        Number.parseInt(c.req.query('updatedWithinDays') || '0', 10) || 0,
      ) || undefined;
    const sort = (c.req.query('sort') || 'relevance') as ContentSortOption;
    const page = Math.max(
      1,
      Number.parseInt(c.req.query('page') || '1', 10) || 1,
    );
    const limit = Math.max(
      1,
      Math.min(50, Number.parseInt(c.req.query('limit') || '20', 10) || 20),
    );

    try {
      const result = await contentService.search(provider, {
        type,
        query,
        loader: loader || undefined,
        loaders,
        gameVersion: gameVersion || undefined,
        gameVersions,
        category: category || undefined,
        categories,
        categoryMode,
        excludeCategories,
        environment,
        hideClientOnly,
        openSourceOnly: openSourceOnly || undefined,
        license,
        author,
        minDownloads,
        updatedWithinDays,
        sort,
        page,
        limit,
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 502),
      );
    }
  });

  router.get('/content/:provider/projects/:id', async (c) => {
    const provider = c.req.param('provider');
    const projectId = c.req.param('id');
    try {
      const project = await contentService.getProject(provider, projectId);
      return c.json({ success: true, project });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/content/:provider/projects/:id/versions', async (c) => {
    const provider = c.req.param('provider');
    const projectId = c.req.param('id');
    const loader = c.req.query('loader') || undefined;
    const gameVersion = c.req.query('gameVersion') || undefined;
    const featuredOnly = c.req.query('featuredOnly') === 'true';

    try {
      const versions = await contentService.getVersions(provider, projectId, {
        loader,
        gameVersion,
        featuredOnly,
      });
      return c.json({ success: true, versions });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/content/install', async (c) => {
    const body = await readJsonBody<{
      serverName?: string;
      provider?: ContentProviderId;
      projectId?: string;
      versionId?: string;
      loader?: string;
      gameVersion?: string;
      installDependencies?: boolean;
      dependencyProjectIds?: string[];
      requireResourcePack?: boolean;
      replaceOldFileName?: string;
    }>(c);

    if (!body.serverName || !body.projectId) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }

    try {
      const result = await contentService.installContent({
        serverName: body.serverName,
        provider: body.provider || 'modrinth',
        projectId: body.projectId,
        versionId: body.versionId,
        loader: body.loader,
        gameVersion: body.gameVersion,
        installDependencies: body.installDependencies !== false,
        dependencyProjectIds: Array.isArray(body.dependencyProjectIds)
          ? body.dependencyProjectIds
          : undefined,
        requireResourcePack: body.requireResourcePack,
        replaceOldFileName: body.replaceOldFileName,
      });

      recordAudit(db, c, 'content.install', body.serverName, {
        provider: body.provider || 'modrinth',
        projectId: body.projectId,
        versionId: result.versionId,
        contentType: result.contentType,
        fileName: result.fileName,
      });

      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/content/install-modpack', async (c) => {
    const body = await readJsonBody<{
      newServerName?: string;
      projectId?: string;
      versionId?: string;
      ram?: number;
      port?: number;
      async?: boolean;
    }>(c);

    if (!body.newServerName || !body.projectId) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }

    try {
      if (body.async === false) {
        const result = await contentService.installModpackAsNewServer({
          newServerName: body.newServerName,
          projectId: body.projectId,
          versionId: body.versionId,
          ram: body.ram,
          port: body.port,
        });
        recordAudit(db, c, 'content.install_modpack', body.newServerName, {
          projectId: body.projectId,
          loader: result.loader,
          gameVersion: result.gameVersion,
        });
        return c.json({ success: true, ...result });
      }

      const job = contentService.startInstallModpackJob({
        newServerName: body.newServerName,
        projectId: body.projectId,
        versionId: body.versionId,
        ram: body.ram,
        port: body.port,
      });
      recordAudit(db, c, 'content.install_modpack', job.serverName, {
        projectId: body.projectId,
        versionId: body.versionId,
        jobId: job.id,
      });
      return c.json(
        {
          success: true,
          jobId: job.id,
          job,
          message: `กำลังสร้างเซิร์ฟเวอร์ "${job.serverName}" จาก Modpack...`,
        },
        202,
      );
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/content/jobs/:jobId', (c) => {
    const job = contentService.getJob(c.req.param('jobId'));
    if (!job) {
      return c.json({ success: false, error: 'ไม่พบงานติดตั้งนี้' }, 404);
    }
    return c.json({ success: true, job });
  });

  router.get('/servers/:name/content/installed', async (c) => {
    const serverName = c.req.param('name');
    try {
      const data = await contentService.listInstalled(serverName);
      return c.json({ success: true, ...data });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/content/toggle', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ folder?: string; fileName?: string }>(c);
    if (!body.folder || !body.fileName) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }
    try {
      const result = await contentService.toggleInstalled(
        serverName,
        body.folder,
        body.fileName,
      );
      recordAudit(db, c, 'content.toggle', serverName, result);
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/content/check-updates', async (c) => {
    const serverName = c.req.param('name');
    try {
      const updates = await contentService.checkUpdates(serverName);
      return c.json({ success: true, updates });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.delete('/servers/:name/content/item', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ folder?: string; fileName?: string }>(c);
    const folder = body.folder || c.req.query('folder') || '';
    const fileName = body.fileName || c.req.query('fileName') || '';
    if (!folder || !fileName) {
      return c.json({ success: false, error: 'ข้อมูลไม่ครบ' }, 400);
    }
    try {
      await contentService.deleteInstalled(serverName, folder, fileName);
      recordAudit(db, c, 'content.delete', serverName, { folder, fileName });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/content/client-modlist', async (c) => {
    const serverName = c.req.param('name');
    try {
      const modlist = await contentService.getClientModlist(serverName);
      return c.json({ success: true, ...modlist });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/content/export-client-pack', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{
      packName?: string;
      versionNumber?: string;
      includeConfigs?: boolean;
    }>(c);

    try {
      const exported = await contentService.exportClientModpack(serverName, {
        packName: body.packName,
        versionNumber: body.versionNumber,
        includeConfigs: Boolean(body.includeConfigs),
      });
      recordAudit(db, c, 'content.export_client_pack', serverName, {
        fileName: exported.fileName,
        includeConfigs: Boolean(body.includeConfigs),
        modCount: exported.summary.items.length,
      });

      return new Response(new Uint8Array(exported.buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/x-modrinth-modpack+zip',
          'Content-Disposition': `attachment; filename="${exported.fileName}"`,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/upgrade/plan', async (c) => {
    if (!upgraderService) {
      return c.json(
        { success: false, error: 'Upgrader service unavailable' },
        503,
      );
    }
    const serverName = c.req.param('name');
    const targetVersion = c.req.query('targetVersion') || undefined;
    try {
      const plan = await upgraderService.getUpgradePlan(serverName, targetVersion);
      return c.json({ success: true, ...plan });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post(
    '/servers/:name/upgrade/execute',
    requireRole('owner', 'admin'),
    async (c) => {
      if (!upgraderService) {
        return c.json(
          { success: false, error: 'Upgrader service unavailable' },
          503,
        );
      }
      const serverName = c.req.param('name');
      const body = await readJsonBody<{
        targetVersion?: string;
        loaderVersion?: string;
        upgradeMods?: boolean;
        disableIncompatibleMods?: boolean;
      }>(c);
      if (!body.targetVersion) {
        return c.json(
          { success: false, error: 'กรุณาระบุ targetVersion' },
          400,
        );
      }

      try {
        const result = await upgraderService.executeUpgrade(serverName, {
          targetVersion: body.targetVersion,
          loaderVersion: body.loaderVersion,
          upgradeMods: body.upgradeMods !== false,
          disableIncompatibleMods: body.disableIncompatibleMods !== false,
        });
        recordAudit(db, c, 'server.upgrade', serverName, {
          fromVersion: result.fromVersion,
          targetVersion: result.targetVersion,
          backupFile: result.backupFile,
          upgradedModsCount: result.upgradedModsCount,
          disabledModsCount: result.disabledModsCount,
        });
        return c.json({ success: true, ...result });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  router.post(
    '/servers/:name/upgrade/rollback',
    requireRole('owner', 'admin'),
    async (c) => {
      if (!upgraderService) {
        return c.json(
          { success: false, error: 'Upgrader service unavailable' },
          503,
        );
      }
      const serverName = c.req.param('name');
      try {
        const result = await upgraderService.rollbackUpgrade(serverName);
        recordAudit(db, c, 'server.upgrade_rollback', serverName, {
          restoredFromVersion: result.restoredFromVersion,
          rolledBackFromVersion: result.rolledBackFromVersion,
          reEnabledMods: result.reEnabledMods,
        });
        return c.json({ success: true, ...result });
      } catch (e) {
        return c.json(
          { success: false, error: (e as Error).message },
          getErrorStatus(e, 400),
        );
      }
    },
  );

  return router;
}
