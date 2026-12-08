import type { MiddlewareHandler } from 'hono';
import { detectLanIpv4Addresses } from '../lib/fs-utils.ts';

function isWildcardHost(host: string): boolean {
  return host === '0.0.0.0' || host === '::' || host === '';
}

function getEffectivePort(parsedUrl: URL): string {
  if (parsedUrl.port) return parsedUrl.port;
  return parsedUrl.protocol === 'https:' ? '443' : '80';
}

export function isOriginAllowed(
  origin: string | null | undefined,
  hostHeader: string | null | undefined,
  options: { host?: string; port?: number; allowedOrigins?: string[] } = {},
): boolean {
  if (!origin) return true;
  if (Array.isArray(options.allowedOrigins) && options.allowedOrigins.includes(origin)) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 3090;
  const hostHeaderStr = String(hostHeader || '').trim();
  if (
    isWildcardHost(host) &&
    hostHeaderStr &&
    parsed.host.toLowerCase() === hostHeaderStr.toLowerCase()
  ) {
    return true;
  }

  const hostHeaderParts = hostHeaderStr.split(':');
  const expectedPort =
    Number(port) === 0 && hostHeaderParts[1] ? hostHeaderParts[1] : String(port);

  if (getEffectivePort(parsed) !== expectedPort) {
    return false;
  }

  const hostname = parsed.hostname;
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
  if (host && !isWildcardHost(host)) {
    allowedHosts.add(host);
  }
  if (isWildcardHost(host)) {
    const lanIps = detectLanIpv4Addresses();
    for (const ip of lanIps) {
      allowedHosts.add(ip);
    }
    const reqHost = hostHeaderParts[0];
    if (reqHost && lanIps.includes(reqHost)) {
      allowedHosts.add(reqHost);
    }
  }

  return allowedHosts.has(hostname);
}

export function createOriginMiddleware(
  options: { host?: string; port?: number; allowedOrigins?: string[] } = {},
): MiddlewareHandler {
  return async (c, next) => {
    const origin = c.req.header('origin');
    const hostHeader = c.req.header('host');
    if (!isOriginAllowed(origin, hostHeader, options)) {
      return c.json(
        { success: false, error: 'Origin ไม่ได้รับอนุญาต' },
        403,
      );
    }
    return next();
  };
}
