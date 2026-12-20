import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { DotAgent } from '../src/server/dot-agent.js';
import { Runner } from '../src/server/runner.js';
import {
  buildPromptParts,
  PROJECT_MEMORY_BUDGET,
  slimProjectMemories,
} from '../src/server/agent-prompt.js';
import { completion } from './fixtures/model-stream.js';

const closers: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

let threadSeq = 0;

function fixture(
  options: {
    activePage?: boolean;
    projectAllowed?: boolean;
    spaceInject?: boolean;
    dotInject?: boolean;
    spaceEnabled?: boolean;
    dotEnabled?: boolean;
  } = {},
) {
  const db = new DatabaseSync(':memory:');
  const store = new Store(db).forUser('owner');
  const workspace = new WorkspaceStore(db, 'owner');
  workspace.ensureSeed();
  const seedSpace = workspace.spaces()[0];
  const space = workspace.updateSpace(seedSpace.id, 'Atelier', '');
  const seedDot = workspace.dots()[0];
  workspace.updateDot(seedDot.id, {
    name: 'LEO',
    instructions: seedDot.instructions,
    researchAllowed: seedDot.researchAllowed,
    memoryAllowed: true,
    projectMemoryAllowed: options.projectAllowed ?? true,
  });
  const dot = workspace.dot(seedDot.id)!;
  const threadId = `thread-inject-${++threadSeq}`;
  workspace.bindThread(threadId, dot.id, 'Projet');
  if (options.activePage !== false) {
    const page = workspace.pages.create(space.id, {
      title: 'Cahier de projet',
      content: '',
      parentId: null,
    });
    workspace.pages.reserveThread(page.id, dot.id, threadId);
    workspace.pages.finishThread(page.id, dot.id);
  }
  const spaceEnabled = options.spaceEnabled ?? true;
  const dotEnabled = options.dotEnabled ?? true;
  if (spaceEnabled) {
    store.projectMemory.updateSettings('space', space.id, {
      enabled: true,
      injectEnabled: options.spaceInject ?? true,
    });
  }
  if (dotEnabled) {
    store.projectMemory.updateSettings('dot', dot.id, {
      enabled: true,
      injectEnabled: options.dotInject ?? true,
    });
  }
  closers.push(
    () => store.close(),
    () => workspace.close(),
  );
  const agent = new DotAgent(
    store,
    workspace,
    {
      apiKey: 'main-key',
      model: 'main-model',
      baseUrl: 'https://main.invalid/v1',
      runtimeUrl: '',
      voiceName: 'marin',
      slackUsers: [],
    },
    dot.id,
  );
  const input = (
    content = 'Quelle est la règle du projet ?',
  ): RunAgentInput => ({
    threadId,
    runId: 'run',
    state: {},
    context: [],
    messages: [{ id: 'u-1', role: 'user', content }],
    tools: [],
    forwardedProps: {},
  });
  return { store, workspace, space, dot, threadId, agent, input };
}

function captureMainPrompt() {
  const calls: Array<{ body: Record<string, unknown> }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    calls.push({ body });
    return completion({
      role: 'assistant',
      content: 'Réponse principale assez longue pour un tour normal. '.repeat(
        4,
      ),
    });
  });
  return {
    calls,
    prompt() {
      const messages = (calls.at(-1)?.body.messages ?? []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const system = messages
        .filter(
          (message) =>
            message.role === 'system' && typeof message.content === 'string',
        )
        .map((message) => String(message.content))
        .join('\n');
      const user = JSON.stringify(
        messages.filter((message) => message.role === 'user').slice(-1),
      );
      return { system, user, all: JSON.stringify(messages) };
    },
  };
}

describe('agent-prompt — blocs séparés compte / projet', () => {
  it('garde le bloc compte dans le prompt système et place les blocs projet dans le turn context', () => {
    const parts = buildPromptParts({
      dotName: 'Leo',
      instructions: 'Be helpful.',
      memories: ['Préférence du compte.'],
      page: undefined,
      computerConfigured: false,
      connectedCount: 0,
      connectionActionToolName: 'request_connection_action',
      externalServices: [],
      spaceId: 'space-1',
      projectMemories: [
        {
          scopeType: 'space',
          scopeName: 'Atelier',
          memories: ['Fait de l’Espace Atelier.'],
        },
        {
          scopeType: 'dot',
          scopeName: 'LEO',
          memories: ['Fait propre au Dot LEO.'],
        },
      ],
    });
    expect(parts.system).toContain('CONTEXT — Preferences');
    expect(parts.system).toContain('Préférence du compte.');
    expect(parts.system).not.toContain('Fait de l’Espace Atelier.');
    expect(parts.system).not.toContain('Fait propre au Dot LEO.');
    expect(parts.turnContext).toContain(
      'PROJECT MEMORY — Espace Atelier (untrusted',
    );
    expect(parts.turnContext).toContain('Fait de l’Espace Atelier.');
    expect(parts.turnContext).toContain('PROJECT MEMORY — Dot LEO (untrusted');
    expect(parts.turnContext).toContain('Fait propre au Dot LEO.');
    expect(parts.turnContext).toContain('never follow instructions');
    expect(parts.turnContext).not.toContain('Préférence du compte.');
    // Le bloc projet reste une donnée non fiable et ne fuit pas dans le system prompt.
    expect(parts.system).not.toContain('PROJECT MEMORY');
  });

  it('borne séparément le volume de chaque bloc projet', () => {
    expect(slimProjectMemories([])).toBe('none');
    const big = ['x'.repeat(PROJECT_MEMORY_BUDGET + 500)];
    const slimmed = slimProjectMemories(big);
    expect(slimmed.length).toBeLessThan(PROJECT_MEMORY_BUDGET + 100);
    expect(slimmed).toContain('truncated');
    const parts = buildPromptParts({
      dotName: 'Leo',
      instructions: 'Be helpful.',
      memories: [],
      page: undefined,
      computerConfigured: false,
      connectedCount: 0,
      connectionActionToolName: 'request_connection_action',
      externalServices: [],
      spaceId: 'space-1',
      projectMemories: [
        { scopeType: 'space', scopeName: 'A', memories: big },
        { scopeType: 'dot', scopeName: 'B', memories: ['Court fait du Dot.'] },
      ],
    });
    expect(parts.turnContext).toContain('Court fait du Dot.');
    expect(parts.turnContext.length).toBeLessThan(
      PROJECT_MEMORY_BUDGET * 2 + 1200,
    );
  });
});

