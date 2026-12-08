import { describe, expect, test } from 'bun:test';
import {
  decodeJavaPropertiesMotd,
  encodeJavaPropertiesMotd,
  parseFormattedLine,
  parseFormattedText,
  parseMotdLines,
  stripFormatting,
} from '../src/shared/mc-format.ts';

describe('mc-format Minecraft & ANSI parser', () => {
  test('parses Minecraft § and & codes and resets styles properly', () => {
    const spans = parseFormattedText('§6§lHello §r§cWorld', {
      allowAmpersand: true,
    });
    expect(spans).toEqual([
      { text: 'Hello ', color: '#ffaa00', bold: true },
      { text: 'World', color: '#ff5555' },
    ]);

    const ampSpans = parseFormattedText('&aGreen&oItalic');
    expect(ampSpans).toEqual([
      { text: 'Green', color: '#55ff55' },
      { text: 'Italic', color: '#55ff55', italic: true },
    ]);
  });

  test('parses ANSI 16-color and truecolor CSI sequences and strips formatting', () => {
    const raw = '\x1b[32m[INFO]\x1b[0m \x1b[1;38;2;255;128;0mStarted\x1b[0m';
    const spans = parseFormattedText(raw);
    expect(spans).toEqual([
      { text: '[INFO]', color: '#4ade80' },
      { text: ' ' },
      { text: 'Started', color: 'rgb(255, 128, 0)', bold: true },
    ]);
    expect(stripFormatting(raw)).toBe('[INFO] Started');
  });

  test('parses terminal console lines using contrast-tuned #070a0e palette', () => {
    const spans = parseFormattedLine('§0Dark §1Blue §6Gold §rReset');
    expect(spans).toEqual([
      { text: 'Dark ', color: '#64748b' },
      { text: 'Blue ', color: '#3b82f6' },
      { text: 'Gold ', color: '#f59e0b' },
      { text: 'Reset' },
    ]);
  });

  test('encodes and decodes Java server.properties MOTD cleanly', () => {
    const encoded = encodeJavaPropertiesMotd('&6§lSurvival &fSeason 2\n&aWelcome!');
    expect(encoded).toBe('\\u00A76\\u00A7lSurvival \\u00A7fSeason 2\\n\\u00A7aWelcome!');

    const decoded = decodeJavaPropertiesMotd(encoded);
    expect(decoded).toBe('§6§lSurvival §fSeason 2\n§aWelcome!');

    const [line1, line2] = parseMotdLines(encoded);
    expect(line1).toEqual([
      { text: 'Survival ', color: '#ffaa00', bold: true },
      { text: 'Season 2', color: '#ffffff' },
    ]);
    expect(line2).toEqual([{ text: 'Welcome!', color: '#55ff55' }]);
  });
});
