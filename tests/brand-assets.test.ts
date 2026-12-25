import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Garde-fou de l'identité visuelle : les icônes publiques doivent toutes
 * exister aux dimensions exactes attendues par le manifeste PWA, Android et
 * le navigateur (un asset écrasé ou renommé casserait l'installation).
 */
const PUBLIC = join(__dirname, '..', 'public');

function pngSize(rel: string) {
  const buf = readFileSync(join(PUBLIC, rel));
  expect(buf.subarray(1, 4).toString('ascii'), rel).toBe('PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe('identité visuelle NevaDots', () => {
  it('les icônes PNG ont les dimensions attendues', () => {
    const expected: Array<[string, number]> = [
      ['icon-256.png', 256],
      ['icon-512.png', 512],
      ['app-icon-192.png', 192],
      ['app-icon-512.png', 512],
      ['app-icon-maskable-512.png', 512],
      ['apple-touch-icon.png', 180],
      ['favicon-16.png', 16],
      ['favicon-32.png', 32],
    ];
    for (const [file, size] of expected) {
      expect(pngSize(file), file).toEqual({ width: size, height: size });
    }
  });

  it('le favicon SVG embarque une image PNG', () => {
    const svg = readFileSync(join(PUBLIC, 'favicon.svg'), 'utf8');
    expect(svg).toMatch(/^<svg[^>]+viewBox="0 0 256 256"/);
    expect(svg).toContain('data:image/png;base64,');
  });

  it('le logo complet existe', () => {
    expect(existsSync(join(PUBLIC, 'logo.webp'))).toBe(true);
  });
});