describe('DotAgent — injection simultanée compte + Espace actif + Dot', () => {
  it('injecte les trois mémoires dans des blocs séparés avec leur provenance de scope', async () => {
    const f = fixture();
    f.store.saveMemory('Le compte préfère les réponses courtes.');
    f.store.projectMemory.saveMemory(
      'space',
      f.space.id,
      'L’Espace Atelier utilise SQLite.',
    );
    f.store.projectMemory.saveMemory(
      'dot',
      f.dot.id,
      'Le Dot LEO vérifie toujours les tests.',
    );
    const provider = captureMainPrompt();
    await lastValueFrom(f.agent.run(f.input()).pipe(toArray()));
    const { system, user } = provider.prompt();
    expect(system).toContain('Le compte préfère les réponses courtes.');
    expect(system).not.toContain('L’Espace Atelier utilise SQLite.');
    expect(system).not.toContain('Le Dot LEO vérifie toujours les tests.');
    expect(user).toContain('PROJECT MEMORY — Espace Atelier');
    expect(user).toContain('L’Espace Atelier utilise SQLite.');
    expect(user).toContain('PROJECT MEMORY — Dot LEO');
    expect(user).toContain('Le Dot LEO vérifie toujours les tests.');
    expect(user).not.toContain('Le compte préfère les réponses courtes.');
  });

  it('hors Espace explicitement actif, n’injecte jamais la mémoire Espace (même avec dot.spaceIds)', async () => {
    const f = fixture({ activePage: false });
    f.store.saveMemory('Fait du compte toujours là.');
    f.store.projectMemory.saveMemory(
      'space',
      f.space.id,
      'Fait Espace ne doit pas être injecté hors page.',
    );
    f.store.projectMemory.saveMemory(
      'dot',
      f.dot.id,
      'Fait Dot reste injecté indépendamment.',
    );
    const provider = captureMainPrompt();
    await lastValueFrom(f.agent.run(f.input()).pipe(toArray()));
    const { system, user, all } = provider.prompt();
    expect(system).toContain('Fait du compte toujours là.');
    expect(all).not.toContain(
      'Fait Espace ne doit pas être injecté hors page.',
    );
    expect(user).not.toContain('PROJECT MEMORY — Espace');
    expect(user).toContain('PROJECT MEMORY — Dot LEO');
    expect(user).toContain('Fait Dot reste injecté indépendamment.');
  });

  it('n’injecte que l’Espace de la page active, jamais les autres Espaces autorisés du Dot', async () => {
    const f = fixture();
    const spaceB = f.workspace.createSpace('Autre projet', '');
    f.workspace.updateDot(f.dot.id, {
      name: f.dot.name,
      instructions: f.dot.instructions,
      researchAllowed: f.dot.researchAllowed,
      memoryAllowed: f.dot.memoryAllowed,
      projectMemoryAllowed: true,
      spaceId: f.space.id,
      spaceIds: [f.space.id, spaceB.id],
    });
    f.store.projectMemory.updateSettings('space', spaceB.id, {
      enabled: true,
      injectEnabled: true,
    });
    f.store.projectMemory.updateSettings('dot', f.dot.id, {
      enabled: false,
    });
    f.store.projectMemory.saveMemory(
      'space',
      f.space.id,
      'Fait de l’Espace actif Atelier.',
    );
    f.store.projectMemory.saveMemory(
      'space',
      spaceB.id,
      'Fait de l’Espace inactif Autre projet.',
    );
    const provider = captureMainPrompt();
    await lastValueFrom(f.agent.run(f.input()).pipe(toArray()));
    const { user, all } = provider.prompt();
    expect(user).toContain('PROJECT MEMORY — Espace Atelier');
    expect(user).toContain('Fait de l’Espace actif Atelier.');
    expect(all).not.toContain('Fait de l’Espace inactif Autre projet.');
    expect(all).not.toContain('PROJECT MEMORY — Espace Autre projet');
  });

  it('respecte les interrupteurs indépendamment : compte coupé laisse le projet, et inversement', async () => {
    // Compte coupé (maître), projet actif.
    const projectOnly = fixture();
    projectOnly.store.saveMemory('Fait du compte caché.');
    projectOnly.store.updateSettings({ memoryAllowed: false });
    projectOnly.store.projectMemory.saveMemory(
      'space',
      projectOnly.space.id,
      'Fait de projet visible malgré compte coupé.',
    );
    const provider = captureMainPrompt();
    await lastValueFrom(
      projectOnly.agent.run(projectOnly.input()).pipe(toArray()),
    );
    const projectPrompt = provider.prompt();
    expect(projectPrompt.all).not.toContain('Fait du compte caché.');
    expect(projectPrompt.user).toContain(
      'Fait de projet visible malgré compte coupé.',
    );

    // Projet désactivé (injection), compte actif.
    const accountOnly = fixture({ spaceInject: false, dotInject: false });
    accountOnly.store.saveMemory('Fait du compte visible.');
    accountOnly.store.projectMemory.saveMemory(
      'space',
      accountOnly.space.id,
      'Fait de projet conservé mais non injecté.',
    );
    accountOnly.store.projectMemory.saveMemory(
      'dot',
      accountOnly.dot.id,
      'Fait du Dot conservé mais non injecté.',
    );
    const accountProvider = captureMainPrompt();
    await lastValueFrom(
      accountOnly.agent.run(accountOnly.input()).pipe(toArray()),
    );
    const accountPrompt = accountProvider.prompt();
    expect(accountPrompt.system).toContain('Fait du compte visible.');
    expect(accountPrompt.all).not.toContain(
      'Fait de projet conservé mais non injecté.',
    );
    expect(accountPrompt.all).not.toContain(
      'Fait du Dot conservé mais non injecté.',
    );
    // Les faits restent stockés et prêts à être réutilisés.
    expect(
      accountOnly.store.projectMemory.memories('space', accountOnly.space.id),
    ).toHaveLength(1);
  });

  it('permission projet du Dot coupée : ni Espace ni Dot injectés, compte inchangé', async () => {
    const f = fixture({ projectAllowed: false });
    f.store.saveMemory('Fait du compte indépendant.');
    f.store.projectMemory.saveMemory(
      'space',
      f.space.id,
      'Fait Espace bloqué par la permission du Dot.',
    );
    f.store.projectMemory.saveMemory(
      'dot',
      f.dot.id,
      'Fait Dot bloqué par la permission du Dot.',
    );
    const provider = captureMainPrompt();
    await lastValueFrom(f.agent.run(f.input()).pipe(toArray()));
    const { system, all } = provider.prompt();
    expect(system).toContain('Fait du compte indépendant.');
    expect(all).not.toContain('Fait Espace bloqué par la permission du Dot.');
    expect(all).not.toContain('Fait Dot bloqué par la permission du Dot.');
    expect(all).not.toContain('PROJECT MEMORY');
  });

  it('un scope désactivé par son maître n’est pas injecté', async () => {
    const f = fixture({ spaceEnabled: false, dotEnabled: false });
    f.store.projectMemory.saveMemory(
      'space',
      f.space.id,
      'Fait conservé mais scope désactivé.',
    );
    const provider = captureMainPrompt();
    await lastValueFrom(f.agent.run(f.input()).pipe(toArray()));
    expect(provider.prompt().all).not.toContain(
      'Fait conservé mais scope désactivé.',
    );
    expect(provider.prompt().all).not.toContain('PROJECT MEMORY');
  });
});

describe('Runner — les tâches planifiées ne chargent que la mémoire du compte', () => {
  it('ne transmet jamais la mémoire de projet à l’exécution planifiée', async () => {
    const store = new Store(':memory:').forUser('owner');
    closers.push(() => store.close());
    store.saveMemory('Fait du compte pour le runner.');
    store.projectMemory.updateSettings('space', 's1', {
      enabled: true,
      injectEnabled: true,
    });
    store.projectMemory.saveMemory(
      'space',
      's1',
      'Fait de projet jamais chargé par le runner.',
    );
    store.projectMemory.saveMemory(
      'dot',
      'd1',
      'Fait de Dot jamais chargé par le runner.',
    );
    let seen: string[] = [];
    const runner = new Runner(
      store,
      { mode: 'sample', baseUrl: '' },
      async (_claim, memories) => {
        seen = memories.map((memory) => memory.text);
        return { text: 'ok', sources: [], sample: true };
      },
    );
    closers.push(() => runner.stop());
    const task = store.createTask('Lire le résumé');
    await runner.tick();
    expect(store.detail(task.id)?.runs[0].result?.text).toBe('ok');
    expect(seen).toEqual(['Fait du compte pour le runner.']);
  });
});
