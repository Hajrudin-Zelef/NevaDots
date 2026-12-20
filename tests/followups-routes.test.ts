import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { Runner } from '../src/server/runner.js';
import { createApp } from '../src/server/app.js';
import { AuthStore } from '../src/server/auth-store.js';
import { buildProviders } from '../src/server/providers.js';
import type { PlatformConfig } from '../src/server/platform-config.js';
import { loginSession } from './auth-helpers.js';

const closers: Array<{ close(): void }> = [];
afterEach(() => {
  closers.splice(0).forEach((db) => db.close());
});

async function fixture() {
  const store = new Store(':memory:').forUser('owner');
  const ws = new WorkspaceStore(':memory:', 'owner');
  const auth = new AuthStore(':memory:');
  closers.push(store, ws, auth);
  const config = { mode: 'live' as const, baseUrl: 'https://example.com' };
  const providers = buildProviders({
    DEEPSEEK_API_KEY: 'ds',
    DEEPSEEK_MODELS: 'deepseek-chat',
  });
  const platform = new Platform(store, ws, {
    baseUrl: config.baseUrl,
    voiceName: 'marin',
    slackUsers: [],
    runtimeUrl: '',
    providers,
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
  const dot = ws.createDot(space.id, 'LEO', 'Aide-moi', true, true);
  ws.bindThread('thread-1', dot.id, 'Kimi');
  const setEnabled = (enabled: boolean) => {
    (
      platform.config as PlatformConfig & { followUpsEnabled?: boolean }
    ).followUpsEnabled = enabled;
  };
  const call = (url: string, withCookie = true) =>
    app.request(url, {
      method: 'GET',
      headers: withCookie ? { Cookie: cookie } : {},
    });
  return { ws, dot, app, auth, platform, setEnabled, call, cookie };
}

describe('GET /api/conversations/:id/followups', () => {
  it('refuse sans session (401)', async () => {
    const { call } = await fixture();
    const res = await call(
      '/api/conversations/thread-1/followups?after=m1',
      false,
    );
    expect(res.status).toBe(401);
  });

  it('valide les paramètres (400) et la conversation (404)', async () => {
    const { call, setEnabled } = await fixture();
    setEnabled(true);
    expect((await call('/api/conversations/thread-1/followups')).status).toBe(
      400,
    );
    expect(
      (await call(`/api/conversations/${'x'.repeat(201)}/followups?after=m1`))
        .status,
    ).toBe(400);
    expect(
      (
        await call(
          `/api/conversations/thread-1/followups?after=${'x'.repeat(201)}`,
        )
      ).status,
    ).toBe(400);
    expect(
      (await call('/api/conversations/unknown/followups?after=m1')).status,
    ).toBe(404);
  });

  it('ne laisse pas un autre compte lire les suggestions', async () => {
    const { call, ws, dot, auth, app, setEnabled } = await fixture();
    setEnabled(true);
    // Compte bob avec sa propre conversation.
    const bobUser = await auth.createUser(
      'bob',
      'a-strong-password',
      'user',
      'bob-user',
    );
    void bobUser;
    const bobWs = ws.forUser('bob-user');
    const bobSpace = bobWs.createSpace('Bob', '');
    const bobDot = bobWs.createDot(
      bobSpace.id,
      'BobDot',
      'Aide-moi',
      true,
      true,
    );
    bobWs.bindThread('bob-thread', bobDot.id, 'Secret');
    const bobCookie = await loginSession(app, auth, 'bob', 'a-strong-password');
    // Bob voit son propre fil.
    const own = await app.request(
      '/api/conversations/bob-thread/followups?after=m1',
      { headers: { Cookie: bobCookie } },
    );
    expect(own.status).toBe(200);
    // alice ne voit pas le fil de bob via son cookie
    expect(
      (await call('/api/conversations/bob-thread/followups?after=m1')).status,
    ).toBe(404);
    // ... et bob ne lit pas les suggestions d'alice.
    ws.setThreadFollowUps('thread-1', 'm1', ['Question privée assez longue ?']);
    const bobOnAlice = await app.request(
      '/api/conversations/thread-1/followups?after=m1',
      { headers: { Cookie: bobCookie } },
    );
    expect(bobOnAlice.status).toBe(404);
    void dot;
  });

  it('renvoie les suggestions stockées et l’état enabled', async () => {
    const { call, ws, setEnabled } = await fixture();
    setEnabled(true);
    const suggestions = [
      'Combien de GPU faut-il ?',
      'Quelle quantisation choisir ?',
    ];
    ws.setThreadFollowUps('thread-1', 'm1', suggestions);
    const res = await call('/api/conversations/thread-1/followups?after=m1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ suggestions, enabled: true });
    const wrong = await call(
      '/api/conversations/thread-1/followups?after=other',
    );
    expect(await wrong.json()).toEqual({ suggestions: [], enabled: true });
  });

  it('renvoie enabled:false et aucune suggestion quand le suivi est coupé', async () => {
    const { call, ws, setEnabled } = await fixture();
    ws.setThreadFollowUps('thread-1', 'm1', [
      'Question stockée assez longue ?',
    ]);
    setEnabled(false);
    const res = await call('/api/conversations/thread-1/followups?after=m1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ suggestions: [], enabled: false });
  });
});
