import { describe, expect, it, vi } from 'vitest';
import { magicCompactMessages } from '../src/server/magic-compaction';
import type { ChatMessage } from '../src/server/context-compaction';

function bigMessages(): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: 'rules' }];
  for (let i = 0; i < 8; i++) {
    messages.push({
      role: 'user',
      content:
        `Question utilisateur ${i} — exigence exacte à préserver. ` +
        'x'.repeat(800),
    });
    messages.push({
      role: 'assistant',
      content: `Réponse assistant ${i} avec décisions. ` + 'y'.repeat(800),
    });
    messages.push({
      role: 'tool',
      id: `call-${i}`,
      content: 'z'.repeat(5000),
    });
  }
  messages.push({ role: 'user', content: 'Question finale récente.' });
  messages.push({ role: 'assistant', content: 'Réponse finale récente.' });
  return messages;
}

function deps(fetchImpl: typeof fetch) {
  return {
    threadId: 'thread-magic',
    model: 'test-model',
    apiKey: 'key',
    baseUrl: 'https://model.example/v1',
    contextWindow: 8000,
    fetchImpl,
    signal: new AbortController().signal,
  };
}

describe('magic-compaction (phase 9)', () => {
  it('laisse un petit transcript intact', async () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ];
    const outcome = await magicCompactMessages(messages, deps(vi.fn()));
    expect(outcome.compacted).toBe(false);
    expect(outcome.messages).toBe(messages);
  });

  it('garde les messages utilisateur intacts et résume par tour', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      Response.json({
        choices: [
          {
            message: {
              content:
                '[Tour 1] Résumé du premier tour.\n[Tour 3] Résumé du troisième tour.',
            },
          },
        ],
      }),
    );
    const messages = bigMessages();
    const userTexts = messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content);
    const outcome = await magicCompactMessages(messages, deps(fetchImpl));
    expect(outcome.compacted).toBe(true);
    // Messages utilisateur du torse : intacts, mot pour mot.
    for (const text of userTexts.slice(0, -1)) {
      expect(
        outcome.messages.some((m) => m.role === 'user' && m.content === text),
      ).toBe(true);
    }
    // Tours assistants résumés avec le marqueur.
    expect(
      outcome.messages.some(
        (m) =>
          m.role === 'assistant' &&
          typeof m.content === 'string' &&
          m.content.includes('[MAGIC COMPACTED]'),
      ),
    ).toBe(true);
    // Gros I/O élagués avec notice d'omission.
    expect(
      outcome.messages.some(
        (m) =>
          m.role === 'tool' &&
          typeof m.content === 'string' &&
          m.content.includes('read_omitted_content'),
      ),
    ).toBe(true);
    expect(outcome.archivedIds.length).toBeGreaterThan(0);
  });

  it('ne stocke pas un résumé tronqué (finish_reason=length)', async () => {
    const onUsage = vi.fn();
    const fetchImpl = vi.fn().mockResolvedValue(
      Response.json({
        choices: [
          {
            finish_reason: 'length',
            message: { content: '[Tour 1] Résumé tronqué en plein mil' },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 2000 },
      }),
    );
    const messages = bigMessages();
    const outcome = await magicCompactMessages(messages, {
      ...deps(fetchImpl),
      threadId: 'thread-magic-trunc',
      onUsage,
    });
    expect(outcome.compacted).toBe(false);
    expect(outcome.reason).toBe('summary failed');
    expect(outcome.messages).toBe(messages);
    expect(onUsage).toHaveBeenCalledWith({
      promptTokens: 100,
      completionTokens: 2000,
      cachedTokens: null,
    });
  });

  it('échoue sur une réponse vide au lieu de cacher des résumés indisponibles', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '' } }],
      }),
    );
    const messages = bigMessages();
    const outcome = await magicCompactMessages(messages, {
      ...deps(fetchImpl),
      threadId: 'thread-magic-empty',
    });
    expect(outcome.compacted).toBe(false);
    expect(outcome.reason).toBe('summary failed');
    expect(outcome.messages).toBe(messages);
  });

  it('demande de garder les entités et termes clés dans chaque bloc [Tour N]', async () => {
    let system = '';
    const fetchImpl = vi.fn().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String((init as RequestInit)?.body ?? '{}')) as {
        messages?: { content?: string }[];
      };
      system = String(body.messages?.[0]?.content ?? '');
      return Response.json({
        choices: [{ message: { content: '[Tour 1] Résumé du premier tour.' } }],
      });
    });
    const outcome = await magicCompactMessages(bigMessages(), {
      ...deps(fetchImpl),
      threadId: 'thread-magic-prompt',
    });
    expect(outcome.compacted).toBe(true);
    expect(system).toMatch(/^You compress old assistant turns/);
    expect(system).toContain('[Tour N]');
    expect(system).toContain('key entities');
    expect(system).toContain('terms');
  });

  it('applique la même réserve que la compaction native', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      Response.json({
        choices: [
          {
            message: {
              content: '[Tour 1] Résumé du premier tour.',
            },
          },
        ],
      }),
    );
    const messages = bigMessages();
    const withReserve = await magicCompactMessages(messages, {
      ...deps(fetchImpl),
      contextWindow: 30_000,
      reserveTokens: 22_000,
      threadId: 'thread-magic-reserve',
    });
    expect(withReserve.compacted).toBe(true);
    const withoutReserve = await magicCompactMessages(messages, {
      ...deps(fetchImpl),
      contextWindow: 30_000,
      reserveTokens: 0,
      threadId: 'thread-magic-no-reserve',
    });
    expect(withoutReserve.compacted).toBe(false);
  });

  it('ne compacte pas quand la réserve consomme toute la fenêtre', async () => {
    const fetchImpl = vi.fn();
    const outcome = await magicCompactMessages(bigMessages(), {
      ...deps(fetchImpl),
      contextWindow: 8_000,
      reserveTokens: 8_000,
      threadId: 'thread-magic-no-room',
    });
    expect(outcome.compacted).toBe(false);
    expect(outcome.reason).toBe('reserve exceeds window');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
