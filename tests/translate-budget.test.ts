import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { AppVariables } from '../src/server/request-context.js';
import { workspaceRoutes } from '../src/server/workspace-routes.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type { Platform } from '../src/server/platform.js';
import type { VoiceService } from '../src/server/voice.js';
import type { UserLimits } from '../src/server/workspace.js';

const databases: Array<{ close(): void }> = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.TRANSLATE_MODEL;
  delete process.env.OPENROUTER_API_KEY;
  databases.splice(0).forEach((db) => db.close());
});

function harness(limits: UserLimits | undefined, userId = 'owner') {
  const store = new Store(':memory:');
  const workspace = new WorkspaceStore(
    ':memory:',
    null,
    limits ? { getUserRecord: () => limits } : undefined,
  );
  databases.push(store, workspace);
  const platform = {
    workspace,
    store,
    config: { databasePath: ':memory:' },
  } as unknown as Platform;
  const voice = {} as unknown as VoiceService;
  // Le middleware doit être enregistré AVANT les routes (Hono exécute
  // dans l'ordre d'enregistrement) : on monte sur une app parente.
  const app = new Hono<{ Variables: AppVariables }>();
  app.use('*', async (c, next) => {
    c.set('userId', userId);
    c.set('workspace', workspace.forUser(userId));
    await next();
  });
  app.route('/', workspaceRoutes(platform, voice));
  return { app, store: store.forUser(userId) };
}

const unlimited: UserLimits = {
  role: 'user',
  allowedProviders: null,
  allowedModels: null,
  monthlyLimitUsd: null,
  maxDots: null,
};

describe('POST /translate budgété (Dots-V4)', () => {
  it('quota dépassé → 403 sans appel provider', async () => {
    const { app } = harness({
      ...unlimited,
      monthlyLimitUsd: 0,
    });
    process.env.TRANSLATE_MODEL = 'test-model';
    process.env.OPENROUTER_API_KEY = 'k';
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}'));
    const res = await app.request('/translate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Bonjour', targetLang: 'en' }),
    });
    expect(res.status).toBe(403);
    expect(network).not.toHaveBeenCalled();
  });

  it('succès → traduction + usage comptabilisé', async () => {
    const { app, store } = harness(unlimited);
    process.env.TRANSLATE_MODEL = 'test-model';
    process.env.OPENROUTER_API_KEY = 'k';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Hello' } }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );
    const res = await app.request('/translate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Bonjour', targetLang: 'en' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      translation: 'Hello',
      model: 'test-model',
    });
    // Avant le correctif : aucun recordUsage ici (bypass budget).
    const summary = store.usageSummary();
    expect(summary.today.runs).toBe(1);
    expect(summary.today.promptTokens).toBe(10);
    expect(summary.today.completionTokens).toBe(2);
  });
});
