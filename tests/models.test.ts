import { describe, expect, it } from 'vitest';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import { modelKey, parseModelKey } from '../src/shared/models';
import {
  buildProviders,
  defaultProvider,
  findProvider,
  ProviderRegistry,
  providersView,
} from '../src/server/providers';
import {
  decryptSecret,
  encryptSecret,
  isLegacySecret,
  resolveLegacySecretKey,
  resolveSecretKey,
  type SecretConfigStore,
} from '../src/server/secrets';

describe('modelKey', () => {
  it('round-trips a provider and model', () => {
    const key = modelKey('openrouter', 'anthropic/claude-3.5-sonnet');
    expect(key).toBe('openrouter::anthropic/claude-3.5-sonnet');
    expect(parseModelKey(key)).toEqual({
      provider: 'openrouter',
      model: 'anthropic/claude-3.5-sonnet',
    });
  });

  it('treats the empty value as the default (null)', () => {
    expect(parseModelKey('')).toBeNull();
  });

  it('rejects malformed values', () => {
    expect(parseModelKey('nomodel')).toBeNull();
    expect(parseModelKey('::model')).toBeNull();
    expect(parseModelKey('provider::')).toBeNull();
  });
});

describe('provider registry (buildProviders)', () => {
  it('builds every provider with its own keys and endpoints', () => {
    const providers = buildProviders({
      OPENAI_API_KEY: 'oc',
      OPENAI_BASE_URL: 'http://127.0.0.1:4000/v1',
      OPENAI_MODELS: 'deepseek-v4-flash, glm-5.3-flash',
      OPENROUTER_API_KEY: 'or',
      DEEPSEEK_API_KEY: 'ds',
      FREELLMAPI_API_KEY: 'fl',
      FREELLMAPI_MODELS: 'glm-5.2,kimi-k3',
      CETAS_API_KEY: 'ct',
      CETAS_MODELS: 'auto',
      LLAMACPP_API_KEY: 'll',
      LLAMACPP_MODELS: 'lfm3-1.7b-q5_k_m',
      OLALA_API_KEY: 'ol',
      OLALA_MODELS: 'olala-q5km',
      FREEAI_API_KEY: 'fa',
      FREEAI_MODELS: 'auto/coding:free,auto/reasoning:free',
    });
    expect(providers.map((provider) => provider.id)).toEqual([
      'opencode',
      'litellm',
      'openrouter',
      'deepseek',
      'freellmapi',
      'cetas',
      'llamacpp',
      'olala',
      'freeai',
    ]);
    const opencode = findProvider(providers, 'opencode');
    expect(opencode?.baseUrl).toBe('http://127.0.0.1:4000/v1');
    expect(opencode?.apiKey).toBe('oc');
    expect(opencode?.models).toEqual(['deepseek-v4-flash', 'glm-5.3-flash']);
    expect(findProvider(providers, 'openrouter')?.apiKey).toBe('or');
    expect(findProvider(providers, 'deepseek')?.apiKey).toBe('ds');
    expect(findProvider(providers, 'freellmapi')?.models).toEqual([
      'glm-5.2',
      'kimi-k3',
    ]);
    const cetas = findProvider(providers, 'cetas');
    expect(cetas?.baseUrl).toBe('https://nevallm.neva-ci.pro/v1/byok');
    expect(cetas?.apiKey).toBe('ct');
    expect(cetas?.models).toEqual(['auto']);
    const llamacpp = findProvider(providers, 'llamacpp');
    expect(llamacpp?.baseUrl).toBe('http://127.0.0.1:8080/v1');
    expect(llamacpp?.apiKey).toBe('ll');
    expect(llamacpp?.models).toEqual(['lfm3-1.7b-q5_k_m']);
    const olala = findProvider(providers, 'olala');
    expect(olala?.baseUrl).toBe('http://127.0.0.1:8015/v1');
    expect(olala?.apiKey).toBe('ol');
    expect(olala?.models).toEqual(['olala-q5km']);
    const freeai = findProvider(providers, 'freeai');
    expect(freeai?.label).toBe('FreeAI');
    expect(freeai?.baseUrl).toBe('https://www.freeai.com/api/v1');
    expect(freeai?.apiKey).toBe('fa');
    expect(freeai?.models).toEqual(['auto/coding:free', 'auto/reasoning:free']);
    expect(defaultProvider(providers)?.id).toBe('opencode');
  });

  it('offers the local LiteLLM gateway with its model catalog', () => {
    const providers = buildProviders({ LITELLM_API_KEY: 'mk' });
    const litellm = findProvider(providers, 'litellm');
    expect(litellm?.baseUrl).toBe('http://127.0.0.1:4000/v1');
    expect(litellm?.apiKey).toBe('mk');
    expect(litellm?.models).toContain('deepseek-v4.1-flash');
    expect(litellm?.models).toContain('local-qwen');
  });

  it('falls back to sensible defaults when a provider is unconfigured', () => {
    const providers = buildProviders({});
    expect(findProvider(providers, 'opencode')?.apiKey).toBeUndefined();
    expect(findProvider(providers, 'deepseek')?.models).toEqual([
      'deepseek-chat',
      'deepseek-reasoner',
    ]);
    expect(findProvider(providers, 'openrouter')?.models).toEqual([
      'openrouter/auto',
    ]);
    expect(findProvider(providers, 'freellmapi')?.baseUrl).toBe(
      'https://nevallm.neva-ci.pro/v1',
    );
    expect(findProvider(providers, 'cetas')?.baseUrl).toBe(
      'https://nevallm.neva-ci.pro/v1/byok',
    );
    expect(findProvider(providers, 'cetas')?.models).toEqual(['auto']);
    expect(findProvider(providers, 'freeai')?.baseUrl).toBe(
      'https://www.freeai.com/api/v1',
    );
    expect(findProvider(providers, 'freeai')?.models).toEqual([
      'auto/coding:free',
      'auto/chat:free',
      'auto/reasoning:free',
    ]);
    expect(defaultProvider(providers)?.id).toBe('opencode');
  });

  it('exposes configured status without leaking API keys', () => {
    const view = providersView(
      buildProviders({
        OPENAI_API_KEY: 'secret',
        DEEPSEEK_API_KEY: 'secret2',
        CETAS_API_KEY: 'cetas-secret',
        FREEAI_API_KEY: 'freeai-secret',
      }),
    );
    expect(
      view.find((provider) => provider.id === 'opencode')?.configured,
    ).toBe(true);
    expect(
      view.find((provider) => provider.id === 'openrouter')?.configured,
    ).toBe(false);
    expect(view.find((provider) => provider.id === 'cetas')?.configured).toBe(
      true,
    );
    expect(view.find((provider) => provider.id === 'freeai')?.configured).toBe(
      true,
    );
    expect(JSON.stringify(view)).not.toContain('secret');
  });

  it('marks loopback backends as local (long CPU prefill)', () => {
    const view = providersView(
      buildProviders({
        LITELLM_API_KEY: 'mk',
        LLAMACPP_API_KEY: 'll',
        OLALA_API_KEY: 'ol',
        CETAS_API_KEY: 'ct',
        OPENAI_BASE_URL: 'https://openai.invalid/v1',
      }),
    );
    expect(view.find((p) => p.id === 'litellm')?.local).toBe(true);
    expect(view.find((p) => p.id === 'llamacpp')?.local).toBe(true);
    expect(view.find((p) => p.id === 'olala')?.local).toBe(true);
    expect(view.find((p) => p.id === 'cetas')?.local).toBe(false);
    expect(view.find((p) => p.id === 'opencode')?.local).toBe(false);
  });

  it('marks a custom non-loopback baseUrl as non-local', () => {
    const view = providersView(
      buildProviders({
        LLAMACPP_API_KEY: 'll',
        LLAMACPP_BASE_URL: 'https://gpu.example.com/v1',
      }),
    );
    expect(view.find((p) => p.id === 'llamacpp')?.local).toBe(false);
  });
});

