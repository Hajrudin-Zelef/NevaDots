import { observeCaught } from './observability.js';
import type { ProviderModels } from '../shared/models.js';
import {
  decryptSecret,
  encryptSecret,
  type SecretConfigStore,
} from './secrets.js';

/**
 * A model provider the agent can talk to. All are OpenAI-compatible
 * (`/chat/completions`), so the same adapter works for each; only the base
 * URL, API key and model list differ.
 */
export interface ProviderConfig {
  id: string;
  label: string;
  baseUrl: string;
  apiKey?: string;
  /** Selectable model ids for this provider. */
  models: string[];
  /** Where the owner can create an API key (shown in Settings). */
  keyUrl?: string;
}

/** Provider used when a Dot has no explicit provider. */
export const DEFAULT_PROVIDER_ID = 'opencode';

interface ProviderDef {
  id: string;
  label: string;
  baseUrl: string;
  keyUrl?: string;
  envKey: string;
  envBaseUrl: string;
  envModels: string;
  envModel?: string;
  /** Fallback model ids when neither the env nor the stored config lists any. */
  fallback: string[];
}

/** Built-in provider registry. Order is the order shown in Settings. */
export const PROVIDER_DEFS: readonly ProviderDef[] = [
  {
    id: 'opencode',
    label: 'OpenCode',
    baseUrl: 'https://opencode.ai/zen/v1',
    keyUrl: 'https://opencode.ai/',
    envKey: 'OPENAI_API_KEY',
    envBaseUrl: 'OPENAI_BASE_URL',
    envModels: 'OPENAI_MODELS',
    envModel: 'OPENAI_MODEL',
    fallback: [],
  },
  {
    // Local LiteLLM gateway (OpenAI-compatible). It aggregates the owner's
    // upstream keys (DeepSeek, OpenCode Go, OpenRouter, local llama.cpp) behind
    // a single master key, so NevaDots talks to one endpoint here. Start it with
    // the compose in /home/sam/litellm; models mirror its `model_name` entries.
    id: 'litellm',
    label: 'LiteLLM',
    baseUrl: 'http://127.0.0.1:4000/v1',
    envKey: 'LITELLM_API_KEY',
    envBaseUrl: 'LITELLM_BASE_URL',
    envModels: 'LITELLM_MODELS',
    fallback: [
      'deepseek-chat',
      'deepseek-reasoner',
      'openrouter-auto',
      'openrouter-deepseek',
      'opencode-go',
      'opencode-deepseek-v4.1',
      'opencode-deepseek-v4-pro',
      'deepseek-v4-flash',
      'deepseek-v4.1-flash',
      'glm-5.3-flash',
      'minimax-m3',
      'hy3',
      'hy4-preview',
      'local-qwen',
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys',
    envKey: 'OPENROUTER_API_KEY',
    envBaseUrl: 'OPENROUTER_BASE_URL',
    envModels: 'OPENROUTER_MODELS',
    fallback: ['openrouter/auto'],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    envKey: 'DEEPSEEK_API_KEY',
    envBaseUrl: 'DEEPSEEK_BASE_URL',
    envModels: 'DEEPSEEK_MODELS',
    fallback: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'freellmapi',
    label: 'FreeLLMAPI',
    baseUrl: 'https://nevallm.neva-ci.pro/v1',
    keyUrl: 'https://nevallm.neva-ci.pro/',
    envKey: 'FREELLMAPI_API_KEY',
    envBaseUrl: 'FREELLMAPI_BASE_URL',
    envModels: 'FREELLMAPI_MODELS',
    fallback: [],
  },
  {
    // App-scoped key on the FreeLLMAPI host: the key carries its own policy
    // (scope, budget, limits, web search) while the API stays OpenAI-compatible.
    // The dashboard prints a trailing dot in the host; use the canonical host.
    // Paid BYOK surface (`/v1/byok`): same gateway, paid-key models only.
    id: 'cetas',
    label: 'FreeLLMAPI Premium',
    baseUrl: 'https://nevallm.neva-ci.pro/v1/byok',
    keyUrl: 'https://nevallm.neva-ci.pro/',
    envKey: 'CETAS_API_KEY',
    envBaseUrl: 'CETAS_BASE_URL',
    envModels: 'CETAS_MODELS',
    fallback: ['auto'],
  },
  {
    // llama.cpp local en direct (sans LiteLLM) : même API OpenAI-compatible,
    // budget zéro intermédiaire. Le nom du modèle est déclaratif — llama.cpp
    // sert le GGUF branché quel qu'il soit (comme `local-test` côté
    // LiteLLM). Garder LLAMACPP_MODELS synchrone avec l'alias servi
    // (`GET :8080/v1/models`) ; la clé vit dans /etc/llama-server.apikey.
    id: 'llamacpp',
    label: 'llama.cpp local',
    baseUrl: 'http://127.0.0.1:8080/v1',
    envKey: 'LLAMACPP_API_KEY',
    envBaseUrl: 'LLAMACPP_BASE_URL',
    envModels: 'LLAMACPP_MODELS',
    fallback: ['lfm3-1.7b-q5_k_m'],
  },
  {
    // Olala (fork OVH du llama.cpp, GGUF officiel `q5_k_m`) : serveur
    // dédié sur :8015 (le :8080 garde le slot LFM/Qwen). Sans clé côté
    // serveur (loopback uniquement) : le placeholder `.env` satisfait juste
    // le garde `apiKey` du tour, le serveur l'ignore.
    id: 'olala',
    label: 'Olala local',
    baseUrl: 'http://127.0.0.1:8015/v1',
    envKey: 'OLALA_API_KEY',
    envBaseUrl: 'OLALA_BASE_URL',
    envModels: 'OLALA_MODELS',
    fallback: ['olala-q5km'],
  },
  {
    // FreeAI (API compatible OpenAI) : clé FREEAI_API_KEY côté serveur
    // uniquement. Le routage automatique peut changer de modèle par requête ;
    // le champ `model` renvoyé par le flux est conservé dans resolvedModel.
    id: 'freeai',
    label: 'FreeAI',
    baseUrl: 'https://www.freeai.com/api/v1',
    keyUrl: 'https://www.freeai.com/',
    envKey: 'FREEAI_API_KEY',
    envBaseUrl: 'FREEAI_BASE_URL',
    envModels: 'FREEAI_MODELS',
    fallback: ['auto/coding:free', 'auto/chat:free', 'auto/reasoning:free'],
  },
];

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Builds the initial provider list from the environment. */
export function buildProviders(env: NodeJS.ProcessEnv): ProviderConfig[] {
  return PROVIDER_DEFS.map((def) => {
    const models = splitList(env[def.envModels]);
    const single = def.envModel ? splitList(env[def.envModel]) : [];
    return {
      id: def.id,
      label: def.label,
      baseUrl: env[def.envBaseUrl] ?? def.baseUrl,
      apiKey: env[def.envKey]?.trim() || undefined,
      models: models.length
        ? models
        : single.length
          ? single
          : [...def.fallback],
      keyUrl: def.keyUrl,
    };
  });
}

export function findProvider(
  providers: ProviderConfig[] | undefined,
  id: string | null | undefined,
): ProviderConfig | undefined {
  if (!id) return undefined;
  return providers?.find((provider) => provider.id === id);
}

export function defaultProvider(
  providers: ProviderConfig[] | undefined,
): ProviderConfig | undefined {
  return findProvider(providers, DEFAULT_PROVIDER_ID) ?? providers?.[0];
}

/** Backend loopback (cette machine) : même test que le garde TTFT
 *  de `dot-agent` (localhost, 127.0.0.1, ::1), factorisé ici pour la vue
 *  client. Une URL invalide n'est jamais locale. */
export function isLoopbackBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch (error) {
    observeCaught('providers', 'isLoopbackBaseUrl', error);
    return false;
  }
}

