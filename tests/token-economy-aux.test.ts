import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { DotAgent } from '../src/server/dot-agent.js';
import { completion } from './fixtures/model-stream.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { SessionBrainStore } from '../src/server/session-brain.js';
import { SessionBrainSummarizer } from '../src/server/session-brain-summarizer.js';
import type { PlatformConfig } from '../src/server/platform-config.js';
import {
  auxConfigFromEnv,
  createAuxFetch,
  resolveAuxTarget,
} from '../src/server/aux-model.js';
import { compactionWindow } from '../src/server/context-compaction.js';
import { pickAutoReasoningEffort } from '../src/server/reasoning-effort.js';

const closers: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

// Le résumé de compaction est mémorisé par conversation : un fil par test.
let threadSeq = 0;

type Call = { url: string; body: Record<string, unknown>; auth: string };

const NOTES_PROMPT = 'You extract durable notes';
const COMPACT_PROMPT = 'You compress';

function firstSystem(body: Record<string, unknown>): string {
  const messages = body.messages as { content?: unknown }[] | undefined;
  const content = messages?.[0]?.content;
  return typeof content === 'string' ? content : '';
}

/** Faux fournisseur : route selon le prompt système ; `fail` force un statut. */
function provider(fail?: (call: Call) => number | undefined) {
  const calls: Call[] = [];
  const spy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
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
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const call = { url, body, auth };
      calls.push(call);
      const status = fail?.(call);
      if (status) return new Response('nope', { status });
      const system = firstSystem(body);
      if (system.startsWith(NOTES_PROMPT))
        return Response.json({
          choices: [{ message: { content: '- Note annexe durable.\n' } }],
          usage: { prompt_tokens: 40, completion_tokens: 4 },
        });
      if (system.startsWith(COMPACT_PROMPT))
        return Response.json({
          choices: [
            {
              message: {
                content: 'Résumé de compaction suffisamment long pour rester.',
              },
            },
          ],
          usage: { prompt_tokens: 900, completion_tokens: 30 },
        });
      return completion({ role: 'assistant', content: 'R'.repeat(400) });
    });
  return { calls, spy };
}

function fixture(
  config: Partial<PlatformConfig>,
  opts: { brains?: boolean; messages?: RunAgentInput['messages'] } = {},
) {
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
  });
  dot = workspace.dot(dot.id)!;
  const threadId = `thread-${++threadSeq}`;
  workspace.bindThread(threadId, dot.id, 'TanStack');
  let brains: SessionBrainStore | undefined;
  let summarizer: SessionBrainSummarizer | undefined;
  if (opts.brains) {
    const root = mkdtempSync(join(tmpdir(), 'dot-aux-'));
    brains = new SessionBrainStore({ rootDir: root });
    summarizer = new SessionBrainSummarizer({
      debounceMs: 1,
      minTurnChars: 100,
    });
    const b = brains;
    const s = summarizer;
    closers.push(
      () => rmSync(root, { recursive: true, force: true }),
      () => b.close(),
      () => s.close(),
    );
  }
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
      ...config,
    },
    dot.id,
    false,
    undefined,
    undefined,
    brains,
    summarizer,
  );
  const input: RunAgentInput = {
    threadId,
    runId: 'run',
    state: {},
    context: [],
    messages: opts.messages ?? [
      { id: 'user', role: 'user', content: 'Raconte-moi une longue histoire.' },
    ],
    tools: [],
    forwardedProps: {},
  };
  return { store, workspace, dot, agent, input, brains, threadId };
}

async function notesOf(f: ReturnType<typeof fixture>): Promise<string> {
  return f.brains!.read({
    userId: 'owner',
    dotId: f.dot.id,
    threadId: f.threadId,
  });
}

function longConversation(turns: number): RunAgentInput['messages'] {
  const big = 'contenu '.repeat(500);
  const out: RunAgentInput['messages'] = [];
  for (let i = 0; i < turns; i++) {
    out.push({ id: `u${i}`, role: 'user', content: `question ${i} ${big}` });
    out.push({
      id: `a${i}`,
      role: 'assistant',
      content: `réponse ${i} ${big}`,
    });
  }
  out.push({ id: 'last', role: 'user', content: 'Et la suite ?' });
  return out;
}

