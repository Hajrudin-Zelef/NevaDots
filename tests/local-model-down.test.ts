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

describe('panne du modèle local (Dots-V4)', () => {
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