/** Client-facing view of the registry (never exposes API keys). */
export function providersView(providers: ProviderConfig[]): ProviderModels[] {
  return providers.map((provider) => ({
    id: provider.id,
    label: provider.label,
    configured: !!provider.apiKey,
    local: isLoopbackBaseUrl(provider.baseUrl),
    models: provider.models,
    keyUrl: provider.keyUrl,
  }));
}

/**
 * Mutable provider registry. It merges the environment defaults with the
 * owner's stored overrides (API keys and enabled models) and persists changes,
 * so the running agent picks them up without a restart.
 */
export class ProviderRegistry {
  private readonly providers: ProviderConfig[];
  private readonly envModel: string | undefined;
  /** Provider ids whose key was set through the UI (not inherited from env). */
  private readonly explicitKeys = new Set<string>();

  constructor(
    private readonly store: SecretConfigStore,
    private readonly secret: string,
    env: NodeJS.ProcessEnv,
    private readonly legacySecret = '',
  ) {
    this.providers = buildProviders(env);
    this.envModel = splitList(env.OPENAI_MODEL)[0];
    for (const { key, value } of this.store.configList('provider:')) {
      const id = key.slice('provider:'.length);
      const provider = findProvider(this.providers, id);
      if (!provider) continue;
      try {
        const config = JSON.parse(value) as {
          keyCipher?: string;
          models?: string[];
        };
        if (config.keyCipher) {
          provider.apiKey = decryptSecret(
            config.keyCipher,
            this.secret,
            this.legacySecret,
          );
          this.explicitKeys.add(id);
        }
        if (config.models) provider.models = config.models;
      } catch (error) {
        observeCaught('providers', 'caught', error);
        /* ignore a corrupt stored entry */
      }
    }
  }