describe('lot tokens 6 — modèle des appels annexes', () => {
  it('par défaut : modèle principal, aucun reasoning_effort ajouté', async () => {
    const net = provider();
    const f = fixture({}, { brains: true });
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    await vi.waitFor(
      async () => expect(await notesOf(f)).toContain('Note annexe durable.'),
      { timeout: 2_000 },
    );
    const notes = net.calls.find((c) =>
      firstSystem(c.body).startsWith(NOTES_PROMPT),
    )!;
    expect(notes.body.model).toBe('custom-model');
    expect(notes.body).not.toHaveProperty('reasoning_effort');
    expect(notes.url).toBe('https://main.invalid/v1/chat/completions');
  });

  it('AGENT_AUX_MODEL + effort : le résumé de notes part sur le modèle léger', async () => {
    const net = provider();
    const f = fixture(
      { auxModel: 'light-model', auxReasoningEffort: 'none' },
      { brains: true },
    );
    const usage = vi.spyOn(f.store, 'recordUsage');
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    await vi.waitFor(
      async () => expect(await notesOf(f)).toContain('Note annexe durable.'),
      { timeout: 2_000 },
    );
    const main = net.calls.find((c) => c.body.stream === true)!;
    expect(main.body.model).toBe('custom-model');
    const notes = net.calls.find((c) =>
      firstSystem(c.body).startsWith(NOTES_PROMPT),
    )!;
    expect(notes.body.model).toBe('light-model');
    expect(notes.body.reasoning_effort).toBe('none');
    // Coût imputé au modèle réellement servi.
    await vi.waitFor(() =>
      expect(usage).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'light-model', promptTokens: 40 }),
      ),
    );
  });

  it('modèle léger refusé : repli sur le modèle principal sans effort ajouté', async () => {
    const net = provider((c) =>
      c.body.model === 'light-model' ? 404 : undefined,
    );
    const f = fixture(
      { auxModel: 'light-model', auxReasoningEffort: 'low' },
      { brains: true },
    );
    const usage = vi.spyOn(f.store, 'recordUsage');
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    await vi.waitFor(
      async () => expect(await notesOf(f)).toContain('Note annexe durable.'),
      { timeout: 2_000 },
    );
    const notes = net.calls.filter((c) =>
      firstSystem(c.body).startsWith(NOTES_PROMPT),
    );
    expect(notes.map((c) => c.body.model)).toEqual([
      'light-model',
      'custom-model',
    ]);
    expect(notes[1].body).not.toHaveProperty('reasoning_effort');
    await vi.waitFor(() =>
      expect(usage).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'custom-model', promptTokens: 40 }),
      ),
    );
  });

  it('la compaction utilise aussi le modèle léger', async () => {
    const net = provider();
    const f = fixture(
      {
        contextWindow: 20_000,
        auxModel: 'light-model',
        auxReasoningEffort: 'low',
      },
      { messages: longConversation(8) },
    );
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    const compact = net.calls.filter((c) =>
      firstSystem(c.body).startsWith(COMPACT_PROMPT),
    );
    expect(compact.length).toBeGreaterThan(0);
    for (const c of compact) {
      expect(c.body.model).toBe('light-model');
      expect(c.body.reasoning_effort).toBe('low');
    }
  });

  it('le réglage du Dot (paramètres) passe devant l’env', async () => {
    const net = provider();
    const f = fixture(
      { auxModel: 'env-model', auxReasoningEffort: 'low' },
      { brains: true },
    );
    f.workspace.setDotAuxModel(f.dot.id, {
      provider: 'absent',
      model: 'dot-model',
      reasoningEffort: 'minimal',
    });
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    await vi.waitFor(
      async () => expect(await notesOf(f)).toContain('Note annexe durable.'),
      { timeout: 2_000 },
    );
    const notes = net.calls.find((c) =>
      firstSystem(c.body).startsWith(NOTES_PROMPT),
    )!;
    expect(notes.body.model).toBe('dot-model');
    expect(notes.body.reasoning_effort).toBe('minimal');
  });

  it('« off » sur le Dot coupe le modèle annexe de l’env', async () => {
    const net = provider();
    const f = fixture(
      { auxModel: 'env-model', auxReasoningEffort: 'low' },
      { brains: true },
    );
    f.workspace.setDotAuxModel(f.dot.id, 'off');
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    await vi.waitFor(
      async () => expect(await notesOf(f)).toContain('Note annexe durable.'),
      { timeout: 2_000 },
    );
    const notes = net.calls.find((c) =>
      firstSystem(c.body).startsWith(NOTES_PROMPT),
    )!;
    expect(notes.body.model).toBe('custom-model');
    expect(notes.body).not.toHaveProperty('reasoning_effort');
  });

  it('lit la configuration depuis l’environnement et rejette un effort inconnu', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      auxConfigFromEnv({
        AGENT_AUX_MODEL: ' deepseek-chat ',
        AGENT_AUX_PROVIDER: 'deepseek',
        AGENT_AUX_REASONING_EFFORT: 'LOW',
      }),
    ).toEqual({
      auxModel: 'deepseek-chat',
      auxProvider: 'deepseek',
      auxReasoningEffort: 'low',
    });
    expect(auxConfigFromEnv({ AGENT_AUX_REASONING_EFFORT: 'turbo' })).toEqual(
      {},
    );
    expect(warn).toHaveBeenCalled();
    expect(auxConfigFromEnv({})).toEqual({});
  });

  it('résout le provider annexe, sinon garde celui du tour', () => {
    const main = {
      providerId: 'p1',
      model: 'big',
      apiKey: 'k1',
      baseUrl: 'https://one.invalid/v1',
    };
    const providers = [
      {
        id: 'p1',
        label: 'One',
        apiKey: 'k1',
        baseUrl: 'https://one.invalid/v1',
        models: ['big'],
      },
      {
        id: 'p2',
        label: 'Two',
        apiKey: 'k2',
        baseUrl: 'https://two.invalid/v1',
        models: ['small'],
      },
    ];
    expect(resolveAuxTarget(main, {}, providers)).toEqual(main);
    expect(resolveAuxTarget(main, { auxModel: 'mini' }, providers)).toEqual({
      ...main,
      model: 'mini',
    });
    expect(
      resolveAuxTarget(
        main,
        { auxModel: 'small', auxProvider: 'p2' },
        providers,
      ),
    ).toEqual({
      providerId: 'p2',
      model: 'small',
      apiKey: 'k2',
      baseUrl: 'https://two.invalid/v1',
    });
    // Provider inconnu : on reste sur celui du tour plutôt que d'échouer.
    expect(
      resolveAuxTarget(main, { auxModel: 'x', auxProvider: 'nope' }, providers),
    ).toEqual({ ...main, model: 'x' });
  });

  it('createAuxFetch ne relance pas un appel annulé', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const base = vi.fn().mockRejectedValue(abort);
    const main = {
      providerId: null,
      model: 'big',
      apiKey: 'k',
      baseUrl: 'https://one.invalid/v1',
    };
    const aux = createAuxFetch(base as never, {
      main,
      aux: { ...main, model: 'small' },
      reasoningEffort: 'low',
    });
    await expect(
      aux.fetch('https://one.invalid/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'small', messages: [] }),
      }),
    ).rejects.toThrow('aborted');
    expect(base).toHaveBeenCalledTimes(1);
  });
});

