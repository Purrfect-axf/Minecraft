import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  decodeJavaPropertiesMotd,
  encodeJavaPropertiesMotd,
} from '../../shared/mc-format.ts';

export function parseProperties(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!content) return result;

  const cleanContent = String(content).replace(/^\uFEFF/, '');
  for (const rawLine of cleanContent.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      continue;
    }
    const idx = rawLine.indexOf('=');
    if (idx === -1) continue;
    const key = rawLine.slice(0, idx).trim();
    const value = rawLine.slice(idx + 1).trim();
    if (key) {
      result[key] = value;
    }
  }
  return result;
}

export function updatePropertiesContent(
  existingContent: string,
  updates: Record<string, string | number | boolean | null | undefined>,
): string {
  const cleanContent = existingContent ? String(existingContent).replace(/^\uFEFF/, '') : '';
  const eol = cleanContent && cleanContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = cleanContent ? cleanContent.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const remaining = new Map<string, string>();
  for (const [k, v] of Object.entries(updates || {})) {
    if (v !== undefined && v !== null) {
      const safeKey = String(k).replace(/[\r\n=]+/g, '').trim();
      const safeVal = String(v).replace(/[\r\n]+/g, '');
      if (safeKey) {
        remaining.set(safeKey, safeVal);
      }
    }
  }

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      return line;
    }
    const idx = line.indexOf('=');
    if (idx === -1) return line;
    const key = line.slice(0, idx).trim();
    if (remaining.has(key)) {
      const nextVal = remaining.get(key)!;
      remaining.delete(key);
      return `${key}=${nextVal}`;
    }
    return line;
  });

  for (const [key, value] of remaining.entries()) {
    updatedLines.push(`${key}=${value}`);
  }

  return updatedLines.join(eol) + eol;
}

export async function readPropertiesFile(
  propPath: string,
): Promise<Record<string, string>> {
  try {
    const content = await fsp.readFile(propPath, 'utf8');
    return parseProperties(content);
  } catch (err) {
    if ((err as { code?: string } | null)?.code === 'ENOENT') return {};
    throw err;
  }
}

export async function updatePropertiesFile(
  propPath: string,
  updates: Record<string, string | number | boolean | null | undefined>,
): Promise<void> {
  let existing = '';
  try {
    existing = await fsp.readFile(propPath, 'utf8');
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ENOENT') throw err;
  }
  const nextContent = updatePropertiesContent(existing, updates);
  await fsp.writeFile(propPath, nextContent, 'utf8');
}

export async function setServerProperty(
  targetFolder: string,
  key: string,
  value: string,
): Promise<void> {
  await updatePropertiesFile(path.join(targetFolder, 'server.properties'), {
    [key]: value,
  });
}

export async function writeServerProperties(
  targetFolder: string,
  {
    port,
    rconPort,
    rconPassword,
    motd,
    serverIp = '',
    onlineMode = false,
  }: {
    port: number;
    rconPort: number;
    rconPassword: string;
    motd?: string;
    serverIp?: string;
    onlineMode?: boolean;
  },
): Promise<void> {
  const updates: Record<string, string> = {
    'server-ip': serverIp,
    'server-port': String(port),
    'enable-rcon': 'true',
    'rcon.port': String(rconPort),
    'rcon.password': rconPassword,
    'online-mode': onlineMode ? 'true' : 'false',
    'allow-flight': 'true',
    pvp: 'true',
  };
  if (motd !== undefined) {
    updates.motd = encodeJavaPropertiesMotd(motd);
  }
  await updatePropertiesFile(
    path.join(targetFolder, 'server.properties'),
    updates,
  );
}

export async function readServerMotd(targetFolder: string): Promise<string> {
  const props = await readPropertiesFile(
    path.join(targetFolder, 'server.properties'),
  );
  return decodeJavaPropertiesMotd(props.motd || '');
}

export async function writeServerMotd(
  targetFolder: string,
  motd: string,
): Promise<string> {
  const encoded = encodeJavaPropertiesMotd(motd);
  await setServerProperty(targetFolder, 'motd', encoded);
  return encoded;
}
