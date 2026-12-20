import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { AuthStore } from '../src/server/auth-store.js';
import { Runner } from '../src/server/runner.js';
import { Platform } from '../src/server/platform.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import type { Config } from '../src/server/research.js';
import { loginSession } from './auth-helpers.js';

const config: Config = { mode: 'sample', baseUrl: 'https://api.openai.com/v1' };
const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function fixture() {
  const store = new Store(':memory:').forUser('owner');
  const auth = new AuthStore(':memory:');
  const runner = new Runner(store, config);
  const app = createApp({ store, runner, config, auth });
  closers.push(
    () => store.close(),
    () => auth.close(),
  );
  return { store, auth, app };
}

const json = (body: unknown, cookie?: string) => ({
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    ...(cookie ? { Cookie: cookie } : {}),
  },
  body: JSON.stringify(body),
});

const patch = (body: unknown, cookie: string) => ({
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', Cookie: cookie },
  body: JSON.stringify(body),
});

async function secondSession(
  app: ReturnType<typeof createApp>,
  auth: AuthStore,
  username: string,
  id: string,
) {
  await auth.createUser(username, 'a-strong-password', 'user', id);
  const res = await app.request(
    '/api/auth/login',
    json({ username, password: 'a-strong-password' }),
  );
  expect(res.status).toBe(200);
  return res.headers
    .getSetCookie()
    .find((item) => item.startsWith('nevadots-session='))!
    .split(';')[0];
}

