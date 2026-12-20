import { describe, expect, it, vi } from 'vitest';
import {
  buildPromptParts,
  buildSystemPrompt,
} from '../src/server/agent-prompt';
import {
  clipHeadTail,
  prependTurnContext,
  withCacheSession,
} from '../src/server/prompt-cache';
import {
  pushPendingScreenshot,
  takePendingScreenshots,
} from '../src/server/computer-screenshots';
import {
  MAX_SCREENSHOTS_IN_CONTEXT,
  screenshotMiddleware,
} from '../src/server/screenshot-middleware';
import {
  compactMessages,
  estimateTokens,
  type ChatMessage,
} from '../src/server/context-compaction';
import { magicCompactMessages } from '../src/server/magic-compaction';

const base = {
  dotName: 'Leo',
  instructions: 'Be helpful.',
  memories: ['aime le café'],
  page: undefined,
  computerConfigured: false,
  connectedCount: 0,
  connectionActionToolName: 'request_connection_action',
  externalServices: [],
  spaceId: 'space-1',
  skillsAvailable: true,
  sessionNotes: '',
};

describe('lot tokens — 1. préfixe stable entre les tours', () => {
  it('le prompt système ne bouge pas quand seul le contexte du tour change', () => {
    // corpusEnabled est stable par Dot (dot-agent) : les règles du corpus
    // restent dans le préfixe même sans extrait dans le tour.
    const a = buildPromptParts({ ...base, corpusEnabled: true });
    const b = buildPromptParts({
      ...base,
      corpusEnabled: true,
      sessionNotes: '- Décision : format court.',
      page: {
        id: 'p1',
        spaceId: 'space-1',
        title: 'Plan',
        content: 'contenu de page',
      } as never,
      suggestedSkills: [{ id: 'pdf', why: 'mot-clé pdf' }] as never,
      documents: [{ title: 't', path: 'p', snippet: 'GPT-6.2 Astra existe.' }],
      documentsFreshness: { corpusUpdatedAt: '2026-12-20' },
      memorySaved: true,
    });
    expect(b.system).toBe(a.system);
    expect(b.turnContext).toContain('Décision : format court.');
    expect(b.turnContext).toContain('contenu de page');
    expect(b.turnContext).toContain('pdf (mot-clé pdf)');
    expect(b.turnContext).toContain('GPT-6.2 Astra existe.');
    expect(b.turnContext).toContain('Restate that fact');
    // Les règles restent dans le prompt système.
    expect(a.system).toContain('session_brain_note');
    expect(a.system).toContain('TURN CONTEXT');
  });

  it('le texte complet reste celui attendu par les anciens appelants', () => {
    const full = buildSystemPrompt({ ...base, sessionNotes: '- note' });
    expect(full).toContain('SESSION MEMORY');
    expect(full).toContain('- note');
    expect(full).toContain('PERSONA');
  });

  it('colle le contexte du tour en tête du dernier message utilisateur', () => {
    const messages = [
      { role: 'user', content: 'ancien' },
      { role: 'assistant', content: 'réponse' },
      { role: 'user', content: 'nouveau' },
    ];
    const out = prependTurnContext(messages, 'CTX');
    expect(out.injected).toBe(true);
    expect(out.messages[0]).toBe(messages[0]);
    expect(out.messages[2].content).toBe('CTX\n\nnouveau');
    expect(messages[2].content).toBe('nouveau');
    const parts = prependTurnContext(
      [{ role: 'user', content: [{ type: 'text', text: 'img' }] }],
      'CTX',
    );
    expect(parts.messages[0].content).toEqual([
      { type: 'text', text: 'CTX' },
      { type: 'text', text: 'img' },
    ]);
    expect(prependTurnContext(messages, '').messages).toBe(messages);
    expect(
      prependTurnContext([{ role: 'assistant', content: 'x' }], 'CTX').injected,
    ).toBe(false);
  });
});

