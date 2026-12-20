import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type { PlatformConfig } from '../src/server/platform-config.js';
import type { RunAgentInput } from '@ag-ui/core';
import { EventType } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { DotAgent } from '../src/server/dot-agent.js';
import { FollowUpScheduler } from '../src/server/follow-ups.js';
import { completion } from './fixtures/model-stream.js';

const closers: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

const FOLLOWUPS_PROMPT = 'You suggest follow-up questions';
const NOTES_PROMPT = 'You extract durable notes';
const COMPACT_PROMPT = 'You compress';
const SUGGESTIONS = [
  'Combien de GPU faut-il ?',
  'Quelle quantisation choisir ?',
  'Comment déployer Kimi K3 ?',
];

type Call = { url: string; body: Record<string, unknown> };

function firstSystem(body: Record<string, unknown>): string {
  const messages = body.messages as { content?: unknown }[] | undefined;
  const content = messages?.[0]?.content;
  return typeof content === 'string' ? content : '';
}

type ProviderOptions = {
  followups?: {
    status?: number;
    content?: string;
    finish?: string;
    failModel?: string;
  };
  mainContent?: string;
};

function provider(options: ProviderOptions = {}) {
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
      const call = { url, body };
      calls.push(call);
      const system = firstSystem(body);
      if (system.startsWith(FOLLOWUPS_PROMPT)) {
        const followups = options.followups ?? {};
        if (followups.failModel && body.model === followups.failModel)
          return new Response('nope', { status: 500 });
        if (followups.status)
          return new Response('nope', { status: followups.status });
        return Response.json({
          choices: [
            {
              finish_reason: followups.finish ?? 'stop',
              message: {
                content: followups.content ?? JSON.stringify(SUGGESTIONS),
              },
            },
          ],
          usage: { prompt_tokens: 55, completion_tokens: 22 },
        });
      }
      if (system.startsWith(NOTES_PROMPT))
        return Response.json({
          choices: [{ message: { content: 'NONE' } }],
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
        });
      return completion({
        role: 'assistant',
        content:
          options.mainContent ??
          'Réponse principale suffisamment longue pour déclencher les questions de suivi. '.repeat(
            5,
          ),
      });
    });
  return { calls, spy };
}

let threadSeq = 0;

function fixture(
  options: {
    scheduler?: FollowUpScheduler;
    config?: Partial<PlatformConfig>;
    channel?: boolean;
  } = {},
) {
  const store = new Store(':memory:').forUser('owner');
  const workspace = new WorkspaceStore(':memory:', 'owner');
  workspace.ensureSeed();
  const scheduler = options.scheduler;
  closers.push(
    () => store.close(),
    () => workspace.close(),
    ...(scheduler ? [() => scheduler.close()] : []),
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
  const threadId = `thread-followups-${++threadSeq}`;
  workspace.bindThread(threadId, dot.id, 'Questions de suivi');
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
      ...options.config,
    },
    dot.id,
    options.channel ?? false,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    scheduler,
  );
  const input: RunAgentInput = {
    threadId,
    runId: 'run',
    state: {},
    context: [],
    messages: [
      { id: 'u1', role: 'user', content: 'Parle-moi de Kimi K3 en local' },
    ],
    tools: [],
    forwardedProps: {},
  };
  return { store, workspace, dot, agent, input, threadId, scheduler };
}

function lastAssistantMessageId(events: unknown[]): string {
  for (const event of [...events].reverse()) {
    const id = (event as { messageId?: unknown }).messageId;
    if (typeof id === 'string' && id) return id;
  }
  throw new Error('No assistant message id');
}

async function runTurn(f: ReturnType<typeof fixture>) {
  const events = await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
  await f.scheduler?.waitForIdle();
  return events;
}