describe('réglages mémoire — contrat compte', () => {
  it('expose des défauts indépendants et fusionne les mises à jour', () => {
    const store = new Store(':memory:').forUser('owner');
    closers.push(() => store.close());
    expect(store.settings()).toMatchObject({
      memoryAllowed: true,
      memoryAutoExtract: true,
      memoryInjectionEnabled: true,
    });
    const updated = store.updateSettings({ memoryAutoExtract: false });
    expect(updated.memoryAllowed).toBe(true);
    expect(updated.memoryAutoExtract).toBe(false);
    expect(updated.memoryInjectionEnabled).toBe(true);
    const again = store.updateSettings({ memoryInjectionEnabled: false });
    expect(again.memoryAllowed).toBe(true);
    expect(again.memoryAutoExtract).toBe(false);
    expect(again.memoryInjectionEnabled).toBe(false);
  });

  it('PATCH /api/settings accepte les deux nouveaux booléens et refuse les champs globaux', async () => {
    const { app, auth } = fixture();
    const cookie = await loginSession(app, auth);
    const omitted = await app.request(
      '/api/settings',
      patch({ memoryAutoExtract: false }, cookie),
    );
    expect(omitted.status).toBe(200);
    expect(await omitted.json()).toMatchObject({
      memoryAllowed: true,
      memoryAutoExtract: false,
      memoryInjectionEnabled: true,
    });
    const injection = await app.request(
      '/api/settings',
      patch({ memoryInjectionEnabled: false }, cookie),
    );
    expect(injection.status).toBe(200);
    expect(await injection.json()).toMatchObject({
      memoryAutoExtract: false,
      memoryInjectionEnabled: false,
    });
    for (const globalKey of [
      'memoryExtractionEnabled',
      'memoryExtractionAvailable',
    ]) {
      const forbidden = await app.request(
        '/api/settings',
        patch({ [globalKey]: false }, cookie),
      );
      expect(forbidden.status, globalKey).toBe(400);
    }
  });

  it('isole les réglages mémoire entre comptes', async () => {
    const { app, auth } = fixture();
    const owner = await loginSession(app, auth);
    await app.request(
      '/api/settings',
      patch({ memoryAutoExtract: false }, owner),
    );
    const bob = await secondSession(app, auth, 'bob', 'bob-id');
    const bobPatch = await app.request(
      '/api/settings',
      patch({ memoryInjectionEnabled: false }, bob),
    );
    expect(bobPatch.status).toBe(200);
    const bobState = (await (
      await app.request('/api/state', { headers: { Cookie: bob } })
    ).json()) as {
      settings: {
        memoryAllowed: boolean;
        memoryAutoExtract: boolean;
        memoryInjectionEnabled: boolean;
      };
    };
    expect(bobState.settings).toMatchObject({
      memoryAllowed: true,
      memoryAutoExtract: true,
      memoryInjectionEnabled: false,
    });
    const ownerState = (await (
      await app.request('/api/state', { headers: { Cookie: owner } })
    ).json()) as {
      settings: {
        memoryAutoExtract: boolean;
        memoryInjectionEnabled: boolean;
      };
    };
    expect(ownerState.settings).toMatchObject({
      memoryAutoExtract: false,
      memoryInjectionEnabled: true,
    });
  });

  it('expose memoryExtractionAvailable en lecture seule selon la configuration serveur', async () => {
    const plain = fixture();
    const cookie = await loginSession(plain.app, plain.auth);
    const plainState = (await (
      await plain.app.request('/api/state', { headers: { Cookie: cookie } })
    ).json()) as { memoryExtractionAvailable?: boolean };
    expect(plainState.memoryExtractionAvailable).toBe(false);

    const temp = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    const auth = new AuthStore(':memory:');
    const runner = new Runner(temp, config);
    const platform = new Platform(temp, workspace, {
      apiKey: 'fixture',
      model: 'fixture-model',
      baseUrl: 'https://unused.invalid/v1',
      runtimeUrl: '',
      voiceName: 'marin',
      slackUsers: [],
      memoryExtractionEnabled: true,
    });
    closers.push(
      () => temp.close(),
      () => workspace.close(),
      () => auth.close(),
      () => platform.stop(),
    );
    const app = createApp({ store: temp, runner, config, auth, platform });
    const session = await loginSession(app, auth);
    const enabled = (await (
      await app.request('/api/state', { headers: { Cookie: session } })
    ).json()) as { memoryExtractionAvailable?: boolean };
    expect(enabled.memoryExtractionAvailable).toBe(true);
  });

  it('désactiver memoryAllowed garde consultation, modification et suppression, mais bloque la création', async () => {
    const { app, auth, store } = fixture();
    const cookie = await loginSession(app, auth);
    const existing = store.saveMemory('Fait existant à conserver.');
    const disabled = await app.request(
      '/api/settings',
      patch({ memoryAllowed: false }, cookie),
    );
    expect(disabled.status).toBe(200);

    const state = (await (
      await app.request('/api/state', { headers: { Cookie: cookie } })
    ).json()) as { memories: Array<{ id: string; text: string }> };
    expect(state.memories.map((item) => item.text)).toContain(
      'Fait existant à conserver.',
    );

    const create = await app.request(
      '/api/memories',
      json({ text: 'Nouveau fait interdit.' }, cookie),
    );
    expect(create.status).toBe(403);
    expect(store.memories()).toHaveLength(1);

    const edit = await app.request(`/api/memories/${existing.id}`, {
      ...json({ text: 'Fait existant modifié.' }, cookie),
      method: 'PUT',
    });
    expect(edit.status).toBe(200);
    expect(store.memories()[0].text).toBe('Fait existant modifié.');

    const remove = await app.request(`/api/memories/${existing.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(remove.status).toBe(200);
    expect(store.memories()).toHaveLength(0);
  });
});

describe('réglages mémoire — application serveur', () => {
  it('le runner omet les mémoires de la recherche si l’injection est désactivée', async () => {
    const store = new Store(':memory:').forUser('owner');
    store.saveMemory('Préférence sensible au contexte.');
    store.updateSettings({ memoryInjectionEnabled: false });
    const task = store.createTask('Lire ce résumé');
    const runner = new Runner(store, { mode: 'sample', baseUrl: '' });
    closers.push(
      () => store.close(),
      () => runner.stop(),
    );
    await runner.tick();
    const result = store.detail(task.id)?.runs[0].result;
    expect(result?.text).not.toContain('Préférence sensible au contexte.');
  });
});