describe('lot tokens — 2. captures d’écran', () => {
  it(`ne garde que les ${MAX_SCREENSHOTS_IN_CONTEXT} dernières captures dans la boucle`, () => {
    const mw = screenshotMiddleware('dot-prune');
    let messages: Array<{ role: string; content: unknown }> = [
      { role: 'user', content: 'go' },
    ];
    for (const shot of ['AAA', 'BBB', 'CCC']) {
      pushPendingScreenshot('dot-prune', shot);
      const result = mw.onConfig?.({} as never, { messages } as never) as {
        messages: typeof messages;
      };
      messages = [...result.messages, { role: 'assistant', content: 'ok' }];
    }
    const images = messages.filter(
      (m) =>
        Array.isArray(m.content) && JSON.stringify(m.content).includes('image'),
    );
    expect(images).toHaveLength(MAX_SCREENSHOTS_IN_CONTEXT);
    expect(JSON.stringify(images)).not.toContain('AAA');
    expect(JSON.stringify(messages)).toContain('capture précédente retirée');
    // Une image jointe par l'utilisateur (avec texte) n'est jamais retirée.
    pushPendingScreenshot('dot-prune', 'DDD');
    const withAttachment = [
      {
        role: 'user',
        content: [
          { type: 'text', content: 'regarde' },
          {
            type: 'image',
            source: { type: 'data', value: 'USR', mimeType: 'image/png' },
          },
        ],
      },
      ...messages,
    ];
    const kept = mw.onConfig?.(
      {} as never,
      { messages: withAttachment } as never,
    ) as {
      messages: typeof messages;
    };
    expect(JSON.stringify(kept.messages)).toContain('USR');
    takePendingScreenshots('dot-prune');
  });

  it('sans nouvelle capture, ne touche pas aux messages (préfixe stable)', () => {
    const mw = screenshotMiddleware('dot-idle');
    expect(
      mw.onConfig?.({} as never, { messages: [] } as never),
    ).toBeUndefined();
  });
});

describe('lot tokens — 3. sorties : début + fin', () => {
  it('garde la fin (là où sont les erreurs) sans dépasser la borne', () => {
    const text = `${'a'.repeat(5000)}MILIEU${'b'.repeat(5000)}ERREUR FINALE`;
    const out = clipHeadTail(text, 2000);
    expect(out.length).toBeLessThanOrEqual(2000);
    expect(out.startsWith('aaa')).toBe(true);
    expect(out.endsWith('ERREUR FINALE')).toBe(true);
    expect(out).toContain('[tronqué]');
    expect(out).not.toContain('MILIEU');
    expect(clipHeadTail('court', 2000)).toBe('court');
  });
});

describe('lot tokens — 4. routage OpenRouter collant', () => {
  it('ajoute x-session-id pour OpenRouter seulement', () => {
    const init = { method: 'POST', headers: { a: '1' }, body: '{}' };
    const or = withCacheSession(
      'https://openrouter.ai/api/v1/chat/completions',
      init,
      'thread-1',
    );
    expect(new Headers(or?.headers).get('x-session-id')).toBe('thread-1');
    expect(new Headers(or?.headers).get('a')).toBe('1');
    expect(
      withCacheSession('https://api.deepseek.com/chat/completions', init, 't'),
    ).toBe(init);
    expect(
      withCacheSession('https://evil-openrouter.ai.example/x', init, 't'),
    ).toBe(init);
  });
});

const big = 'detail '.repeat(300);
function conversation(turns: number): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: 'rules' }];
  for (let i = 0; i < turns; i++) {
    out.push({ id: `u${i}`, role: 'user', content: `question ${i} ${big}` });
    out.push({
      id: `a${i}`,
      role: 'assistant',
      content: `réponse ${i} ${big}`,
    });
  }
  return out;
}
function summaryFetch() {
  return vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      messages: { content: string }[];
    };
    const seen = (body.messages[1].content.match(/question \d+/g) ?? []).join(
      ',',
    );
    return Response.json({
      choices: [
        {
          message: {
            content: `Résumé couvrant ${seen || 'rien'} — décisions gardées.`,
          },
        },
      ],
    });
  });
}

