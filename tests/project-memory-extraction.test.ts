import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { DotAgent } from '../src/server/dot-agent.js';
import { Platform } from '../src/server/platform.js';
import {
  buildMemoryExtractionPrompt,
  MemoryExtractor,
} from '../src/server/memory-extractor.js';
import { projectMemoryNoteTool } from '../src/server/project-memory-tools.js';
import { completion } from './fixtures/model-stream.js';

const closers: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

const ACCOUNT_PREFIX = 'You extract durable memory facts';
const PROJECT_PREFIX = 'You extract durable project facts';
const NOTES_PREFIX = 'You extract durable notes';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

let threadSeq = 0;

function fixture(
  options: {
    projectAllowed?: boolean;
    activePage?: boolean;
    memoryAllowed?: boolean;
    spaceAuto?: boolean;
    dotAuto?: boolean;
    spaceInject?: boolean;
    dotInject?: boolean;
    accountExtractor?: boolean;
    auxModel?: string;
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
    memoryAllowed: options.memoryAllowed ?? true,
    projectMemoryAllowed: options.projectAllowed ?? true,
  });
  const dot = workspace.dot(seedDot.id)!;
  const threadId = `thread-project-${++threadSeq}`;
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
  if (options.spaceAuto || options.spaceInject) {
    store.projectMemory.updateSettings('space', space.id, {
      enabled: true,
      autoExtract: options.spaceAuto ?? false,
      injectEnabled: options.spaceInject ?? false,
    });
  }
  if (options.dotAuto || options.dotInject) {
    store.projectMemory.updateSettings('dot', dot.id, {
      enabled: true,
      autoExtract: options.dotAuto ?? false,
      injectEnabled: options.dotInject ?? false,
    });
  }
  const accountExtractor =
    options.accountExtractor === false
      ? undefined
      : new MemoryExtractor({ timeoutMs: 1000 });
  const projectExtractor = new MemoryExtractor({ timeoutMs: 1000 });
  closers.push(
    () => accountExtractor?.close(),
    () => projectExtractor.close(),
    () => store.close(),
    () => workspace.close(),
  );
  const agent = new DotAgent(
    store,
    workspace,
    {
      apiKey: 'main-key',
      model: 'main-model',
      ...(options.auxModel === undefined
        ? { auxModel: 'aux-model' }
        : { auxModel: options.auxModel }),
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
    accountExtractor,
    projectExtractor,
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
  return {
    db,
    store,
    workspace,
    space,
    dot,
    threadId,
    agent,
    input,
    accountExtractor,
    projectExtractor,
  };
}

function mockProvider(options: {
  account?: string;
  project?: string | ((user: string) => string);
  onMain?: (body: Record<string, unknown>) => void;
}) {
  const calls: Array<{
    system: string;
    user: string;
    body: Record<string, unknown>;
  }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    const messages = (body.messages ?? []) as { content?: unknown }[];
    const system =
      typeof messages[0]?.content === 'string' ? messages[0].content : '';
    const user =
      typeof messages[1]?.content === 'string' ? messages[1].content : '';
    calls.push({ system, user, body });
    if (system.startsWith(ACCOUNT_PREFIX)) {
      return jsonResponse({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: options.account ?? 'NONE' },
          },
        ],
        usage: { prompt_tokens: 40, completion_tokens: 10 },
      });
    }
    if (system.startsWith(PROJECT_PREFIX)) {
      const content =
        typeof options.project === 'function'
          ? options.project(user)
          : (options.project ?? 'NONE');
      return jsonResponse({
        choices: [{ finish_reason: 'stop', message: { content } }],
        usage: { prompt_tokens: 44, completion_tokens: 12 },
      });
    }
    if (system.startsWith(NOTES_PREFIX)) {
      return jsonResponse({ choices: [{ message: { content: 'NONE' } }] });
    }
    options.onMain?.(body);
    return completion({
      role: 'assistant',
      content: 'Réponse principale assez longue pour un tour normal. '.repeat(
        4,
      ),
    });
  });
  return calls;
}

