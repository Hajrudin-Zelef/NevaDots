import { afterEach, beforeEach, expect, it, vi } from 'vitest';
process.env.SECRETS_KEY ??= 'test-secrets-key';
import { WorkspaceStore } from '../src/server/workspace.js';
import { ConnectionService } from '../src/server/connections.js';
import { connectionRoutes } from '../src/server/connection-routes.js';
import { ExternalAccounts } from '../src/server/external-accounts.js';
import {
  EXTERNAL_APPROVAL_PREFIX,
  EXTERNAL_TOOL_NAME,
} from '../src/server/external-tools.js';
import { encryptSecret } from '../src/server/secrets.js';
import { mountScoped } from './scoped-mount.js';

// Écriture external_service_call : exécutée uniquement par la route
// d'approbation du propriétaire, avec les arguments stockés côté serveur.
const SECRET = 'test-secret-external-approval';
const closers: (() => void)[] = [];
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('{"id":42}'));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  closers.splice(0).forEach((close) => close());
});

function fixture() {
  const workspace = new WorkspaceStore(':memory:', 'owner');
  closers.push(() => workspace.close());
  workspace.ensureSeed();
  const dot = workspace.dots()[0];
  workspace.bindThread('thread', dot.id, 'Conversation');
  workspace.configSet(
    'external:github',
    JSON.stringify({
      fieldsCipher: encryptSecret(JSON.stringify({ token: 'ghp_x' }), SECRET),
      login: 'octo',
    }),
  );
  const accounts = new ExternalAccounts(workspace, SECRET);
  const routes = mountScoped(connectionRoutes(accounts), {
    userId: 'owner',
    workspace,
    connections: new ConnectionService(workspace.connections),
  });
  const request = (path: string, method = 'GET', body?: unknown) =>
    routes.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const approvalId = workspace.connections.createApproval({
    threadId: 'thread',
    dotId: dot.id,
    connectionId: `${EXTERNAL_APPROVAL_PREFIX}github`,
    tool: EXTERNAL_TOOL_NAME,
    arguments: {
      service: 'github',
      method: 'POST',
      path: '/repos/o/r/issues',
      body: { title: 'Bug' },
    },
  });
  return { workspace, request, approvalId };
}

it('montre la demande puis exécute une seule fois les arguments stockés', async () => {
  const { request, approvalId } = fixture();
  const pending = await request(
    `/conversations/thread/connection-approvals/${approvalId}`,
  );
  expect(await pending.json()).toMatchObject({
    connection: 'GitHub',
    title: 'POST /repos/o/r/issues',
  });
  expect(fetchMock).not.toHaveBeenCalled();
  const approve = (toolCallId: string) =>
    request('/conversations/thread/connection-actions', 'POST', {
      toolCallId,
      approvalId,
    });
  const first = await approve('tc1');
  expect(await first.json()).toMatchObject({
    isError: false,
    text: expect.stringContaining('"id":42'),
  });
  // Rejeu identique : reçu, pas de second appel ; autre appel : refusé.
  expect((await approve('tc1')).status).toBe(200);
  expect((await approve('tc2')).status).toBe(409);
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
  expect(String(url)).toBe('https://api.github.com/repos/o/r/issues');
  expect(init.method).toBe('POST');
  expect(init.body).toBe(JSON.stringify({ title: 'Bug' }));
});

it("refuse si le compte externe n'est plus connecté", async () => {
  const { workspace, request, approvalId } = fixture();
  workspace.configDelete('external:github');
  const res = await request(
    '/conversations/thread/connection-actions',
    'POST',
    {
      toolCallId: 'tc1',
      approvalId,
    },
  );
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("refuse l'approbation depuis une autre conversation", async () => {
  const { workspace, request, approvalId } = fixture();
  workspace.bindThread('other', workspace.dots()[0].id, 'Autre');
  const res = await request('/conversations/other/connection-actions', 'POST', {
    toolCallId: 'tc1',
    approvalId,
  });
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('un échec amont termine le reçu (jamais bloqué « running »)', async () => {
  const { request, approvalId } = fixture();
  fetchMock.mockResolvedValueOnce(
    new Response('detail secret', { status: 500 }),
  );
  const res = await request(
    '/conversations/thread/connection-actions',
    'POST',
    {
      toolCallId: 'tc1',
      approvalId,
    },
  );
  const body = (await res.json()) as { isError: boolean; text: string };
  expect(body.isError).toBe(true);
  expect(body.text).not.toContain('detail secret');
  const receipt = await request('/conversations/thread/connection-actions/tc1');
  expect(await receipt.json()).toMatchObject({ status: 'done' });
});
