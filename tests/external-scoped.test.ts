import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventType, type RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { DotAgent } from '../src/server/dot-agent.js';
import { ExternalAccounts } from '../src/server/external-accounts.js';
import { externalAccountTools } from '../src/server/external-tools.js';
import { encryptSecret } from '../src/server/secrets.js';
import { completion } from './fixtures/model-stream.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type { PlatformConfig } from '../src/server/platform-config.js';

const TEST_SECRET = 'dots-v4-test-secret-external-scoped';

const databases: Array<{ close(): void }> = [];
afterEach(() => {
  vi.restoreAllMocks();
  databases.splice(0).forEach((db) => db.close());
});

/** Graine un compte connecté SANS validation réseau (champ chiffré direct). */
function seed(
  workspace: WorkspaceStore,
  id: string,
  values: Record<string, string>,
  login = 'owner@gmail.com',
) {
  workspace.configSet(
    `external:${id}`,
    JSON.stringify({
      fieldsCipher: encryptSecret(JSON.stringify(values), TEST_SECRET),
      login,
    }),
  );
}

function rootAccounts(): ExternalAccounts {
  const root = new WorkspaceStore(':memory:');
  databases.push(root);
  return new ExternalAccounts(root, TEST_SECRET);
}

describe('comptes externes portés (Dots-V4)', () => {
  it("l'instance globale vide n'expose aucun service appelable", () => {
    const accounts = rootAccounts();
    expect(accounts.callableServices()).toEqual([]);
    expect(
      externalAccountTools(accounts, () => {}, new AbortController().signal),
    ).toEqual([]);
  });

  it('forUser isole les comptes par propriétaire', () => {
    const accounts = rootAccounts();
    const root = (accounts as unknown as { store: WorkspaceStore }).store;
    const wsA = root.forUser('alice');
    const wsB = root.forUser('bob');
    seed(wsA, 'gmail', { token: 'ya29.alice' }, 'alice@gmail.com');
    const scopedA = accounts.forUser(wsA);
    const scopedB = accounts.forUser(wsB);
    expect(scopedA.callableServices()).toEqual([
      { id: 'gmail', name: 'Gmail' },
    ]);
    expect(scopedB.callableServices()).toEqual([]);
    expect(
      externalAccountTools(scopedA, () => {}, new AbortController().signal),
    ).toHaveLength(1);
    expect(
      externalAccountTools(scopedB, () => {}, new AbortController().signal),
    ).toEqual([]);
  });

  it("l'agent voit le compte Gmail de son propriétaire et l'appelle", async () => {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    databases.push(store, workspace);
    seed(workspace, 'gmail', { token: 'ya29.owner' }, 'owner@gmail.com');
    let dot = workspace.dots()[0];
    workspace.updateDot(dot.id, {
      name: dot.name,
      instructions: dot.instructions,
      researchAllowed: dot.researchAllowed,
      memoryAllowed: dot.memoryAllowed,
    });
    dot = workspace.dot(dot.id)!;
    workspace.bindThread('thread', dot.id, 'Mail');
    const config: PlatformConfig = {
      apiKey: 'fixture',
      model: 'custom-model',
      baseUrl: 'https://unused.invalid/v1',
      runtimeUrl: '',
      voiceName: 'marin',
      slackUsers: [],
      externalAccounts: rootAccounts(),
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
      messages: [{ id: 'user-1', role: 'user', content: 'Liste mes mails.' }],
      tools: [],
      context: [],
    };
    const gmailUrls: string[] = [];
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url, init) => {
        const href = String(url);
        if (href.startsWith('https://gmail.googleapis.com/')) {
          gmailUrls.push(href);
          // Le token du propriétaire est injecté côté serveur.
          expect((init as RequestInit | undefined)?.headers).toMatchObject({
            Authorization: 'Bearer ya29.owner',
          });
          return new Response(JSON.stringify({ messages: [] }), {
            headers: { 'content-type': 'application/json' },
          });
        }
        return completion({ role: 'assistant', content: 'Zéro mail.' });
      });
    // Premier tour modèle : appelle l'outil ; le mock HTTP répond ; le
    // deuxième tour modèle conclut. On force l'appel d'outil au 1er tour.
    network.mockImplementationOnce(async (url, init) => {
      const href = String(url);
      if (href.endsWith('/chat/completions')) {
        return completion(
          {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'call-gmail',
                type: 'function',
                function: {
                  name: 'external_service_call',
                  arguments: JSON.stringify({
                    service: 'gmail',
                    method: 'GET',
                    path: '/users/me/messages',
                  }),
                },
              },
            ],
          },
          'tool_calls',
        );
      }
      const hrefInner = String(url);
      if (hrefInner.startsWith('https://gmail.googleapis.com/')) {
        gmailUrls.push(hrefInner);
        expect((init as RequestInit | undefined)?.headers).toMatchObject({
          Authorization: 'Bearer ya29.owner',
        });
        return new Response(JSON.stringify({ messages: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return completion({ role: 'assistant', content: 'Zéro mail.' });
    });
    const events = await lastValueFrom(agent.run(input).pipe(toArray()));
    expect(
      events.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    // Avant le correctif : l'agent lisait l'instance globale vide → aucun
    // appel Gmail possible. Après : le compte du propriétaire est appelé.
    expect(gmailUrls).toEqual([
      'https://gmail.googleapis.com/gmail/v1/users/me/messages',
    ]);
  });

  it("l'agent ne voit pas le compte d'un autre propriétaire", async () => {
    const store = new Store(':memory:').forUser('owner');
    const root = new WorkspaceStore(':memory:');
    const workspace = root.forUser('owner');
    workspace.ensureSeed();
    databases.push(store, root);
    // Compte connecté chez bob uniquement.
    seed(root.forUser('bob'), 'gmail', { token: 'ya29.bob' }, 'bob@gmail.com');
    const dot = workspace.dots()[0];
    workspace.bindThread('thread', dot.id, 'Mail');
    const config: PlatformConfig = {
      apiKey: 'fixture',
      model: 'custom-model',
      baseUrl: 'https://unused.invalid/v1',
      runtimeUrl: '',
      voiceName: 'marin',
      slackUsers: [],
      externalAccounts: new ExternalAccounts(root, TEST_SECRET),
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
      messages: [{ id: 'user-1', role: 'user', content: 'Liste mes mails.' }],
      tools: [],
      context: [],
    };
    const gmailUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const href = String(url);
      if (href.startsWith('https://gmail.googleapis.com/')) {
        gmailUrls.push(href);
        return new Response('{}', {
          headers: { 'content-type': 'application/json' },
        });
      }
      return completion({ role: 'assistant', content: 'Pas de compte.' });
    });
    const events = await lastValueFrom(agent.run(input).pipe(toArray()));
    expect(
      events.filter((event) => event.type === EventType.RUN_FINISHED),
    ).toHaveLength(1);
    expect(gmailUrls).toEqual([]);
  });
});
