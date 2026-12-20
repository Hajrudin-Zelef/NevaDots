import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { Runner } from '../src/server/runner.js';
import { AuthStore } from '../src/server/auth-store.js';
import { loginSession } from './auth-helpers.js';

const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function fixture() {
  const db = new DatabaseSync(':memory:');
  const store = new Store(db).forUser('owner');
  const ws = new WorkspaceStore(db, 'owner');
  ws.ensureSeed();
  const auth = new AuthStore(':memory:');
  const config = { mode: 'live' as const, baseUrl: 'https://example.com' };
  const platform = new Platform(store, ws, {
    baseUrl: config.baseUrl,
    voiceName: 'marin',
    slackUsers: [],
    runtimeUrl: '',
    apiKey: 'fixture',
    model: 'fixture-model',
  });
  const app = createApp({
    store,
    runner: new Runner(store, config),
    config,
    platform,
    auth,
  });
  closers.push(
    () => platform.stop(),
    () => auth.close(),
    () => store.close(),
    () => ws.close(),
  );
  const cookie = await loginSession(app, auth);
  const api = (url: string, init?: RequestInit) =>
    app.request(url, {
      ...init,
      headers: {
        ...((init?.headers as Record<string, string> | undefined) ?? {}),
        Cookie: cookie,
      },
    });
  const send = (url: string, method: string, body: unknown) =>
    api(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { db, store, ws, auth, app, api, send, cookie };
}

async function bobSession(app: ReturnType<typeof createApp>, auth: AuthStore) {
  await auth.createUser('bob', 'a-strong-password', 'user', 'bob-id');
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'bob', password: 'a-strong-password' }),
  });
  return res.headers
    .getSetCookie()
    .find((item) => item.startsWith('nevadots-session='))!
    .split(';')[0];
}

type MemoryBody = {
  id: string;
  scopeType: string;
  scopeId: string;
  text: string;
  source: string;
  origin: string;
};

