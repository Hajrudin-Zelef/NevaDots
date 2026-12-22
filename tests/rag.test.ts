import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearRagCache,
  prefersRecentHits,
  searchRag,
  selectHits,
} from '../src/server/rag';

const config = { ragUrl: 'http://rag.test:4500' };

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('rag client (fail-open)', () => {
  beforeEach(() => clearRagCache());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('ne fait aucun appel sans URL de service', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await searchRag('question', { ragUrl: '' });
    expect(result.covered).toBe(false);
    expect(result.hits).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('mappe un résultat couvert et borne les extraits', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          corpusVersion: 'v2026-11-18',
          covered: true,
          hits: [
            { title: 'Kimi K3', path: 'a/b.md', snippet: 'Un modèle.' },
            { title: 'Autre', path: 'c/d.md', snippet: 'Suite.' },
            { title: 'Ignoré', path: 'e/f.md', snippet: 'Quatrième.' },
            { title: 'Ignoré 2', path: 'g/h.md', snippet: 'Cinquième.' },
          ],
        }),
      ),
    );
    const result = await searchRag('Kimi K3', config);
    expect(result.covered).toBe(true);
    expect(result.corpusVersion).toBe('v2026-11-18');
    expect(result.hits).toHaveLength(3);
    expect(result.hits[0]).toEqual({
      title: 'Kimi K3',
      path: 'a/b.md',
      snippet: 'Un modèle.',
      dates: '',
    });
  });

  it('renvoie non couvert quand le service le dit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ corpusVersion: 'v1', covered: false, hits: [] }),
      ),
    );
    const result = await searchRag('hors sujet', config);
    expect(result.covered).toBe(false);
    expect(result.failure).toBeUndefined();
    expect(result.hits).toEqual([]);
  });

  it('distingue qualité et couverture (bruit BM25)', async () => {
    // Mesuré sur le service : covered=true avec un BM25 faible est du bruit
    // (« recette de cuisine » tombait sur 3 extraits hors sujet). `quality`
    // est le seul signal fiable pour décider d'injecter.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          corpusVersion: 'v2026-12-01',
          covered: true,
          quality: false,
          bm25Top: 5.2,
          hits: [{ title: 'Bruit', path: 'x/y.md', snippet: 'Sans rapport.' }],
        }),
      ),
    );
    const result = await searchRag('recette au chocolat', config);
    expect(result.covered).toBe(true);
    expect(result.quality).toBe(false);
    expect(result.bm25Top).toBe(5.2);
  });

  it('retient la qualité quand le service la fournit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          corpusVersion: 'v2026-12-01',
          covered: true,
          quality: true,
          bm25Top: 12.181,
          hits: [
            { title: 'Beam', path: 'a/b.md', snippet: 'Le modèle est sorti.' },
          ],
        }),
      ),
    );
    const result = await searchRag('le modèle Beam est-il sorti ?', config);
    expect(result.quality).toBe(true);
    expect(result.bm25Top).toBe(12.181);
  });

  it('reste compatible avec un service sans champ quality (ancien contrat)', async () => {
    // Repli : sans `quality`, la couverture fait foi — un 103 non mis à jour
    // ne doit pas casser l'injection.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          corpusVersion: 'v2026-11-18',
          covered: true,
          hits: [{ title: 'Kimi K3', path: 'a/b.md', snippet: 'Un modèle.' }],
        }),
      ),
    );
    const result = await searchRag('Kimi K3', config);
    expect(result.quality).toBe(true);
  });

  it('échoue en silence sur une réponse non 2xx', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ detail: 'nope' }, 500));
    vi.stubGlobal('fetch', fetchMock);
    const result = await searchRag('question', config);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.covered).toBe(false);
    expect(result.failure).toBe('error');
    expect(result.hits).toEqual([]);
  });

  it('échoue en silence sur une erreur réseau', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await searchRag('question', config);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.covered).toBe(false);
    expect(result.failure).toBe('error');
  });

  it('échoue en silence sur un timeout après deux tentatives', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const pending = searchRag('lent', { ...config, ragTimeoutMs: 300 });
    await vi.advanceTimersByTimeAsync(600);
    const result = await pending;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.covered).toBe(false);
    expect(result.failure).toBe('timeout');
    expect(result.hits).toEqual([]);
  });

  it('réessaie une fois après un timeout et utilise la seconde réponse', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      attempts += 1;
      if (attempts === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      }
      return Promise.resolve(
        jsonResponse({
          corpusVersion: 'v1',
          covered: true,
          quality: true,
          hits: [
            {
              title: 'Seconde',
              path: 'retry.md',
              snippet: 'Réponse obtenue après le retry.',
            },
          ],
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const pending = searchRag('lent puis ok', {
      ...config,
      ragTimeoutMs: 300,
    });
    await vi.advanceTimersByTimeAsync(300);
    const result = await pending;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.quality).toBe(true);
    expect(result.hits[0]?.snippet).toBe('Réponse obtenue après le retry.');
  });

  it('réessaie une fois si le délai expire pendant la lecture du corps', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let attempts = 0;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      attempts += 1;
      if (attempts === 1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            new Promise<unknown>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError')),
              );
            }),
        } as Response);
      }
      return Promise.resolve(
        jsonResponse({
          corpusVersion: 'v1',
          covered: true,
          quality: true,
          hits: [
            { title: 'Seconde', path: 'retry.md', snippet: 'Corps relu.' },
          ],
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const pending = searchRag(
      'corps lent',
      { ...config, ragTimeoutMs: 300 },
      controller.signal,
    );
    try {
      await vi.advanceTimersByTimeAsync(300);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const result = await pending;
      expect(result.quality).toBe(true);
      expect(result.hits[0]?.snippet).toBe('Corps relu.');
    } finally {
      controller.abort();
    }
  });

  it("ne réessaie pas après annulation du tour pendant l'appel", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(new DOMException('aborted', 'AbortError'));
            return;
          }
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const pending = searchRag(
      'annulé',
      { ...config, ragTimeoutMs: 300 },
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    const result = await pending;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.covered).toBe(false);
  });

  it('présente la clé client en Bearer', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ corpusVersion: 'v1', covered: false, hits: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await searchRag('question', { ...config, ragKey: 'ws_secret' });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bearer ws_secret',
    );
  });

  it('met en cache court une même question', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ corpusVersion: 'v1', covered: false, hits: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await searchRag('Question identique', config);
    await searchRag('  question identique ', config);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('expose les champs de fraîcheur NWS sans casser corpusVersion', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          corpusVersion: 'v2026-12-01',
          corpusUpdatedAt: '2026-12-20',
          indexedAt: '2026-12-20T18:01:00Z',
          latestCollection: 'collect-261220-veille-ia',
          recencyMatch: true,
          covered: true,
          quality: true,
          bm25Top: 10.263,
          hits: [
            {
              title: 'Gemini Helium',
              path: 'collect-261220-veille-ia/gemini-helium.md',
              snippet: 'Gemini Helium est disponible aujourd’hui.',
            },
          ],
        }),
      ),
    );
    const result = await searchRag(
      'Quels sont les derniers modèles Gemini annoncés ?',
      config,
    );
    expect(result).toMatchObject({
      corpusVersion: 'v2026-12-01',
      corpusUpdatedAt: '2026-12-20',
      indexedAt: '2026-12-20T18:01:00Z',
      latestCollection: 'collect-261220-veille-ia',
      recencyMatch: true,
      quality: true,
    });
  });

  it('omet les champs de fraîcheur absents (ancien service)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          corpusVersion: 'v1',
          covered: true,
          hits: [{ title: 'T', path: 'p', snippet: 'S' }],
        }),
      ),
    );
    const result = await searchRag('question ancien service', config);
    expect(result.corpusUpdatedAt).toBeUndefined();
    expect(result.indexedAt).toBeUndefined();
    expect(result.latestCollection).toBeUndefined();
    expect(result.recencyMatch).toBeUndefined();
  });

  it('ignore un signal déjà annulé', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    controller.abort();
    const result = await searchRag('question', config, controller.signal);
    expect(result.covered).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('envoie limit, tronque au limit demandé et le borne à 8', async () => {
    const hits = Array.from({ length: 10 }, (_, index) => ({
      title: `T${index}`,
      path: `p${index}.md`,
      snippet: `Fait ${index}.`,
    }));
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse({ covered: true, corpusVersion: 'v1', hits }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await searchRag('question limite six', config, undefined, {
      limit: 6,
    });
    expect(
      (
        JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
          limit: number;
        }
      ).limit,
    ).toBe(6);
    expect(result.hits).toHaveLength(6);

    clearRagCache();
    await searchRag('question limite haute', config, undefined, { limit: 99 });
    expect(
      (
        JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as {
          limit: number;
        }
      ).limit,
    ).toBe(8);
  });

  it('inclut limit dans la clé de cache', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse({
          covered: true,
          corpusVersion: 'v1',
          hits: [{ title: 'T', path: 'p', snippet: 'Fait.' }],
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await searchRag('même question', config, undefined, { limit: 6 });
    await searchRag('même question', config, undefined, { limit: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('rag sélection des extraits', () => {
  it('dédoublonne par snippet normalisé, jamais par chemin seul', () => {
    const hits = [
      {
        title: 'A',
        path: 'a.md',
        snippet: 'Alpha fait.',
        dates: '2026-12-01',
      },
      {
        title: 'A bis',
        path: 'a.md',
        snippet: 'Autre.',
        dates: '2026-12-20',
      },
      {
        title: 'B',
        path: 'b.md',
        snippet: '  alpha   FAIT.  ',
        dates: '2026-12-02',
      },
      {
        title: 'C',
        path: 'c.md',
        snippet: 'Gamma.',
        dates: '2026-12-03',
      },
      {
        title: 'D',
        path: 'd.md',
        snippet: 'Delta.',
        dates: '2026-12-04',
      },
    ];
    // Même chemin, extrait différent : gardé (fiche découpée en extraits).
    expect(selectHits(hits, 3, false).map((hit) => hit.snippet)).toEqual([
      'Alpha fait.',
      'Autre.',
      'Gamma.',
    ]);
  });

  it('dédoublonne les snippets identiques sur 120 caractères normalisés', () => {
    const base = 'x'.repeat(120);
    const hits = [
      { title: 'A', path: 'a.md', snippet: `${base} suite un` },
      { title: 'B', path: 'b.md', snippet: `${base.toUpperCase()} suite deux` },
      { title: 'C', path: 'c.md', snippet: 'autre chose' },
    ];
    expect(selectHits(hits, 3, false)).toHaveLength(2);
  });

  it('preferRecent garde les plus récents et relègue les sans-date', () => {
    const hits = [
      { title: 'vieux', path: 'a', snippet: 'vieux', dates: '2026-11-01' },
      { title: 'sans date', path: 'b', snippet: 'sans date' },
      {
        title: 'recent',
        path: 'c',
        snippet: 'recent',
        dates: '2026-12-20',
      },
      { title: 'moyen', path: 'd', snippet: 'moyen', dates: '2026-12-01' },
    ];
    expect(selectHits(hits, 2, true).map((hit) => hit.snippet)).toEqual([
      'recent',
      'moyen',
    ]);
    expect(selectHits(hits, 2, false).map((hit) => hit.snippet)).toEqual([
      'vieux',
      'sans date',
    ]);
  });

  it('active la préférence récence sur recencyMatch ou mot de fraîcheur', () => {
    expect(prefersRecentHits('Quel est le prix ?', true)).toBe(true);
    expect(
      prefersRecentHits('Quels sont les derniers modèles Gemini ?', false),
    ).toBe(true);
    expect(prefersRecentHits('Quel est le prix de Fable 5.1 ?', false)).toBe(
      false,
    );
  });
});

describe('rag logs (aucune erreur silencieuse)', () => {
  beforeEach(() => clearRagCache());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('journalise un HTTP non 2xx', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ detail: 'nope' }, 500)),
    );
    await searchRag('question', config);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 500'));
  });

  it('journalise une erreur réseau', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );
    await searchRag('question', config);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('erreur réseau'));
  });

  it('journalise un timeout', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ),
    );
    const pending = searchRag('lent', { ...config, ragTimeoutMs: 300 });
    await vi.advanceTimersByTimeAsync(600);
    await pending;
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('timeout après 300 ms'),
    );
  });

  it('journalise une réponse inattendue', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ covered: 'oui', hits: [] })),
    );
    await searchRag('question', config);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('réponse inattendue'),
    );
  });

  it('journalise un succès couvert', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          corpusVersion: 'v1',
          covered: true,
          hits: [{ title: 'T', path: 'p', snippet: 'S' }],
        }),
      ),
    );
    await searchRag('question', config);
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('couvert: 1 extrait'),
    );
  });
});
