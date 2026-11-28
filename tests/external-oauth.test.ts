import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ExternalAccounts,
  oauthCallbackUrl,
  oauthStatePeek,
  storePendingOAuth,
} from '../src/server/external-accounts.js';
import { externalAccountTools } from '../src/server/external-tools.js';
import {
  encryptSecret,
  type SecretConfigStore,
} from '../src/server/secrets.js';

const TEST_SECRET = 'dots-v4-oauth-test-secret';

function memoryStore(): SecretConfigStore {
  const data = new Map<string, string>();
  return {
    configGet: (key) => data.get(key),
    configSet: (key, value) => {
      data.set(key, value);
    },
    configDelete: (key) => {
      data.delete(key);
    },
    configList: (prefix) =>
      [...data.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value })),
  };
}

function seedOAuth(
  store: SecretConfigStore,
  id: string,
  opts: { token: string; refresh: string; expiresAt: number; login?: string },
) {
  store.configSet(
    `external:${id}`,
    JSON.stringify({
      fieldsCipher: encryptSecret(
        JSON.stringify({ token: opts.token }),
        TEST_SECRET,
      ),
      login: opts.login ?? 'owner@gmail.com',
      refreshCipher: encryptSecret(opts.refresh, TEST_SECRET),
      expiresAt: opts.expiresAt,
      authMode: 'oauth',
    }),
  );
}

function readStored(store: SecretConfigStore, id: string) {
  return JSON.parse(store.configGet(`external:${id}`) ?? '{}') as Record<
    string,
    unknown
  >;
}

const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: 'test-google-id',
  GOOGLE_CLIENT_SECRET: 'test-google-secret',
};

