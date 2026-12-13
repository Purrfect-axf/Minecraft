import dgram from 'node:dgram';
import os from 'node:os';
import type { DiscoveredPeer } from '../../shared/types.ts';
import type { WsHub } from './ws-hub.ts';

export const DISCOVERY_MAGIC = 'MCDASH_DISCOVERY_V1';
export const DEFAULT_DISCOVERY_PORT = 3091;
export const DEFAULT_BEACON_INTERVAL_MS = 4000;
export const DEFAULT_PEER_TTL_MS = 18_000;

export interface DiscoveryInterfaceInfo {
  adapterName: string;
  ip: string;
  netmask: string;
  broadcastIp: string;
  via: 'radmin' | 'lan';
}

interface PeerEndpoint {
  ip: string;
  port: number;
  baseUrl: string;
  via: 'lan' | 'radmin';
  lastSeenAt: number;
}

interface InternalPeerRecord {
  machineId: string;
  name: string;
  pairingOpen: boolean;
  endpoints: {
    lan?: PeerEndpoint;
    radmin?: PeerEndpoint;
  };
}

function parseIpv4Octets(ip: string): number[] | null {
  const clean = String(ip || '').trim().replace(/^::ffff:/i, '');
  const parts = clean.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

export function normalizeIpv4(rawIp: string): string | null {
  const clean = String(rawIp || '').trim().replace(/^::ffff:/i, '');
  const octets = parseIpv4Octets(clean);
  if (!octets) return null;
  const normalized = octets.join('.');
  if (normalized === '0.0.0.0') return null;
  return normalized;
}

export function computeDirectedBroadcast(
  ip: string,
  netmask: string,
): string | null {
  const ipOctets = parseIpv4Octets(ip);
  const maskOctets = parseIpv4Octets(netmask);
  if (!ipOctets || !maskOctets) return null;
  const bcast = ipOctets.map((octet, idx) => octet | (~maskOctets[idx] & 0xff));
  return bcast.join('.');
}

export function isIpInSubnet(
  ip: string,
  subnetIp: string,
  netmask: string,
): boolean {
  const a = parseIpv4Octets(ip);
  const b = parseIpv4Octets(subnetIp);
  const m = parseIpv4Octets(netmask);
  if (!a || !b || !m) return false;
  for (let i = 0; i < 4; i++) {
    if ((a[i] & m[i]) !== (b[i] & m[i])) return false;
  }
  return true;
}

export function classifyInterfaceVia(
  adapterName: string,
  ip: string,
): 'radmin' | 'lan' {
  if (/radmin/i.test(adapterName) || String(ip).startsWith('26.')) {
    return 'radmin';
  }
  return 'lan';
}

export function getDiscoveryInterfaces(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): DiscoveryInterfaceInfo[] {
  const result: DiscoveryInterfaceInfo[] = [];
  const seenIps = new Set<string>();

  for (const [adapterName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal || !entry.address) {
        continue;
      }
      const ip = normalizeIpv4(entry.address);
      if (!ip || seenIps.has(ip)) continue;
      const netmask = normalizeIpv4(entry.netmask || '255.255.255.0') || '255.255.255.0';
      const broadcastIp = computeDirectedBroadcast(ip, netmask) || '255.255.255.255';
      seenIps.add(ip);
      result.push({
        adapterName,
        ip,
        netmask,
        broadcastIp,
        via: classifyInterfaceVia(adapterName, ip),
      });
    }
  }

  return result;
}

function sanitizeNodeName(raw: unknown, fallback: string): string {
  const clean = String(raw ?? '')
    .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, 60);
  return clean || fallback;
}

export interface DiscoveryServiceOptions {
  enabled?: boolean;
  discoveryPort?: number;
  beaconIntervalMs?: number;
  peerTtlMs?: number;
  getMachineId: () => string;
  getNodeName: () => string;
  getHttpPort: () => number;
  isPairingOpen: () => boolean;
  getPairedNodeIdByMachineId?: (machineId: string) => string | null;
  onPairedPeerSeen?: (machineId: string, baseUrl: string) => unknown;
  wsHub?: WsHub;
  nowFn?: () => number;
  getInterfacesFn?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  sendDatagramFn?: (
    payload: Buffer,
    port: number,
    address: string,
    sourceIp: string,
  ) => void;
}

