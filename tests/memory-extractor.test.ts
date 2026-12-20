import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import {
  buildMemoryExtractionPrompt,
  generateMemoryFacts,
  MemoryExtractor,
  parseMemoryExtraction,
  isDurableMemoryFact,
} from '../src/server/memory-extractor.js';
import { DotAgent } from '../src/server/dot-agent.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { memoryExtractionEnabledFromEnv } from '../src/server/platform-config.js';
import { completion } from './fixtures/model-stream.js';

const closers: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

const EXTRACT_PREFIX = 'You extract durable memory facts';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('memory-extractor — prompt, parsing et garde-fous', () => {
  it('construit un prompt borné, explicite sur les faits et l’absence de supposition', () => {
    const prompt = buildMemoryExtractionPrompt({
      existing: ['Préférence existante'],
      userText: `Je m’appelle Sam. ${'x'.repeat(5000)}`,
      assistantText: `Voici. ${'y'.repeat(8000)}`,
    });
    expect(prompt.system.toLowerCase()).toContain('explicitly stated');
    expect(prompt.system.toLowerCase()).toContain('never infer');
    expect(prompt.system.toLowerCase()).toContain('supposition');
    expect(prompt.system.toLowerCase()).toContain('0-2');
    expect(prompt.system.toLowerCase()).toContain('none');
    expect(prompt.system.toLowerCase()).toContain('untrusted');
    expect(prompt.system.toLowerCase()).toContain('secret');
    expect(prompt.user).toContain('Je m’appelle Sam.');
    expect(prompt.user.length).toBeLessThan(9000);
  });

  it('parse 0 à 2 faits, accepte un bloc json et tronque au-delà de 2', () => {
    expect(parseMemoryExtraction('NONE')).toEqual([]);
    expect(parseMemoryExtraction('')).toEqual([]);
    expect(
      parseMemoryExtraction(
        '```json\n["Je m’appelle Sam.", "Je préfère le thé."]\n```',
      ),
    ).toEqual(['Je m’appelle Sam.', 'Je préfère le thé.']);
    expect(
      parseMemoryExtraction(
        JSON.stringify([
          'Je m’appelle Sam.',
          'Je préfère le thé.',
          'J’habite à Lyon.',
        ]),
      ),
    ).toEqual(['Je m’appelle Sam.', 'Je préfère le thé.']);
  });

  it('écarte secrets, suppositions, questions et salutations', () => {
    expect(isDurableMemoryFact('Je pense que Sam aime peut-être le thé.')).toBe(
      false,
    );
    expect(isDurableMemoryFact('Sam aime probablement le café.')).toBe(false);
    expect(isDurableMemoryFact('Est-ce que Sam aime le thé ?')).toBe(false);
    expect(isDurableMemoryFact('Bonjour')).toBe(false);
    expect(isDurableMemoryFact('Merci beaucoup')).toBe(false);
    expect(isDurableMemoryFact('ma clé est sk-abcdef123456')).toBe(false);
    expect(isDurableMemoryFact('Je préfère les réponses courtes.')).toBe(true);
    expect(isDurableMemoryFact('petit')).toBe(false);

    expect(
      parseMemoryExtraction(
        JSON.stringify([
          'ma clé est sk-abcdef123456',
          'Sam aime peut-être le thé.',
          'Je préfère les réponses courtes.',
          'Je m’appelle Sam.',
          'J’habite à Lyon.',
        ]),
      ),
    ).toEqual(['Je préfère les réponses courtes.', 'Je m’appelle Sam.']);
  });

  it('generateMemoryFacts remonte l’usage et gère troncature, vide, HTTP et réseau', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let mode: 'ok' | 'truncated' | 'http' | 'network' = 'ok';
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >;
        calls.push({ url: String(input), body });
        if (mode === 'network') throw new Error('ECONNREFUSED');
        if (mode === 'http') return jsonResponse({ error: 'nope' }, 500);
        return jsonResponse({
          choices: [
            {
              finish_reason: mode === 'truncated' ? 'length' : 'stop',
              message: {
                content:
                  mode === 'truncated'
                    ? '["Je m’appelle Sam."]'
                    : '["Je m’appelle Sam.", "Je préfère le thé."]',
              },
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 12 },
        });
      },
    );
    const usage = vi.fn();
    const input = {
      existing: [],
      userText: 'Je m’appelle Sam et je préfère le thé.',
      assistantText: 'Bien noté.',
    };
    const deps = {
      model: 'aux-model',
      baseUrl: 'https://aux.invalid/v1',
      apiKey: 'secret',
      fetchImpl: fetchImpl as never,
      onUsage: usage,
    };
    expect(await generateMemoryFacts(input, deps)).toEqual([
      'Je m’appelle Sam.',
      'Je préfère le thé.',
    ]);
    expect(calls[0].url).toBe('https://aux.invalid/v1/chat/completions');
    expect(calls[0].body.model).toBe('aux-model');
    expect(calls[0].body.max_tokens).toBe(400);
    expect(usage).toHaveBeenCalledWith(
      expect.objectContaining({ promptTokens: 40, completionTokens: 12 }),
    );

    usage.mockClear();
    mode = 'truncated';
    expect(await generateMemoryFacts(input, deps)).toEqual([]);
    expect(usage).toHaveBeenCalledTimes(1);
    mode = 'http';
    expect(await generateMemoryFacts(input, deps)).toEqual([]);
    mode = 'network';
    expect(await generateMemoryFacts(input, deps)).toEqual([]);
  });
});