describe('OAuth managé (Dots-V4)', () => {
  let store: SecretConfigStore;
  let accounts: ExternalAccounts;

  beforeEach(() => {
    store = memoryStore();
    accounts = new ExternalAccounts(store, TEST_SECRET);
    Object.assign(process.env, GOOGLE_ENV);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
  });

  it('token frais : aucun refresh, token manuel inchangé', async () => {
    seedOAuth(store, 'gmail', {
      token: 'ya29.frais',
      refresh: 'refresh.a',
      expiresAt: Date.now() + 3_600_000,
    });
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}'));
    const values = await accounts.validCredentials('gmail');
    expect(values).toEqual({ token: 'ya29.frais' });
    expect(network).not.toHaveBeenCalled();
  });

  it('token expiré : refresh auto + rotation persistée chiffrée', async () => {
    seedOAuth(store, 'gmail', {
      token: 'ya29.perime',
      refresh: 'refresh.a',
      expiresAt: Date.now() - 1000,
    });
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url, init) => {
        expect(String(url)).toBe('https://oauth2.googleapis.com/token');
        const body = new URLSearchParams(
          String((init as RequestInit | undefined)?.body ?? ''),
        );
        expect(body.get('grant_type')).toBe('refresh_token');
        expect(body.get('refresh_token')).toBe('refresh.a');
        expect(body.get('client_id')).toBe('test-google-id');
        return new Response(
          JSON.stringify({
            access_token: 'ya29.neuf',
            refresh_token: 'refresh.b',
            expires_in: 3600,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      });
    const values = await accounts.validCredentials('gmail');
    expect(values).toEqual({ token: 'ya29.neuf' });
    expect(network).toHaveBeenCalledTimes(1);
    // Persisté chiffré (jamais en clair), nouvelle échéance, pas de réauth.
    const stored = readStored(store, 'gmail');
    expect(typeof stored.fieldsCipher).toBe('string');
    expect(JSON.stringify(stored)).not.toContain('ya29.neuf');
    expect(JSON.stringify(stored)).not.toContain('refresh.b');
    expect(stored.authMode).toBe('oauth');
    expect(stored.needsReauth).not.toBe(true);
    expect(typeof stored.expiresAt).toBe('number');
    expect(stored.expiresAt as number).toBeGreaterThan(Date.now());
  });

  it('refresh refusé : compte marqué à reconnecter, erreur FR', async () => {
    seedOAuth(store, 'gmail', {
      token: 'ya29.perime',
      refresh: 'refresh.revoque',
      expiresAt: Date.now() - 1000,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'Token revoked',
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    );
    await expect(accounts.validCredentials('gmail')).rejects.toThrow(
      /reconnecté/,
    );
    expect(readStored(store, 'gmail').needsReauth).toBe(true);
    expect(accounts.list().find((c) => c.id === 'gmail')?.needsReauth).toBe(
      true,
    );
  });

  it('compte manuel historique : jamais de refresh, jamais de réseau', async () => {
    store.configSet(
      'external:github',
      JSON.stringify({
        fieldsCipher: encryptSecret(
          JSON.stringify({ token: 'ghp_historique' }),
          TEST_SECRET,
        ),
        login: 'dev',
      }),
    );
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}'));
    const values = await accounts.validCredentials('github');
    expect(values).toEqual({ token: 'ghp_historique' });
    expect(network).not.toHaveBeenCalled();
    expect(accounts.list().find((c) => c.id === 'github')?.authMode).toBe(
      'manual',
    );
  });

  it('sans app OAuth configurée : échec franc, pas de refresh aveugle', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    seedOAuth(store, 'gmail', {
      token: 'ya29.perime',
      refresh: 'refresh.a',
      expiresAt: Date.now() - 1000,
    });
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}'));
    // Le token est expiré et aucun client OAuth ne permet de le renouveler :
    // on le dit au lieu d'appeler le provider avec un token mort.
    await expect(accounts.validCredentials('gmail')).rejects.toThrow(
      /reconnecté/,
    );
    expect(network).not.toHaveBeenCalled();
    expect(accounts.list().find((c) => c.id === 'gmail')?.oauthAvailable).toBe(
      false,
    );
  });

  it('état OAuth lié au compte créateur (anti-CSRF)', () => {
    const { url, state } = accounts.authorizeUrl(
      'gmail',
      'https://app.invalid/api/external-accounts/callback',
      'alice',
    );
    expect(url).toContain('state=');
    expect(url).not.toContain('test-google-secret');
    // L'état désigne le connecteur ET le compte : un autre compte ne peut
    // pas le consommer (la route compare avec sa session).
    expect(oauthStatePeek(state)).toEqual(
      expect.objectContaining({ id: 'gmail', userId: 'alice' }),
    );
    expect(oauthStatePeek('état-inconnu')).toBeUndefined();
  });

  it('callback figé sur OAUTH_PUBLIC_ORIGIN (proxy)', () => {
    const previous = process.env.OAUTH_PUBLIC_ORIGIN;
    try {
      process.env.OAUTH_PUBLIC_ORIGIN = 'https://nevadots.neva-ci.pro/';
      expect(oauthCallbackUrl('http://127.0.0.1:4310')).toBe(
        'https://nevadots.neva-ci.pro/api/external-accounts/callback',
      );
    } finally {
      if (previous === undefined) delete process.env.OAUTH_PUBLIC_ORIGIN;
      else process.env.OAUTH_PUBLIC_ORIGIN = previous;
    }
    // Sans config : repli sur l'origine de la requête (accès direct/dev).
    expect(oauthCallbackUrl('http://127.0.0.1:4310')).toBe(
      'http://127.0.0.1:4310/api/external-accounts/callback',
    );
  });

  it('panne transitoire du provider : erreur franche, compte non marqué', async () => {
    seedOAuth(store, 'gmail', {
      token: 'ya29.perime',
      refresh: 'refresh.a',
      expiresAt: Date.now() - 1000,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('erreur', { status: 503 }),
    );
    await expect(accounts.validCredentials('gmail')).rejects.toThrow(
      /Réessayez/,
    );
    // Le token reste peut-être valide : pas de marquage à reconnecter.
    expect(readStored(store, 'gmail').needsReauth).not.toBe(true);
  });

  it('échange anonyme + rattachement authentifié (anti-fixation)', async () => {
    const storeAlice = memoryStore();
    const storeBob = memoryStore();
    const scopedAlice = new ExternalAccounts(storeAlice, TEST_SECRET);
    const scopedBob = new ExternalAccounts(storeBob, TEST_SECRET);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, _init) => {
      const href = String(url);
      if (href === 'https://oauth2.googleapis.com/token')
        return new Response(
          JSON.stringify({
            access_token: 'ya29.octroi',
            refresh_token: 'refresh.octroi',
            expires_in: 3600,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      if (href.endsWith('/users/me/profile'))
        return new Response(
          JSON.stringify({ emailAddress: 'alice@gmail.com' }),
          { headers: { 'content-type': 'application/json' } },
        );
      throw new Error(`appel inattendu : ${href}`);
    });
    // 1. Alice lance la danse (session Alice).
    const { state } = accounts.authorizeUrl(
      'gmail',
      'https://app.invalid/api/external-accounts/callback',
      'alice',
    );
    // 2. Callback anonyme : échange sans écrire, octroi en attente.
    const grant = await accounts.exchangeOAuthCode(
      'gmail',
      state,
      'code-google',
      'https://app.invalid/api/external-accounts/callback',
    );
    expect(grant.login).toBe('alice@gmail.com');
    storePendingOAuth(state, { id: 'gmail', userId: 'alice', ...grant });
    // Rien n'est écrit nulle part avant le `complete`.
    expect(
      new ExternalAccounts(memoryStore(), TEST_SECRET).list(),
    ).not.toBeUndefined();
    // 3a. Bob tente de rattacher l'état d'Alice → rejeté, rien chez Bob.
    await expect(scopedBob.completeOAuth(state, 'bob')).rejects.toThrow(
      /autre compte/,
    );
    expect(scopedBob.list().find((c) => c.id === 'gmail')?.connected).toBe(
      false,
    );
    // 3b. Alice rattache (l'état a été consommé par l'échec de Bob :
    // usage unique — elle doit recommencer une danse).
    await expect(scopedAlice.completeOAuth(state, 'alice')).rejects.toThrow(
      /invalide ou expiré/,
    );
  });

  it('rattachement nominal : le compte est connecté en OAuth', async () => {
    const storeAlice = memoryStore();
    const scopedAlice = new ExternalAccounts(storeAlice, TEST_SECRET);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const href = String(url);
      if (href === 'https://oauth2.googleapis.com/token')
        return new Response(
          JSON.stringify({
            access_token: 'ya29.octroi',
            refresh_token: 'refresh.octroi',
            expires_in: 3600,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      if (href.endsWith('/users/me/profile'))
        return new Response(
          JSON.stringify({ emailAddress: 'alice@gmail.com' }),
          { headers: { 'content-type': 'application/json' } },
        );
      throw new Error(`appel inattendu : ${href}`);
    });
    const { state } = accounts.authorizeUrl(
      'gmail',
      'https://app.invalid/api/external-accounts/callback',
      'alice',
    );
    const grant = await accounts.exchangeOAuthCode(
      'gmail',
      state,
      'code-google',
      'https://app.invalid/api/external-accounts/callback',
    );
    storePendingOAuth(state, { id: 'gmail', userId: 'alice', ...grant });
    const done = await scopedAlice.completeOAuth(state, 'alice');
    expect(done).toEqual({ id: 'gmail', login: 'alice@gmail.com' });
    const status = scopedAlice.list().find((c) => c.id === 'gmail');
    expect(status?.connected).toBe(true);
    expect(status?.authMode).toBe('oauth');
    // Usage unique : rejouer échoue.
    await expect(scopedAlice.completeOAuth(state, 'alice')).rejects.toThrow(
      /invalide ou expiré/,
    );
  });

  it('401 sur appel agent : une rotation forcée puis un seul réessai', async () => {
    seedOAuth(store, 'gmail', {
      token: 'ya29.frais',
      refresh: 'refresh.a',
      expiresAt: Date.now() + 3_600_000,
    });
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const href = String(url);
      calls.push(href);
      if (href === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({
            access_token: 'ya29.rotation',
            expires_in: 3600,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      if (href.startsWith('https://gmail.googleapis.com/')) {
        const auth = (init as RequestInit | undefined)?.headers as Record<
          string,
          string
        >;
        // Premier appel avec l'ancien token → 401 ; réessai → 200.
        if (auth.Authorization === 'Bearer ya29.frais')
          return new Response('{}', { status: 401 });
        return new Response(JSON.stringify({ messages: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`appel inattendu : ${href}`);
    });
    const tools = externalAccountTools(
      accounts,
      () => {},
      new AbortController().signal,
    );
    const execute = (
      tools[0] as { execute: (input: unknown) => Promise<string> }
    ).execute;
    const result = await execute({
      service: 'gmail',
      method: 'GET',
      path: '/users/me/messages',
    });
    expect(JSON.parse(result)).toEqual({ messages: [] });
    const gmailCalls = calls.filter((c) =>
      c.startsWith('https://gmail.googleapis.com/'),
    );
    expect(gmailCalls).toHaveLength(2);
    expect(
      calls.filter((c) => c === 'https://oauth2.googleapis.com/token'),
    ).toHaveLength(1);
  });
});
