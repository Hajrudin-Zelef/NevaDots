import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { AuthStore } from '../src/server/auth-store.js';
import { Runner } from '../src/server/runner.js';
import type { Config } from '../src/server/research.js';
import { loginSession } from './auth-helpers.js';

const config: Config = { mode: 'sample', baseUrl: 'https://api.openai.com/v1' };
const closers: Array<{ close(): void }> = [];
afterEach(() => closers.splice(0).forEach((resource) => resource.close()));

function fixture() {
  const store = new Store(':memory:').forUser('owner');
  const auth = new AuthStore(':memory:');
  const runner = new Runner(store, config);
  const app = createApp({ store, runner, config, auth });
  closers.push(store, auth);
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

describe('routes /api/memories — provenance, secrets et isolation', () => {
  it('refuse un secret en création et en édition (fail-closed)', async () => {
    const { app, auth, store } = fixture();
    const cookie = await loginSession(app, auth);
    for (const text of [
      'ma clé est sk-abcdef123456',
      'password: hunter2',
      '4242 4242 4242 4242',
    ]) {
      const res = await app.request('/api/memories', json({ text }, cookie));
      expect(res.status).toBe(400);
    }
    expect(store.memories()).toHaveLength(0);

    const created = await app.request(
      '/api/memories',
      json({ text: 'Réponses courtes.' }, cookie),
    );
    expect(created.status).toBe(201);
    const memory = (await created.json()) as {
      id: string;
      source: string;
      origin: string;
      createdAt: number;
    };
    expect(memory).toMatchObject({
      source: 'manual',
      origin: 'settings',
    });
    expect(typeof memory.createdAt).toBe('number');
    const updated = await app.request(`/api/memories/${memory.id}`, {
      ...json({ text: 'ma clé est sk-abcdef123456' }, cookie),
      method: 'PUT',
    });
    expect(updated.status).toBe(400);
    expect(store.memories()[0].text).toBe('Réponses courtes.');
  });

  it('isole lecture, modification et suppression par compte', async () => {
    const { app, auth, store } = fixture();
    const owner = await loginSession(app, auth);
    const created = await app.request(
      '/api/memories',
      json({ text: 'Préférence du propriétaire.' }, owner),
    );
    const memory = (await created.json()) as { id: string };

    await auth.createUser('bob', 'a-strong-password', 'user', 'bob-id');
    const login = await app.request('/api/auth/login', {
      ...json({ username: 'bob', password: 'a-strong-password' }),
    });
    const cookie = login.headers
      .getSetCookie()
      .find((item) => item.startsWith('nevadots-session='))
      ?.split(';')[0] as string;
    const state = await app.request('/api/state', {
      headers: { Cookie: cookie },
    });
    expect(
      ((await state.json()) as { memories: unknown[] }).memories,
    ).toHaveLength(0);
    const attemptUpdate = await app.request(`/api/memories/${memory.id}`, {
      ...json({ text: 'Vol.' }, cookie),
      method: 'PUT',
    });
    expect(attemptUpdate.status).toBe(404);
    const attemptDelete = await app.request(`/api/memories/${memory.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(attemptDelete.status).toBe(404);
    expect(store.memories()).toHaveLength(1);
    expect(store.memories()[0].text).toBe('Préférence du propriétaire.');
  });
});
