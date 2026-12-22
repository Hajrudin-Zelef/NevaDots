import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FollowUpScheduler,
  buildFollowUpPrompt,
  followUpLanguage,
  generateFollowUps,
  isSafeFollowUp,
  parseFollowUps,
  type FollowUpInput,
} from '../src/server/follow-ups.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const VALID_JSON =
  '["Combien de GPU faut-il ?","Quelle quantisation choisir ?","Comment déployer Kimi K3 ?"]';

function reply(
  content: string,
  finishReason = 'stop',
  usage = { prompt_tokens: 100, completion_tokens: 40 },
) {
  return Response.json({
    choices: [{ finish_reason: finishReason, message: { content } }],
    usage,
  });
}

const input: FollowUpInput = {
  dotName: 'LEO',
  userText: 'Parle-moi de Kimi K3 en local',
  assistantText: 'Kimi K3 est un modèle open-weight très volumineux.',
};

describe('parseFollowUps', () => {
  it('récupère les questions d\u2019un objet JSON mal formé (nemotron)', () => {
    const raw =
      'questions": [Quelles sont les principales différences entre Claude Opus 5.6 et Sonnet 5.6 ?",Est-ce que la nouvelle version supporte des langues autres que l\'anglais ?",';
    expect(parseFollowUps(raw)).toEqual([
      'Quelles sont les principales différences entre Claude Opus 5.6 et Sonnet 5.6 ?',
      "Est-ce que la nouvelle version supporte des langues autres que l'anglais ?",
    ]);
  });

  it('lit un objet {"questions": [...]} valide', () => {
    expect(
      parseFollowUps('{"questions": ["Comment ça marche ?", "Et le prix ?"]}'),
    ).toEqual(['Comment ça marche ?', 'Et le prix ?']);
  });

  it('n\u2019affiche jamais de reste de JSON', () => {
    expect(parseFollowUps('{"questions": {"a": 1}}')).toEqual([]);
    expect(
      parseFollowUps('"questions": {broken\n"key": "valeur longue"'),
    ).toEqual([]);
  });

  it('accepte un tableau JSON brut', () => {
    expect(parseFollowUps(VALID_JSON)).toEqual([
      'Combien de GPU faut-il ?',
      'Quelle quantisation choisir ?',
      'Comment déployer Kimi K3 ?',
    ]);
  });

  it('accepte un bloc de code ```json', () => {
    expect(
      parseFollowUps(
        '```json\n["Comment fonctionne le MoE ?","Qu’est-ce que GGUF ?"]\n```',
      ),
    ).toEqual(['Comment fonctionne le MoE ?', 'Qu’est-ce que GGUF ?']);
  });

  it('accepte les lignes numérotées ou à puces', () => {
    expect(
      parseFollowUps(
        '1. Combien de GPU faut-il ?\n2) Quelle quantisation choisir ?\n- Comment déployer Kimi K3 ?',
      ),
    ).toEqual([
      'Combien de GPU faut-il ?',
      'Quelle quantisation choisir ?',
      'Comment déployer Kimi K3 ?',
    ]);
  });

  it('dédoublonne sans tenir compte de la casse', () => {
    expect(
      parseFollowUps('["Combien de GPU faut-il ?","combien de gpu faut-il ?"]'),
    ).toEqual(['Combien de GPU faut-il ?']);
  });

  it('filtre trop court, trop long et garde au maximum 3 éléments', () => {
    const long = 'x'.repeat(161);
    expect(
      parseFollowUps(
        JSON.stringify([
          'court',
          'Ceci est une question suffisamment longue ?',
          long,
          'Deuxième question suffisamment longue ?',
          'Troisième question suffisamment longue ?',
          'Quatrième question suffisamment longue ?',
        ]),
      ),
    ).toEqual([
      'Ceci est une question suffisamment longue ?',
      'Deuxième question suffisamment longue ?',
      'Troisième question suffisamment longue ?',
    ]);
  });

  it('renvoie [] pour vide ou NONE', () => {
    expect(parseFollowUps('')).toEqual([]);
    expect(parseFollowUps('  NONE \n')).toEqual([]);
    expect(parseFollowUps(null)).toEqual([]);
  });

  it('filtre les suggestions dangereuses', () => {
    expect(
      parseFollowUps(
        JSON.stringify([
          'Regarde https://example.com pour voir',
          'Lance `rm -rf` pour nettoyer',
          'Combien de GPU faut-il vraiment ?',
        ]),
      ),
    ).toEqual(['Combien de GPU faut-il vraiment ?']);
  });
});