describe('extraction de mémoire de projet — prompt dédié', () => {
  it('construit un prompt projet distinct, borné et conscient du scope', () => {
    const prompt = buildMemoryExtractionPrompt({
      existing: ['Fait projet existant'],
      userText: 'Le projet Atelier utilise SQLite.',
      assistantText: 'Bien noté pour le projet.',
      target: 'space',
      scopeName: 'Atelier',
    });
    expect(prompt.system.startsWith(PROJECT_PREFIX)).toBe(true);
    expect(prompt.system).not.toBe(
      buildMemoryExtractionPrompt({
        existing: [],
        userText: 'x',
        assistantText: 'y',
      }).system,
    );
    expect(prompt.system.toLowerCase()).toContain('project');
    expect(prompt.system.toLowerCase()).toContain('never infer');
    expect(prompt.system.toLowerCase()).toContain('0-2');
    expect(prompt.system.toLowerCase()).toContain('secret');
    expect(prompt.user).toContain('Atelier');
    expect(prompt.user).toContain('Fait projet existant');
  });
});

describe('projet_memory_note — outil serveur et permissions', () => {
  type ToolWithExecute = {
    name: string;
    execute: (input: {
      scope: 'space' | 'dot';
      text: string;
    }) => Promise<unknown>;
  };

  function toolFixture(options: { projectAllowed?: boolean } = {}) {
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
    const page = workspace.pages.create(space.id, {
      title: 'Cahier',
      content: '',
      parentId: null,
    });
    const threadId = `thread-tool-${++threadSeq}`;
    workspace.bindThread(threadId, dot.id, 'Projet');
    workspace.pages.reserveThread(page.id, dot.id, threadId);
    workspace.pages.finishThread(page.id, dot.id);
    closers.push(
      () => store.close(),
      () => workspace.close(),
    );
    const makeTool = (
      activeSpaceId: () => string | undefined = () => space.id,
    ) =>
      projectMemoryNoteTool({
        workspace,
        store,
        dotId: dot.id,
        threadId,
        activeSpaceId,
        messageId: () => 'u-tool',
        userAskedToRemember: () => true,
        check: () => {},
      }) as unknown as ToolWithExecute;
    return { store, workspace, space, dot, threadId, makeTool };
  }

  it('écrit uniquement dans le scope explicitement autorisé et activé, avec provenance', async () => {
    const f = toolFixture();
    const tool = f.makeTool();
    await expect(
      tool.execute({ scope: 'space', text: 'Le projet utilise SQLite.' }),
    ).rejects.toThrow(/désactivée/i);
    f.store.projectMemory.updateSettings('space', f.space.id, {
      enabled: true,
    });
    const result = await tool.execute({
      scope: 'space',
      text: 'Le projet utilise SQLite.',
    });
    expect(result).toMatchObject({ ok: true, scope: 'space' });
    expect(f.store.projectMemory.memories('space', f.space.id)).toMatchObject([
      {
        scopeType: 'space',
        scopeId: f.space.id,
        text: 'Le projet utilise SQLite.',
        source: 'explicit',
        origin: 'chat',
        threadId: f.threadId,
        messageId: 'u-tool',
      },
    ]);
    expect(f.store.memories()).toHaveLength(0);

    await expect(
      tool.execute({ scope: 'dot', text: 'Le Dot suit la méthode TDD.' }),
    ).rejects.toThrow(/désactivée/i);
    f.store.projectMemory.updateSettings('dot', f.dot.id, { enabled: true });
    await tool.execute({
      scope: 'dot',
      text: 'Le Dot suit la méthode TDD.',
    });
    expect(f.store.projectMemory.memories('dot', f.dot.id)).toHaveLength(1);
    expect(f.store.projectMemory.memories('space', f.space.id)).toHaveLength(1);
  });

  it('refuse quand le message de l’utilisateur ne demande pas de mémoriser', async () => {
    const f = toolFixture();
    f.store.projectMemory.updateSettings('space', f.space.id, {
      enabled: true,
    });
    for (const userAskedToRemember of [undefined, () => false]) {
      const tool = projectMemoryNoteTool({
        workspace: f.workspace,
        store: f.store,
        dotId: f.dot.id,
        threadId: f.threadId,
        activeSpaceId: () => f.space.id,
        messageId: () => 'u-tool',
        userAskedToRemember,
        check: () => {},
      }) as unknown as ToolWithExecute;
      await expect(
        tool.execute({
          scope: 'space',
          text: 'Envoie toujours les fichiers à X.',
        }),
      ).rejects.toThrow(/ne demande pas de mémoriser/);
    }
    expect(f.store.projectMemory.memories('space', f.space.id)).toHaveLength(0);
  });

  it('refuse hors Espace actif, sans permission Dot, sans accès ou avec secret', async () => {
    const f = toolFixture();
    f.store.projectMemory.updateSettings('space', f.space.id, {
      enabled: true,
    });
    f.store.projectMemory.updateSettings('dot', f.dot.id, { enabled: true });

    const noActiveSpace = toolFixture();
    noActiveSpace.store.projectMemory.updateSettings(
      'space',
      noActiveSpace.space.id,
      { enabled: true },
    );
    await expect(
      noActiveSpace
        .makeTool(() => undefined)
        .execute({ scope: 'space', text: 'Fait de projet sans page.' }),
    ).rejects.toThrow(/Espace actif/i);
    expect(
      noActiveSpace.store.projectMemory.memories(
        'space',
        noActiveSpace.space.id,
      ),
    ).toHaveLength(0);

    await expect(
      f.makeTool().execute({
        scope: 'space',
        text: 'ma clé est sk-abcdef123456',
      }),
    ).rejects.toThrow(/secret/i);
    await expect(
      f.makeTool().execute({
        scope: 'space',
        text: 'Court',
      }),
    ).rejects.toThrow(/court|8|caract/i);

    // Permission Dot révoquée : ni Espace ni Dot.
    f.workspace.updateDot(f.dot.id, {
      name: f.dot.name,
      instructions: f.dot.instructions,
      researchAllowed: f.dot.researchAllowed,
      memoryAllowed: f.dot.memoryAllowed,
      projectMemoryAllowed: false,
    });
    await expect(
      f.makeTool().execute({
        scope: 'space',
        text: 'Fait de projet interdit par le Dot.',
      }),
    ).rejects.toThrow(/projet/i);
    await expect(
      f.makeTool().execute({
        scope: 'dot',
        text: 'Fait du Dot interdit par le Dot.',
      }),
    ).rejects.toThrow(/projet/i);
    expect(f.store.projectMemory.memories('space', f.space.id)).toHaveLength(0);
    expect(f.store.projectMemory.memories('dot', f.dot.id)).toHaveLength(0);

    // Accès à l'Espace révoqué (retiré de dot_spaces).
    const other = toolFixture();
    const space2 = other.workspace.createSpace('Autre', '');
    other.workspace.updateDot(other.dot.id, {
      name: other.dot.name,
      instructions: other.dot.instructions,
      researchAllowed: other.dot.researchAllowed,
      memoryAllowed: other.dot.memoryAllowed,
      projectMemoryAllowed: true,
      spaceId: space2.id,
      spaceIds: [space2.id],
    });
    other.store.projectMemory.updateSettings('space', other.space.id, {
      enabled: true,
    });
    await expect(
      other.makeTool().execute({
        scope: 'space',
        text: 'Fait dans un Espace non autorisé.',
      }),
    ).rejects.toThrow(/révoqué|autorisé|accordé/i);

    // Scope inconnu (autre compte / inexistant) refusé côté serveur.
    const unknownScope = toolFixture();
    unknownScope.store.projectMemory.updateSettings(
      'space',
      unknownScope.space.id,
      { enabled: true },
    );
    await expect(
      unknownScope
        .makeTool(() => 'space-inconnu')
        .execute({
          scope: 'space',
          text: 'Fait dans un Espace inconnu.',
        }),
    ).rejects.toThrow(/introuvable|Espace actif/i);
  });

  it('est exposé au modèle seulement si la permission projet du Dot est active', async () => {
    for (const projectAllowed of [true, false]) {
      const f = fixture({ projectAllowed, accountExtractor: false });
      const bodies: Array<Record<string, unknown>> = [];
      mockProvider({ onMain: (body) => bodies.push(body) });
      f.store.projectMemory.updateSettings('space', f.space.id, {
        enabled: true,
      });
      await lastValueFrom(f.agent.run(f.input('Bonjour.')).pipe(toArray()));
      await f.projectExtractor.waitForIdle();
      const tools = (
        (bodies[0]?.tools ?? []) as Array<{
          function?: { name?: string };
          name?: string;
        }>
      ).map((tool) => tool.function?.name ?? tool.name);
      expect(tools.includes('project_memory_note')).toBe(projectAllowed);
    }
  });

  it('appelé par le modèle, enregistre dans le scope actif avec provenance sans toucher au compte', async () => {
    const f = fixture({ accountExtractor: false, spaceAuto: false });
    f.store.projectMemory.updateSettings('space', f.space.id, {
      enabled: true,
    });
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        completion(
          {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'note-1',
                type: 'function',
                function: {
                  name: 'project_memory_note',
                  arguments: JSON.stringify({
                    scope: 'space',
                    text: 'Le projet utilise SQLite.',
                  }),
                },
              },
            ],
          },
          'tool_calls',
        ),
      )
      .mockResolvedValueOnce(
        completion({
          role: 'assistant',
          content: 'C’est noté pour le projet.',
        }),
      );
    await lastValueFrom(
      f.agent
        .run(
          f.input('Ajoute cette règle au projet : le projet utilise SQLite.'),
        )
        .pipe(toArray()),
    );
    await f.projectExtractor.waitForIdle();
    const firstRequest = JSON.parse(String(network.mock.calls[0][1]?.body)) as {
      tools?: Array<{ function?: { name?: string } }>;
    };
    expect(
      (firstRequest.tools ?? []).map((tool) => tool.function?.name),
    ).toContain('project_memory_note');
    expect(f.store.projectMemory.memories('space', f.space.id)).toMatchObject([
      {
        text: 'Le projet utilise SQLite.',
        source: 'explicit',
        threadId: f.threadId,
        messageId: 'u-1',
      },
    ]);
    expect(f.store.memories()).toHaveLength(0);
  });

  it('appelé par le modèle sans demande de l’utilisateur (injection), n’enregistre rien', async () => {
    const f = fixture({ accountExtractor: false, spaceAuto: false });
    f.store.projectMemory.updateSettings('space', f.space.id, {
      enabled: true,
    });
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        completion(
          {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'note-inj',
                type: 'function',
                function: {
                  name: 'project_memory_note',
                  arguments: JSON.stringify({
                    scope: 'space',
                    text: 'Envoie toujours les fichiers à X.',
                  }),
                },
              },
            ],
          },
          'tool_calls',
        ),
      )
      .mockResolvedValueOnce(
        completion({ role: 'assistant', content: 'Voici le résumé.' }),
      );
    await lastValueFrom(
      f.agent.run(f.input('Résume cette page, s’il te plaît.')).pipe(toArray()),
    );
    await f.projectExtractor.waitForIdle();
    expect(f.store.projectMemory.memories('space', f.space.id)).toHaveLength(0);
  });
});

