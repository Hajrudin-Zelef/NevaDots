import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import {
  clearTurnFacts,
  clearTurnFactsForThread,
  recallTurnFacts,
  rememberTurnFacts,
} from '../src/server/corpus-memory.js';
import { isContextualFollowUp } from '../src/server/thread-context.js';
import { clearRagCache } from '../src/server/rag.js';
import { DotAgent } from '../src/server/dot-agent.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { completion } from './fixtures/model-stream.js';

const closers: Array<{ close(): void } | (() => unknown)> = [];

function fact(index: number, snippet = `Fait ${index}.`) {
  return {
    title: `T${index}`,
    path: `p${index}.md`,
    snippet,
    dates: `2026-12-${String(index + 1).padStart(2, '0')}`,
  };
}

beforeEach(() => {
  clearTurnFacts();
  clearRagCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearTurnFacts();
  clearRagCache();
  for (const close of closers.splice(0).reverse()) {
    if (typeof close === 'function') close();
    else close.close();
  }
});

describe('corpus-memory — cache RAM par fil', () => {
  it('mémorise, déduplique et plafonne à 6 faits par fil', () => {
    rememberTurnFacts('t1', [fact(0), fact(1), fact(2), fact(3)]);
    rememberTurnFacts('t1', [
      fact(0),
      ...Array.from({ length: 4 }, (_, index) => fact(index + 4)),
    ]);
    const recalled = recallTurnFacts('t1');
    expect(recalled.length).toBeLessThanOrEqual(6);
    expect(new Set(recalled.map((hit) => hit.snippet)).size).toBe(
      recalled.length,
    );
    expect(recallTurnFacts('t2')).toEqual([]);
  });

  it('expire après 30 minutes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
    rememberTurnFacts('t1', [fact(0)]);
    vi.advanceTimersByTime(29 * 60_000);
    expect(recallTurnFacts('t1')).toHaveLength(1);
    vi.advanceTimersByTime(2 * 60_000);
    expect(recallTurnFacts('t1')).toEqual([]);
  });

  it('garde au plus 200 fils et évince le plus ancien', () => {
    for (let index = 0; index <= 200; index += 1) {
      rememberTurnFacts(`thread-${index}`, [fact(index)]);
    }
    expect(recallTurnFacts('thread-0')).toEqual([]);
    expect(recallTurnFacts('thread-200')).toHaveLength(1);
  });

  it('efface un fil sans toucher aux autres, ou tout sur demande', () => {
    rememberTurnFacts('t1', [fact(0)]);
    rememberTurnFacts('t2', [fact(1)]);
    clearTurnFactsForThread('t1');
    expect(recallTurnFacts('t1')).toEqual([]);
    expect(recallTurnFacts('t2')).toHaveLength(1);
    clearTurnFacts();
    expect(recallTurnFacts('t2')).toEqual([]);
  });

  it('expose la détection de relance courte', () => {
    expect(isContextualFollowUp('et la licence ?')).toBe(true);
    expect(isContextualFollowUp('Explique la photosynthèse.')).toBe(false);
  });
});

