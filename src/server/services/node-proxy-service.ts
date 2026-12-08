import crypto from 'node:crypto';
import { encodeInviteCode } from '../../shared/pairing.ts';
import type {
  AutoRegisterStatus,
  LocalNodeTokenStatus,
  OwnerInviteInfo,
  RemoteNodeSummary,
} from '../../shared/types.ts';
import type { DashboardDatabase } from '../db/sqlite.ts';
import type { NotificationBus } from './notification-bus.ts';
import type { WsHub } from './ws-hub.ts';

const LOCAL_TOKEN_HASH_KEY = 'remote_node_token_hash';
const LOCAL_TOKEN_ENABLED_KEY = 'remote_node_token_enabled';
const LOCAL_NODE_MACHINE_ID_KEY = 'local_node_machine_id';
const OWNER_INVITE_SECRET_KEY = 'owner_invite_secret';
const OWNER_INVITE_ENABLED_KEY = 'owner_invite_enabled';
const REMOTE_NODE_MACHINE_MAP_KEY = 'remote_node_machine_map';
const PENDING_OWNER_REGISTER_KEY = 'pending_owner_register';

const AUTO_REGISTER_WINDOW_MS = 5 * 60 * 1000;
const AUTO_REGISTER_MAX_ATTEMPTS_PER_IP = 10;
const DEFAULT_AUTO_REGISTER_RETRY_MS = 15_000;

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

interface PendingOwnerRegisterRecord {
  state: 'pending' | 'registered';
  ownerName: string | null;
  ownerUrl: string;
  selfBaseUrl: string;
  nodeName: string;
  machineId: string;
  inviteToken?: string;
  nodeToken?: string;
  attempts: number;
  lastAttemptAt: string | null;
  registeredAt: string | null;
  lastError: string | null;
}

export class NodeProxyService {
  private readonly db: DashboardDatabase;
  private readonly remoteNodeTokenEnv: string;
  private readonly fetchImpl: typeof fetch;
  private readonly wsHub?: WsHub;
  private readonly notificationBus?: NotificationBus;
  private readonly autoRegisterRetryMs: number;
  private readonly nowFn: () => number;
  private readonly registerAttemptsByIp = new Map<string, number[]>();
  private autoRegisterTimer: ReturnType<typeof setTimeout> | null = null;
  private autoRegisterInFlight = false;
  private closed = false;

  constructor({
    db,
    remoteNodeTokenEnv = '',
    fetchFn = globalThis.fetch,
    wsHub,
    notificationBus,
    autoRegisterRetryMs = DEFAULT_AUTO_REGISTER_RETRY_MS,
    nowFn = () => Date.now(),
  }: {
    db: DashboardDatabase;
    remoteNodeTokenEnv?: string;
    fetchFn?: typeof fetch;
    wsHub?: WsHub;
    notificationBus?: NotificationBus;
    autoRegisterRetryMs?: number;
    nowFn?: () => number;
  }) {
    this.db = db;
    this.remoteNodeTokenEnv = String(remoteNodeTokenEnv || '').trim();
    this.fetchImpl = fetchFn;
    this.wsHub = wsHub;
    this.notificationBus = notificationBus;
    this.autoRegisterRetryMs = autoRegisterRetryMs;
    this.nowFn = nowFn;
    this.resumePendingAutoRegisterIfNeeded();
  }