describe('isSafeFollowUp', () => {
  it('rejette URL, code, commandes et multi-lignes', () => {
    for (const unsafe of [
      'Regarde https://example.com',
      'Va sur www.example.com',
      'Utilise `rm -rf`',
      'Fais $(whoami)',
      'Lance A && B',
      'Lance A | B',
      'sudo rm -rf /',
      'curl https://example.com',
      'chmod 777 fichier',
      'Ouvre /etc/passwd',
      'Lis ~/secret',
      'Ouvre C:\\Users\\test',
      'Commande; rm -rf /',
      'Ligne une\nLigne deux',
    ])
      expect(isSafeFollowUp(unsafe), unsafe).toBe(false);
  });

  it('accepte une question normale avec accents et point d’interrogation', () => {
    expect(
      isSafeFollowUp('Combien de GPU faut-il pour Kimi K3 en local ?'),
    ).toBe(true);
    expect(isSafeFollowUp('Quels avantages ; inconvénients ?')).toBe(true);
  });
});

describe('buildFollowUpPrompt', () => {
  it('tronque les entrées et commence par le préfixe fixe', () => {
    const prompt = buildFollowUpPrompt({
      dotName: 'LEO',
      userText: 'u'.repeat(2_500),
      assistantText: 'a'.repeat(5_000),
      sessionNotes: 'n'.repeat(2_000),
    });
    expect(prompt.system.startsWith('You suggest follow-up questions')).toBe(
      true,
    );
    expect(prompt.user).not.toContain('u'.repeat(2_001));
    expect(prompt.user).not.toContain('a'.repeat(4_001));
    expect(prompt.user).not.toContain('n'.repeat(1_501));
    expect(prompt.user).toContain('u'.repeat(2_000));
    expect(prompt.user).toContain('a'.repeat(4_000));
    expect(prompt.user).toContain('n'.repeat(1_500));
  });
});

describe('generateFollowUps', () => {
  const deps = (fetchImpl: typeof fetch) => ({
    model: 'aux-model',
    baseUrl: 'https://aux.invalid/v1',
    apiKey: 'aux-key',
    fetchImpl,
  });

  it('renvoie 3 suggestions et remonte l’usage', async () => {
    const onUsage = vi.fn();
    const fetchImpl = vi.fn().mockResolvedValue(reply(VALID_JSON));
    const result = await generateFollowUps(input, {
      ...deps(fetchImpl as never),
      onUsage,
    });
    expect(result).toEqual([
      'Combien de GPU faut-il ?',
      'Quelle quantisation choisir ?',
      'Comment déployer Kimi K3 ?',
    ]);
    expect(onUsage).toHaveBeenCalledWith({
      promptTokens: 100,
      completionTokens: 40,
      cachedTokens: null,
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://aux.invalid/v1/chat/completions');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      temperature: number;
      max_tokens: number;
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe('aux-model');
    expect(body.temperature).toBe(0.35);
    expect(body.max_tokens).toBe(600);
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(
      body.messages[0].content.startsWith('You suggest follow-up questions'),
    ).toBe(true);
  });

  it('réponse tronquée → [] mais usage remonté', async () => {
    const onUsage = vi.fn();
    const fetchImpl = vi.fn().mockResolvedValue(reply(VALID_JSON, 'length'));
    await expect(
      generateFollowUps(input, { ...deps(fetchImpl as never), onUsage }),
    ).resolves.toEqual([]);
    expect(onUsage).toHaveBeenCalledWith({
      promptTokens: 100,
      completionTokens: 40,
      cachedTokens: null,
    });
  });

  it('HTTP 500 → [] sans throw', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response('nope', { status: 500 }));
    await expect(
      generateFollowUps(input, deps(fetchImpl as never)),
    ).resolves.toEqual([]);
  });

  it('JSON invalide → [] sans throw', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response('not json', { status: 200 }));
    await expect(
      generateFollowUps(input, deps(fetchImpl as never)),
    ).resolves.toEqual([]);
  });
});