describe('routes mémoire de projet — CRUD et réglages par scope', () => {
  it('gère la mémoire d’un Espace : défauts off, 403 à l’ajout, réglages partiels stricts, éditions et effacement', async () => {
    const { store, ws, send, api } = await fixture();
    const space = ws.createSpace('Atelier', '');
    const base = `/api/spaces/${space.id}/memory`;

    const initial = await api(base);
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({
      settings: { enabled: false, autoExtract: false, injectEnabled: false },
      memories: [],
    });

    const blocked = await send(base, 'POST', {
      text: 'Le projet utilise SQLite.',
    });
    expect(blocked.status).toBe(403);
    expect(store.projectMemory.memories('space', space.id)).toHaveLength(0);

    for (const forbidden of [
      { memoryAllowed: true },
      { memoryExtractionEnabled: false },
      { enabled: 'oui' },
    ]) {
      const res = await send(`${base}/settings`, 'PATCH', forbidden);
      expect(res.status, JSON.stringify(forbidden)).toBe(400);
    }
    const enable = await send(`${base}/settings`, 'PATCH', { enabled: true });
    expect(enable.status).toBe(200);
    expect(await enable.json()).toEqual({
      enabled: true,
      autoExtract: false,
      injectEnabled: false,
    });
    const extract = await send(`${base}/settings`, 'PATCH', {
      autoExtract: true,
    });
    expect(await extract.json()).toEqual({
      enabled: true,
      autoExtract: true,
      injectEnabled: false,
    });

    const secret = await send(base, 'POST', {
      text: 'password: hunter2',
    });
    expect(secret.status).toBe(400);
    expect(store.projectMemory.memories('space', space.id)).toHaveLength(0);

    const created = await send(base, 'POST', {
      text: 'Le projet utilise SQLite.',
    });
    expect(created.status).toBe(201);
    const memory = (await created.json()) as MemoryBody;
    expect(memory).toMatchObject({
      scopeType: 'space',
      scopeId: space.id,
      text: 'Le projet utilise SQLite.',
      source: 'manual',
      origin: 'settings',
    });
    const listed = (await (await api(base)).json()) as {
      settings: { enabled: boolean; autoExtract: boolean };
      memories: MemoryBody[];
    };
    expect(listed.settings).toMatchObject({
      enabled: true,
      autoExtract: true,
      injectEnabled: false,
    });
    expect(listed.memories.map((item) => item.id)).toEqual([memory.id]);

    // Désactiver le scope : consultation et gestion restent autorisées, ajout bloqué.
    await send(`${base}/settings`, 'PATCH', { enabled: false });
    const stillListed = await api(base);
    expect(stillListed.status).toBe(200);
    expect(
      ((await stillListed.json()) as { memories: MemoryBody[] }).memories,
    ).toHaveLength(1);
    expect(
      (await send(base, 'POST', { text: 'Nouveau fait interdit.' })).status,
    ).toBe(403);
    const edited = await send(`/api/project-memories/${memory.id}`, 'PUT', {
      text: 'Le projet utilise SQLite en mode WAL.',
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({
      id: memory.id,
      scopeType: 'space',
      scopeId: space.id,
      text: 'Le projet utilise SQLite en mode WAL.',
    });
    expect(
      (
        await send(`/api/project-memories/${memory.id}`, 'PUT', {
          text: 'ma clé est sk-abcdef123456',
        })
      ).status,
    ).toBe(400);
    expect(
      (await send(`/api/project-memories/${memory.id}`, 'PUT', {})).status,
    ).toBe(400);

    const removed = await api(`/api/project-memories/${memory.id}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(200);
    expect(
      (
        await api(`/api/project-memories/${memory.id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(404);
    expect(
      (await send('/api/project-memories/missing', 'PUT', { text: 'x' }))
        .status,
    ).toBe(404);

    await send(`${base}/settings`, 'PATCH', { enabled: true });
    await send(base, 'POST', { text: 'Fait à effacer avec le scope.' });
    const wiped = await api(base, { method: 'DELETE' });
    expect(wiped.status).toBe(200);
    expect(await wiped.json()).toEqual({ ok: true, removed: 1 });
    expect(await (await api(base)).json()).toEqual({
      settings: { enabled: false, autoExtract: false, injectEnabled: false },
      memories: [],
    });
    expect((await api('/api/spaces/missing/memory')).status).toBe(404);
  });

  it('gère la mémoire propre d’un Dot de façon indépendante', async () => {
    const { ws, send, api } = await fixture();
    const dot = ws.dots()[0];
    const base = `/api/dots/${dot.id}/memory`;
    expect((await api(base)).status).toBe(200);
    expect(await (await api(base)).json()).toEqual({
      settings: { enabled: false, autoExtract: false, injectEnabled: false },
      memories: [],
    });
    const enabled = await send(`${base}/settings`, 'PATCH', {
      enabled: true,
      injectEnabled: true,
    });
    expect(await enabled.json()).toEqual({
      enabled: true,
      autoExtract: false,
      injectEnabled: true,
    });
    const created = await send(base, 'POST', {
      text: 'Le Dot suit les décisions de ce projet.',
    });
    expect(created.status).toBe(201);
    expect((await created.json()) as MemoryBody).toMatchObject({
      scopeType: 'dot',
      scopeId: dot.id,
    });
    expect((await api('/api/dots/missing/memory')).status).toBe(404);
    const wiped = await api(base, { method: 'DELETE' });
    expect(await wiped.json()).toEqual({ ok: true, removed: 1 });
  });

  it('expose et persiste projectMemoryAllowed sur le Dot sans toucher aux autres permissions', async () => {
    const { ws, send, api } = await fixture();
    const dot = ws.dots()[0];
    const body = {
      name: dot.name,
      instructions: dot.instructions,
      researchAllowed: dot.researchAllowed,
      memoryAllowed: dot.memoryAllowed,
      projectMemoryAllowed: false,
    };
    const res = await send(`/api/dots/${dot.id}`, 'PUT', body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      projectMemoryAllowed: false,
      memoryAllowed: true,
      researchAllowed: true,
    });
    const listed = (await (await api('/api/workspace')).json()) as {
      dots: Array<{ id: string; projectMemoryAllowed?: boolean }>;
    };
    expect(
      listed.dots.find((item) => item.id === dot.id)?.projectMemoryAllowed,
    ).toBe(false);
    // Les champs inconnus restent refusés par le schéma strict.
    expect(
      (
        await send(`/api/dots/${dot.id}`, 'PUT', {
          ...body,
          projectMemoryAllowed: false,
          unknownField: true,
        })
      ).status,
    ).toBe(400);
  });
});

describe('routes mémoire de projet — isolation et non-régression Lot 10', () => {
  it('isole les scopes entre comptes et entre Espaces/Dots, sans toucher à la mémoire du compte', async () => {
    const { ws, auth, app, send, api } = await fixture();
    const spaceA = ws.createSpace('Espace A', '');
    const spaceB = ws.createSpace('Espace B', '');
    const dot = ws.dots()[0];
    const baseA = `/api/spaces/${spaceA.id}/memory`;
    const baseB = `/api/spaces/${spaceB.id}/memory`;
    await send(`${baseA}/settings`, 'PATCH', {
      enabled: true,
      autoExtract: true,
    });
    await send(`${baseB}/settings`, 'PATCH', { enabled: true });
    await send(`/api/dots/${dot.id}/memory/settings`, 'PATCH', {
      enabled: true,
    });
    const memA = (await (
      await send(baseA, 'POST', { text: 'Fait de l’Espace A.' })
    ).json()) as MemoryBody;
    await send(baseB, 'POST', { text: 'Fait de l’Espace B.' });
    await send(`/api/dots/${dot.id}/memory`, 'POST', {
      text: 'Fait propre au Dot.',
    });
    const accountMemory = (await (
      await send('/api/memories', 'POST', { text: 'Fait du compte.' })
    ).json()) as { id: string };

    const bob = await bobSession(app, auth);
    const bobApi = (url: string, init?: RequestInit) =>
      app.request(url, {
        ...init,
        headers: {
          ...((init?.headers as Record<string, string> | undefined) ?? {}),
          Cookie: bob,
        },
      });
    const bobSend = (url: string, method: string, body: unknown) =>
      bobApi(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await bobApi(baseA)).status).toBe(404);
    expect(
      (await bobSend(`${baseA}/settings`, 'PATCH', { enabled: true })).status,
    ).toBe(404);
    expect(
      (await bobSend(baseA, 'POST', { text: 'Vol de scope.' })).status,
    ).toBe(404);
    expect((await bobApi(baseA, { method: 'DELETE' })).status).toBe(404);
    expect((await bobApi(`/api/dots/${dot.id}/memory`)).status).toBe(404);
    expect(
      (
        await bobSend(`/api/project-memories/${memA.id}`, 'PUT', {
          text: 'Vol de fait.',
        })
      ).status,
    ).toBe(404);
    expect(
      (await bobApi(`/api/project-memories/${memA.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(404);
    expect(
      ((await (await bobApi('/api/state')).json()) as { memories: unknown[] })
        .memories,
    ).toHaveLength(0);

    // Supprimer tout l'Espace A ne touche ni B, ni le Dot, ni le compte.
    await api(baseA, { method: 'DELETE' });
    expect(
      ((await (await api(baseB)).json()) as { memories: MemoryBody[] })
        .memories,
    ).toHaveLength(1);
    expect(
      (
        (await (await api(`/api/dots/${dot.id}/memory`)).json()) as {
          memories: MemoryBody[];
        }
      ).memories,
    ).toHaveLength(1);
    const state = (await (await api('/api/state')).json()) as {
      memories: Array<{ id: string; text: string }>;
    };
    expect(state.memories.map((item) => item.id)).toEqual([accountMemory.id]);
    expect(state.memories[0].text).toBe('Fait du compte.');
    // Les faits projet ne fuitent jamais dans la liste du compte.
    expect(
      state.memories.some((item) => item.text.includes('Fait de l’Espace B.')),
    ).toBe(false);
  });
});
