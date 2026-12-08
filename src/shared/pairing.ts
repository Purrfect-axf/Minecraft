import type { OwnerInviteFile } from './types.ts';

export interface NodePairingPayload {
  version: 1;
  name: string;
  baseUrl: string;
  token: string;
}

const INVITE_PREFIX = 'MCINVITE:v1:';
const NODE_PREFIX = 'MCNODE:v1:';

function utf8ToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlToUtf8(b64url: string): string {
  const clean = b64url.trim();
  if (!clean || !/^[A-Za-z0-9_-]+$/.test(clean)) {
    throw new Error('รูปแบบข้อมูล Base64URL ไม่ถูกต้อง');
  }
  const padLen = (4 - (clean.length % 4)) % 4;
  const base64 = clean.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function normalizeHttpOrigin(rawUrl: unknown): string {
  const raw = String(rawUrl ?? '').trim();
  if (!raw || /[\r\n\0]/.test(raw)) {
    throw new Error('URL ไม่ถูกต้อง');
  }
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL ต้องใช้ http:// หรือ https:// เท่านั้น');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('URL ต้องไม่มี user/pass, query หรือ fragment');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function encodeInviteCode(file: OwnerInviteFile): string {
  const payload: OwnerInviteFile = {
    version: 1,
    ownerName: String(file.ownerName || '').trim() || 'Owner',
    ownerUrl: normalizeHttpOrigin(file.ownerUrl),
    inviteToken: String(file.inviteToken || '').trim(),
  };
  return `${INVITE_PREFIX}${utf8ToBase64Url(JSON.stringify(payload))}`;
}

export function parseInviteCode(raw: string): OwnerInviteFile {
  const text = String(raw ?? '').trim();
  if (!text) {
    throw new Error('กรุณากรอกโค้ดเชิญจากเครื่องหลัก');
  }

  let jsonStr: string;
  if (text.startsWith(INVITE_PREFIX)) {
    jsonStr = base64UrlToUtf8(text.slice(INVITE_PREFIX.length));
  } else if (text.startsWith('{')) {
    jsonStr = text;
  } else {
    throw new Error('โค้ดเชิญต้องขึ้นต้นด้วย MCINVITE:v1:');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new Error('ไม่สามารถอ่านข้อมูลโค้ดเชิญได้');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('โครงสร้างโค้ดเชิญไม่ถูกต้อง');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) {
    throw new Error('เวอร์ชันของโค้ดเชิญไม่รองรับ');
  }

  const ownerName = String(obj.ownerName ?? '').trim();
  const ownerUrl = normalizeHttpOrigin(obj.ownerUrl);
  const inviteToken = String(obj.inviteToken ?? '').trim();

  if (!ownerName) {
    throw new Error('โค้ดเชิญไม่มีชื่อเครื่องหลัก');
  }
  if (inviteToken.length < 16) {
    throw new Error('Invite Token ในโค้ดเชิญไม่ถูกต้อง');
  }

  return {
    version: 1,
    ownerName,
    ownerUrl,
    inviteToken,
  };
}

export function encodePairingCode(input: {
  name: string;
  baseUrl: string;
  token: string;
}): string {
  const payload: NodePairingPayload = {
    version: 1,
    name: String(input.name || '').trim() || 'Minecraft Node',
    baseUrl: normalizeHttpOrigin(input.baseUrl),
    token: String(input.token || '').trim(),
  };
  return `${NODE_PREFIX}${utf8ToBase64Url(JSON.stringify(payload))}`;
}

export function parsePairingCode(raw: string): NodePairingPayload {
  const text = String(raw ?? '').trim();
  if (!text.startsWith(NODE_PREFIX)) {
    throw new Error('โค้ดเชื่อมต่อต้องขึ้นต้นด้วย MCNODE:v1:');
  }

  const jsonStr = base64UrlToUtf8(text.slice(NODE_PREFIX.length));
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new Error('ไม่สามารถอ่านข้อมูลโค้ดเชื่อมต่อได้');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('โครงสร้างโค้ดเชื่อมต่อไม่ถูกต้อง');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) {
    throw new Error('เวอร์ชันของโค้ดเชื่อมต่อไม่รองรับ');
  }

  const name = String(obj.name ?? '').trim();
  const baseUrl = normalizeHttpOrigin(obj.baseUrl);
  const token = String(obj.token ?? '').trim();

  if (!name) {
    throw new Error('โค้ดเชื่อมต่อไม่มีชื่อเครื่อง');
  }
  if (token.length < 16) {
    throw new Error('Node Token ในโค้ดเชื่อมต่อไม่ถูกต้อง');
  }

  return {
    version: 1,
    name,
    baseUrl,
    token,
  };
}