export class DiscoveryService {
  public readonly enabled: boolean;
  public readonly discoveryPort: number;
  private readonly beaconIntervalMs: number;
  private readonly peerTtlMs: number;
  private readonly getMachineId: () => string;
  private readonly getNodeName: () => string;
  private readonly getHttpPort: () => number;
  private readonly isPairingOpen: () => boolean;
  private readonly getPairedNodeIdByMachineId?: (machineId: string) => string | null;
  private readonly onPairedPeerSeen?: (
    machineId: string,
    baseUrl: string,
  ) => unknown;
  private readonly wsHub?: WsHub;
  private readonly nowFn: () => number;
  private readonly getInterfacesFn: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  private readonly sendDatagramFn?: (
    payload: Buffer,
    port: number,
    address: string,
    sourceIp: string,
  ) => void;

  private readonly peers = new Map<string, InternalPeerRecord>();
  private readonly sendSockets = new Map<
    string,
    {
      sock: dgram.Socket;
      bound: boolean;
      pending: Map<string, Buffer>;
    }
  >();
  private listenerSocket: dgram.Socket | null = null;
  private beaconTimer: ReturnType<typeof setInterval> | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private lastBroadcastSignature = '';
  private closed = false;

  constructor(options: DiscoveryServiceOptions) {
    this.enabled = Boolean(options.enabled);
    this.discoveryPort = options.discoveryPort ?? DEFAULT_DISCOVERY_PORT;
    this.beaconIntervalMs = options.beaconIntervalMs ?? DEFAULT_BEACON_INTERVAL_MS;
    this.peerTtlMs = options.peerTtlMs ?? DEFAULT_PEER_TTL_MS;
    this.getMachineId = options.getMachineId;
    this.getNodeName = options.getNodeName;
    this.getHttpPort = options.getHttpPort;
    this.isPairingOpen = options.isPairingOpen;
    this.getPairedNodeIdByMachineId = options.getPairedNodeIdByMachineId;
    this.onPairedPeerSeen = options.onPairedPeerSeen;
    this.wsHub = options.wsHub;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.getInterfacesFn =
      options.getInterfacesFn ?? (() => os.networkInterfaces());
    this.sendDatagramFn = options.sendDatagramFn;

    if (this.enabled) {
      this.start();
    }
  }

  private start(): void {
    this.startListener();

    if (this.beaconIntervalMs > 0) {
      this.beaconTimer = setInterval(() => {
        this.sendBeaconNow();
      }, this.beaconIntervalMs);
      if (typeof this.beaconTimer.unref === 'function') {
        this.beaconTimer.unref();
      }
    }

    const cleanupIntervalMs = Math.max(
      1000,
      Math.min(5000, Math.floor(this.peerTtlMs / 3)),
    );
    this.cleanupTimer = setInterval(() => {
      this.pruneAndMaybeBroadcast();
    }, cleanupIntervalMs);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }

