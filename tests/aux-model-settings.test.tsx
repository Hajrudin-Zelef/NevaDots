import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => vi.fn());
vi.mock('../src/client/api', () => ({ api }));
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { Runner } from '../src/server/runner.js';
import { createApp } from '../src/server/app.js';
import { AuthStore } from '../src/server/auth-store.js';
import { buildProviders } from '../src/server/providers.js';
import { effectiveAuxConfig } from '../src/server/aux-model.js';
import {
  normalizeDotAuxModel,
  parseDotAuxModel,
  serializeDotAuxModel,
  type DotAuxModel,
} from '../src/shared/aux-model.js';
import { AuxModelSection } from '../src/client/AuxModelSection';
import type { Dot } from '../src/shared/types.js';
import { loginSession } from './auth-helpers.js';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const cleanup: Array<{ close(): void }> = [];
const roots: ReactTestRenderer[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  api.mockReset();
  while (roots.length) roots.pop()?.unmount();
  cleanup.splice(0).forEach((db) => db.close());
});

const CHOICE = {
  provider: 'deepseek',
  model: 'deepseek-chat',
  reasoningEffort: 'none',
} as const;

describe('contrat partagé du réglage annexe', () => {
  it('valide, sérialise et relit sans jamais planter sur une colonne corrompue', () => {
    expect(normalizeDotAuxModel(null)).toBeNull();
    expect(normalizeDotAuxModel('off')).toBe('off');
    expect(normalizeDotAuxModel({ ...CHOICE, provider: ' deepseek ' })).toEqual(
      CHOICE,
    );
    expect(normalizeDotAuxModel({ provider: 'x', model: 'y' })).toMatchObject({
      reasoningEffort: null,
    });
    expect(normalizeDotAuxModel({ ...CHOICE, reasoningEffort: 'turbo' })).toBe(
      undefined,
    );
    expect(normalizeDotAuxModel({ provider: '', model: 'y' })).toBe(undefined);
    expect(normalizeDotAuxModel('on')).toBe(undefined);
    expect(parseDotAuxModel(serializeDotAuxModel(CHOICE))).toEqual(CHOICE);
    expect(parseDotAuxModel('off')).toBe('off');
    expect(parseDotAuxModel(null)).toBeNull();
    expect(parseDotAuxModel('{pas du json')).toBeNull();
  });
});

describe('source qui gagne : Dot puis env', () => {
  const env = {
    auxModel: 'env-model',
    auxProvider: 'litellm',
    auxReasoningEffort: 'low' as const,
  };
  it('null suit l’env, off la coupe, un choix la remplace', () => {
    expect(effectiveAuxConfig(null, env)).toEqual(env);
    expect(effectiveAuxConfig(null, {})).toEqual({});
    expect(effectiveAuxConfig('off', env)).toEqual({});
    expect(effectiveAuxConfig(CHOICE, env)).toEqual({
      auxModel: 'deepseek-chat',
      auxProvider: 'deepseek',
      auxReasoningEffort: 'none',
    });
    expect(
      effectiveAuxConfig({ ...CHOICE, reasoningEffort: null }, env),
    ).toEqual({ auxModel: 'deepseek-chat', auxProvider: 'deepseek' });
  });
  it('un choix devenu interdit pour le compte retombe sur le modèle du tour', () => {
    const limits = { allowedProviders: ['litellm'], allowedModels: null };
    expect(effectiveAuxConfig(CHOICE, env, limits)).toEqual({});
    expect(
      effectiveAuxConfig(CHOICE, env, {
        allowedProviders: null,
        allowedModels: ['autre'],
      }),
    ).toEqual({});
  });
});

