import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SafeMarkdown, sanitizeSafeUrl } from '../src/client/lib/safe-markdown.tsx';
import {
  formatBytes,
  formatCompactNumber,
  formatGameVersionRange,
  formatRelativeOrDate,
  getEnvironmentBadge,
  getSmartDefaultContentType,
  getTypeMismatchNotice,
} from '../src/client/components/content/content-utils.tsx';

function renderMd(content: string): string {
  return renderToStaticMarkup(React.createElement(SafeMarkdown, { content }));
}

describe('SafeMarkdown XSS guard & formatting', () => {
  test('sanitizeSafeUrl permits only http and https URLs', () => {
    expect(sanitizeSafeUrl('https://modrinth.com/mod/sodium')).toBe(
      'https://modrinth.com/mod/sodium',
    );
    expect(sanitizeSafeUrl('  http://example.com/docs  ')).toBe(
      'http://example.com/docs',
    );
    expect(sanitizeSafeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeSafeUrl('JaVaScRiPt:alert(1)')).toBeNull();
    expect(sanitizeSafeUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeSafeUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeSafeUrl('file:///C:/Windows/System32')).toBeNull();
    expect(sanitizeSafeUrl('https://example.com\nalert(1)')).toBeNull();
  });

  test('neutralizes raw HTML script, onerror, and unsafe link/image protocols', () => {
    const xssPayload = [
      '# Safe Title',
      '',
      '<script>alert("xss")</script>',
      '<img src=x onerror=alert(1)>',
      '<svg onload="alert(2)">',
      '',
      '[Bad JS Link](javascript:alert(1))',
      '[Bad Data Link](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
      '![Bad Img](javascript:alert(3))',
    ].join('\n');

    const html = renderMd(xssPayload);

    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');
    expect(html).not.toContain('src="javascript:');

    // Raw HTML tags stay escaped as inert text nodes and disallowed links fall back cleanly without stray chars
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;svg onload=&quot;alert(2)&quot;&gt;');
    expect(html).toContain('Bad JS Link<br/>');
    expect(html).toContain('[Bad Img]</p>');
  });

  test('renders headings, unordered/ordered lists, inline/fenced code, quotes, and safe links', () => {
    const md = [
      '# Main Heading',
      '## Sub Heading',
      '#### Deep Heading',
      '',
      'Text with **bold**, *italic*, and `inline_code`.',
      '',
      '- First bullet',
      '- Second **strong** bullet',
      '',
      '1. Step one',
      '2. Step two',
      '',
      '> Important server note',
      '',
      '```ts',
      'const flag = true;',
      '```',
      '',
      'Visit [Modrinth](https://modrinth.com/mod/fabric-api) or [Wiki](https://en.wikipedia.org/wiki/Minecraft_(franchise)) or ![Thumb](https://cdn.modrinth.com/icon.png).',
    ].join('\n');

    const html = renderMd(md);

    expect(html).toContain('<h1');
    expect(html).toContain('Main Heading</h1>');
    expect(html).toContain('<h2');
    expect(html).toContain('Sub Heading</h2>');
    expect(html).toContain('<h3');
    expect(html).toContain('Deep Heading</h3>');

    expect(html).toContain('<strong');
    expect(html).toContain('bold</strong>');
    expect(html).toContain('<em');
    expect(html).toContain('italic</em>');
    expect(html).toContain('<code');
    expect(html).toContain('inline_code</code>');

    expect(html).toContain('<ul');
    expect(html).toContain('<li');
    expect(html).toContain('First bullet</li>');
    expect(html).toContain('<ol');
    expect(html).toContain('Step one</li>');

    expect(html).toContain('<blockquote');
    expect(html).toContain('Important server note</p></blockquote>');

    expect(html).toContain('<pre');
    expect(html).toContain('<code>const flag = true;</code></pre>');

    expect(html).toContain(
      '<a href="https://modrinth.com/mod/fabric-api" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).toContain(
      '<a href="https://en.wikipedia.org/wiki/Minecraft_(franchise)" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).toContain('<img src="https://cdn.modrinth.com/icon.png" alt="Thumb" loading="lazy"');
  });

  test('renders fallback message for empty markdown', () => {
    const html = renderMd('   \n  ');
    expect(html).toContain('ไม่มีคำอธิบายเพิ่มเติม');
  });

  test('renders GFM tables with alignment, inline formatting, horizontal rules, and neutralizes XSS in cells', () => {
    const md = [
      'Before rule',
      '',
      '---',
      '',
      '| Feature | Loader | Downloads | Docs |',
      '| :--- | :---: | ---: | --- |',
      '| **Sodium** | `fabric` | 50M | [Modrinth](https://modrinth.com/mod/sodium) |',
      '| <script>alert(1)</script> | neoforge | 10K | [Bad](javascript:alert(2)) |',
    ].join('\n');

    const html = renderMd(md);

    expect(html).toContain('<hr');
    expect(html).toContain('<table');
    expect(html).toContain('<thead');
    expect(html).toContain('<tbody');
    expect(html).toContain('<th');
    expect(html).toContain('text-left');
    expect(html).toContain('text-center');
    expect(html).toContain('text-right');
    expect(html).toContain('<strong');
    expect(html).toContain('Sodium</strong>');
    expect(html).toContain('<code');
    expect(html).toContain('fabric</code>');
    expect(html).toContain('href="https://modrinth.com/mod/sodium"');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
  });
});

describe('content-utils smart defaults and formatters', () => {
  test('selects smart default content type per loader', () => {
    expect(getSmartDefaultContentType('paper')).toBe('plugin');
    expect(getSmartDefaultContentType('Purpur')).toBe('plugin');
    expect(getSmartDefaultContentType('spigot')).toBe('plugin');
    expect(getSmartDefaultContentType('fabric')).toBe('mod');
    expect(getSmartDefaultContentType('neoforge')).toBe('mod');
    expect(getSmartDefaultContentType('forge')).toBe('mod');
    expect(getSmartDefaultContentType('vanilla')).toBe('datapack');
  });

  test('reports loader mismatch notices only when incompatible', () => {
    expect(getTypeMismatchNotice('mod', 'paper')).toContain('Plugins');
    expect(getTypeMismatchNotice('plugin', 'fabric')).toContain('Mods');
    expect(getTypeMismatchNotice('mod', 'fabric')).toBeNull();
    expect(getTypeMismatchNotice('datapack', 'vanilla')).toBeNull();
  });

  test('formats compact download counts and byte sizes', () => {
    expect(formatCompactNumber(48_250_000)).toBe('48.3M');
    expect(formatCompactNumber(12_500)).toBe('12.5K');
    expect(formatBytes(1_572_864)).toBe('1.5 MB');
    expect(formatBytes(430_080)).toBe('420 KB');
  });

  test('computes MC game version range, environment badges, and relative timestamps', () => {
    expect(formatGameVersionRange(['1.20.4', '1.21.1', '1.21.4', '24w44a'])).toBe(
      'MC 1.20.4 – 1.21.4',
    );
    expect(formatGameVersionRange(['1.21.1'])).toBe('MC 1.21.1');
    expect(formatGameVersionRange([])).toBe('');

    const clientOnly = getEnvironmentBadge('required', 'unsupported');
    expect(clientOnly.label).toContain('Client-only');
    expect(clientOnly.isClientWarning).toBe(true);

    const serverOnly = getEnvironmentBadge('unsupported', 'required');
    expect(serverOnly.label).toBe('Server-only');
    expect(serverOnly.isClientWarning).toBe(false);

    const both = getEnvironmentBadge('optional', 'optional');
    expect(both.label).toBe('Server + Client');

    expect(formatRelativeOrDate('')).toBe('-');
    expect(formatRelativeOrDate(new Date(Date.now() - 3 * 3_600_000).toISOString())).toContain(
      'ชม. ที่แล้ว',
    );
  });
});