    this.sendBeaconNow();
  }

  private startListener(): void {
    if (this.closed || this.listenerSocket) return;
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.listenerSocket = sock;

      sock.on('error', (err) => {
        console.warn(
          `[Discovery] UDP listener unavailable on port ${this.discoveryPort}: ${err.message}`,
        );
        if (this.listenerSocket === sock) {
          this.listenerSocket = null;
        }
        try {
          sock.close();
        } catch {
          // Ignore close error
        }
      });

      sock.on('message', (msg, rinfo) => {
        this.handleIncomingBeacon(msg, rinfo.address);
      });

      sock.bind(this.discoveryPort, '0.0.0.0');
    } catch (err) {
      console.warn(
        `[Discovery] Failed to bind UDP port ${this.discoveryPort}: ${(err as Error).message}`,
      );
      this.listenerSocket = null;
    }
  }

  private getOrCreateSendSocket(sourceIp: string): {
    sock: dgram.Socket;
    bound: boolean;
    pending: Map<string, Buffer>;
  } | null {
    const existing = this.sendSockets.get(sourceIp);
    if (existing) return existing;

    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const entry = {
        sock,
        bound: false,
        pending: new Map<string, Buffer>(),
      };

      sock.on('error', () => {
        if (this.sendSockets.get(sourceIp) === entry) {
          this.sendSockets.delete(sourceIp);
        }
        entry.pending.clear();
        try {
          sock.close();
        } catch {
          // Ignore
        }
      });

      this.sendSockets.set(sourceIp, entry);

      sock.bind(0, sourceIp, () => {
        if (this.closed || this.sendSockets.get(sourceIp) !== entry) {
          entry.pending.clear();
          return;
        }
        try {
          sock.setBroadcast(true);
        } catch {
          // Ignore
        }
        entry.bound = true;
        for (const [target, pendingPayload] of entry.pending.entries()) {
          try {
            sock.send(pendingPayload, this.discoveryPort, target, () => {
              // Ignore per-packet UDP send error
            });
          } catch {
            // Non-fatal send error
          }
        }
        entry.pending.clear();
      });

      return entry;
    } catch {
      return null;
    }
  }

  sendBeaconNow(): void {
    if (this.closed || !this.enabled) return;
    const httpPort = this.getHttpPort();
    if (!Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535) {
      return;
    }

    const payload = Buffer.from(
      JSON.stringify({
        magic: DISCOVERY_MAGIC,
        machineId: this.getMachineId(),
        nodeName: this.getNodeName(),
        httpPort,
        pairingOpen: Boolean(this.isPairingOpen()),
        ts: this.nowFn(),
      }),
      'utf8',
    );

    const ifaces = getDiscoveryInterfaces(this.getInterfacesFn());
    const activeIps = new Set(ifaces.map((i) => i.ip));

    for (const [ip, entry] of this.sendSockets.entries()) {
      if (!activeIps.has(ip)) {
        this.sendSockets.delete(ip);
        entry.pending.clear();
        try {
          entry.sock.close();
        } catch {
          // Ignore
        }
      }
    }

    for (const iface of ifaces) {
      const targets =
        iface.broadcastIp === '255.255.255.255'
          ? ['255.255.255.255']
          : [iface.broadcastIp, '255.255.255.255'];

      if (this.sendDatagramFn) {
        for (const target of targets) {
          try {
            this.sendDatagramFn(payload, this.discoveryPort, target, iface.ip);
          } catch {
            // Non-fatal send error
          }
        }
        continue;
      }

      const entry = this.getOrCreateSendSocket(iface.ip);
      if (!entry) continue;
      for (const target of targets) {
        if (!entry.bound) {
          entry.pending.set(target, payload);
          continue;
        }
        try {
          entry.sock.send(payload, this.discoveryPort, target, () => {
            // Ignore per-packet UDP send error
          });
        } catch {
          // Non-fatal send error
        }
      }
    }
  }

  private classifyRemoteVia(remoteIp: string): 'radmin' | 'lan' {
    if (remoteIp.startsWith('26.')) return 'radmin';
    const ifaces = getDiscoveryInterfaces(this.getInterfacesFn());
    for (const iface of ifaces) {
      if (iface.via === 'radmin' && isIpInSubnet(remoteIp, iface.ip, iface.netmask)) {
        return 'radmin';
      }
    }
    return 'lan';
  }

  handleIncomingBeacon(rawPayload: unknown, remoteIp: string): boolean {
    if (this.closed) return false;
    const cleanIp = normalizeIpv4(remoteIp);
    if (!cleanIp) return false;

    let parsed: Record<string, unknown> | null = null;
    if (Buffer.isBuffer(rawPayload) || typeof rawPayload === 'string') {
      try {
        const text = Buffer.isBuffer(rawPayload)
          ? rawPayload.toString('utf8')
          : rawPayload;
        const obj = JSON.parse(text) as unknown;
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsed = obj as Record<string, unknown>;
        }
      } catch {
        return false;
      }
    } else if (
      rawPayload &&
      typeof rawPayload === 'object' &&
      !Array.isArray(rawPayload)
    ) {
      parsed = rawPayload as Record<string, unknown>;
    }

    if (!parsed || parsed.magic !== DISCOVERY_MAGIC) {
      return false;
    }

    const machineId = String(parsed.machineId ?? '')
      .trim()
      .replace(/[^a-zA-Z0-9_.:-]/g, '')
      .slice(0, 64);
    if (!machineId || machineId.length < 4 || machineId === this.getMachineId()) {
      return false;
    }

    const httpPort = Number(parsed.httpPort);
    if (!Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535) {
      return false;
    }

    const nodeName = sanitizeNodeName(parsed.nodeName, cleanIp);
    const pairingOpen = Boolean(parsed.pairingOpen);
    const via = this.classifyRemoteVia(cleanIp);
    const now = this.nowFn();

    const existing = this.peers.get(machineId);
    const record: InternalPeerRecord = existing ?? {
      machineId,
      name: nodeName,
      pairingOpen,
      endpoints: {},
    };
    record.name = nodeName;
    record.pairingOpen = pairingOpen;
    record.endpoints[via] = {
      ip: cleanIp,
      port: httpPort,
      baseUrl: `http://${cleanIp}:${httpPort}`,
      via,
      lastSeenAt: now,
    };
    this.peers.set(machineId, record);

    const peers = this.pruneAndMaybeBroadcast();
    const current = peers.find((p) => p.machineId === machineId);
    if (current?.alreadyPaired && this.onPairedPeerSeen) {
      void Promise.resolve(
        this.onPairedPeerSeen(machineId, current.baseUrl),
      ).catch(() => {});
    }

    return true;
  }

  private pruneExpiredEndpoints(): void {
    const now = this.nowFn();
    for (const [machineId, record] of this.peers.entries()) {
      if (
        record.endpoints.lan &&
        now - record.endpoints.lan.lastSeenAt > this.peerTtlMs
      ) {
        delete record.endpoints.lan;
      }
      if (
        record.endpoints.radmin &&
        now - record.endpoints.radmin.lastSeenAt > this.peerTtlMs
      ) {
        delete record.endpoints.radmin;
      }
      if (!record.endpoints.lan && !record.endpoints.radmin) {
        this.peers.delete(machineId);
      }
    }
  }

  private buildSortedPeers(): DiscoveredPeer[] {
    this.pruneExpiredEndpoints();
    const list: DiscoveredPeer[] = [];

    for (const record of this.peers.values()) {
      const primary = record.endpoints.lan ?? record.endpoints.radmin;
      if (!primary) continue;
      const pairedNodeId =
        this.getPairedNodeIdByMachineId?.(record.machineId) ?? null;
      list.push({
        machineId: record.machineId,
        name: record.name,
        baseUrl: primary.baseUrl,
        ip: primary.ip,
        port: primary.port,
        via: primary.via,
        pairingOpen: record.pairingOpen,
        alreadyPaired: Boolean(pairedNodeId),
        pairedNodeId,
        lastSeenAt: new Date(primary.lastSeenAt).toISOString(),
      });
    }

    list.sort(
      (a, b) =>
        a.name.localeCompare(b.name) || a.machineId.localeCompare(b.machineId),
    );
    return list;
  }

  private computeSignature(peers: DiscoveredPeer[]): string {
    return JSON.stringify(
      peers.map((p) => ({
        machineId: p.machineId,
        name: p.name,
        baseUrl: p.baseUrl,
        ip: p.ip,
        port: p.port,
        via: p.via,
        pairingOpen: p.pairingOpen,
        alreadyPaired: p.alreadyPaired,
        pairedNodeId: p.pairedNodeId,
      })),
    );
  }

  pruneAndMaybeBroadcast(): DiscoveredPeer[] {
    const peers = this.buildSortedPeers();
    const sig = this.computeSignature(peers);
    if (sig !== this.lastBroadcastSignature) {
      this.lastBroadcastSignature = sig;
      this.wsHub?.broadcastToRole('owner', {
        type: 'discovery:peers',
        peers,
      });
    }
    return peers;
  }

  getPeers(): DiscoveredPeer[] {
    return this.buildSortedPeers();
  }

  shutdown(): void {
    this.closed = true;
    if (this.beaconTimer) {
      clearInterval(this.beaconTimer);
      this.beaconTimer = null;
    }
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.listenerSocket) {
      try {
        this.listenerSocket.close();
      } catch {
        // Ignore
      }
      this.listenerSocket = null;
    }
    for (const entry of this.sendSockets.values()) {
      entry.pending.clear();
      try {
        entry.sock.close();
      } catch {
        // Ignore
      }
    }
    this.sendSockets.clear();
    this.peers.clear();
  }
}
