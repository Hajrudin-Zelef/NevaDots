import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventType, type RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { DotAgent } from '../src/server/dot-agent.js';
import { completion } from './fixtures/model-stream.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { clearRagCache } from '../src/server/rag.js';
import { getReasoningStats } from '../src/server/reasoning.js';
import type { PlatformConfig } from '../src/server/platform-config.js';

const databases: Array<{ close(): void }> = [];
let dir = '';
afterEach(() => {
  vi.restoreAllMocks();
  databases.splice(0).forEach((db) => db.close());
  if (dir) rmSync(dir, { recursive: true, force: true });
  clearRagCache();
});

function fixture(query: string, configOverrides: Partial<PlatformConfig> = {}) {
  dir = mkdtempSync(join(tmpdir(), 'rag-first-'));
  const store = new Store(':memory:').forUser('owner');
  const workspace = new WorkspaceStore(':memory:', 'owner');
  workspace.ensureSeed();
  databases.push(store, workspace);
  let dot = workspace.dots()[0];
  workspace.updateDot(dot.id, {
    name: dot.name,
    instructions: dot.instructions,
    researchAllowed: dot.researchAllowed,
    memoryAllowed: dot.memoryAllowed,
    documentsEnabled: true,
  });
  dot = workspace.dot(dot.id)!;
  expect(dot.documentsEnabled).toBe(true);
  workspace.bindThread('thread', dot.id, 'RAG');
  const config: PlatformConfig = {
    apiKey: 'fixture',
    model: 'custom-model',
    baseUrl: 'https://unused.invalid/v1',
    runtimeUrl: '',
    voiceName: 'marin',
    slackUsers: [],
    ragUrl: 'https://rag.invalid',
    ragKey: 'test-key',
    ...configOverrides,
  };
  const agent = new DotAgent(
    store,
    workspace,
    config,
    dot.id,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  );
  const input: RunAgentInput = {
    threadId: 'thread',
    runId: 'run',
    state: {},
    messages: [{ id: 'user-1', role: 'user', content: query }],
    tools: [],
    context: [],
  };
  return { agent, input };
}