describe('génération des questions de suivi en fin de tour', () => {
  it('génère 3 suggestions après un tour normal, avec usage et modèle servi', async () => {
    const net = provider();
    const scheduler = new FollowUpScheduler();
    const f = fixture({ scheduler });
    const usage = vi.spyOn(f.store, 'recordUsage');
    const events = await runTurn(f);
    const assistantId = lastAssistantMessageId(events);
    expect(f.workspace.threadFollowUps(f.threadId, assistantId)).toEqual(
      SUGGESTIONS,
    );
    const followupCall = net.calls.find((call) =>
      firstSystem(call.body).startsWith(FOLLOWUPS_PROMPT),
    );
    expect(followupCall).toBeTruthy();
    expect(followupCall!.body.model).toBe('custom-model');
    expect(followupCall!.body.max_tokens).toBe(600);
    await vi.waitFor(() =>
      expect(usage).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'custom-model',
          promptTokens: 55,
          completionTokens: 22,
        }),
      ),
    );
  });

  it('utilise le modèle annexe dédié et impute l’usage au modèle réellement servi', async () => {
    const net = provider();
    const scheduler = new FollowUpScheduler();
    const f = fixture({
      scheduler,
      config: { auxModel: 'light-model', auxReasoningEffort: 'none' },
    });
    const usage = vi.spyOn(f.store, 'recordUsage');
    const events = await runTurn(f);
    const assistantId = lastAssistantMessageId(events);
    expect(f.workspace.threadFollowUps(f.threadId, assistantId)).toEqual(
      SUGGESTIONS,
    );
    const call = net.calls.find((item) =>
      firstSystem(item.body).startsWith(FOLLOWUPS_PROMPT),
    )!;
    expect(call.body.model).toBe('light-model');
    expect(call.body.reasoning_effort).toBe('none');
    await vi.waitFor(() =>
      expect(usage).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'light-model', promptTokens: 55 }),
      ),
    );
  });

  it('modèle annexe refusé (HTTP 500) → repli sur le modèle du tour et coût imputé au modèle servi', async () => {
    const net = provider({ followups: { failModel: 'light-model' } });
    const scheduler = new FollowUpScheduler();
    const f = fixture({
      scheduler,
      config: { auxModel: 'light-model', auxReasoningEffort: 'low' },
    });
    const usage = vi.spyOn(f.store, 'recordUsage');
    const events = await runTurn(f);
    const assistantId = lastAssistantMessageId(events);
    expect(f.workspace.threadFollowUps(f.threadId, assistantId)).toEqual(
      SUGGESTIONS,
    );
    const followupCalls = net.calls.filter((item) =>
      firstSystem(item.body).startsWith(FOLLOWUPS_PROMPT),
    );
    expect(followupCalls.map((item) => item.body.model)).toEqual([
      'light-model',
      'custom-model',
    ]);
    expect(followupCalls[1].body).not.toHaveProperty('reasoning_effort');
    await vi.waitFor(() =>
      expect(usage).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'custom-model', promptTokens: 55 }),
      ),
    );
  });

  it('réponse vide, tronquée ou HTTP 500 → aucune suggestion, tour normal', async () => {
    for (const caseOptions of [
      { followups: { content: '' } },
      {
        followups: {
          finish: 'length',
          content: JSON.stringify(SUGGESTIONS),
        },
      },
      { followups: { status: 500 } },
    ] as ProviderOptions[]) {
      const net = provider(caseOptions);
      const scheduler = new FollowUpScheduler();
      const f = fixture({ scheduler });
      const events = await runTurn(f);
      const assistantId = lastAssistantMessageId(events);
      expect(f.workspace.threadFollowUps(f.threadId, assistantId)).toEqual([]);
      expect(
        events.some((event) => event.type === EventType.RUN_FINISHED),
      ).toBe(true);
      expect(
        net.calls.some((call) =>
          firstSystem(call.body).startsWith(FOLLOWUPS_PROMPT),
        ),
      ).toBe(true);
      await scheduler.close();
    }
  });

  it('ne lance aucune suggestion en mode canal ou sans réponse texte', async () => {
    const channelNet = provider();
    const channelScheduler = new FollowUpScheduler();
    const channel = fixture({ scheduler: channelScheduler, channel: true });
    await runTurn(channel);
    expect(
      channelNet.calls.some((call) =>
        firstSystem(call.body).startsWith(FOLLOWUPS_PROMPT),
      ),
    ).toBe(false);

    const emptyNet = provider({ mainContent: '' });
    const emptyScheduler = new FollowUpScheduler();
    const empty = fixture({ scheduler: emptyScheduler });
    await runTurn(empty);
    expect(
      emptyNet.calls.some((call) =>
        firstSystem(call.body).startsWith(FOLLOWUPS_PROMPT),
      ),
    ).toBe(false);
  });

  it('sans scheduler injecté, aucun appel de suggestions', async () => {
    const net = provider();
    const f = fixture();
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    expect(
      net.calls.some((call) =>
        firstSystem(call.body).startsWith(FOLLOWUPS_PROMPT),
      ),
    ).toBe(false);
  });
});