describe('stockage par Dot', () => {
  it('défaut null, persiste off et un choix, copie à la duplication', () => {
    const ws = new WorkspaceStore(':memory:', 'owner');
    cleanup.push(ws);
    const space = ws.createSpace('Atelier', '');
    const dot = ws.createDot(space.id, 'Scout', 'Aide-moi', true, true);
    expect(ws.dot(dot.id)?.auxModel).toBeNull();
    expect(ws.setDotAuxModel(dot.id, 'off').auxModel).toBe('off');
    expect(ws.setDotAuxModel(dot.id, CHOICE).auxModel).toEqual(CHOICE);
    expect(ws.duplicateDot(dot.id)?.auxModel).toEqual(CHOICE);
    expect(ws.setDotAuxModel(dot.id, null).auxModel).toBeNull();
    expect(() => ws.setDotAuxModel('missing', 'off')).toThrow();
  });
  it('respecte les fournisseurs et modèles autorisés du compte', () => {
    const ws = new WorkspaceStore(':memory:', 'owner', {
      getUserRecord: () => ({
        role: 'user',
        allowedProviders: ['litellm'],
        allowedModels: null,
        monthlyLimitUsd: null,
        maxDots: null,
      }),
    });
    cleanup.push(ws);
    const space = ws.createSpace('Atelier', '');
    const dot = ws.createDot(space.id, 'Scout', 'Aide-moi', true, true);
    expect(() => ws.setDotAuxModel(dot.id, CHOICE)).toThrow(/autoris/);
    expect(ws.setDotAuxModel(dot.id, 'off').auxModel).toBe('off');
  });
});

async function appFixture() {
  const store = new Store(':memory:').forUser('owner');
  const ws = new WorkspaceStore(':memory:', 'owner');
  const auth = new AuthStore(':memory:');
  cleanup.push(store, ws, auth);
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
    auxModel: 'env-model',
    auxReasoningEffort: 'low',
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
  const dot = ws.createDot(space.id, 'Scout', 'Aide-moi', true, true);
  const call = (url: string, method = 'GET', body?: unknown) =>
    app.request(url, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { ws, dot, call };
}

describe('routes du réglage annexe', () => {
  it('GET /aux-model expose le réglage serveur sans secret', async () => {
    const { call } = await appFixture();
    const res = await call('/api/aux-model');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      model: 'env-model',
      provider: null,
      reasoningEffort: 'low',
    });
  });

  it('PUT /dots/:id/aux-model valide puis persiste', async () => {
    const { ws, dot, call } = await appFixture();
    const put = (auxModel: unknown, id = dot.id) =>
      call(`/api/dots/${id}/aux-model`, 'PUT', { auxModel });
    expect((await put({ provider: 'deepseek' })).status).toBe(400);
    expect((await put('on')).status).toBe(400);
    expect((await put('off', 'missing')).status).toBe(404);
    const unknown = await put({ ...CHOICE, provider: 'inconnu' });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: 'Fournisseur inconnu.' });
    const noKey = await put({ ...CHOICE, provider: 'openrouter' });
    expect(noKey.status).toBe(400);
    expect(await noKey.json()).toEqual({
      error: 'Ce fournisseur n’a pas de clé configurée.',
    });
    const badModel = await put({ ...CHOICE, model: 'pas-dans-la-liste' });
    expect(badModel.status).toBe(400);
    expect(await badModel.json()).toEqual({
      error: 'Modèle inconnu pour ce fournisseur.',
    });
    const ok = await put(CHOICE);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as Dot).auxModel).toEqual(CHOICE);
    expect(ws.dot(dot.id)?.auxModel).toEqual(CHOICE);
    expect(((await (await put('off')).json()) as Dot).auxModel).toBe('off');
    expect(((await (await put(null)).json()) as Dot).auxModel).toBeNull();
  });
});

const MODELS = {
  default: { provider: 'litellm', model: 'deepseek-chat' },
  providers: [
    {
      id: 'litellm',
      label: 'LiteLLM',
      configured: true,
      local: true,
      models: ['deepseek-chat', 'glm-5.3-flash'],
    },
    {
      id: 'openrouter',
      label: 'OpenRouter',
      configured: false,
      local: false,
      models: ['openrouter/auto'],
    },
  ],
};