describe('lot tokens — 5. compaction sans perte', () => {
  it('résume TOUT le milieu, même au-delà d’un seul appel', async () => {
    const fetchImpl = summaryFetch();
    const messages = conversation(40);
    const out = await compactMessages(messages, {
      threadId: 'tok-all',
      model: 'm',
      apiKey: 'k',
      baseUrl: 'https://model.example/v1',
      contextWindow: 30_000,
      fetchImpl: fetchImpl as never,
      signal: new AbortController().signal,
    });
    expect(out.compacted).toBe(true);
    const keptIds = new Set(out.messages.map((m) => m.id));
    const sent = fetchImpl.mock.calls
      .map((c) => String((c[1] as RequestInit).body))
      .join('\n');
    // Chaque question retirée a été lue par au moins un appel de résumé.
    for (let i = 0; i < 40; i++)
      if (!keptIds.has(`u${i}`)) expect(sent).toContain(`question ${i} `);
  });

  it('garde le même résumé tant qu’il tient : un seul appel, préfixe identique', async () => {
    const fetchImpl = summaryFetch();
    const deps = {
      threadId: 'tok-stable',
      model: 'm',
      apiKey: 'k',
      baseUrl: 'https://model.example/v1',
      contextWindow: 30_000,
      fetchImpl: fetchImpl as never,
      signal: new AbortController().signal,
    };
    const first = await compactMessages(conversation(30), deps);
    const second = await compactMessages(conversation(31), deps);
    expect(first.compacted && second.compacted).toBe(true);
    expect(second.messages[1]).toEqual(first.messages[1]);
    const calls = fetchImpl.mock.calls.length;
    const third = await compactMessages(conversation(32), deps);
    expect(third.messages[1]).toEqual(first.messages[1]);
    expect(fetchImpl.mock.calls.length).toBe(calls);
    // Les messages entre le résumé et la fin sont tous là, mot pour mot.
    const ids = third.messages.map((m) => m.id);
    const firstKept = ids.indexOf(third.messages[2].id);
    expect(firstKept).toBe(2);
    expect(estimateTokens(third.messages)).toBeLessThan(
      estimateTokens(conversation(32)),
    );
  });

  it('ne réutilise jamais un résumé d’un autre début de conversation', async () => {
    const fetchImpl = summaryFetch();
    const deps = {
      threadId: 'tok-edit',
      model: 'm',
      apiKey: 'k',
      baseUrl: 'https://model.example/v1',
      contextWindow: 30_000,
      fetchImpl: fetchImpl as never,
      signal: new AbortController().signal,
    };
    await compactMessages(conversation(30), deps);
    const edited = conversation(30);
    edited[1] = { ...edited[1], content: 'question 0 MODIFIÉE' };
    const calls = fetchImpl.mock.calls.length;
    await compactMessages(edited, deps);
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(calls);
  });

  it('magic compact : un tour déjà résumé n’est pas renvoyé au modèle', async () => {
    const fetchImpl = vi
      .fn()
      .mockImplementation(async (_u: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as {
          messages: { content: string }[];
        };
        const tours = body.messages[1].content.match(/\[Tour \d+\]/g) ?? [];
        return Response.json({
          choices: [
            {
              message: { content: tours.map((t) => `${t} résumé.`).join('\n') },
            },
          ],
        });
      });
    const deps = {
      threadId: 'tok-magic',
      model: 'm',
      apiKey: 'k',
      baseUrl: 'https://model.example/v1',
      contextWindow: 30_000,
      fetchImpl: fetchImpl as never,
      signal: new AbortController().signal,
    };
    const first = await magicCompactMessages(conversation(30), deps);
    expect(first.compacted).toBe(true);
    const sentFirst = fetchImpl.mock.calls.length;
    const again = await magicCompactMessages(conversation(30), deps);
    expect(fetchImpl.mock.calls.length).toBe(sentFirst);
    expect(again.messages).toEqual(first.messages);
    // Aucun tour retombé sur « résumé indisponible ».
    expect(JSON.stringify(first.messages)).not.toContain('résumé indisponible');
  });
});

describe('lot tokens — 6. usage des appels annexes', () => {
  it('la compaction remonte l’usage de ses appels de résumé', async () => {
    const onUsage = vi.fn();
    const fetchImpl = vi.fn().mockImplementation(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: 'Résumé suffisamment long pour être gardé ici.',
            },
          },
        ],
        usage: {
          prompt_tokens: 900,
          completion_tokens: 50,
          prompt_cache_hit_tokens: 600,
        },
      }),
    );
    const out = await compactMessages(conversation(30), {
      threadId: 'tok-usage',
      model: 'm',
      apiKey: 'k',
      baseUrl: 'https://model.example/v1',
      contextWindow: 30_000,
      fetchImpl: fetchImpl as never,
      signal: new AbortController().signal,
      onUsage,
    });
    expect(out.compacted).toBe(true);
    expect(onUsage).toHaveBeenCalledWith({
      promptTokens: 900,
      completionTokens: 50,
      cachedTokens: 600,
    });
  });
});