describe('FollowUpScheduler', () => {
  const requestBase = {
    dotName: 'LEO',
    userText: 'u'.repeat(120),
    assistantText: 'a'.repeat(120),
    model: 'aux-model',
    baseUrl: 'https://aux.invalid/v1',
    apiKey: 'aux-key',
  };

  it('ignore un tour sous minTurnChars (aucun fetch)', async () => {
    const fetchImpl = vi.fn();
    const onResult = vi.fn();
    const scheduler = new FollowUpScheduler({ minTurnChars: 200 });
    scheduler.schedule({
      ...requestBase,
      userText: 'hi',
      assistantText: 'hello',
      key: 'thread-short',
      fetchImpl: fetchImpl as never,
      onResult,
    });
    await scheduler.waitForIdle();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it('respecte la concurrence', async () => {
    const pending: Array<() => void> = [];
    const fetchImpl = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          pending.push(() => resolve(reply(VALID_JSON)));
        }),
    );
    const scheduler = new FollowUpScheduler({ concurrency: 2 });
    const results: string[][] = [];
    for (const key of ['k1', 'k2', 'k3'])
      scheduler.schedule({
        ...requestBase,
        key,
        fetchImpl: fetchImpl as never,
        onResult: (suggestions) => results.push(suggestions),
      });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    pending.shift()!();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
    pending.splice(0).forEach((resolve) => resolve());
    await scheduler.waitForIdle();
    expect(results).toHaveLength(3);
  });

  it('annule la génération active quand une nouvelle demande arrive pour le même fil', async () => {
    let firstReject: ((reason?: unknown) => void) | undefined;
    const fetchImpl = vi
      .fn()
      .mockImplementation((_url: string, init: RequestInit) => {
        if (fetchImpl.mock.calls.length === 1) {
          return new Promise<Response>((_resolve, reject) => {
            firstReject = reject;
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
        }
        return Promise.resolve(reply(VALID_JSON));
      });
    const oldResult = vi.fn();
    const newResult = vi.fn();
    const scheduler = new FollowUpScheduler();
    scheduler.schedule({
      ...requestBase,
      key: 'same-thread',
      fetchImpl: fetchImpl as never,
      onResult: oldResult,
    });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    scheduler.schedule({
      ...requestBase,
      key: 'same-thread',
      fetchImpl: fetchImpl as never,
      onResult: newResult,
    });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    await scheduler.waitForIdle();
    expect(oldResult).not.toHaveBeenCalled();
    expect(newResult).toHaveBeenCalledWith([
      'Combien de GPU faut-il ?',
      'Quelle quantisation choisir ?',
      'Comment déployer Kimi K3 ?',
    ]);
    expect(firstReject).toBeDefined();
  });

  it('timeout → onResult([])', async () => {
    const fetchImpl = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('timeout', 'AbortError')),
          );
        }),
    );
    const onResult = vi.fn();
    const scheduler = new FollowUpScheduler({ timeoutMs: 10 });
    scheduler.schedule({
      ...requestBase,
      key: 'timeout',
      fetchImpl: fetchImpl as never,
      onResult,
    });
    await vi.waitFor(() => expect(onResult).toHaveBeenCalledWith([]));
    await scheduler.waitForIdle();
  });

  it('close annule l’actif et refuse les nouveaux schedules', async () => {
    const fetchImpl = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const onResult = vi.fn();
    const scheduler = new FollowUpScheduler();
    scheduler.schedule({
      ...requestBase,
      key: 'closing',
      fetchImpl: fetchImpl as never,
      onResult,
    });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    await scheduler.close();
    await scheduler.waitForIdle();
    scheduler.schedule({
      ...requestBase,
      key: 'after-close',
      fetchImpl: fetchImpl as never,
      onResult: vi.fn(),
    });
    await scheduler.waitForIdle();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onResult).not.toHaveBeenCalled();
  });
});

describe('follow-ups : virgules et langue', () => {
  it('retire le `",` final des lignes sans crochet (capture nemotron)', () => {
    const raw =
      'What are the main differences between Opus 5.5 and 5.6?",\n' +
      "How does the 'low' effort mode compare to 'medium' in practical use cases?\",\n" +
      'Can you explain the significance of the October 2026 knowledge cutoff for current projects?"';
    const out = parseFollowUps(raw);
    expect(out).toHaveLength(3);
    for (const q of out) expect(q).not.toMatch(/[",]$/);
    expect(out[0]).toBe(
      'What are the main differences between Opus 5.5 and 5.6?',
    );
  });

  it('impose le français quand l’utilisateur écrit en français', () => {
    const prompt = buildFollowUpPrompt({
      dotName: 'LEO',
      userText: 'bien merci on ma dit que claude opus 5.6 est sortir',
      assistantText: 'Effectivement, Opus 5.6 est sorti.',
    });
    expect(prompt.user.trimEnd().split('\n').at(-1)).toContain('in French');
  });

  it('sinon demande la langue du dernier message', () => {
    expect(followUpLanguage('What changed in the new release?')).toBe(
      'the same language as the last user message',
    );
  });
});
