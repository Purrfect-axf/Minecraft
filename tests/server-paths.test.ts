import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { PathValidationError, ServerPaths } from '../src/server/lib/server-paths.ts';

describe('ServerPaths security boundaries', () => {
  const root = path.resolve('C:\\mock-mc-root\\servers');
  const sp = new ServerPaths(root);

  test('accepts valid server names and rejects unsafe ones', () => {
    expect(sp.assertServerName('Survival_01-beta')).toBe('Survival_01-beta');
    expect(() => sp.assertServerName('')).toThrow(PathValidationError);
    expect(() => sp.assertServerName('../escape')).toThrow(PathValidationError);
    expect(() => sp.assertServerName('has space')).toThrow(PathValidationError);
    expect(() => sp.assertServerName('bad/slash')).toThrow(PathValidationError);
    expect(() => sp.assertServerName('bad\\slash')).toThrow(PathValidationError);
  });

  test('assertSafeEntryName blocks traversal and control chars', () => {
    expect(sp.assertSafeEntryName('world_backup.zip')).toBe('world_backup.zip');
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'bad\0.txt']) {
      expect(() => sp.assertSafeEntryName(bad)).toThrow(PathValidationError);
    }
  });

  test('resolveWithin prevents escaping base directory or sibling prefix bypass', () => {
    const serverDir = sp.resolveServer('Lobby');
    expect(sp.resolveWithin(serverDir, 'config/paper.yml')).toBe(
      path.join(serverDir, 'config', 'paper.yml'),
    );

    expect(() => sp.resolveWithin(serverDir, '../OtherServer/secret.txt')).toThrow(
      PathValidationError,
    );
    expect(() => sp.resolveWithin(serverDir, 'C:\\Windows\\win.ini')).toThrow(
      PathValidationError,
    );
    expect(() => sp.resolveWithin(serverDir, '/etc/passwd')).toThrow(
      PathValidationError,
    );
    expect(() => sp.resolveWithin(serverDir, 'good\0bad')).toThrow(
      PathValidationError,
    );

    try {
      sp.resolveServerFile('Lobby', '../../escape.txt');
      expect.unreachable('Expected PathValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(PathValidationError);
      expect((err as PathValidationError).status).toBe(400);
    }
  });
});
