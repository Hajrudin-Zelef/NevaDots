import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { EventType, type RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { priceForModel, estimateCostUsd } from '../src/shared/pricing';
import { buildProviders, findProvider } from '../src/server/providers';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { Runner } from '../src/server/runner.js';
import { createApp } from '../src/server/app.js';
import { AuthStore } from '../src/server/auth-store.js';
import { DotAgent, resolveEffectiveTools } from '../src/server/dot-agent.js';
import { ToolGroupState } from '../src/server/tool-groups.js';
import { buildSystemPrompt } from '../src/server/agent-prompt';
import { completion } from './fixtures/model-stream.js';
import { loginSession } from './auth-helpers.js';
import { Composer } from '../src/client/Composer';

const cleanup: Array<{ close(): void }> = [];
afterEach(() => {
  vi.restoreAllMocks();
  cleanup.splice(0).forEach((db) => db.close());
});

describe('rebranchement local LFM (slot :8080)', () => {
  it('tarife l’alias lfm à [0, 0], insensible à la casse', () => {
    expect(priceForModel('lfm3-1.7b-q5_k_m')).toEqual([0, 0]);
    expect(priceForModel('LFM3-1.7B-Q5_K_M')).toEqual([0, 0]);
    expect(estimateCostUsd('lfm3-1.7b-q5_k_m', 1000, 500)).toBe(0);
  });

  it('garde le provider direct llamacpp avec le repli lfm', () => {
    const providers = buildProviders({});
    const llamacpp = findProvider(providers, 'llamacpp');
    expect(llamacpp?.baseUrl).toBe('http://127.0.0.1:8080/v1');
    expect(llamacpp?.models).toEqual(['lfm3-1.7b-q5_k_m']);
  });
});

describe('toggle outils (séparation chat / coding)', () => {
  it('resolveEffectiveTools : fail-open true, ET logique sinon', () => {
    expect(resolveEffectiveTools(undefined, true)).toBe(true);
    expect(resolveEffectiveTools(true, true)).toBe(true);
    expect(resolveEffectiveTools(false, true)).toBe(false);
    expect(resolveEffectiveTools(false, false)).toBe(false);
    expect(resolveEffectiveTools(true, false)).toBe(false);
  });

  it('setDotToolsEnabled persiste le flag par Dot (défaut true)', () => {
    const ws = new WorkspaceStore(':memory:', 'owner');
    cleanup.push(ws);
    const space = ws.createSpace('Atelier', '');
    const dot = ws.createDot(space.id, 'Scout', 'Aide-moi', true, true);
    // Dots existants : défaut true (fail-open, sans migration cassante).
    expect(dot.toolsEnabled ?? true).toBe(true);
    expect(ws.setDotToolsEnabled(dot.id, false).toolsEnabled).toBe(false);
    expect(ws.dot(dot.id)?.toolsEnabled).toBe(false);
    expect(ws.setDotToolsEnabled(dot.id, true).toolsEnabled).toBe(true);
    expect(() => ws.setDotToolsEnabled('missing', true)).toThrow();
  });

  it('PUT /dots/:id/tools valide et persiste (400/404/200, erreurs FR)', async () => {
    const store = new Store(':memory:').forUser('owner');
    const ws = new WorkspaceStore(':memory:', 'owner');
    const auth = new AuthStore(':memory:');
    cleanup.push(store, ws, auth);
    const config = { mode: 'live' as const, baseUrl: 'https://example.com' };
    const platform = new Platform(store, ws, {
      baseUrl: config.baseUrl,
      voiceName: 'marin',
      slackUsers: [],
      runtimeUrl: '',
    });
    const app = createApp({
      store,
      runner: new Runner(store, config),
      config,
      platform,
      auth,
    });
    const cookie = await loginSession(app, auth);
    const space = ws.createSpace('Atelier', '');
    const dot = ws.createDot(space.id, 'Scout', 'Aide-moi', true, true);
    const api = (url: string, init?: RequestInit) =>
      app.request(url, {
        ...init,
        headers: {
          ...((init?.headers as Record<string, string> | undefined) ?? {}),
          Cookie: cookie,
        },
      });
    const bad = await api(`/api/dots/${dot.id}/tools`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowed: 'oui' }),
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()) as { error: string }).toMatchObject({
      error: expect.stringMatching(/outil/i),
    });
    const missing = await api('/api/dots/missing/tools', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowed: false }),
    });
    expect(missing.status).toBe(404);
    const off = await api(`/api/dots/${dot.id}/tools`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowed: false }),
    });
    expect(off.status).toBe(200);
    expect(((await off.json()) as { toolsEnabled: boolean }).toolsEnabled).toBe(
      false,
    );
    expect(ws.dot(dot.id)?.toolsEnabled).toBe(false);
  });
});