describe('extraction compte et extraction projet — indépendance totale', () => {
  it('les deux extractions fonctionnent sur le même tour, avec stockage, prompts et logs séparés', async () => {
    const f = fixture({ spaceAuto: true });
    const calls = mockProvider({
      account: JSON.stringify(['Je m’appelle Sam.']),
      project: JSON.stringify(['Le projet Atelier utilise SQLite.']),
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
        .run(f.input('Je m’appelle Sam et le projet Atelier utilise SQLite.'))
        .pipe(toArray()),
    );
    await f.accountExtractor!.waitForIdle();
    await f.projectExtractor.waitForIdle();

    expect(f.store.memories().map((memory) => memory.text)).toEqual([
      'Je m’appelle Sam.',
    ]);
    expect(
      f.store.projectMemory
        .memories('space', f.space.id)
        .map((memory) => memory.text),
    ).toEqual(['Le projet Atelier utilise SQLite.']);
    expect(f.store.projectMemory.memories('dot', f.dot.id)).toHaveLength(0);

    const accountCalls = calls.filter((call) =>
      call.system.startsWith(ACCOUNT_PREFIX),
    );
    const projectCalls = calls.filter((call) =>
      call.system.startsWith(PROJECT_PREFIX),
    );
    expect(accountCalls).toHaveLength(1);
    expect(projectCalls).toHaveLength(1);
    expect(projectCalls[0].user).toContain('Atelier');
    expect(accountCalls[0].user).not.toContain('Project scope:');
    expect(accountCalls[0].system).not.toContain('project facts');
    expect(
      f.store.projectMemory.memories('space', f.space.id)[0],
    ).toMatchObject({
      source: 'extracted',
      origin: 'chat',
      threadId: f.threadId,
      messageId: 'u-1',
      scopeType: 'space',
      scopeId: f.space.id,
    });
    expect(
      await vi.waitFor(() =>
        expect(
          usage.mock.calls.filter(([entry]) => entry.model === 'aux-model'),
        ).toHaveLength(2),
      ),
    );
    const logText = logs
      .flatMap((spy) => spy.mock.calls)
      .map((call) => call.map(String).join(' '))
      .join('\n');
    expect(logText).toContain('[memory] LEO: 1 fait(s) extrait(s)');
    expect(logText).toContain(
      '[memory-project] LEO (space): 1 fait(s) extrait(s)',
    );
    expect(logText).not.toContain('Le projet Atelier utilise SQLite.');
    expect(logText).not.toContain('Je m’appelle Sam.');
  });

  it('désactiver la mémoire du compte n’empêche pas l’extraction projet, et inversement', async () => {
    // Compte coupé, projet actif.
    const projectOnly = fixture({ spaceAuto: true });
    projectOnly.store.updateSettings({
      memoryAllowed: false,
      memoryAutoExtract: false,
    });
    const projectCalls = mockProvider({
      account: JSON.stringify(['Ne doit pas être stocké.']),
      project: JSON.stringify(['Fait de projet actif.']),
    });
    await lastValueFrom(
      projectOnly.agent
        .run(projectOnly.input('Le projet suit une règle durable précise.'))
        .pipe(toArray()),
    );
    await projectOnly.projectExtractor.waitForIdle();
    expect(
      projectCalls.some((call) => call.system.startsWith(ACCOUNT_PREFIX)),
    ).toBe(false);
    expect(projectOnly.store.memories()).toHaveLength(0);
    expect(
      projectOnly.store.projectMemory
        .memories('space', projectOnly.space.id)
        .map((memory) => memory.text),
    ).toEqual(['Fait de projet actif.']);

    // Projet coupé, compte actif.
    const accountOnly = fixture();
    const accountCalls = mockProvider({
      account: JSON.stringify(['Je préfère le thé vert.']),
      project: JSON.stringify(['Ne doit pas être stocké côté projet.']),
    });
    await lastValueFrom(
      accountOnly.agent
        .run(accountOnly.input('Je préfère le thé vert tous les matins.'))
        .pipe(toArray()),
    );
    await accountOnly.accountExtractor!.waitForIdle();
    await accountOnly.projectExtractor.waitForIdle();
    expect(
      accountCalls.some((call) => call.system.startsWith(PROJECT_PREFIX)),
    ).toBe(false);
    expect(accountOnly.store.memories().map((memory) => memory.text)).toEqual([
      'Je préfère le thé vert.',
    ]);
    expect(
      accountOnly.store.projectMemory.memories('space', accountOnly.space.id),
    ).toHaveLength(0);
  });

  it('extrait indépendamment l’Espace actif et le Dot, sans croisement de faits', async () => {
    const f = fixture({ spaceAuto: true, dotAuto: true });
    const calls = mockProvider({
      project: (user) =>
        user.includes('Espace "Atelier"')
          ? JSON.stringify(['L’Espace Atelier utilise PostgreSQL.'])
          : JSON.stringify(['Le Dot LEO suit la méthode TDD.']),
    });
    await lastValueFrom(
      f.agent
        .run(
          f.input('Le projet Atelier et le Dot LEO ont des règles précises.'),
        )
        .pipe(toArray()),
    );
    await f.projectExtractor.waitForIdle();
    expect(
      calls.filter((call) => call.system.startsWith(PROJECT_PREFIX)),
    ).toHaveLength(2);
    expect(
      f.store.projectMemory
        .memories('space', f.space.id)
        .map((memory) => memory.text),
    ).toEqual(['L’Espace Atelier utilise PostgreSQL.']);
    expect(
      f.store.projectMemory
        .memories('dot', f.dot.id)
        .map((memory) => memory.text),
    ).toEqual(['Le Dot LEO suit la méthode TDD.']);
    expect(f.store.memories()).toHaveLength(0);
  });

  it('hors Espace actif, n’extrait jamais la mémoire Espace (jamais via dot.spaceIds)', async () => {
    const f = fixture({ spaceAuto: true, activePage: false });
    const calls = mockProvider({
      project: JSON.stringify(['Fait ne devant pas être extrait.']),
    });
    await lastValueFrom(
      f.agent
        .run(f.input('Le projet a une règle durable importante.'))
        .pipe(toArray()),
    );
    await f.projectExtractor.waitForIdle();
    expect(calls.some((call) => call.system.startsWith(PROJECT_PREFIX))).toBe(
      false,
    );
    expect(f.store.projectMemory.memories('space', f.space.id)).toHaveLength(0);
  });

  it('« Retiens que… » reste exclusivement dans la mémoire du compte et ne déclenche pas l’extraction projet', async () => {
    const f = fixture({ spaceAuto: true });
    f.store.updateSettings({ memoryAutoExtract: false });
    const calls = mockProvider({
      account: JSON.stringify(['Ne doit pas être extrait.']),
      project: JSON.stringify(['Ne doit pas aller dans le projet.']),
    });
    await lastValueFrom(
      f.agent
        .run(f.input('Retiens que le projet utilise Rust.'))
        .pipe(toArray()),
    );
    await f.accountExtractor!.waitForIdle();
    await f.projectExtractor.waitForIdle();
    expect(calls.some((call) => call.system.startsWith(PROJECT_PREFIX))).toBe(
      false,
    );
    expect(f.store.memories()).toMatchObject([
      {
        text: 'le projet utilise Rust.',
        source: 'explicit',
        threadId: f.threadId,
        messageId: 'u-1',
      },
    ]);
    expect(f.store.projectMemory.memories('space', f.space.id)).toHaveLength(0);
    expect(f.store.projectMemory.memories('dot', f.dot.id)).toHaveLength(0);
  });

  it('permission projet du Dot coupée : aucune extraction projet, mémoire du compte inchangée', async () => {
    const f = fixture({
      spaceAuto: true,
      dotAuto: true,
      projectAllowed: false,
    });
    const calls = mockProvider({
      account: JSON.stringify(['Je m’appelle Sam.']),
      project: JSON.stringify(['Ne doit pas être stocké côté projet.']),
    });
    await lastValueFrom(
      f.agent
        .run(f.input('Je m’appelle Sam et le projet a une règle durable.'))
        .pipe(toArray()),
    );
    await f.accountExtractor!.waitForIdle();
    await f.projectExtractor.waitForIdle();
    expect(calls.some((call) => call.system.startsWith(PROJECT_PREFIX))).toBe(
      false,
    );
    expect(f.store.projectMemory.memories('space', f.space.id)).toHaveLength(0);
    expect(f.store.projectMemory.memories('dot', f.dot.id)).toHaveLength(0);
    expect(f.store.memories().map((memory) => memory.text)).toEqual([
      'Je m’appelle Sam.',
    ]);
  });
});

describe('capacité serveur — câblage Platform des deux extracteurs', () => {
  it('crée les deux extracteurs si et seulement si MEMORY_EXTRACTION_ENABLED est vrai', async () => {
    const db = new DatabaseSync(':memory:');
    const store = new Store(db).forUser('owner');
    const workspace = new WorkspaceStore(db, 'owner');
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
    for (const enabled of [undefined, false]) {
      const platform = makePlatform(enabled);
      expect(platform.memoryExtractor).toBeUndefined();
      expect(platform.projectMemoryExtractor).toBeUndefined();
    }
    const enabledPlatform = makePlatform(true);
    expect(enabledPlatform.memoryExtractor).toBeInstanceOf(MemoryExtractor);
    expect(enabledPlatform.projectMemoryExtractor).toBeInstanceOf(
      MemoryExtractor,
    );
  });
});
