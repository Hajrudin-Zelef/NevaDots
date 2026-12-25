import { describe, expect, it } from 'vitest';
import {
  encodeScreencastFrame,
  normalizeScreencastProfile,
  readScreencastFrameHeader,
  screencastJpegBytes,
  screencastPolicy,
  screencastStreamPath,
  screenProfile,
} from '../src/shared/browser-stream';

describe('profil de flux navigateur', () => {
  it('passe en mobile sur petit écran, saveData ou réseau lent', () => {
    expect(screenProfile({})).toBe('standard');
    expect(screenProfile({ viewportWidth: 1280 })).toBe('standard');
    expect(screenProfile({ viewportWidth: 390 })).toBe('mobile');
    expect(screenProfile({ saveData: true })).toBe('mobile');
    expect(screenProfile({ effectiveType: '3g' })).toBe('mobile');
    expect(screenProfile({ effectiveType: '4g' })).toBe('standard');
  });

  it('normalise le profil reçu par le serveur (valeur inconnue = standard)', () => {
    expect(normalizeScreencastProfile('mobile')).toBe('mobile');
    expect(normalizeScreencastProfile('standard')).toBe('standard');
    expect(normalizeScreencastProfile('low')).toBe('standard');
    expect(normalizeScreencastProfile(null)).toBe('standard');
    expect(normalizeScreencastProfile(undefined)).toBe('standard');
  });

  it('borne la fréquence et le tampon plus bas en mobile', () => {
    const standard = screencastPolicy('standard');
    const mobile = screencastPolicy('mobile');
    expect(mobile.minIntervalMs).toBeGreaterThan(standard.minIntervalMs);
    expect(mobile.maxBufferedBytes).toBeLessThan(standard.maxBufferedBytes);
    expect(mobile.profile).toBe('mobile');
    expect(standard.minIntervalMs).toBe(100);
    expect(mobile.minIntervalMs).toBe(200);
  });

  it('construit le chemin WebSocket avec le profil et le protocole binaire/ack', () => {
    const path = screencastStreamPath('dot/1', 'abc+def', 'mobile');
    const url = new URL(`http://example.test${path}`);
    expect(url.pathname).toBe('/api/dots/dot%2F1/computer/stream');
    expect(url.searchParams.get('ticket')).toBe('abc+def');
    expect(url.searchParams.get('profile')).toBe('mobile');
    expect(url.searchParams.get('ack')).toBe('1');
    expect(url.searchParams.get('frames')).toBe('binary');
  });
});

describe('trame binaire navigateur', () => {
  it('encode puis relit dimensions et octets JPEG sans base64', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const encoded = encodeScreencastFrame(1280, 800, jpeg);
    expect(encoded.byteLength).toBe(8 + jpeg.byteLength);
    const buffer = encoded.buffer.slice(
      encoded.byteOffset,
      encoded.byteOffset + encoded.byteLength,
    ) as ArrayBuffer;
    expect(readScreencastFrameHeader(buffer)).toEqual({
      width: 1280,
      height: 800,
    });
    expect([...screencastJpegBytes(buffer)]).toEqual([...jpeg]);
  });

  it('refuse un tampon vide ou sans image', () => {
    expect(readScreencastFrameHeader(new ArrayBuffer(0))).toBeNull();
    expect(readScreencastFrameHeader(new ArrayBuffer(8))).toBeNull();
  });
});