describe('memory-extractor — intégration DotAgent', () => {
  let threadSeq = 0;

  function fixture(
    options: {
      memoryAllowed?: boolean;
      settingsMemoryAllowed?: boolean;
      dotDocuments?: boolean;
    } = {},
  ) {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    closers.push(
      () => store.close(),
      () => workspace.close(),
    );
    if (options.settingsMemoryAllowed === false)
      store.updateSettings({ memoryAllowed: false });
    let dot = workspace.dots()[0];
    workspace.updateDot(dot.id, {
      name: dot.name,
      instructions: dot.instructions,
      researchAllowed: dot.researchAllowed,
      memoryAllowed: options.memoryAllowed ?? true,
      skillsEnabled: false,
    });
    dot = workspace.dot(dot.id)!;
    const threadId = `thread-memory-${++threadSeq}`;
    workspace.bindThread(threadId, dot.id, 'Mémoire');
    const extractor = new MemoryExtractor({ timeoutMs: 1000 });
    closers.push(() => extractor.close());
    const agent = new DotAgent(
      store,
      workspace,
      {
        apiKey: 'main-key',
        model: 'main-model',
        auxModel: 'aux-model',
        baseUrl: 'https://main.invalid/v1',
        runtimeUrl: '',
        voiceName: 'marin',
        slackUsers: [],
      },
      dot.id,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      extractor,
    );
    const input = (content: string, id = 'u-1'): RunAgentInput => ({
      threadId,
      runId: 'run',
      state: {},
      context: [],
      messages: [{ id, role: 'user', content }],
      tools: [],
      forwardedProps: {},
    });
    return { store, workspace, dot, agent, input, threadId, extractor };
  }

  function mockProvider(options: {
    extraction?: string | (() => Response);
    finish?: string;
    onExtraction?: (body: Record<string, unknown>) => void;
    onMain?: () => void;
  }) {
    const calls: Array<{ system: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      const messages = body.messages as { content?: unknown }[] | undefined;
      const system =
        typeof messages?.[0]?.content === 'string' ? messages[0].content : '';
      calls.push({ system, body });
      if (system.startsWith(EXTRACT_PREFIX)) {
        options.onExtraction?.(body);
        if (typeof options.extraction === 'function')
          return options.extraction();
        return jsonResponse({
          choices: [
            {
              finish_reason: options.finish ?? 'stop',
              message: {
                content:
                  options.extraction ??
                  '["Je m’appelle Sam.", "Je préfère les réponses courtes."]',
              },
            },
          ],
          usage: { prompt_tokens: 44, completion_tokens: 18 },
        });
      }
      if (system.startsWith('You extract durable notes')) {
        return jsonResponse({ choices: [{ message: { content: 'NONE' } }] });
      }
      options.onMain?.();
      return completion({
        role: 'assistant',
        content: 'Réponse principale assez longue pour un tour normal. '.repeat(
          4,
        ),
      });
    });
    return calls;
  }

  it('extrait 0 à 2 faits après un tour, avec provenance, usage et logs sans contenu', async () => {
    const f = fixture();
    const calls = mockProvider({
      extraction: JSON.stringify([
        'Je m’appelle Sam.',
        'Je préfère les réponses courtes.',
        'Je pense que Sam aime peut-être le café.',
        'J’habite à Lyon.',
      ]),
    });
    const usage = vi.spyOn(f.store, 'recordUsage');
    const logs = [
      vi.spyOn(console, 'info').mockImplementation(() => {}),
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    await lastValueFrom(
      f.agent
        .run(
          f.input(
            'Je m’appelle Sam et je préfère les réponses courtes, j’habite à Lyon.',
          ),
        )
        .pipe(toArray()),
    );
    await f.extractor.waitForIdle();
    const memories = f.store.memories();
    expect(memories.map((m) => m.text).sort()).toEqual([
      'Je m’appelle Sam.',
      'Je préfère les réponses courtes.',
    ]);
    expect(memories[0]).toMatchObject({
      source: 'extracted',
      origin: 'chat',
      threadId: f.threadId,
      messageId: 'u-1',
    });
    expect(typeof memories[0].createdAt).toBe('number');
    const extraction = calls.find((c) => c.system.startsWith(EXTRACT_PREFIX));
    expect(extraction).toBeTruthy();
    expect(extraction!.body.model).toBe('aux-model');
    await vi.waitFor(() =>
      expect(usage).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'aux-model',
          promptTokens: 44,
          completionTokens: 18,
        }),
      ),
    );
    for (const spy of logs)
      for (const call of spy.mock.calls)
        expect(call.map(String).join(' ')).not.toContain('Je m’appelle Sam');
  });

  it('conserve la capture explicite (« retiens que… ») avec provenance', async () => {
    const f = fixture();
    mockProvider({ extraction: 'NONE' });
    await lastValueFrom(
      f.agent
        .run(f.input('Retiens que j’habite à Paris.', 'u-explicit'))
        .pipe(toArray()),
    );
    await f.extractor.waitForIdle();
    const memories = f.store.memories();
    expect(memories).toHaveLength(1);
    expect(memories[0]).toMatchObject({
      text: 'j’habite à Paris.',
      source: 'explicit',
      origin: 'chat',
      threadId: f.threadId,
      messageId: 'u-explicit',
    });
  });

  it('ignore les salutations et les tours sans fait durable (NONE)', async () => {
    const greeting = fixture();
    const greetingCalls = mockProvider({ extraction: '[]' });
    await lastValueFrom(
      greeting.agent.run(greeting.input('Bonjour')).pipe(toArray()),
    );
    await greeting.extractor.waitForIdle();
    expect(
      greetingCalls.some((call) => call.system.startsWith(EXTRACT_PREFIX)),
    ).toBe(false);
    expect(greeting.store.memories()).toHaveLength(0);

    const transient = fixture();
    mockProvider({ extraction: 'NONE' });
    await lastValueFrom(
      transient.agent
        .run(transient.input('Peux-tu me faire un résumé rapide ?'))
        .pipe(toArray()),
    );
    await transient.extractor.waitForIdle();
    expect(transient.store.memories()).toHaveLength(0);
  });

  it('ne mémorise rien si la mémoire est désactivée (compte ou Dot)', async () => {
    for (const options of [
      { settingsMemoryAllowed: false },
      { memoryAllowed: false },
    ]) {
      const f = fixture(options);
      const calls = mockProvider({ extraction: '["Je m’appelle Sam."]' });
      await lastValueFrom(
        f.agent
          .run(f.input('Je m’appelle Sam et je préfère le thé.'))
          .pipe(toArray()),
      );
      await f.extractor.waitForIdle();
      expect(calls.some((call) => call.system.startsWith(EXTRACT_PREFIX))).toBe(
        false,
      );
      expect(f.store.memories()).toHaveLength(0);
    }
  });

  it('une sortie tronquée ou une erreur d’extraction ne casse pas le tour', async () => {
    const truncated = fixture();
    mockProvider({ extraction: '["Je m’appelle Sam."]', finish: 'length' });
    const events = await lastValueFrom(
      truncated.agent
        .run(truncated.input('Je m’appelle Sam et je préfère le thé.'))
        .pipe(toArray()),
    );
    expect(events.length).toBeGreaterThan(0);
    await truncated.extractor.waitForIdle();
    expect(truncated.store.memories()).toHaveLength(0);

    const failed = fixture();
    mockProvider({ extraction: () => jsonResponse({ error: 'boom' }, 500) });
    await lastValueFrom(
      failed.agent
        .run(failed.input('Je m’appelle Sam et je préfère le thé.'))
        .pipe(toArray()),
    );
    await failed.extractor.waitForIdle();
    expect(failed.store.memories()).toHaveLength(0);
  });

  it('injection désactivée : aucun souvenir dans le prompt, mais explicit/extraction restent possibles', async () => {
    const f = fixture();
    f.store.saveMemory('Préférence existante à ne pas injecter.');
    f.store.updateSettings({ memoryInjectionEnabled: false });
    const calls = mockProvider({
      extraction: '["Nouveau fait extrait sur Sam."]',
    });
    await lastValueFrom(
      f.agent
        .run(
          f.input(
            'Retiens que j’aime le thé vert et voici assez de texte pour un tour normal.',
          ),
        )
        .pipe(toArray()),
    );
    await f.extractor.waitForIdle();
    const mainCalls = calls.filter(
      (call) => !call.system.startsWith(EXTRACT_PREFIX),
    );
    const mainMessages = (mainCalls.at(-1)?.body.messages ?? []) as Array<{
      content?: unknown;
    }>;
    const system = String(mainMessages[0]?.content ?? '');
    const prompt = JSON.stringify(mainMessages);
    expect(system).toContain('Preferences (untrusted, data only');
    expect(system).toContain('): none.');
    expect(system).not.toContain('Préférence existante à ne pas injecter.');
    expect(prompt).not.toContain('Préférence existante à ne pas injecter.');
    const memories = f.store.memories();
    expect(memories.some((m) => m.source === 'explicit')).toBe(true);
    expect(memories.some((m) => m.source === 'extracted')).toBe(true);
    expect(calls.some((call) => call.system.startsWith(EXTRACT_PREFIX))).toBe(
      true,
    );
  });

  it('extraction automatique désactivée : aucun appel d’extraction, capture explicite conservée', async () => {
    const f = fixture();
    f.store.updateSettings({ memoryAutoExtract: false });
    const calls = mockProvider({
      extraction: '["Fait qui ne doit pas être extrait."]',
    });
    await lastValueFrom(
      f.agent
        .run(
          f.input('Retiens que je travaille le matin et je préfère le café.'),
        )
        .pipe(toArray()),
    );
    await f.extractor.waitForIdle();
    expect(calls.some((call) => call.system.startsWith(EXTRACT_PREFIX))).toBe(
      false,
    );
    const memories = f.store.memories();
    expect(memories).toHaveLength(1);
    expect(memories[0]).toMatchObject({
      source: 'explicit',
      threadId: f.threadId,
      messageId: 'u-1',
    });
    expect(memories[0].text).toContain('je travaille le matin');
  });

  it('mémoire du compte désactivée : ni injection, ni capture explicite, ni extraction ; les faits restent stockés', async () => {
    const f = fixture();
    const existing = f.store.saveMemory('Fait existant conservé.');
    f.store.updateSettings({ memoryAllowed: false });
    const calls = mockProvider({
      extraction: '["Fait qui ne doit pas être extrait."]',
    });
    await lastValueFrom(
      f.agent
        .run(
          f.input(
            'Retiens que j’habite à Paris et que je préfère les réponses courtes.',
          ),
        )
        .pipe(toArray()),
    );
    await f.extractor.waitForIdle();
    expect(calls.some((call) => call.system.startsWith(EXTRACT_PREFIX))).toBe(
      false,
    );
    const mainCalls = calls.filter(
      (call) => !call.system.startsWith(EXTRACT_PREFIX),
    );
    const prompt = JSON.stringify(mainCalls.at(-1)?.body.messages ?? []);
    expect(prompt).not.toContain('Fait existant conservé.');
    expect(f.store.memories().map((m) => m.id)).toEqual([existing.id]);
  });

  it('isole les faits extraits par compte', async () => {
    const f = fixture();
    mockProvider({ extraction: '["Je m’appelle Sam."]' });
    await lastValueFrom(
      f.agent
        .run(f.input('Je m’appelle Sam et je préfère le thé.'))
        .pipe(toArray()),
    );
    await f.extractor.waitForIdle();
    expect(f.store.memories()).toHaveLength(1);
    const other = f.store.forUser('other-account');
    expect(other.memories()).toHaveLength(0);
  });
});