class MemoryConfigStore implements SecretConfigStore {
  private values = new Map<string, string>();
  configGet(key: string) {
    return this.values.get(key);
  }
  configSet(key: string, value: string) {
    this.values.set(key, value);
  }
  configDelete(key: string) {
    this.values.delete(key);
  }
  configList(prefix: string) {
    return [...this.values.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, value }));
  }
}

describe('secrets', () => {
  it('round-trips a versioned (enc2) secret with a per-value salt', () => {
    const cipher = encryptSecret('sk-live-123', 'server-secret');
    expect(cipher).not.toContain('sk-live-123');
    expect(cipher.startsWith('enc2:')).toBe(true);
    expect(decryptSecret(cipher, 'server-secret')).toBe('sk-live-123');
    expect(() => decryptSecret(cipher, 'other-secret')).toThrow();
    // Same plaintext, different salt ⇒ different ciphertext.
    expect(encryptSecret('sk-live-123', 'server-secret')).not.toBe(cipher);
  });

  it('refuses to seal or read without a server secret (fail closed)', () => {
    expect(() => encryptSecret('sk-live-123', '')).toThrow(/server secret/i);
    expect(() => decryptSecret('enc2:a:b:c:d', '')).toThrow(/server secret/i);
  });

  it('reads the legacy enc1 format and flags it for migration', () => {
    // Build a genuine legacy value (fixed salt) with the pre-versioned algo.
    const key = scryptSync('server-secret', 'nevadots-provider-keys', 32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([
      cipher.update('sk-legacy', 'utf8'),
      cipher.final(),
    ]);
    const legacy =
      'enc1:' +
      Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
    expect(isLegacySecret(legacy)).toBe(true);
    expect(decryptSecret(legacy, 'server-secret')).toBe('sk-legacy');
    expect(isLegacySecret(encryptSecret('x', 's'))).toBe(false);
  });

  it('resolves only SECRETS_KEY for sealing; OWNER_TOKEN is legacy read-only', () => {
    expect(resolveSecretKey({})).toBe('');
    expect(resolveSecretKey({ SECRETS_KEY: 'env' })).toBe('env');
    // OWNER_TOKEN must never be a sealing key: a leaked token would then
    // grant both API access and decryption.
    expect(resolveSecretKey({ OWNER_TOKEN: 'owner-token' })).toBe('');
    expect(
      resolveSecretKey({ SECRETS_KEY: 'env', OWNER_TOKEN: 'owner-token' }),
    ).toBe('env');
    expect(resolveLegacySecretKey({})).toBe('');
    expect(resolveLegacySecretKey({ OWNER_TOKEN: 'owner-token' })).toBe(
      'owner-token',
    );
    expect(
      resolveLegacySecretKey({
        SECRETS_KEY: 'env',
        OWNER_TOKEN: 'owner-token',
      }),
    ).toBe('owner-token');
  });

  it('reads values sealed with the legacy OWNER_TOKEN key via the fallback', () => {
    // A value sealed before the split, under the OWNER_TOKEN-derived key.
    const legacyCipher = encryptSecret('sk-legacy', 'owner-token');
    // New sealing key + legacy fallback ⇒ readable.
    expect(decryptSecret(legacyCipher, 'secrets-key', 'owner-token')).toBe(
      'sk-legacy',
    );
    // Only the legacy key (SECRETS_KEY not yet set) ⇒ still readable.
    expect(decryptSecret(legacyCipher, '', 'owner-token')).toBe('sk-legacy');
    // No fallback ⇒ unreadable.
    expect(() => decryptSecret(legacyCipher, 'secrets-key')).toThrow();
    // The fallback never seals: encryptSecret still requires a real key.
    expect(() => encryptSecret('x', '')).toThrow(/server secret/i);
  });
});

describe('ProviderRegistry', () => {
  it('stores keys (encrypted) and enabled models, and reloads them', () => {
    const store = new MemoryConfigStore();
    const registry = new ProviderRegistry(store, 'secret', {});
    registry.setKey('openrouter', 'or-key');
    registry.setModels('openrouter', ['openrouter/auto', 'x/y']);
    expect(registry.get('openrouter')?.apiKey).toBe('or-key');
    expect(registry.get('openrouter')?.models).toEqual([
      'openrouter/auto',
      'x/y',
    ]);
    // Persisted key is encrypted, never plaintext.
    expect(store.configGet('provider:openrouter')).not.toContain('or-key');

    const reloaded = new ProviderRegistry(store, 'secret', {});
    expect(reloaded.get('openrouter')?.apiKey).toBe('or-key');
    expect(reloaded.get('openrouter')?.models).toEqual([
      'openrouter/auto',
      'x/y',
    ]);
  });

  it('does not persist env-provided keys', () => {
    const store = new MemoryConfigStore();
    const registry = new ProviderRegistry(store, 'secret', {
      OPENROUTER_API_KEY: 'env-key',
    });
    registry.setModels('openrouter', ['openrouter/auto']);
    expect(store.configGet('provider:openrouter')).not.toContain('env-key');
  });

  it('resolves a default and clears a deleted key', () => {
    const store = new MemoryConfigStore();
    const registry = new ProviderRegistry(store, 'secret', {
      OPENAI_MODEL: 'deepseek-v4.1-flash',
    });
    expect(registry.effectiveDefault()).toEqual({
      provider: 'opencode',
      model: 'deepseek-v4.1-flash',
    });
    registry.setDefault('deepseek', 'deepseek-reasoner');
    expect(registry.effectiveDefault()).toEqual({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
    });
    registry.setKey('deepseek', 'k');
    registry.deleteKey('deepseek');
    expect(registry.get('deepseek')?.apiKey).toBeUndefined();
  });
});