function agentFixture(toolsEnabled?: boolean) {
  const store = new Store(':memory:').forUser('owner');
  const workspace = new WorkspaceStore(':memory:', 'owner');
  workspace.ensureSeed();
  cleanup.push(store, workspace);
  let dot = workspace.dots()[0];
  if (toolsEnabled !== undefined)
    dot = workspace.setDotToolsEnabled(dot.id, toolsEnabled);
  workspace.bindThread('thread', dot.id, 'TanStack');
  const agent = new DotAgent(
    store,
    workspace,
    {
      apiKey: 'fixture',
      model: 'custom-model',
      baseUrl: 'https://unused.invalid/v1',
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
    new ToolGroupState(),
  );
  const input: RunAgentInput = {
    threadId: 'thread',
    runId: 'run',
    state: undefined,
    context: [],
    messages: [{ id: 'user', role: 'user', content: 'Bonjour.' }],
    tools: [],
    forwardedProps: {},
  };
  return { agent, input };
}

describe('dot-agent : outils coupés quand le toggle est OFF', () => {
  it('OFF : aucun outil exposé, pas de load_tools', async () => {
    const f = agentFixture(false);
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(completion({ role: 'assistant', content: 'ok' }));
    const events = await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    expect(events.some((event) => event.type === EventType.RUN_FINISHED)).toBe(
      true,
    );
    const request = JSON.parse(String(network.mock.calls[0][1]?.body)) as {
      tools?: Array<{ function?: { name?: string } }>;
    };
    expect(request.tools ?? []).toEqual([]);
  });

  it('ON (défaut) : comportement inchangé, load_tools présent', async () => {
    const f = agentFixture();
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(completion({ role: 'assistant', content: 'ok' }));
    await lastValueFrom(f.agent.run(f.input).pipe(toArray()));
    const request = JSON.parse(String(network.mock.calls[0][1]?.body)) as {
      tools?: Array<{ function?: { name?: string } }>;
    };
    const names = (request.tools ?? []).map((tool) => tool.function?.name);
    expect(names).toContain('load_tools');
  });

  it('prompt : toolsAvailable false quand le toggle est OFF', () => {
    const off = buildSystemPrompt({
      dotName: 'Leo',
      instructions: 'Be helpful.',
      memories: [],
      page: undefined,
      computerConfigured: false,
      connectedCount: 0,
      connectionActionToolName: 'request_connection_action',
      externalServices: [],
      spaceId: 'space-1',
      toolsAvailable: resolveEffectiveTools(false, true),
      lazyToolGroups: resolveEffectiveTools(false, true) ? ['research'] : [],
    });
    expect(off).toContain('No tools are available for this model');
    expect(off).not.toContain('load_tools');
  });
});

describe('composer : interrupteur outils de coding (Wrench)', () => {
  function renderToolsToggle(toolsOn?: boolean, onToggleTools?: () => void) {
    return renderToStaticMarkup(
      createElement(Composer, {
        text: '',
        onTextChange: () => {},
        placeholder: 'Écrire',
        inputAriaLabel: 'Composer',
        canSubmitOnEnter: true,
        onSubmit: () => {},
        submitDisabled: false,
        submitTitle: 'Envoyer',
        submitAriaLabel: 'Envoyer',
        sourceOpen: false,
        onToggleSource: () => {},
        source: '',
        onSourceChange: () => {},
        menuOpen: false,
        onToggleMenu: () => {},
        menu: null,
        dotId: 'd1',
        modelValue: '',
        modelOptions: { default: null, providers: [] },
        defaultModelLabel: null,
        onModelSaved: () => Promise.resolve(),
        onModelError: () => {},
        reasoningEffort: 'none',
        onSetReasoningEffort: () => {},
        toolsOn,
        onToggleTools,
        note: null,
      }),
    );
  }

  it('affiche l’état activé en français', () => {
    const html = renderToolsToggle(true, () => {});
    expect(html).toContain('Outils de coding activés');
    expect(html).toContain('aria-pressed="true"');
  });

  it('affiche l’état désactivé en français', () => {
    const html = renderToolsToggle(false, () => {});
    expect(html).toContain('Outils de coding désactivés');
    expect(html).toContain('aria-pressed="false"');
  });

  it('masque l’interrupteur quand le parent ne le fournit pas', () => {
    const html = renderToolsToggle(undefined, undefined);
    expect(html).not.toContain('Outils de coding');
  });
});