describe('RAG premier message (Dots-V4)', () => {
  beforeEach(() => {
    clearRagCache();
  });

  it('cherche le corpus dès le premier message (question unique)', async () => {
    const f = fixture(`Question inédite RAG premier message ${Date.now()}`);
    const ragCalls: string[] = [];
    const ragBodies: string[] = [];
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/rag/search')) {
          ragCalls.push(url);
          ragBodies.push(String((init as RequestInit | undefined)?.body ?? ''));
          return new Response(
            JSON.stringify({
              covered: true,
              corpusVersion: '2026-11-28',
              hits: [
                {
                  title: 'Fiche',
                  path: '/fiche',
                  snippet: 'Le fait RAG attendu pour le premier message.',
                },
              ],
            }),
            { headers: { 'content-type': 'application/json' } },
          );
        }
        return completion({ role: 'assistant', content: 'Réponse.' });
      });
    const events = await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    expect(
      events.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    // Avant le correctif : aucune recherche au 1er message car
    // currentQuery === ragQuery sautait les deux branches.
    expect(ragCalls).toHaveLength(1);
    expect(JSON.parse(ragBodies[0]).query).toContain(
      'Question inédite RAG premier message',
    );
    const modelCalls = network.mock.calls.filter((call) =>
      String(call[0]).endsWith('/chat/completions'),
    );
    expect(modelCalls.length).toBeGreaterThan(0);
    const body = String(modelCalls[0][1]?.body);
    expect(body).toContain('REFERENCE DATA');
    expect(body).toContain('Le fait RAG attendu pour le premier message.');
  });

  it('expose le corpus injecté dans les stats du message assistant', async () => {
    const f = fixture(`Question inédite stats corpus ${Date.now()}`);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/rag/search')) {
        return new Response(
          JSON.stringify({
            covered: true,
            quality: true,
            bm25Top: 24.418,
            corpusVersion: 'v2026-12-01',
            hits: [
              {
                title: 'Fiche 1',
                path: '/fiche-1',
                snippet: 'Premier extrait du corpus.',
              },
              {
                title: 'Fiche 2',
                path: '/fiche-2',
                snippet: 'Deuxième extrait du corpus.',
              },
            ],
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      return completion({ role: 'assistant', content: 'Réponse.' });
    });
    const events = await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    const start = events.find(
      (event) =>
        event.type === EventType.TEXT_MESSAGE_START ||
        event.type === EventType.TEXT_MESSAGE_CHUNK,
    ) as { messageId?: string } | undefined;
    expect(start?.messageId).toBeTruthy();
    expect(getReasoningStats(start!.messageId!)).toMatchObject({
      corpus: { hits: 2, version: 'v2026-12-01', bm25Top: 24.418 },
    });
  });

  it('injecte jusqu’à 5 extraits du corpus', async () => {
    const f = fixture(`Question inédite cinq extraits ${Date.now()}`);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/rag/search')) {
        return new Response(
          JSON.stringify({
            covered: true,
            quality: true,
            bm25Top: 20,
            corpusVersion: 'v2026-12-21',
            hits: Array.from({ length: 6 }, (_, index) => ({
              title: `Fiche ${index + 1}`,
              path: `/fiche-${index + 1}`,
              snippet: `Extrait numéro ${index + 1}.`,
              dates: `2026-12-0${index + 1}`,
            })),
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      return completion({ role: 'assistant', content: 'Réponse.' });
    });
    const events = await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    const start = events.find(
      (event) =>
        event.type === EventType.TEXT_MESSAGE_START ||
        event.type === EventType.TEXT_MESSAGE_CHUNK,
    ) as { messageId?: string } | undefined;
    expect(start?.messageId).toBeTruthy();
    expect(getReasoningStats(start!.messageId!)?.corpus?.hits).toBe(5);
  });

  it('ne fait pas de repli sur l’ancien fil quand covered=true et quality=false', async () => {
    const f = fixture('Quels sont les derniers modèles Gemini annoncés ?');
    f.input.messages = [
      { id: 'u0', role: 'user', content: 'Salut comment tu va?' },
      {
        id: 'u1',
        role: 'user',
        content: 'Nous sommes a quel date aujourd’hui ?',
      },
      {
        id: 'u2',
        role: 'user',
        content: 'Google a fait sorti un modèle dernièrement ?',
      },
      {
        id: 'u3',
        role: 'user',
        content: 'Quels sont les derniers modèles Gemini annoncés ?',
      },
    ];
    const ragQueries: string[] = [];
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/rag/search')) {
          const body = JSON.parse(
            String((init as RequestInit)?.body ?? '{}'),
          ) as {
            query?: string;
          };
          const query = String(body.query ?? '');
          ragQueries.push(query);
          if (query === 'Quels sont les derniers modèles Gemini annoncés ?') {
            return Response.json({
              covered: true,
              quality: false,
              bm25Top: 6.655,
              corpusVersion: 'v2026-12-01',
              hits: [
                {
                  title: 'Ancienne carte',
                  path: '_subjects/gemini-4.md',
                  snippet: 'Ancien extrait du sujet.',
                },
              ],
            });
          }
          return Response.json({
            covered: true,
            quality: true,
            bm25Top: 10.263,
            corpusVersion: 'v2026-12-01',
            hits: [
              {
                title: 'Extrait ancien du fil',
                path: 'old/thread.md',
                snippet: 'Ancien contexte du fil ne doit pas être injecté.',
              },
            ],
          });
        }
        return completion({ role: 'assistant', content: 'Réponse.' });
      });
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    expect(ragQueries).toEqual([
      'Quels sont les derniers modèles Gemini annoncés ?',
    ]);
    const mainBodies = network.mock.calls
      .filter((call) => String(call[0]).endsWith('/chat/completions'))
      .map((call) => String(call[1]?.body));
    expect(mainBodies.length).toBeGreaterThan(0);
    expect(mainBodies[0]).not.toContain(
      'REFERENCE DATA — facts, most recent first.',
    );
    expect(mainBodies[0]).not.toContain('Ancien extrait du sujet.');
    expect(mainBodies[0]).not.toContain('Ancien contexte du fil');
  });

  it('utilise la fraîcheur NWS dans le prompt et pas l’étiquette corpusVersion', async () => {
    const f = fixture('Quels sont les derniers modèles Gemini annoncés ?');
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        if (String(input).endsWith('/rag/search')) {
          return Response.json({
            covered: true,
            quality: true,
            recencyMatch: true,
            bm25Top: 10.263,
            corpusVersion: 'v2026-12-01',
            corpusUpdatedAt: '2026-12-20',
            indexedAt: '2026-12-20T18:01:00Z',
            latestCollection: 'collect-261220-veille-ia',
            hits: [
              {
                title: 'Gemini Helium',
                path: 'collect-261220-veille-ia/gemini-helium.md',
                snippet: 'Gemini Helium est disponible aujourd’hui.',
              },
            ],
          });
        }
        return completion({ role: 'assistant', content: 'Réponse.' });
      });
    const events = await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    expect(events.some((event) => event.type === EventType.RUN_FINISHED)).toBe(
      true,
    );
    const mainBodies = network.mock.calls
      .filter((call) => String(call[0]).endsWith('/chat/completions'))
      .map((call) => String(call[1]?.body));
    expect(mainBodies.length).toBeGreaterThan(0);
    expect(mainBodies[0]).toContain('Gemini Helium');
    expect(mainBodies[0]).toContain('current as of 2026-12-20');
    expect(mainBodies[0]).not.toContain('v2026-12-01');
  });

  it('n’injecte rien quand covered=true mais quality=false (bruit BM25)', async () => {
    const f = fixture(`Bruit BM25 sans rapport ${Date.now()}`);
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        if (String(input).endsWith('/rag/search'))
          return new Response(
            JSON.stringify({
              covered: true,
              quality: false,
              bm25Top: 5.2,
              corpusVersion: 'v2026-12-01',
              hits: [
                {
                  title: 'Hors sujet',
                  path: '/bruit',
                  snippet: 'Extrait sans rapport avec la question.',
                },
              ],
            }),
            { headers: { 'content-type': 'application/json' } },
          );
        return completion({ role: 'assistant', content: 'Réponse.' });
      });
    const events = await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    expect(
      events.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    const modelCalls = network.mock.calls.filter((call) =>
      String(call[0]).endsWith('/chat/completions'),
    );
    expect(modelCalls.length).toBeGreaterThan(0);
    expect(String(modelCalls[0][1]?.body)).not.toContain(
      'REFERENCE DATA — facts, most recent first.',
    );
    expect(String(modelCalls[0][1]?.body)).not.toContain(
      'Extrait sans rapport avec la question.',
    );
  });

  it('log [corpus] distingue délai dépassé, erreur RAG et non couvert', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const run = async (
      mode: 'timeout' | 'network' | 'uncovered',
    ): Promise<string> => {
      debug.mockClear();
      const f = fixture(`Question RAG ${mode} ${Date.now()}`, {
        ragTimeoutMs: 10,
      });
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        if (String(input).endsWith('/rag/search')) {
          if (mode === 'network') throw new Error('ECONNREFUSED');
          if (mode === 'uncovered')
            return Response.json({
              corpusVersion: 'v-test',
              covered: false,
              quality: false,
              hits: [],
            });
          const signal = (init as RequestInit | undefined)?.signal;
          return new Promise<Response>((_resolve, reject) => {
            if (signal?.aborted) {
              reject(new DOMException('aborted', 'AbortError'));
              return;
            }
            signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
        }
        return completion({ role: 'assistant', content: 'Réponse.' });
      });
      await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
      return debug.mock.calls.map((args) => args.join(' ')).join('\n');
    };

    expect(await run('timeout')).toContain("pas d'injection (délai dépassé)");
    expect(await run('network')).toContain("pas d'injection (erreur RAG)");
    const uncovered = await run('uncovered');
    expect(uncovered).toContain("pas d'injection (non couvert)");
    expect(uncovered).not.toContain('délai dépassé');
    expect(uncovered).not.toContain('erreur RAG');
  });
});
