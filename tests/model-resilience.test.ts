import { afterEach, expect, it, vi } from 'vitest';
import { EventType, type BaseEvent, type RunAgentInput } from '@ag-ui/core';
import { DotAgent } from '../src/server/dot-agent.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type { PlatformConfig } from '../src/server/platform-config.js';

/**
 * Résilience des appels modèle distants : relance des erreurs passagères
 * (429/5xx, Retry-After respecté), aucune relance inutile des 4xx, et coupure
 * d'un flux qui ne renvoie plus rien.
 */

const databases: Array<{ close(): void }> = [];
afterEach(() => {
  vi.restoreAllMocks();
  databases.splice(0).forEach((db) => db.close());
});

function fixture(extra: Partial<PlatformConfig> = {}) {
  const store = new Store(':memory:').forUser('owner');
  const workspace = new WorkspaceStore(':memory:', 'owner');
  workspace.ensureSeed();
  databases.push(store, workspace);
  const dot = workspace.dots()[0];
  workspace.bindThread('thread', dot.id, 'Distant');
  const agent = new DotAgent(
    store,
    workspace,
    {
      apiKey: 'fixture',
      model: 'custom-model',
      baseUrl: 'https://llm.invalid/v1',
      runtimeUrl: '',
      voiceName: 'marin',
      slackUsers: [],
      ...extra,
    } as PlatformConfig,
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
    messages: [{ id: 'user-1', role: 'user', content: 'Salut.' }],
    tools: [],
    context: [],
  };
  return { agent, input };
}

const enc = new TextEncoder();
const frame = (delta: unknown, finish: string | null) =>
  `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const okStream = () =>
  new Response(
    frame({ role: 'assistant', content: 'Bonjour.' }, null) +
      frame({}, 'stop') +
      'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );

function collect(
  agent: DotAgent,
  input: RunAgentInput,
  guardMs = 4000,
): Promise<{ events: BaseEvent[]; timedOut: boolean }> {
  const events: BaseEvent[] = [];
  return new Promise((resolve) => {
    const guard = setTimeout(
      () => resolve({ events, timedOut: true }),
      guardMs,
    );
    const done = () => {
      clearTimeout(guard);
      resolve({ events, timedOut: false });
    };
    agent.run(input).subscribe({
      next: (event) => {
        events.push(event);
        if (event.type === EventType.RUN_ERROR) setTimeout(done, 200);
      },
      error: done,
      complete: done,
    });
  });
}
const has = (events: BaseEvent[], type: EventType) =>
  events.some((event) => event.type === type);
const modelCalls = (network: { mock: { calls: unknown[][] } }) =>
  network.mock.calls.filter((call) =>
    String(call[0]).endsWith('/chat/completions'),
  ).length;

it('429 passager avec Retry-After : relancé, le tour aboutit', async () => {
  let calls = 0;
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    ++calls === 1
      ? new Response('{"error":"rate limited"}', {
          status: 429,
          headers: { 'retry-after': '0' },
        })
      : okStream(),
  );
  const f = fixture();
  const { events } = await collect(f.agent, f.input);
  expect(has(events, EventType.RUN_ERROR)).toBe(false);
  expect(has(events, EventType.RUN_FINISHED)).toBe(true);
  expect(modelCalls(network)).toBe(2);
});

it('401 : aucune relance inutile', async () => {
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async () => new Response('{"error":"invalid api key"}', { status: 401 }),
    );
  const f = fixture();
  const { events } = await collect(f.agent, f.input);
  expect(has(events, EventType.RUN_ERROR)).toBe(true);
  expect(modelCalls(network)).toBe(1);
});

it('429 avec Retry-After trop long : échec immédiat, pas d’attente', async () => {
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response('{"error":"quota"}', {
        status: 429,
        headers: { 'retry-after': '3600' },
      }),
  );
  const f = fixture();
  const { events, timedOut } = await collect(f.agent, f.input);
  expect(timedOut).toBe(false);
  expect(has(events, EventType.RUN_ERROR)).toBe(true);
  expect(modelCalls(network)).toBe(1);
});

it('flux qui ne renvoie plus rien : coupé après le délai d’inactivité', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            // Premier morceau, puis plus rien : le provider est figé.
            controller.enqueue(
              enc.encode(frame({ role: 'assistant', content: 'Bon' }, null)),
            );
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  );
  const f = fixture({ streamIdleTimeoutMs: 100 } as Partial<PlatformConfig>);
  const { events, timedOut } = await collect(f.agent, f.input);
  expect(timedOut).toBe(false);
  expect(has(events, EventType.RUN_ERROR)).toBe(true);
});
