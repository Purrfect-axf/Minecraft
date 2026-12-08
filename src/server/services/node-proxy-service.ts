import crypto from 'node:crypto';
import type {
  LocalNodeTokenStatus,
  RemoteNodeSummary,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';

const LOCAL_TOKEN_HASH_KEY = 'remote_node_token_hash';
const LOCAL_TOKEN_ENABLED_KEY = 'remote_node_token_enabled';

const PROBE_TIMEOUT_MS = 2500;
const NORMAL_PROXY_TIMEOUT_MS = 30_000;
const LONG_PROXY_TIMEOUT_MS = 300_000;

const LONG_PROXY_PATH_HINTS = [
  '/upload',
  '/backup',
  '/export-client-pack',
  '/install',
  '/create',
  '/upgrade',
];

const STRIP_REQUEST_HEADERS = new Set([
  'host',
  'cookie',
  'origin',
  'referer',
  'x-target-node',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'accept-encoding',
  'authorization',
]);

const STRIP_RESPONSE_HEADERS = new Set([
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'connection',
  'keep-alive',
  'set-cookie',
]);

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function makeError(message: string, status = 400): Error {
  const err = new Error(message) as Error & { status?: number };
  err.status = status;
  return err;
}

export class NodeProxyService {
  private readonly db: DashboardDatabase;
  private readonly remoteNodeTokenEnv: string;
  private readonly fetchImpl: typeof fetch;

  constructor({
    db,
    remoteNodeTokenEnv = '',
    fetchFn = globalThis.fetch,
  }: {
    db: DashboardDatabase;
    remoteNodeTokenEnv?: string;
    fetchFn?: typeof fetch;
  }) {
    this.db = db;
    this.remoteNodeTokenEnv = String(remoteNodeTokenEnv || '').trim();
    this.fetchImpl = fetchFn;
  }

  getLocalTokenStatus(): LocalNodeTokenStatus {
    const hashEntry = this.db.getAppSetting(LOCAL_TOKEN_HASH_KEY);
    const enabledEntry = this.db.getAppSetting(LOCAL_TOKEN_ENABLED_KEY);
    const hasEnv = this.remoteNodeTokenEnv.length >= 16;
    const hasDb = Boolean(hashEntry?.value && hashEntry.value.length === 64);
    const dbEnabled = hasDb && enabledEntry?.value !== '0';

    return {
      configured: hasDb || hasEnv,
      enabled: dbEnabled || hasEnv,
      fromEnv: !dbEnabled && hasEnv,
      updatedAt: hashEntry?.updatedAt ?? enabledEntry?.updatedAt ?? null,
    };
  }

  rotateLocalToken(): { token: string; status: LocalNodeTokenStatus } {
    const token = crypto.randomBytes(32).toString('hex');
    this.db.setAppSetting(LOCAL_TOKEN_HASH_KEY, sha256Hex(token));
    this.db.setAppSetting(LOCAL_TOKEN_ENABLED_KEY, '1');
    return {
      token,
      status: this.getLocalTokenStatus(),
    };
  }

  revokeLocalToken(): LocalNodeTokenStatus {
    this.db.deleteAppSetting(LOCAL_TOKEN_HASH_KEY);
    this.db.setAppSetting(LOCAL_TOKEN_ENABLED_KEY, '0');
    return this.getLocalTokenStatus();
  }

  verifyIncomingToken(rawToken: string): boolean {
    const candidate = String(rawToken || '').trim();
    if (candidate.length < 16) return false;
    const candidateDigest = sha256Buffer(candidate);

    const hashEntry = this.db.getAppSetting(LOCAL_TOKEN_HASH_KEY);
    const enabledEntry = this.db.getAppSetting(LOCAL_TOKEN_ENABLED_KEY);
    if (
      hashEntry?.value &&
      hashEntry.value.length === 64 &&
      enabledEntry?.value !== '0'
    ) {
      try {
        const expectedBuf = Buffer.from(hashEntry.value, 'hex');
        if (
          expectedBuf.length === candidateDigest.length &&
          crypto.timingSafeEqual(candidateDigest, expectedBuf)
        ) {
          return true;
        }
      } catch {
        // Ignore malformed stored hex digest
      }
    }

    if (this.remoteNodeTokenEnv.length >= 16) {
      const envDigest = sha256Buffer(this.remoteNodeTokenEnv);
      if (crypto.timingSafeEqual(candidateDigest, envDigest)) {
        return true;
      }
    }

    return false;
  }

  private sanitizeName(raw: unknown): string {
    const clean = String(raw ?? '')
      .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
      .trim();
    if (clean.length < 1 || clean.length > 60) {
      throw makeError('ชื่อเครื่องลูกต้องมีความยาว 1–60 ตัวอักษร', 400);
    }
    return clean;
  }

  private validateBaseUrl(raw: unknown): string {
    const s = String(raw ?? '').trim();
    if (!s || /[\r\n\0\x00-\x1f\x7f]/.test(s)) {
      throw makeError('URL เครื่องลูกไม่ถูกต้อง', 400);
    }
    let parsed: URL;
    try {
      parsed = new URL(s);
    } catch {
      throw makeError(
        'URL เครื่องลูกไม่ถูกต้อง (ต้องขึ้นต้นด้วย http:// หรือ https://)',
        400,
      );
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw makeError(
        'URL เครื่องลูกต้องใช้โปรโตคอล http:// หรือ https:// เท่านั้น',
        400,
      );
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw makeError(
        'URL เครื่องลูกต้องไม่มี user/pass, query หรือ fragment',
        400,
      );
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  }

  private validateTokenSecret(raw: unknown, required: boolean): string | undefined {
    if (raw === undefined) {
      if (required) {
        throw makeError('กรุณากรอก Node Token (อย่างน้อย 16 ตัวอักษร)', 400);
      }
      return undefined;
    }
    const clean = String(raw).trim();
    if (!clean) {
      if (required) {
        throw makeError('กรุณากรอก Node Token (อย่างน้อย 16 ตัวอักษร)', 400);
      }
      return undefined;
    }
    if (/[\r\n\0\x00-\x1f\x7f]/.test(clean) || clean.length < 16) {
      throw makeError('Node Token ต้องมีความยาวอย่างน้อย 16 ตัวอักษร', 400);
    }
    return clean;
  }

  listNodes(): RemoteNodeSummary[] {
    return this.db.listRemoteNodes();
  }

  createRemoteNode(input: {
    name?: unknown;
    baseUrl?: unknown;
    tokenSecret?: unknown;
    enabled?: unknown;
  }): RemoteNodeSummary {
    const name = this.sanitizeName(input.name);
    const baseUrl = this.validateBaseUrl(input.baseUrl);
    const tokenSecret = this.validateTokenSecret(input.tokenSecret, true)!;
    const enabled = input.enabled !== false;
    return this.db.createRemoteNode({ name, baseUrl, tokenSecret, enabled });
  }

  updateRemoteNode(
    id: string,
    input: {
      name?: unknown;
      baseUrl?: unknown;
      tokenSecret?: unknown;
      enabled?: unknown;
    },
  ): RemoteNodeSummary {
    const cleanId = String(id || '').trim();
    const existing = this.db.getRemoteNodeWithSecret(cleanId);
    if (!existing) {
      throw makeError('ไม่พบเครื่องลูกที่ระบุ', 404);
    }

    const updates: Partial<{
      name: string;
      baseUrl: string;
      tokenSecret: string;
      enabled: boolean;
    }> = {};

    if (input.name !== undefined) {
      updates.name = this.sanitizeName(input.name);
    }
    if (input.baseUrl !== undefined) {
      updates.baseUrl = this.validateBaseUrl(input.baseUrl);
    }
    if (input.tokenSecret !== undefined) {
      const validated = this.validateTokenSecret(input.tokenSecret, false);
      if (validated !== undefined) updates.tokenSecret = validated;
    }
    if (typeof input.enabled === 'boolean') {
      updates.enabled = input.enabled;
    }

    const updated = this.db.updateRemoteNode(cleanId, updates);
    if (!updated) {
      throw makeError('ไม่พบเครื่องลูกที่ระบุ', 404);
    }
    return updated;
  }

  deleteRemoteNode(id: string): boolean {
    const cleanId = String(id || '').trim();
    const ok = this.db.deleteRemoteNode(cleanId);
    if (!ok) {
      throw makeError('ไม่พบเครื่องลูกที่ระบุ', 404);
    }
    return true;
  }

  getEnabledNodeOrNull(id: string): RemoteNodeSummary | null {
    const node = this.db.getRemoteNodeSummaryById(String(id || '').trim());
    if (!node || !node.enabled) return null;
    return node;
  }

  private async probeNodeWithSecret(
    node: RemoteNodeSummary & { tokenSecret: string },
  ): Promise<RemoteNodeSummary> {
    const summary: RemoteNodeSummary = {
      id: node.id,
      name: node.name,
      baseUrl: node.baseUrl,
      enabled: node.enabled,
      hasToken: node.hasToken,
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };

    const started = Date.now();
    try {
      const res = await this.fetchImpl(
        `${node.baseUrl}/api/servers/status-all`,
        {
          method: 'GET',
          headers: { 'X-Node-Token': node.tokenSecret },
          redirect: 'manual',
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        },
      );
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        return {
          ...summary,
          online: false,
          serverCount: 0,
          runningCount: 0,
          latencyMs,
          error:
            res.status === 401
              ? 'Node Token ไม่ถูกต้อง หรือเครื่องลูกปิดการเข้าถึงระยะไกล'
              : `เครื่องลูกตอบกลับ HTTP ${res.status}`,
        };
      }

      const json = (await res.json().catch(() => ({}))) as {
        statuses?: Array<{ state?: string }>;
      };
      const list = Array.isArray(json.statuses) ? json.statuses : [];
      const runningCount = list.filter(
        (s) => s.state === 'online' || s.state === 'starting',
      ).length;

      return {
        ...summary,
        online: true,
        serverCount: list.length,
        runningCount,
        latencyMs,
        error: null,
      };
    } catch {
      return {
        ...summary,
        online: false,
        serverCount: 0,
        runningCount: 0,
        latencyMs: null,
        error: `ไม่สามารถเชื่อมต่อเครื่อง "${node.name}" ได้`,
      };
    }
  }

  async probeNode(id: string): Promise<RemoteNodeSummary> {
    const cleanId = String(id || '').trim();
    const node = this.db.getRemoteNodeWithSecret(cleanId);
    if (!node) {
      throw makeError('ไม่พบเครื่องลูกที่ระบุ', 404);
    }
    return this.probeNodeWithSecret(node);
  }

  async listNodesWithProbe(probe = false): Promise<RemoteNodeSummary[]> {
    const nodes = this.db.listRemoteNodes();
    if (!probe || nodes.length === 0) {
      return nodes;
    }

    return Promise.all(
      nodes.map(async (node) => {
        if (!node.enabled) {
          return {
            ...node,
            online: false,
            serverCount: 0,
            runningCount: 0,
            latencyMs: null,
            error: 'ปิดใช้งานชั่วคราว',
          };
        }
        const withSecret = this.db.getRemoteNodeWithSecret(node.id);
        if (!withSecret) return { ...node, online: false };
        return this.probeNodeWithSecret(withSecret);
      }),
    );
  }

  async proxyHttpRequest(req: Request, nodeId: string): Promise<Response> {
    const cleanId = String(nodeId || '').trim();
    const node = this.db.getRemoteNodeWithSecret(cleanId);
    if (!node || !node.enabled) {
      return Response.json(
        { success: false, error: 'ไม่พบเครื่องลูกที่ระบุ หรือเครื่องถูกปิดใช้งาน' },
        { status: 404 },
      );
    }

    const incomingUrl = new URL(req.url);
    const forwardSearch = new URLSearchParams(incomingUrl.search);
    forwardSearch.delete('_node');
    const qs = forwardSearch.toString();
    const targetUrl = `${node.baseUrl}${incomingUrl.pathname}${qs ? `?${qs}` : ''}`;

    const forwardHeaders = new Headers();
    req.headers.forEach((value, key) => {
      if (!STRIP_REQUEST_HEADERS.has(key.toLowerCase())) {
        forwardHeaders.set(key, value);
      }
    });
    forwardHeaders.set('X-Node-Token', node.tokenSecret);

    const isLongOp = LONG_PROXY_PATH_HINTS.some((p) =>
      incomingUrl.pathname.includes(p),
    );
    const timeoutMs = isLongOp ? LONG_PROXY_TIMEOUT_MS : NORMAL_PROXY_TIMEOUT_MS;

    const method = req.method.toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD';

    try {
      const upstreamRes = await this.fetchImpl(targetUrl, {
        method,
        headers: forwardHeaders,
        body: hasBody ? (req.body ?? undefined) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      const responseHeaders = new Headers();
      upstreamRes.headers.forEach((value, key) => {
        if (!STRIP_RESPONSE_HEADERS.has(key.toLowerCase())) {
          responseHeaders.append(key, value);
        }
      });

      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: responseHeaders,
      });
    } catch {
      return Response.json(
        {
          success: false,
          error: `ไม่สามารถเชื่อมต่อเครื่อง "${node.name}" ได้ (เครื่องอาจปิดอยู่หรือ Tailscale หลุด)`,
        },
        { status: 502 },
      );
    }
  }

  createUpstreamWebSocket(nodeId: string): { ws: WebSocket; nodeName: string } {
    const cleanId = String(nodeId || '').trim();
    const node = this.db.getRemoteNodeWithSecret(cleanId);
    if (!node || !node.enabled) {
      throw makeError('ไม่พบเครื่องลูกที่ระบุ หรือเครื่องถูกปิดใช้งาน', 404);
    }

    const wsBase = node.baseUrl
      .replace(/^http:/i, 'ws:')
      .replace(/^https:/i, 'wss:');

    const upstreamWs = new WebSocket(`${wsBase}/ws`, {
      headers: {
        'X-Node-Token': node.tokenSecret,
      },
    } as unknown as string[]);

    return {
      ws: upstreamWs,
      nodeName: node.name,
    };
  }
}
