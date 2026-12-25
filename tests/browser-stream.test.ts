import { describe, expect, it } from 'vitest';
import {
  encodeScreencastFrame,
  initialTierLevel,
  normalizeScreencastProfile,
  readScreencastFrameHeader,
  screencastJpegBytes,
  screencastPolicy,
  screencastStreamPath,
  screencastTiers,
  screenProfile,
} from '../src/shared/browser-stream';

describe('profil de flux navigateur', () => {
  it('passe en mobile sur petit écran, saveData, réseau lent ou débit ≤ 5 Mbps', () => {
    expect(screenProfile({})).toBe('standard');
    expect(screenProfile({ viewportWidth: 1280 })).toBe('standard');
    expect(screenProfile({ viewportWidth: 390 })).toBe('mobile');
    expect(screenProfile({ saveData: true })).toBe('mobile');
    expect(screenProfile({ effectiveType: '3g' })).toBe('mobile');
    expect(screenProfile({ effectiveType: '4g' })).toBe('standard');
    expect(screenProfile({ downlink: 3 })).toBe('mobile');
    expect(screenProfile({ downlink: 5 })).toBe('mobile');
    expect(screenProfile({ downlink: 8 })).toBe('standard');
  });

  it('normalise le profil reçu par le serveur (valeur inconnue = standard)', () => {
    expect(normalizeScreencastProfile('mobile')).toBe('mobile');
    expect(normalizeScreencastProfile('standard')).toBe('standard');
    expect(normalizeScreencastProfile('low')).toBe('standard');
    expect(normalizeScreencastProfile(null)).toBe('standard');
    expect(normalizeScreencastProfile(undefined)).toBe('standard');
  });

  it('borne le tampon et le délai d’ack plus bas en mobile', () => {
    const standard = screencastPolicy('standard');
    const mobile = screencastPolicy('mobile');
    expect(mobile.maxBufferedBytes).toBeLessThan(standard.maxBufferedBytes);
    expect(mobile.ackTimeoutMs).toBeGreaterThanOrEqual(standard.ackTimeoutMs);
    expect(mobile.profile).toBe('mobile');
    expect(standard.profile).toBe('standard');
  });

  it('définit des paliers mobiles compressés progressifs et un palier desktop d’origine', () => {
    const mobile = screencastTiers('mobile');
    expect(mobile.map((t) => t.maxWidth)).toEqual([480, 640, 800]);
    expect(mobile.map((t) => t.quality)).toEqual([40, 46, 52]);
    expect(mobile.map((t) => t.minIntervalMs)).toEqual([250, 167, 125]);
    const standard = screencastTiers('standard');
    expect(standard.map((t) => t.maxWidth)).toEqual([640, 800, 1024, null]);
    expect(standard.at(-1)?.minIntervalMs).toBe(100);
  });

  it('choisit le palier initial selon le profil et la connexion annoncée', () => {
    expect(initialTierLevel('mobile', {})).toBe(1);
    expect(initialTierLevel('mobile', { saveData: true })).toBe(0);
    expect(initialTierLevel('mobile', { effectiveType: '3g' })).toBe(0);
    expect(initialTierLevel('mobile', { downlink: 1.2 })).toBe(0);
    expect(initialTierLevel('mobile', { downlink: 3 })).toBe(1);
    expect(initialTierLevel('mobile', { rtt: 600 })).toBe(0);
    expect(initialTierLevel('standard', {})).toBe(3);
    expect(initialTierLevel('standard', { saveData: true })).toBe(0);
    expect(initialTierLevel('standard', { downlink: 4 })).toBe(2);
    expect(initialTierLevel('standard', { downlink: 10 })).toBe(3);
    expect(initialTierLevel('standard', { rtt: 300 })).toBe(2);
    expect(initialTierLevel('standard', { rtt: 600 })).toBe(0);
  });

  it('construit le chemin WebSocket avec profil, protocole v2 et indices de connexion', () => {
    const path = screencastStreamPath('dot/1', 'abc+def', 'mobile', {
      downlink: 3.5,
      rtt: 120,
    });
    const url = new URL(`http://example.test${path}`);
    expect(url.pathname).toBe('/api/dots/dot%2F1/computer/stream');
    expect(url.searchParams.get('ticket')).toBe('abc+def');
    expect(url.searchParams.get('profile')).toBe('mobile');
    expect(url.searchParams.get('ack')).toBe('1');
    expect(url.searchParams.get('frames')).toBe('binary');
    expect(url.searchParams.get('v')).toBe('2');
    expect(url.searchParams.get('downlink')).toBe('3.5');
    expect(url.searchParams.get('rtt')).toBe('120');
    const bare = new URL(
      `http://example.test${screencastStreamPath('d', 't', 'standard')}`,
    );
    expect(bare.searchParams.get('v')).toBe('2');
    expect(bare.searchParams.has('downlink')).toBe(false);
    expect(bare.searchParams.has('rtt')).toBe(false);
  });
});

describe('trame binaire navigateur', () => {
  it('encode puis relit dimensions, séquence et octets JPEG sans base64', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const encoded = encodeScreencastFrame(1280, 800, jpeg, 7);
    expect(encoded.byteLength).toBe(12 + jpeg.byteLength);
    const buffer = encoded.buffer.slice(
      encoded.byteOffset,
      encoded.byteOffset + encoded.byteLength,
    ) as ArrayBuffer;
    expect(readScreencastFrameHeader(buffer)).toEqual({
      width: 1280,
      height: 800,
      seq: 7,
    });
    expect([...screencastJpegBytes(buffer)]).toEqual([...jpeg]);
  });

  it('garde un en-tête court sans séquence pour les anciens clients', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1]);
    const encoded = encodeScreencastFrame(640, 480, jpeg);
    expect(encoded.byteLength).toBe(8 + jpeg.byteLength);
  });

  it('refuse un tampon vide ou sans image', () => {
    expect(readScreencastFrameHeader(new ArrayBuffer(0))).toBeNull();
    expect(readScreencastFrameHeader(new ArrayBuffer(12))).toBeNull();
  });
});
