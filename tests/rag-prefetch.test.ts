import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import {
  clearRagPrefetch,
  clearRagPrefetchForThread,
  prefetchRagForThread,
  takePrefetchedRag,
} from '../src/server/rag-prefetch.js';
import { clearRagCache, searchRag } from '../src/server/rag.js';
import { DotAgent } from '../src/server/dot-agent.js';
import { FollowUpScheduler } from '../src/server/follow-ups.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { completion } from './fixtures/model-stream.js';

const config = { ragUrl: 'https://rag.test', ragKey: 'ws_test' };
const closers: Array<() => unknown> = [];

function qualityResponse(snippet = 'Kimi K3 : cloud, IA locale, MoE, GGUF.') {
  return new Response(
    JSON.stringify({
      covered: true,
      quality: true,
      bm25Top: 14.2,
      corpusVersion: 'v-test',
      hits: [{ title: 'Kimi', path: 'kimi.md', snippet }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

async function settle(rounds = 40) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

function stubRag(
  handler?: (query: string, init?: RequestInit) => Promise<Response>,
) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        query?: unknown;
      };
      if (url.endsWith('/rag/search')) {
        const query = String(body.query ?? '');
        return handler ? handler(query, init) : qualityResponse();
      }
      return new Response('{}', { status: 200 });
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  clearRagPrefetch();
  clearRagCache();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearRagPrefetch();
  clearRagCache();
  for (const close of closers.splice(0).reverse()) await close();
});

describe('rag-prefetch — cache mémoire', () => {
  it('met en cache par question normalisée et consomme une seule fois', async () => {
    const queries: string[] = [];
    stubRag(async (query) => {
      queries.push(query);
      return qualityResponse();
    });
    prefetchRagForThread('t1', ['Combien de GPU faut-il ?'], 'Kimi K3', config);
    await settle();

    expect(queries).toEqual(['Combien de GPU faut-il ? Kimi K3']);
    const result = takePrefetchedRag('t1', '  COMBIEN   DE   GPU   FAUT-IL ? ');
    expect(result?.quality).toBe(true);
    expect(result?.hits[0]?.snippet).toContain('Kimi K3');
    expect(takePrefetchedRag('t1', 'Combien de GPU faut-il ?')).toBeUndefined();
    expect(takePrefetchedRag('t1', 'Question modifiée ?')).toBeUndefined();
  });

  it('expire après 10 minutes', async () => {
    vi.useFakeTimers();
    stubRag();
    prefetchRagForThread('t1', ['Question A', 'Question B'], 'Kimi', config);
    await settle();

    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(takePrefetchedRag('t1', 'Question A')).toBeDefined();
    await vi.advanceTimersByTimeAsync(60_001);
    expect(takePrefetchedRag('t1', 'Question B')).toBeUndefined();
  });

  it('garde au plus 3 entrées par fil', async () => {
    const queries: string[] = [];
    stubRag(async (query) => {
      queries.push(query);
      return qualityResponse();
    });
    prefetchRagForThread(
      't1',
      ['Question 1', 'Question 2', 'Question 3', 'Question 4'],
      'Sujet',
      config,
    );
    await settle();
    expect(queries).toHaveLength(3);
    expect(takePrefetchedRag('t1', 'Question 1')).toBeDefined();
    expect(takePrefetchedRag('t1', 'Question 2')).toBeDefined();
    expect(takePrefetchedRag('t1', 'Question 3')).toBeDefined();
    expect(takePrefetchedRag('t1', 'Question 4')).toBeUndefined();
  });

  it('plafonne à 200 entrées globales et évince la plus ancienne', async () => {
    stubRag();
    for (let i = 0; i < 201; i += 1) {
      prefetchRagForThread(`thread-${i}`, ['Question'], 'Sujet', config);
    }
    await vi.waitFor(
      () => {
        const newest = takePrefetchedRag('thread-200', 'Question');
        expect(newest?.quality).toBe(true);
      },
      { timeout: 3000 },
    );
    expect(takePrefetchedRag('thread-0', 'Question')).toBeUndefined();
    expect(takePrefetchedRag('thread-1', 'Question')).toBeDefined();
  });

  it('une nouvelle série remplace l’ancienne et ignore un résultat d’ancienne génération', async () => {
    let resolveOld!: (response: Response) => void;
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          query?: string;
        };
        if (String(body.query ?? '').startsWith('Ancienne')) {
          return new Promise<Response>((resolve) => {
            resolveOld = resolve;
          });
        }
        return qualityResponse('Nouveau résultat');
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    prefetchRagForThread('t1', ['Ancienne question'], 'Sujet', config);
    await settle(5);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    prefetchRagForThread('t1', ['Nouvelle question'], 'Sujet', config);
    await settle();
    resolveOld(qualityResponse('Ancien résultat'));
    await settle();

    expect(takePrefetchedRag('t1', 'Ancienne question')).toBeUndefined();
    const fresh = takePrefetchedRag('t1', 'Nouvelle question');
    expect(fresh?.hits[0]?.snippet).toBe('Nouveau résultat');
  });

  it('deux préchauffages simultanés de la même question ne font qu’un fetch', async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    prefetchRagForThread('t1', ['Même question'], 'Kimi', config);
    prefetchRagForThread('t1', ['Même question'], 'Kimi', config);
    await settle(5);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(qualityResponse());
    await settle();
    expect(takePrefetchedRag('t1', 'Même question')?.quality).toBe(true);
  });

  it('demande 6 extraits et garde les 5 plus récents', async () => {
    const bodies: Array<{ limit?: number }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response(
          JSON.stringify({
            covered: true,
            quality: true,
            recencyMatch: true,
            corpusVersion: 'v1',
            hits: Array.from({ length: 6 }, (_, index) => ({
              title: `T${index}`,
              path: `p${index}.md`,
              snippet: `Fait ${index + 1}.`,
              dates: `2026-12-0${index + 1}`,
            })),
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    prefetchRagForThread('t1', ['Derniers modèles'], 'Sujet', config);
    await settle();
    expect(bodies[0]?.limit).toBe(6);
    const result = takePrefetchedRag('t1', 'Derniers modèles');
    expect(result?.hits).toHaveLength(5);
    expect(result?.hits[0]?.snippet).toBe('Fait 6.');
    expect(result?.hits[4]?.snippet).toBe('Fait 2.');
  });

  it('take pendant le fetch renvoie undefined sans attendre, puis le résultat une fois prêt', async () => {
    let resolveFetch!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );
    prefetchRagForThread('t1', ['Question lente'], 'Kimi', config);
    await settle(5);
    expect(takePrefetchedRag('t1', 'Question lente')).toBeUndefined();

    resolveFetch(qualityResponse());
    await settle();
    expect(takePrefetchedRag('t1', 'Question lente')?.quality).toBe(true);
  });

  it('erreur réseau ou timeout : rien en cache, aucune exception', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );
    prefetchRagForThread('t1', ['Question erreur'], 'Sujet', config);
    await settle();
    expect(takePrefetchedRag('t1', 'Question erreur')).toBeUndefined();

    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ),
    );
    prefetchRagForThread('t1', ['Question timeout'], 'Sujet', {
      ...config,
      ragTimeoutMs: 50,
    });
    await settle(5);
    await vi.advanceTimersByTimeAsync(50);
    await settle();
    expect(takePrefetchedRag('t1', 'Question timeout')).toBeUndefined();
  });

  it('clearRagPrefetchForThread efface les entrées du fil seulement', async () => {
    stubRag();
    prefetchRagForThread('t1', ['Question 1'], 'Sujet', config);
    prefetchRagForThread('t2', ['Question 1'], 'Sujet', config);
    await settle();
    clearRagPrefetchForThread('t1');
    expect(takePrefetchedRag('t1', 'Question 1')).toBeUndefined();
    expect(takePrefetchedRag('t2', 'Question 1')).toBeDefined();
  });
});

