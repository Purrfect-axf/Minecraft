import { Hono } from 'hono';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { ChatService } from '../services/chat-service.ts';
import {
  type AppEnv,
  getErrorStatus,
  readJsonBody,
  recordAudit,
} from './helpers.ts';

export function createChatRoutes({
  chatService,
  db,
}: {
  chatService: ChatService;
  db: DashboardDatabase;
}) {
  const router = new Hono<AppEnv>();

  router.get('/servers/:name/chat', async (c) => {
    const serverName = c.req.param('name');
    const limitParam = Number.parseInt(c.req.query('limit') || '', 10);
    const limit =
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(300, limitParam)
        : 200;

    try {
      const messages = await chatService.getMessages(serverName, limit);
      return c.json({ success: true, messages });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  router.post('/servers/:name/chat', async (c) => {
    const serverName = c.req.param('name');
    const body = await readJsonBody<{ message?: unknown }>(c);
    const actor = c.get('user');
    const username = actor?.username || 'owner';

    try {
      const result = await chatService.sendChat(
        serverName,
        username,
        body.message,
      );
      recordAudit(db, c, 'chat.send', serverName, {
        method: result.method,
        message: result.entry.message.slice(0, 120),
      });
      return c.json({
        success: true,
        entry: result.entry,
        method: result.method,
      });
    } catch (e) {
      return c.json(
        { success: false, error: (e as Error).message },
        getErrorStatus(e, 400),
      );
    }
  });

  return router;
}
