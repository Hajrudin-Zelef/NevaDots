import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRagCache, searchRag } from '../src/server/rag';

/**
 * La clé RAG_KEY ne doit jamais être journalisée : searchRag la présente
 * en Authorization mais tous les logs ([corpus]) restent sobres. Ce test
 * rejoue chaque chemin (succès, HTTP non-2xx, timeout, réseau, JSON
 * invalide, non couvert, forme inattendue) avec une clé canari et vérifie
 * qu'elle n'apparaît dans aucune sortie console.
 */

const CANARY = 'ws_canary_9f8e7d6c5b4a3948';
const config = { ragUrl: 'http://rag.test:4500', ragKey: CANARY };

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installConsoleCapture() {
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    try {
      lines.push(
        args
          .map((a) =>
            typeof a === 'string' ? a : (JSON.stringify(a) ?? String(a)),
          )
          .join(' '),
      );
    } catch {
      lines.push('[illisible]');
    }
    // Silence pendant le test : le but est l'absence de la clé, pas le bruit.
  };
  const spies = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(record),
  );
  return {
    lines,
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
}

describe('rag client : la clé ne fuit jamais dans les logs', () => {
  let capture: ReturnType<typeof installConsoleCapture>;

  beforeEach(() => {
    clearRagCache();
    capture = installConsoleCapture();
  });

  afterEach(() => {
    capture.restore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('succès couvert : clé envoyée mais jamais journalisée', async () => {
    const seen: Record<string, string | null> = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        seen.authorization =
          (init?.headers as Record<string, string>)?.['authorization'] ?? null;
        return jsonResponse({
          corpusVersion: 'v1',
          covered: true,
          quality: true,
          hits: [{ title: 'T', path: 'a.md', snippet: 'extrait' }],
        });
      }),
    );
    const result = await searchRag('question un', config);
    expect(result.hits).toHaveLength(1);
    // La clé est bien utilisée fonctionnellement…
    expect(seen.authorization).toBe(`Bearer ${CANARY}`);
    // …mais absente de tous les logs.
    expect(capture.lines.join('\n')).not.toContain(CANARY);
  });

  it('HTTP non-2xx : warn sans la clé', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ko', { status: 500 })),
    );
    const result = await searchRag('question deux', config);
    expect(result.covered).toBe(false);
    expect(capture.lines.length).toBeGreaterThan(0);
    expect(capture.lines.join('\n')).not.toContain(CANARY);
  });

  it('timeout : warn sans la clé', async () => {
    // Mock sensible au signal d'abort, comme un vrai fetch.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            if (init?.signal?.aborted) {
              reject(new DOMException('abandonné', 'AbortError'));
              return;
            }
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('abandonné', 'AbortError')),
            );
          }),
      ),
    );
    const result = await searchRag('question trois', {
      ...config,
      ragTimeoutMs: 10,
    });
    expect(result.covered).toBe(false);
    expect(capture.lines.length).toBeGreaterThan(0);
    expect(capture.lines.join('\n')).not.toContain(CANARY);
  });

  it('erreur réseau : warn sans la clé', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('réseau coupé');
      }),
    );
    const result = await searchRag('question quatre', config);
    expect(result.covered).toBe(false);
    expect(capture.lines.length).toBeGreaterThan(0);
    expect(capture.lines.join('\n')).not.toContain(CANARY);
  });

  it('JSON invalide : warn sans la clé', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('ceci nest pas du json {{{', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    const result = await searchRag('question cinq', config);
    expect(result.covered).toBe(false);
    expect(capture.lines.length).toBeGreaterThan(0);
    expect(capture.lines.join('\n')).not.toContain(CANARY);
  });

  it('non couvert et forme inattendue : aucun log ne porte la clé', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ corpusVersion: 'v1', covered: false, hits: [] }),
      ),
    );
    await searchRag('question six', config);
    clearRagCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ surprise: true })),
    );
    await searchRag('question sept', config);
    expect(capture.lines.join('\n')).not.toContain(CANARY);
  });
});
