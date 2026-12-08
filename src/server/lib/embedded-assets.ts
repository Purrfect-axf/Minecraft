const embeddedClientAssets = new Map<string, string>();

function normalizeAssetKey(relPath: string): string {
  return String(relPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
}

/**
 * Registers compiled-binary embedded client asset mappings (relative path -> Bun embedded file path).
 */
export function registerEmbeddedClientAssets(assets: Record<string, string>): void {
  embeddedClientAssets.clear();
  for (const [relPath, embeddedPath] of Object.entries(assets)) {
    const key = normalizeAssetKey(relPath);
    if (key && typeof embeddedPath === 'string' && embeddedPath) {
      embeddedClientAssets.set(key, embeddedPath);
    }
  }
}

export function getEmbeddedClientAsset(relPath: string): string | null {
  const key = normalizeAssetKey(relPath);
  if (!key) return null;
  return embeddedClientAssets.get(key) ?? null;
}

export function hasEmbeddedClientAssets(): boolean {
  return embeddedClientAssets.size > 0;
}
