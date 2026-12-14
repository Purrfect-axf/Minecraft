import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_CLIENT_DIR = path.join(PROJECT_ROOT, 'dist', 'client');
const BUILD_TMP_DIR = path.join(PROJECT_ROOT, '.build-tmp');
const RELEASE_DIR = path.join(PROJECT_ROOT, 'release');
const EXE_FILENAME = 'mc-dashboard-win-x64.exe';
const SIDECAR_DIR = path.join(PROJECT_ROOT, 'src-tauri', 'binaries');
const SIDECAR_FILENAME = 'mc-dashboard-server-x86_64-pc-windows-msvc.exe';

function runChecked(args: string[], label: string): void {
  const proc = Bun.spawnSync([process.execPath, ...args], {
    cwd: PROJECT_ROOT,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (proc.exitCode !== 0) {
    throw new Error(`${label} failed with exit code ${proc.exitCode}`);
  }
}

function collectFilesRecursive(dir: string, baseDir: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath, baseDir));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, fullPath).replace(/\\/g, '/'));
    }
  }
  results.sort();
  return results;
}

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', (err) => reject(err));
  });
}

async function main() {
  const isSidecar = process.argv.includes('--sidecar');
  const buildLabel = isSidecar ? 'build:sidecar' : 'build:exe';
  const pkg = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'),
  ) as { version?: string };
  const version = String(pkg.version || '2.0.0').trim();

  console.log(`[${buildLabel}] Building frontend assets (v${version})...`);
  runChecked(['run', 'build'], 'vite build');

  if (!fs.existsSync(path.join(DIST_CLIENT_DIR, 'index.html'))) {
    throw new Error(`Missing built client entry at ${DIST_CLIENT_DIR}`);
  }

  const assetRelPaths = collectFilesRecursive(DIST_CLIENT_DIR, DIST_CLIENT_DIR);
  if (assetRelPaths.length === 0) {
    throw new Error('No client assets found in dist/client');
  }

  fs.mkdirSync(BUILD_TMP_DIR, { recursive: true });
  fs.mkdirSync(isSidecar ? SIDECAR_DIR : RELEASE_DIR, { recursive: true });

  const entryPath = path.join(BUILD_TMP_DIR, 'exe-entry.ts');
  const outExePath = isSidecar
    ? path.join(SIDECAR_DIR, SIDECAR_FILENAME)
    : path.join(RELEASE_DIR, EXE_FILENAME);
  const outShaPath = `${outExePath}.sha256`;

  try {
    const importLines: string[] = [
      '(globalThis as Record<string, unknown>).__COMPILED_BINARY__ = true;',
      `(globalThis as Record<string, unknown>).__APP_VERSION__ = ${JSON.stringify(version)};`,
      'import { registerEmbeddedClientAssets } from "../src/server/lib/embedded-assets.ts";',
      'import { startDashboardServer } from "../src/server/index.ts";',
    ];
    const mapEntries: string[] = [];

    assetRelPaths.forEach((relPosix, idx) => {
      const varName = `asset_${idx}`;
      const importRel = `../dist/client/${relPosix}`;
      importLines.push(
        `import ${varName} from ${JSON.stringify(importRel)} with { type: "file" };`,
      );
      mapEntries.push(`  ${JSON.stringify(relPosix)}: ${varName},`);
    });

    const entrySource = [
      ...importLines,
      '',
      'registerEmbeddedClientAssets({',
      ...mapEntries,
      '});',
      '',
      'startDashboardServer();',
      '',
    ].join('\n');

    fs.writeFileSync(entryPath, entrySource, 'utf8');

    console.log(
      `[${buildLabel}] Compiling ${isSidecar ? 'Tauri sidecar' : 'standalone'} binary (${assetRelPaths.length} embedded client assets)...`,
    );
    const compileArgs = ['build', '--compile', '--minify'];
    if (isSidecar && process.platform === 'win32') {
      compileArgs.push('--windows-hide-console');
    }
    compileArgs.push(entryPath, '--outfile', outExePath);
    runChecked(compileArgs, 'bun build --compile');

    const sha256 = await computeFileSha256(outExePath);
    if (!isSidecar) {
      fs.writeFileSync(outShaPath, `${sha256}  ${EXE_FILENAME}\n`, 'utf8');
    }

    const stat = fs.statSync(outExePath);
    const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
    console.log(`[${buildLabel}] Output: ${outExePath}`);
    console.log(`[${buildLabel}] Size: ${stat.size} bytes (${sizeMb} MB)`);
    console.log(`[${buildLabel}] SHA-256: ${sha256}`);
  } finally {
    fs.rmSync(BUILD_TMP_DIR, { recursive: true, force: true });
  }
}

await main();
