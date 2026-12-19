import { afterEach, expect, it } from 'vitest';
process.env.SECRETS_KEY ??= 'test-secrets-key';
import { WorkspaceStore } from '../src/server/workspace.js';
import { ConnectionService } from '../src/server/connections.js';

// Multi-comptes : un compte Utilisateur ne peut pas monter un MCP loopback
// (SSRF vers les services locaux de l'hôte) ; l'Admin le peut toujours.
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

function workspaceFor(role: 'admin' | 'user') {
  const root = new WorkspaceStore(':memory:', null, {
    getUserRecord: () => ({
      role,
      allowedProviders: null,
      allowedModels: null,
      monthlyLimitUsd: null,
      maxDots: null,
    }),
  });
  closers.push(() => root.close());
  const workspace = root.forUser('u1');
  workspace.ensureSeed();
  return workspace;
}

it('WorkspaceStore.isAdmin suit le rôle du compte', () => {
  expect(workspaceFor('admin').isAdmin()).toBe(true);
  expect(workspaceFor('user').isAdmin()).toBe(false);
  const legacy = new WorkspaceStore(':memory:', 'owner');
  closers.push(() => legacy.close());
  expect(legacy.isAdmin()).toBe(true);
});

it('compte Utilisateur : MCP loopback refusé avant toute connexion', async () => {
  const workspace = workspaceFor('user');
  let transports = 0;
  const service = new ConnectionService(
    workspace.connections,
    () => {
      transports++;
      throw new Error('should not connect');
    },
    1000,
    () => workspace.isAdmin(),
  );
  await expect(
    service.add(workspace.dots()[0].id, {
      name: 'local',
      url: 'http://127.0.0.1:4312/mcp',
    }),
  ).rejects.toThrow('blocked');
  expect(transports).toBe(0);
});