describe('lot tokens 7 — réflexion auto plus sobre', () => {
  it('mot-clé courant dans un message court sans code → medium', () => {
    expect(
      pickAutoReasoningEffort('J’ai une erreur 500 sur la page login.'),
    ).toBe('medium');
    expect(pickAutoReasoningEffort('Écris la requête sql des ventes.')).toBe(
      'medium',
    );
    expect(pickAutoReasoningEffort('Fais un plan d’action pour lundi.')).toBe(
      'medium',
    );
    expect(pickAutoReasoningEffort('Pourquoi ce bug ?')).toBe('medium');
  });

  it('besoin réel : code, message long, tâche lourde ou demande explicite → high', () => {
    expect(
      pickAutoReasoningEffort('Erreur : ```\nTypeError: x is undefined\n```'),
    ).toBe('high');
    expect(
      pickAutoReasoningEffort(
        `Voici le contexte de l’erreur en production. ${'détail '.repeat(45)}`,
      ),
    ).toBe('high');
    expect(pickAutoReasoningEffort('Audit de sécurité du module auth.')).toBe(
      'high',
    );
    expect(
      pickAutoReasoningEffort('Réfléchis en profondeur : on part sur quoi ?'),
    ).toBe('high');
  });
});

describe('lot tokens 8 — fenêtre de compaction', () => {
  it('respecte OPENAI_CONTEXT_WINDOW quand il est plus petit', () => {
    expect(compactionWindow(null, undefined)).toBe(256_000);
    expect(compactionWindow(null, 128_000)).toBe(128_000);
    expect(compactionWindow(null, 1_000_000)).toBe(1_000_000);
    expect(compactionWindow(32_000, undefined)).toBe(32_000);
    expect(compactionWindow(32_000, 16_000)).toBe(16_000);
    expect(compactionWindow(32_000, 128_000)).toBe(32_000);
    expect(compactionWindow(undefined, Number.NaN)).toBe(256_000);
  });

  it('le tour compacte quand OPENAI_CONTEXT_WINDOW est petit', async () => {
    const net = provider();
    const f = fixture(
      { contextWindow: 20_000 },
      { messages: longConversation(8) },
    );
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    const compact = net.calls.filter((c) =>
      firstSystem(c.body).startsWith(COMPACT_PROMPT),
    );
    expect(compact.length).toBeGreaterThan(0);
    expect(compact[0].body.model).toBe('custom-model');
  });
});
