import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventType, type BaseEvent, type RunAgentInput } from '@ag-ui/core';
import { DotAgent } from '../src/server/dot-agent.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type { PlatformConfig } from '../src/server/platform-config.js';

const databases: Array<{ close(): void }> = [];
afterEach(() => {
  vi.restoreAllMocks();
  databases.splice(0).forEach((db) => db.close());
});

/** Tour contre un port fermé : connexion refusée immédiatement. */
function fixture(baseUrl: string) {
  const store = new Store(':memory:').forUser('owner');
  const workspace = new WorkspaceStore(':memory:', 'owner');
  workspace.ensureSeed();
  databases.push(store, workspace);
  const dot = workspace.dots()[0];
  workspace.bindThread('thread', dot.id, 'Local');
  const config: PlatformConfig = {
    apiKey: 'fixture',
    model: 'custom-model',
    baseUrl,
    runtimeUrl: '',
    voiceName: 'marin',
    slackUsers: [],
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
    messages: [{ id: 'user-1', role: 'user', content: 'Salut.' }],
    tools: [],
    context: [],
  };
  return { agent, input };
}

function collect(agent: DotAgent, input: RunAgentInput): Promise<BaseEvent[]> {
  const seen: BaseEvent[] = [];
  return new Promise((resolve) => {
    const done = () => resolve(seen);
    // Sécurité : un tour ne doit jamais pendre indéfiniment sans événement.
    const guard = setTimeout(done, 30_000);
    agent.run(input).subscribe({
      next: (event) => {
        seen.push(event);
        if (event.type === EventType.RUN_ERROR) {
          clearTimeout(guard);
          // Laisse l'erreur de flux arriver aussi, sans attendre.
          setTimeout(done, 500);
        }
      },
      error: () => {
        clearTimeout(guard);
        resolve(seen);
      },
      complete: () => {
        clearTimeout(guard);
        resolve(seen);
      },
    });
  });
}

describe('backend local : pannes et repli TTFT (Dots-V4)', () => {
  function sseStream(delayMs: number, text = 'Salut') {
    const enc = new TextEncoder();
    const frame = (delta: unknown, finish: string | null) =>
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return new Response(
      new ReadableStream({
        start(controller) {
          const timer = setTimeout(() => {
            try {
              controller.enqueue(
                enc.encode(frame({ role: 'assistant', content: text }, null)),
              );
              controller.enqueue(enc.encode('data: [DONE]\n\n'));
              controller.close();
            } catch {
              // Lecteur parti (timeout TTFT) : abandon silencieux.
            }
          }, delayMs);
          // Évite un enqueue post-annulation (bruit de test uniquement).
          void timer.unref?.();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }

  function agentOn(baseUrl: string) {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    databases.push(store, workspace);
    const dot = workspace.dots()[0];
    workspace.bindThread('thread', dot.id, 'L');
    const agent = new DotAgent(
      store,
      workspace,
      {
        apiKey: 'fixture',
        model: 'custom-model',
        baseUrl,
        runtimeUrl: '',
        voiceName: 'marin',
        slackUsers: [],
        ttftTimeoutMs: 50,
        fallbackModel: 'fb-model',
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

  it('loopback lent : pas de bascule, on attend le modèle local', async () => {
    const urls: string[] = [];
    const bodies: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      urls.push(String(url));
      bodies.push(String((init as RequestInit | undefined)?.body ?? ''));
      if (urls.length === 1) return sseStream(150);
      return sseStream(0);
    });
    const f = agentOn('http://127.0.0.1:4310/v1');
    const events = await collect(f.agent, f.input);
    const finished = events.filter(
      (event) => event.type === EventType.RUN_FINISHED,
    );
    expect(finished).toHaveLength(1);
    expect(urls.filter((u) => u.endsWith('/chat/completions'))).toHaveLength(1);
    expect(bodies.join(' ')).not.toContain('fb-model');
  });

  it('distant lent : bascule conservée vers le modèle de repli', async () => {
    const bodies: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const body = String((init as RequestInit | undefined)?.body ?? '');
      bodies.push(body);
      if (bodies.length === 1) return sseStream(150);
      return sseStream(0);
    });
    const f = agentOn('https://llm.invalid/v1');
    const events = await collect(f.agent, f.input);
    expect(
      events.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    expect(bodies.length).toBeGreaterThanOrEqual(2);
    expect(bodies[1]).toContain('fb-model');
  });

  it('connexion refusée en loopback : RUN_ERROR FR, pas de blocage', async () => {
    const f = fixture('http://127.0.0.1:9/v1');
    const events = await collect(f.agent, f.input);
    const errors = events.filter(
      (event) => event.type === EventType.RUN_ERROR,
    ) as { message?: unknown }[];
    expect(errors.length).toBeGreaterThan(0);
    expect(String(errors[0].message)).toMatch(/modèle local/);
  });

  it('503 du loopback : message de chargement, pas d’accusation réseau', async () => {
    // Simule LiteLLM qui relaie un llama en (re)chargement : 503.
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('Loading model', { status: 503 }));
    try {
      const f = fixture('http://127.0.0.1:4310/v1');
      const events = await collect(f.agent, f.input);
      const errors = events.filter(
        (event) => event.type === EventType.RUN_ERROR,
      ) as { message?: unknown }[];
      expect(errors.length).toBeGreaterThan(0);
      expect(String(errors[0].message)).toMatch(/charge encore|minute/);
      expect(network).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});