describe('rag-prefetch — confidentialité des logs', () => {
  it('quiet : aucun log ne contient le texte de la requête préchauffée', async () => {
    const spies = [
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
      vi.spyOn(console, 'info').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'log').mockImplementation(() => {}),
    ];
    stubRag();
    prefetchRagForThread(
      't1',
      ['QUESTION-SECRETE-123'],
      'SUJET-PRIVE-456',
      config,
    );
    await settle();
    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        const text = call.map(String).join(' ');
        expect(text).not.toContain('QUESTION-SECRETE-123');
        expect(text).not.toContain('SUJET-PRIVE-456');
      }
    }
    expect(takePrefetchedRag('t1', 'QUESTION-SECRETE-123')).toBeDefined();
  });

  it('par défaut, searchRag continue de journaliser comme avant', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    stubRag();
    await searchRag('question visible', config);
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('question visible'),
    );
  });
});

describe('rag-prefetch — intégration', () => {
  it('Platform efface les entrées du fil supprimé', async () => {
    stubRag();
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    closers.push(
      () => store.close(),
      () => workspace.close(),
    );
    const platform = new Platform(store, workspace, {
      apiKey: 'fixture',
      model: 'fixture-model',
      baseUrl: 'https://unused.invalid/v1',
      runtimeUrl: '',
      voiceName: 'marin',
      slackUsers: [],
    });
    closers.push(() => platform.stop());
    const dot = workspace.dots()[0];
    workspace.bindThread('thread-del', dot.id, 'À supprimer');
    prefetchRagForThread('thread-del', ['Question'], 'Sujet', config);
    await settle();
    await platform.deleteConversation('owner', 'thread-del');
    expect(takePrefetchedRag('thread-del', 'Question')).toBeUndefined();
  });

  it('clic sur une suggestion préchauffée : aucun nouvel appel /rag/search et extraits injectés', async () => {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    closers.push(
      () => store.close(),
      () => workspace.close(),
    );
    let dot = workspace.dots()[0];
    workspace.updateDot(dot.id, {
      name: dot.name,
      instructions: dot.instructions,
      researchAllowed: dot.researchAllowed,
      memoryAllowed: true,
      skillsEnabled: false,
      documentsEnabled: true,
    });
    dot = workspace.dot(dot.id)!;
    const threadId = 'thread-prefetch-agent';
    workspace.bindThread(threadId, dot.id, 'Kimi');
    const scheduler = new FollowUpScheduler();
    closers.push(() => scheduler.close());

    const suggestions = [
      'Combien de GPU faut-il ?',
      'Quelle quantisation choisir ?',
    ];
    const ragQueries: string[] = [];
    const mainBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      if (url.endsWith('/rag/search')) {
        ragQueries.push(String(body.query ?? ''));
        return qualityResponse('Kimi K3 : cloud, IA locale, MoE, GGUF.');
      }
      const messages = body.messages as { content?: unknown }[] | undefined;
      const system =
        typeof messages?.[0]?.content === 'string' ? messages[0].content : '';
      if (system.startsWith('You suggest follow-up questions')) {
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: JSON.stringify(suggestions) },
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 20 },
        });
      }
      if (system.startsWith('You extract durable notes')) {
        return Response.json({
          choices: [{ message: { content: 'NONE' } }],
        });
      }
      mainBodies.push(body);
      return completion({
        role: 'assistant',
        content:
          'Réponse principale suffisamment longue pour déclencher les questions de suivi. '.repeat(
            5,
          ),
      });
    });

    const agentConfig = {
      apiKey: 'main-key',
      model: 'custom-model',
      baseUrl: 'https://main.invalid/v1',
      runtimeUrl: '',
      voiceName: 'marin',
      slackUsers: [],
      ragUrl: 'https://rag.test',
      ragKey: 'ws_test',
    };
    const firstAgent = new DotAgent(
      store,
      workspace,
      agentConfig,
      dot.id,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      scheduler,
    );
    const firstInput: RunAgentInput = {
      threadId,
      runId: 'run-1',
      state: {},
      context: [],
      messages: [
        {
          id: 'u1',
          role: 'user',
          content: 'Parle-moi de Kimi K3 en local',
        },
      ],
      tools: [],
      forwardedProps: {},
    };
    await lastValueFrom(firstAgent.run(firstInput).pipe(toArray()));
    await scheduler.waitForIdle();
    await vi.waitFor(
      () => {
        const prefetched = suggestions.filter((suggestion) =>
          ragQueries.some((query) => query.startsWith(suggestion)),
        );
        expect(prefetched).toHaveLength(suggestions.length);
      },
      { timeout: 3000 },
    );
    await settle();

    const consumer = new DotAgent(store, workspace, agentConfig, dot.id, false);
    const beforeSecondTurn = ragQueries.length;
    const secondInput: RunAgentInput = {
      threadId,
      runId: 'run-2',
      state: {},
      context: [],
      messages: [{ id: 'u2', role: 'user', content: suggestions[0] }],
      tools: [],
      forwardedProps: {},
    };
    await lastValueFrom(consumer.run(secondInput).pipe(toArray()));
    await settle();

    expect(ragQueries).toHaveLength(beforeSecondTurn);
    expect(ragQueries.some((query) => query === suggestions[0])).toBe(false);
    const lastMain = JSON.stringify(mainBodies.at(-1)?.messages ?? []);
    expect(lastMain).toContain('REFERENCE DATA');
    expect(lastMain).toContain('Kimi K3 : cloud, IA locale, MoE, GGUF.');
  });

  it('sans documentsEnabled ou sans suggestions, onResult ne préchauffe pas', async () => {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    closers.push(
      () => store.close(),
      () => workspace.close(),
    );
    const dot = workspace.dots()[0];
    const threadId = 'thread-no-prefetch';
    workspace.bindThread(threadId, dot.id, 'Sans corpus');
    const scheduler = new FollowUpScheduler();
    closers.push(() => scheduler.close());
    const ragQueries: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      if (url.endsWith('/rag/search')) {
        ragQueries.push(String(body.query ?? ''));
        return qualityResponse();
      }
      const messages = body.messages as { content?: unknown }[] | undefined;
      const system =
        typeof messages?.[0]?.content === 'string' ? messages[0].content : '';
      if (system.startsWith('You suggest follow-up questions')) {
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify(['Question une assez longue ?']),
              },
            },
          ],
        });
      }
      if (system.startsWith('You extract durable notes')) {
        return Response.json({
          choices: [{ message: { content: 'NONE' } }],
        });
      }
      return completion({
        role: 'assistant',
        content:
          'Réponse principale suffisamment longue pour déclencher les questions de suivi. '.repeat(
            5,
          ),
      });
    });
    const agent = new DotAgent(
      store,
      workspace,
      {
        apiKey: 'main-key',
        model: 'custom-model',
        baseUrl: 'https://main.invalid/v1',
        runtimeUrl: '',
        voiceName: 'marin',
        slackUsers: [],
        ragUrl: 'https://rag.test',
        ragKey: 'ws_test',
      },
      dot.id,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      scheduler,
    );
    await lastValueFrom(
      agent
        .run({
          threadId,
          runId: 'run',
          state: {},
          context: [],
          messages: [
            {
              id: 'u1',
              role: 'user',
              content: 'Question initiale sur un sujet quelconque',
            },
          ],
          tools: [],
          forwardedProps: {},
        })
        .pipe(toArray()),
    );
    await scheduler.waitForIdle();
    await settle();
    expect(ragQueries).toEqual([]);
  });
});