  shutdown(): void {
    this.closed = true;
    if (this.autoRegisterTimer) {
      clearTimeout(this.autoRegisterTimer);
      this.autoRegisterTimer = null;
    }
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

  private ensureOwnerInviteSecret(): {
    secret: string;
    enabled: boolean;
    updatedAt: string | null;
  } {
    let secretEntry = this.db.getAppSetting(OWNER_INVITE_SECRET_KEY);
    if (!secretEntry || secretEntry.value.length < 16) {
      const fresh = crypto.randomBytes(32).toString('base64url');
      this.db.setAppSetting(OWNER_INVITE_SECRET_KEY, fresh);
      secretEntry = this.db.getAppSetting(OWNER_INVITE_SECRET_KEY);
    }

    let enabledEntry = this.db.getAppSetting(OWNER_INVITE_ENABLED_KEY);
    if (!enabledEntry) {
      this.db.setAppSetting(OWNER_INVITE_ENABLED_KEY, '1');
      enabledEntry = this.db.getAppSetting(OWNER_INVITE_ENABLED_KEY);
    }

    return {
      secret: secretEntry?.value || '',
      enabled: enabledEntry?.value !== '0',
      updatedAt: secretEntry?.updatedAt ?? enabledEntry?.updatedAt ?? null,
    };
  }

  getOwnerInviteInfo({
    ownerName,
    ownerUrl,
  }: {
    ownerName: string;
    ownerUrl: string;
  }): OwnerInviteInfo {
    const cleanName = String(ownerName || '').trim() || 'Owner';
    const cleanUrl = this.validateBaseUrl(ownerUrl);
    const { secret, enabled, updatedAt } = this.ensureOwnerInviteSecret();
    const inviteFile = {
      version: 1 as const,
      ownerName: cleanName,
      ownerUrl: cleanUrl,
      inviteToken: secret,
    };
    return {
      enabled,
      ownerName: cleanName,
      ownerUrl: cleanUrl,
      inviteCode: encodeInviteCode(inviteFile),
      inviteFile,
      updatedAt,
    };
  }

  rotateOwnerInvite({
    ownerName,
    ownerUrl,
  }: {
    ownerName: string;
    ownerUrl: string;
  }): OwnerInviteInfo {
    const fresh = crypto.randomBytes(32).toString('base64url');
    this.db.setAppSetting(OWNER_INVITE_SECRET_KEY, fresh);
    if (!this.db.getAppSetting(OWNER_INVITE_ENABLED_KEY)) {
      this.db.setAppSetting(OWNER_INVITE_ENABLED_KEY, '1');
    }
    return this.getOwnerInviteInfo({ ownerName, ownerUrl });
  }

  setOwnerInviteEnabled(
    enabled: boolean,
    { ownerName, ownerUrl }: { ownerName: string; ownerUrl: string },
  ): OwnerInviteInfo {
    this.ensureOwnerInviteSecret();
    this.db.setAppSetting(OWNER_INVITE_ENABLED_KEY, enabled ? '1' : '0');
    return this.getOwnerInviteInfo({ ownerName, ownerUrl });
  }

  private checkAutoRegisterRateLimit(clientIp: string): void {
    const now = this.nowFn();
    const key = String(clientIp || 'unknown');
    const prev = this.registerAttemptsByIp.get(key) || [];
    const recent = prev.filter((ts) => now - ts < AUTO_REGISTER_WINDOW_MS);
    if (recent.length >= AUTO_REGISTER_MAX_ATTEMPTS_PER_IP) {
      this.registerAttemptsByIp.set(key, recent);
      throw makeError(
        'คำขอลงทะเบียนอัตโนมัติมากเกินกำหนด กรุณารอสักครู่แล้วลองใหม่',
        429,
      );
    }
    recent.push(now);
    this.registerAttemptsByIp.set(key, recent);
  }

  private readMachineMap(): Record<string, string> {
    const entry = this.db.getAppSetting(REMOTE_NODE_MACHINE_MAP_KEY);
    if (!entry?.value) return {};
    try {
      const parsed = JSON.parse(entry.value) as unknown;
      return parsed && typeof parsed === 'object'
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  }

  private saveMachineMap(map: Record<string, string>): void {
    this.db.setAppSetting(REMOTE_NODE_MACHINE_MAP_KEY, JSON.stringify(map));
  }

  handleAutoRegister(
    input: {
      name?: unknown;
      baseUrl?: unknown;
      nodeToken?: unknown;
      inviteToken?: unknown;
      machineId?: unknown;
    },
    clientIp = 'unknown',
    ownerName = 'Owner',
  ): {
    node: RemoteNodeSummary;
    ownerName: string;
    action: 'registered' | 'updated';
  } {
    this.checkAutoRegisterRateLimit(clientIp);

    const enabledEntry = this.db.getAppSetting(OWNER_INVITE_ENABLED_KEY);
    if (enabledEntry?.value === '0') {
      throw makeError(
        'เจ้าของระบบปิดรับการเชื่อมต่อเครื่องใหม่อัตโนมัติอยู่',
        403,
      );
    }

    const secretEntry = this.db.getAppSetting(OWNER_INVITE_SECRET_KEY);
    const candidateInvite = String(input.inviteToken ?? '').trim();
    if (
      !secretEntry?.value ||
      !candidateInvite ||
      !crypto.timingSafeEqual(
        sha256Buffer(candidateInvite),
        sha256Buffer(secretEntry.value),
      )
    ) {
      throw makeError('รหัสเชิญไม่ถูกต้องหรือถูกรีเซ็ตไปแล้ว', 401);
    }

    const name = this.sanitizeName(input.name);
    const baseUrl = this.validateBaseUrl(input.baseUrl);
    const tokenSecret = this.validateTokenSecret(input.nodeToken, true)!;
    const rawMachineId = String(input.machineId ?? '')
      .trim()
      .replace(/[^a-zA-Z0-9_.:-]/g, '')
      .slice(0, 64);

    const machineMap = this.readMachineMap();
    const existingNodes = this.db.listRemoteNodes();
    let matched: RemoteNodeSummary | undefined;

    if (rawMachineId && machineMap[rawMachineId]) {
      const mappedId = machineMap[rawMachineId];
      matched = existingNodes.find((n) => n.id === mappedId);
    }
    if (!matched) {
      matched = existingNodes.find(
        (n) => n.baseUrl.toLowerCase() === baseUrl.toLowerCase(),
      );
    }
    if (!matched) {
      matched = existingNodes.find(
        (n) => n.name.toLowerCase() === name.toLowerCase(),
      );
    }

    let node: RemoteNodeSummary;
    let action: 'registered' | 'updated';
    if (matched) {
      const updated = this.db.updateRemoteNode(matched.id, {
        name,
        baseUrl,
        tokenSecret,
        enabled: true,
      });
      if (!updated) {
        throw makeError('ไม่สามารถอัปเดตข้อมูลเครื่องลูกได้', 500);
      }
      node = updated;
      action = 'updated';
    } else {
      node = this.db.createRemoteNode({
        name,
        baseUrl,
        tokenSecret,
        enabled: true,
      });
      action = 'registered';
    }

    if (rawMachineId) {
      machineMap[rawMachineId] = node.id;
      this.saveMachineMap(machineMap);
    }

    this.wsHub?.broadcastToRole('owner', {
      type: 'nodes:updated',
      action,
      node,
    });
    this.notificationBus?.push(
      'info',
      action === 'registered'
        ? 'เครื่องลูกใหม่เชื่อมต่อเข้ามาแล้ว'
        : 'อัปเดตการเชื่อมต่อเครื่องลูกแล้ว',
      `เครื่อง "${node.name}" (${node.baseUrl}) ลงทะเบียนอัตโนมัติสำเร็จ`,
    );

    return {
      node,
      ownerName: String(ownerName || '').trim() || 'Owner',
      action,
    };
  }

  getOrCreateMachineId(): string {
    const existing = this.db.getAppSetting(LOCAL_NODE_MACHINE_ID_KEY);
    if (existing?.value) return existing.value;
    const fresh = crypto.randomUUID();
    this.db.setAppSetting(LOCAL_NODE_MACHINE_ID_KEY, fresh);
    return fresh;
  }

  private readPendingRecord(): PendingOwnerRegisterRecord | null {
    const entry = this.db.getAppSetting(PENDING_OWNER_REGISTER_KEY);
    if (!entry?.value) return null;
    try {
      const parsed = JSON.parse(entry.value) as PendingOwnerRegisterRecord;
      if (!parsed || typeof parsed !== 'object' || !parsed.ownerUrl) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private writePendingRecord(record: PendingOwnerRegisterRecord): void {
    this.db.setAppSetting(PENDING_OWNER_REGISTER_KEY, JSON.stringify(record));
  }

  getAutoRegisterStatus(): AutoRegisterStatus {
    const rec = this.readPendingRecord();
    if (!rec) {
      return {
        state: 'idle',
        ownerName: null,
        ownerUrl: null,
        selfBaseUrl: null,
        nodeName: null,
        attempts: 0,
        lastAttemptAt: null,
        registeredAt: null,
        lastError: null,
      };
    }
    return {
      state: rec.state,
      ownerName: rec.ownerName ?? null,
      ownerUrl: rec.ownerUrl ?? null,
      selfBaseUrl: rec.selfBaseUrl ?? null,
      nodeName: rec.nodeName ?? null,
      attempts: Number(rec.attempts || 0),
      lastAttemptAt: rec.lastAttemptAt ?? null,
      registeredAt: rec.registeredAt ?? null,
      lastError: rec.lastError ?? null,
    };
  }

  private schedulePendingAutoRegister(): void {
    if (this.closed || this.autoRegisterRetryMs <= 0) return;
    if (this.autoRegisterTimer) {
      clearTimeout(this.autoRegisterTimer);
      this.autoRegisterTimer = null;
    }
    this.autoRegisterTimer = setTimeout(() => {
      this.autoRegisterTimer = null;
      void this.tryAttemptPendingRegister();
    }, this.autoRegisterRetryMs);
    if (typeof this.autoRegisterTimer.unref === 'function') {
      this.autoRegisterTimer.unref();
    }
  }

  private resumePendingAutoRegisterIfNeeded(): void {
    const rec = this.readPendingRecord();
    if (rec && rec.state === 'pending' && rec.inviteToken && rec.nodeToken) {
      this.schedulePendingAutoRegister();
    }
  }

  async registerWithOwner(params: {
    ownerUrl: string;
    ownerName?: string | null;
    inviteToken: string;
    nodeName: string;
    selfBaseUrl: string;
    nodeToken: string;
  }): Promise<AutoRegisterStatus & { registered: boolean }> {
    const ownerUrl = this.validateBaseUrl(params.ownerUrl);
    const selfBaseUrl = this.validateBaseUrl(params.selfBaseUrl);
    const nodeName = this.sanitizeName(params.nodeName);
    const inviteToken = String(params.inviteToken || '').trim();
    const nodeToken = this.validateTokenSecret(params.nodeToken, true)!;
    if (inviteToken.length < 16) {
      throw makeError('Invite Token ไม่ถูกต้อง', 400);
    }

    const record: PendingOwnerRegisterRecord = {
      state: 'pending',
      ownerName: params.ownerName ? String(params.ownerName).trim() : null,
      ownerUrl,
      selfBaseUrl,
      nodeName,
      machineId: this.getOrCreateMachineId(),
      inviteToken,
      nodeToken,
      attempts: 0,
      lastAttemptAt: null,
      registeredAt: null,
      lastError: null,
    };
    this.writePendingRecord(record);

    await this.tryAttemptPendingRegister();
    const status = this.getAutoRegisterStatus();
    return {
      ...status,
      registered: status.state === 'registered',
    };
  }

  async tryAttemptPendingRegister(): Promise<boolean> {
    if (this.closed || this.autoRegisterInFlight) return false;
    const current = this.readPendingRecord();
    if (
      !current ||
      current.state !== 'pending' ||
      !current.inviteToken ||
      !current.nodeToken
    ) {
      return false;
    }

    this.autoRegisterInFlight = true;
    const nowIso = new Date().toISOString();
    const nextAttempts = Number(current.attempts || 0) + 1;

    try {
      const res = await this.fetchImpl(
        `${current.ownerUrl}/api/nodes/auto-register`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: current.nodeName,
            baseUrl: current.selfBaseUrl,
            nodeToken: current.nodeToken,
            inviteToken: current.inviteToken,
            machineId: current.machineId,
          }),
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        },
      );

      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        ownerName?: string;
        error?: string;
      };

      if (res.ok) {
        // Security: immediately purge plaintext inviteToken & nodeToken on success
        const sanitized: PendingOwnerRegisterRecord = {
          state: 'registered',
          ownerName: data.ownerName || current.ownerName || null,
          ownerUrl: current.ownerUrl,
          selfBaseUrl: current.selfBaseUrl,
          nodeName: current.nodeName,
          machineId: current.machineId,
          attempts: nextAttempts,
          lastAttemptAt: nowIso,
          registeredAt: nowIso,
          lastError: null,
        };
        this.writePendingRecord(sanitized);
        if (this.autoRegisterTimer) {
          clearTimeout(this.autoRegisterTimer);
          this.autoRegisterTimer = null;
        }
        return true;
      }

      const errorMessage =
        data.error || `เครื่องหลักตอบกลับ HTTP ${res.status}`;
      const nonRetryable = res.status === 401 || res.status === 403;

      this.writePendingRecord({
        ...current,
        state: 'pending',
        attempts: nextAttempts,
        lastAttemptAt: nowIso,
        lastError: errorMessage,
      });

      if (!nonRetryable) {
        this.schedulePendingAutoRegister();
      }
      return false;
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'ไม่สามารถติดต่อเครื่องหลักได้';
      this.writePendingRecord({
        ...current,
        state: 'pending',
        attempts: nextAttempts,
        lastAttemptAt: nowIso,
        lastError: `รอเครื่องหลักออนไลน์ (${message})`,
      });
      this.schedulePendingAutoRegister();
      return false;
    } finally {
      this.autoRegisterInFlight = false;
    }
  }
}
