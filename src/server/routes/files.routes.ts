import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { FileService, UploadedFileLike } from '../services/file-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

function isUploadedFileLike(value: unknown): value is UploadedFileLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'arrayBuffer' in value &&
    typeof (value as UploadedFileLike).arrayBuffer === 'function' &&
    'size' in value
  );
}

export function createFilesRoutes({
  fileService,
  db,
}: {
  fileService: FileService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.post('/files/list', async (c) => {
    const { serverName = '', subPath = '' } = await readJsonBody<{
      serverName?: string;
      subPath?: string;
    }>(c);
    try {
      const data = await fileService.list(serverName, subPath);
      return c.json({ success: true, ...data });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/read', async (c) => {
    const { serverName = '', filePath = '' } = await readJsonBody<{
      serverName?: string;
      filePath?: string;
    }>(c);
    try {
      const data = await fileService.read(serverName, filePath);
      return c.json({ success: true, ...data });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/create', async (c) => {
    const {
      serverName = '',
      subPath = '',
      fileName = '',
      content = '',
    } = await readJsonBody<{
      serverName?: string;
      subPath?: string;
      fileName?: string;
      content?: string;
    }>(c);
    try {
      const result = await fileService.createFile(
        serverName,
        subPath,
        fileName,
        content,
      );
      recordAudit(db, c, 'file.create', serverName, {
        subPath,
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

  router.post('/files/write', async (c) => {
    const { serverName = '', filePath = '', content = '' } = await readJsonBody<{
      serverName?: string;
      filePath?: string;
      content?: string;
    }>(c);
    try {
      await fileService.write(serverName, filePath, content);
      recordAudit(db, c, 'file.write', serverName, { filePath });
      return c.json({ success: true, message: 'บันทึกไฟล์เรียบร้อย!' });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/upload', async (c) => {
    try {
      const body = await c.req.parseBody();
      const serverName = String(body.serverName ?? '');
      const subPath = String(body.subPath ?? '');
      const rawFile = body.file;
      const uploaded = isUploadedFileLike(rawFile) ? rawFile : null;

      const result = await fileService.saveUploadedFile(
        serverName,
        subPath,
        uploaded,
      );
      recordAudit(db, c, 'file.upload', serverName, {
        subPath,
        fileName: result.fileName,
      });
      return c.json({ success: true, fileName: result.fileName });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/delete', async (c) => {
    const { serverName = '', filePath = '' } = await readJsonBody<{
      serverName?: string;
      filePath?: string;
    }>(c);
    try {
      await fileService.remove(serverName, filePath);
      recordAudit(db, c, 'file.delete', serverName, { filePath });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/bulk-delete', async (c) => {
    const { serverName = '', paths = [] } = await readJsonBody<{
      serverName?: string;
      paths?: string[];
    }>(c);
    try {
      const result = await fileService.removeMany(serverName, paths);
      recordAudit(db, c, 'file.bulk_delete', serverName, {
        count: result.deletedCount,
        paths: result.deleted.slice(0, 20),
      });
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/mkdir', async (c) => {
    const { serverName = '', subPath = '', folderName = '' } = await readJsonBody<{
      serverName?: string;
      subPath?: string;
      folderName?: string;
    }>(c);
    try {
      await fileService.mkdir(serverName, subPath, folderName);
      recordAudit(db, c, 'file.mkdir', serverName, { subPath, folderName });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/rename', async (c) => {
    const { serverName = '', oldPath = '', newName = '' } = await readJsonBody<{
      serverName?: string;
      oldPath?: string;
      newName?: string;
    }>(c);
    try {
      await fileService.rename(serverName, oldPath, newName);
      recordAudit(db, c, 'file.rename', serverName, { oldPath, newName });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/duplicate', async (c) => {
    const { serverName = '', filePath = '' } = await readJsonBody<{
      serverName?: string;
      filePath?: string;
    }>(c);
    try {
      await fileService.duplicate(serverName, filePath);
      recordAudit(db, c, 'file.duplicate', serverName, { filePath });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/zip', async (c) => {
    const { serverName = '', filePath = '' } = await readJsonBody<{
      serverName?: string;
      filePath?: string;
    }>(c);
    try {
      await fileService.zip(serverName, filePath);
      recordAudit(db, c, 'file.zip', serverName, { filePath });
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/files/unzip', async (c) => {
    const { serverName = '', filePath = '' } = await readJsonBody<{
      serverName?: string;
      filePath?: string;
    }>(c);
    try {
      const report = await fileService.unzip(serverName, filePath);
      recordAudit(db, c, 'file.unzip', serverName, { filePath });
      return c.json({ success: true, ...report });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.get('/servers/:name/icon', async (c) => {
    try {
      const serverName = c.req.param('name');
      const pngBuffer = await fileService.readServerIcon(serverName);
      if (!pngBuffer) {
        return c.json({ success: false, error: 'ไม่พบ server-icon.png' }, 404);
      }
      return new Response(new Uint8Array(pngBuffer), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-cache',
        },
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/icon', async (c) => {
    try {
      const serverName = c.req.param('name');
      const body = await c.req.parseBody();
      const raw = body.file ?? body.icon;
      const uploaded = isUploadedFileLike(raw) ? raw : null;
      const result = await fileService.saveServerIcon(serverName, uploaded);
      recordAudit(db, c, 'server.icon_upload', serverName, result);
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.delete('/servers/:name/icon', async (c) => {
    try {
      const serverName = c.req.param('name');
      await fileService.remove(serverName, 'server-icon.png');
      recordAudit(db, c, 'server.icon_delete', serverName);
      return c.json({ success: true });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/config/icon', async (c) => {
    try {
      const body = await c.req.parseBody();
      const serverName = String(body.serverName ?? '');
      const raw = body.file ?? body.icon;
      const uploaded = isUploadedFileLike(raw) ? raw : null;
      const result = await fileService.saveServerIcon(serverName, uploaded);
      recordAudit(db, c, 'server.icon_upload', serverName, result);
      return c.json({ success: true, ...result });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  return router;
}
