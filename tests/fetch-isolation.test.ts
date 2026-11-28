import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventType, type RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { DotAgent, __fetchIsolation } from '../src/server/dot-agent.js';
import { completion } from './fixtures/model-stream.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type { PlatformConfig } from '../src/server/platform-config.js';

const databases: Array<{ close(): void }> = [];
afterEach(() => {
  vi.restoreAllMocks();
  databases.splice(0).forEach((db) => db.close());
});

function fixture(baseUrl: string) {
  const store = new Store(':memory:').forUser('owner');
  const workspace = new WorkspaceStore(':memory:', 'owner');
  workspace.ensureSeed();
  databases.push(store, workspace);
  const dot = workspace.dots()[0];
  workspace.bindThread(`thread-${baseUrl}`, dot.id, 'Iso');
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
    threadId: `thread-${baseUrl}`,
    runId: 'run',
    state: {},
    messages: [{ id: 'user-1', role: 'user', content: 'Bonjour.' }],
    tools: [],
    context: [],
  };
  return { agent, input };
}

describe('isolation fetch des runs concurrents (Dots-V4)', () => {
  it('le répartiteur route chaque contexte vers son propre wrapper', async () => {
    const root = vi.fn(async () => new Response('root', { status: 200 }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(root);
    __fetchIsolation.ensureDispatcher();
    const implA = vi.fn(async () => new Response('A', { status: 200 }));
    const implB = vi.fn(async () => new Response('B', { status: 200 }));
    const seen: string[] = [];
    const call = (impl: typeof fetch, label: string) =>
      __fetchIsolation.storage.run(impl, async () => {
        // Entrelacement : cède la main pour forcer l'imbrication.
        await Promise.resolve();
        const res = await globalThis.fetch('https://x.invalid/');
        seen.push(`${label}:${await res.text()}`);
        await Promise.resolve();
        const res2 = await globalThis.fetch('https://x.invalid/');
        seen.push(`${label}:${await res2.text()}`);
      });
    await Promise.all([call(implA, 'A'), call(implB, 'B')]);
    expect(seen.filter((s) => s.startsWith('A:'))).toEqual(['A:A', 'A:A']);
    expect(seen.filter((s) => s.startsWith('B:'))).toEqual(['B:B', 'B:B']);
    // Hors contexte : la racine (mock) est utilisée, jamais un wrapper.
    await globalThis.fetch('https://x.invalid/');
    expect(root).toHaveBeenCalledTimes(1);
  });

  it('deux tours agents concurrents finissent chacun sur leur modèle', async () => {
    const a = fixture('https://modele-a.invalid/v1');
    const b = fixture('https://modele-b.invalid/v1');
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      urls.push(String(url));
      return completion({ role: 'assistant', content: 'ok' });
    });
    const [eventsA, eventsB] = await Promise.all([
      lastValueFrom(a.agent.run(a.input).pipe(toArray())),
      lastValueFrom(b.agent.run(b.input).pipe(toArray())),
    ]);
    expect(
      eventsA.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    expect(
      eventsB.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    expect(urls).toContain('https://modele-a.invalid/v1/chat/completions');
    expect(urls).toContain('https://modele-b.invalid/v1/chat/completions');
    // Le global reste le répartiteur stable (pas un wrapper de run) : un
    // troisième tour fonctionne sans résidu du précédent.
    const c = fixture('https://modele-c.invalid/v1');
    const eventsC = await lastValueFrom(c.agent.run(c.input).pipe(toArray()));
    expect(
      eventsC.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    expect(urls).toContain('https://modele-c.invalid/v1/chat/completions');
  });
});