describe('corpus-memory — intégration DotAgent', () => {
  function fixture(threadId = 'thread-memory') {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    closers.push(store, workspace);
    let dot = workspace.dots()[0];
    workspace.updateDot(dot.id, {
      name: dot.name,
      instructions: dot.instructions,
      researchAllowed: dot.researchAllowed,
      memoryAllowed: dot.memoryAllowed,
      documentsEnabled: true,
    });
    dot = workspace.dot(dot.id)!;
    workspace.bindThread(threadId, dot.id, 'Mémoire corpus');
    const makeAgent = () =>
      new DotAgent(
        store,
        workspace,
        {
          apiKey: 'fixture',
          model: 'custom-model',
          baseUrl: 'https://unused.invalid/v1',
          runtimeUrl: '',
          voiceName: 'marin',
          slackUsers: [],
          ragUrl: 'https://rag.invalid',
          ragKey: 'test-key',
        },
        dot.id,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    return { store, workspace, threadId, makeAgent };
  }

  function inputFor(
    threadId: string,
    messages: RunAgentInput['messages'],
    runId: string,
  ): RunAgentInput {
    return {
      threadId,
      runId,
      state: {},
      messages,
      tools: [],
      context: [],
    };
  }

  function requestUserText(call: unknown): string {
    const body = JSON.parse(
      String((call as [unknown, RequestInit])[1]?.body ?? '{}'),
    ) as { messages?: Array<{ role?: string; content?: unknown }> };
    const messages = body.messages ?? [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== 'user') continue;
      if (typeof message.content === 'string') return message.content;
      if (Array.isArray(message.content)) {
        return message.content
          .map((part) =>
            typeof part === 'object' &&
            part &&
            'text' in part &&
            typeof (part as { text?: unknown }).text === 'string'
              ? (part as { text: string }).text
              : '',
          )
          .join('');
      }
    }
    return '';
  }

  it('injecte les faits du tour précédent sur une relance courte, jamais sur une question autonome', async () => {
    const f = fixture();
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/rag/search')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            query?: string;
          };
          if (String(body.query ?? '').includes('Gemini')) {
            return Response.json({
              covered: true,
              quality: true,
              corpusVersion: 'v1',
              hits: [
                {
                  title: 'T',
                  path: 'a.md',
                  snippet: 'Fait précédent A.',
                  dates: '2026-12-18',
                },
                {
                  title: 'T',
                  path: 'b.md',
                  snippet: 'Fait précédent B.',
                  dates: '2026-12-17',
                },
              ],
            });
          }
          return Response.json({
            covered: true,
            quality: false,
            corpusVersion: 'v1',
            hits: [],
          });
        }
        return completion({ role: 'assistant', content: 'Réponse.' });
      });

    await lastValueFrom(
      f
        .makeAgent()
        .run(
          inputFor(
            f.threadId,
            [
              {
                id: 'u1',
                role: 'user',
                content: 'Quels sont les modèles Gemini ?',
              },
            ],
            'run-1',
          ),
        )
        .pipe(toArray()),
    );
    const firstCalls = network.mock.calls.filter((call) =>
      String(call[0]).endsWith('/chat/completions'),
    );
    expect(firstCalls.length).toBeGreaterThan(0);
    expect(recallTurnFacts(f.threadId).length).toBeGreaterThanOrEqual(2);

    const history: RunAgentInput['messages'] = [
      { id: 'u1', role: 'user', content: 'Quels sont les modèles Gemini ?' },
      { id: 'a1', role: 'assistant', content: 'Réponse.' },
      { id: 'u2', role: 'user', content: 'et la licence ?' },
    ];
    await lastValueFrom(
      f
        .makeAgent()
        .run(inputFor(f.threadId, history, 'run-2'))
        .pipe(toArray()),
    );
    const secondCalls = network.mock.calls.filter((call) =>
      String(call[0]).endsWith('/chat/completions'),
    );
    const secondText = requestUserText(secondCalls.at(-1));
    expect(secondText).toContain('Fait précédent A.');
    expect(secondText).toContain('Fait précédent B.');
    expect(secondText.indexOf('Fait précédent A.')).toBeLessThan(
      secondText.indexOf('Fait précédent B.'),
    );

    const autonomous: RunAgentInput['messages'] = [
      ...history,
      { id: 'a2', role: 'assistant', content: 'Réponse.' },
      { id: 'u3', role: 'user', content: 'Explique la photosynthèse.' },
    ];
    await lastValueFrom(
      f
        .makeAgent()
        .run(inputFor(f.threadId, autonomous, 'run-3'))
        .pipe(toArray()),
    );
    const thirdCalls = network.mock.calls.filter((call) =>
      String(call[0]).endsWith('/chat/completions'),
    );
    expect(requestUserText(thirdCalls.at(-1))).not.toContain(
      'Fait précédent A.',
    );
  });

  it('fusionne au plus 5 faits et respecte le budget de 6000 caractères', async () => {
    const f = fixture('thread-budget');
    rememberTurnFacts(
      f.threadId,
      Array.from({ length: 6 }, (_, index) =>
        fact(index, `Fait ${index} ${'x'.repeat(1300)}`),
      ),
    );
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        if (String(input).endsWith('/rag/search')) {
          return Response.json({
            covered: false,
            quality: false,
            corpusVersion: 'v1',
            hits: [],
          });
        }
        return completion({ role: 'assistant', content: 'Réponse.' });
      });
    await lastValueFrom(
      f
        .makeAgent()
        .run(
          inputFor(
            f.threadId,
            [{ id: 'u1', role: 'user', content: 'et la suite ?' }],
            'run-budget',
          ),
        )
        .pipe(toArray()),
    );
    const chat = network.mock.calls.filter((call) =>
      String(call[0]).endsWith('/chat/completions'),
    );
    const text = requestUserText(chat.at(-1));
    const start = text.indexOf('REFERENCE DATA');
    expect(start).toBeGreaterThanOrEqual(0);
    const block = text.slice(start);
    expect(block.length).toBeLessThan(6100);
    expect((block.match(/^- /gm) ?? []).length).toBeLessThanOrEqual(5);
    expect(block).not.toContain('Fait 0 ');
    expect(block).toContain('Fait 5 ');
  });
});

describe('corpus-memory — nettoyage Platform', () => {
  it('efface les faits du fil supprimé et ceux du compte supprimé', async () => {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    closers.push(store, workspace);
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
    rememberTurnFacts('thread-del', [fact(0)]);
    await platform.deleteConversation('owner', 'thread-del');
    expect(recallTurnFacts('thread-del')).toEqual([]);

    rememberTurnFacts('thread-user', [fact(1)]);
    await platform.deleteUserData('owner');
    expect(recallTurnFacts('thread-user')).toEqual([]);
  });
});