  list(): ProviderConfig[] {
    return this.providers;
  }

  view(): ProviderModels[] {
    return providersView(this.providers);
  }

  get(id: string): ProviderConfig | undefined {
    return findProvider(this.providers, id);
  }

  private persist(id: string) {
    const provider = this.get(id);
    if (!provider) return;
    const config: { keyCipher?: string; models?: string[] } = {};
    if (provider.apiKey && this.explicitKeys.has(id))
      config.keyCipher = encryptSecret(provider.apiKey, this.secret);
    if (provider.models.length) config.models = provider.models;
    if (!config.keyCipher && !config.models)
      this.store.configDelete(`provider:${id}`);
    else this.store.configSet(`provider:${id}`, JSON.stringify(config));
  }

  setKey(id: string, key: string) {
    const provider = this.get(id);
    if (!provider) throw new Error('Unknown provider.');
    provider.apiKey = key.trim();
    this.explicitKeys.add(id);
    this.persist(id);
  }

  deleteKey(id: string) {
    const provider = this.get(id);
    if (!provider) return;
    provider.apiKey = undefined;
    this.explicitKeys.delete(id);
    this.persist(id);
  }

  setModels(id: string, models: string[]) {
    const provider = this.get(id);
    if (!provider) throw new Error('Unknown provider.');
    provider.models = models;
    this.persist(id);
  }

  defaultRef(): { provider: string; model: string | null } | null {
    const raw = this.store.configGet('model_default');
    if (!raw) return null;
    try {
      return JSON.parse(raw) as { provider: string; model: string | null };
    } catch (error) {
      observeCaught('providers', 'defaultRef', error);
      return null;
    }
  }

  setDefault(provider: string, model: string | null) {
    this.store.configSet('model_default', JSON.stringify({ provider, model }));
  }

  /** Stored default, else the env default, else the default provider's first model. */
  effectiveDefault(): { provider: string; model: string | null } {
    const stored = this.defaultRef();
    const provider =
      findProvider(this.providers, stored?.provider) ??
      defaultProvider(this.providers);
    if (stored)
      return {
        provider: provider?.id ?? DEFAULT_PROVIDER_ID,
        model: stored.model ?? provider?.models[0] ?? null,
      };
    return {
      provider: provider?.id ?? DEFAULT_PROVIDER_ID,
      model: this.envModel ?? provider?.models[0] ?? null,
    };
  }
}