function dotWith(auxModel: DotAuxModel): Dot {
  return {
    id: 'dot-1',
    spaceId: 'space',
    spaceIds: ['space'],
    name: 'LEO',
    instructions: '',
    researchAllowed: true,
    memoryAllowed: true,
    createdAt: 1,
    auxModel,
  } as unknown as Dot;
}

async function mount(auxModel: DotAuxModel, save = vi.fn(async () => true)) {
  api.mockImplementation(async (path: string) =>
    path === '/models'
      ? MODELS
      : { model: null, provider: null, reasoningEffort: null },
  );
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      createElement(AuxModelSection, { dot: dotWith(auxModel), save }),
    );
  });
  roots.push(root);
  return { root, save };
}

function text(root: ReactTestRenderer): string {
  const walk = (node: unknown): string =>
    typeof node === 'string'
      ? node
      : Array.isArray(node)
        ? node.map(walk).join('')
        : node && typeof node === 'object' && 'children' in node
          ? walk((node as { children: unknown }).children)
          : '';
  return walk(root.toJSON());
}

describe('section Appels annexes du Dot', () => {
  it('désactivé par défaut, avertit sur l’envoi des extraits', async () => {
    const { root } = await mount(null);
    const body = text(root);
    expect(body).toContain('Appels annexes');
    expect(body).toContain('questions de suivi');
    expect(body).toMatch(/mémoire/);
    expect(body).toMatch(/extraits de vos conversations/);
    expect(body).toMatch(/sorties d.outils/);
    const mode = root.root.findByProps({ id: 'aux-mode' });
    expect(mode.props.value).toBe('server');
    // Serveur sans réglage : le libellé dit que c'est désactivé.
    expect(body).toMatch(/Réglage du serveur \(désactivé\)/);
    expect(root.root.findAllByProps({ id: 'aux-provider' })).toHaveLength(0);
  });

  it('ne propose que les fournisseurs configurés et enregistre le choix', async () => {
    const { root, save } = await mount(null);
    await act(async () => {
      root.root
        .findByProps({ id: 'aux-mode' })
        .props.onChange({ target: { value: 'custom' } });
    });
    const provider = root.root.findByProps({ id: 'aux-provider' });
    const options = provider
      .findAllByType('option')
      .map((option) => option.props.value);
    expect(options).toEqual(['litellm']);
    await act(async () => {
      root.root
        .findByProps({ id: 'aux-model' })
        .props.onChange({ target: { value: 'glm-5.3-flash' } });
      root.root
        .findByProps({ id: 'aux-effort' })
        .props.onChange({ target: { value: 'none' } });
    });
    await act(async () => {
      root.root.findByProps({ 'data-aux-save': true }).props.onClick();
    });
    expect(save).toHaveBeenCalledWith('dot-1', {
      provider: 'litellm',
      model: 'glm-5.3-flash',
      reasoningEffort: 'none',
    });
    expect(text(root)).toContain('Enregistré.');
  });

  it('relit un choix existant et permet de couper pour ce Dot', async () => {
    const { root, save } = await mount({
      provider: 'litellm',
      model: 'deepseek-chat',
      reasoningEffort: null,
    });
    expect(root.root.findByProps({ id: 'aux-mode' }).props.value).toBe(
      'custom',
    );
    expect(root.root.findByProps({ id: 'aux-model' }).props.value).toBe(
      'deepseek-chat',
    );
    await act(async () => {
      root.root
        .findByProps({ id: 'aux-mode' })
        .props.onChange({ target: { value: 'off' } });
    });
    await act(async () => {
      root.root.findByProps({ 'data-aux-save': true }).props.onClick();
    });
    expect(save).toHaveBeenCalledWith('dot-1', 'off');
  });
});