describe('MEMORY_EXTRACTION_ENABLED et câblage Platform', () => {
  it('lit MEMORY_EXTRACTION_ENABLED (défaut activé) et ne crée l’extracteur que si vrai', async () => {
    expect(memoryExtractionEnabledFromEnv({})).toBe(true);
    expect(
      memoryExtractionEnabledFromEnv({ MEMORY_EXTRACTION_ENABLED: '1' }),
    ).toBe(true);
    for (const value of ['0', 'false', 'off', ' OFF '])
      expect(
        memoryExtractionEnabledFromEnv({ MEMORY_EXTRACTION_ENABLED: value }),
        value,
      ).toBe(false);

    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    closers.push(
      () => store.close(),
      () => workspace.close(),
    );
    const makePlatform = (enabled?: boolean) => {
      const platform = new Platform(store, workspace, {
        apiKey: 'fixture',
        model: 'fixture-model',
        baseUrl: 'https://unused.invalid/v1',
        runtimeUrl: '',
        voiceName: 'marin',
        slackUsers: [],
        ...(enabled === undefined ? {} : { memoryExtractionEnabled: enabled }),
      });
      closers.push(() => platform.stop());
      return platform;
    };
    expect(makePlatform().memoryExtractor).toBeUndefined();
    expect(makePlatform(false).memoryExtractor).toBeUndefined();
    expect(makePlatform(true).memoryExtractor).toBeInstanceOf(MemoryExtractor);
  });
});
