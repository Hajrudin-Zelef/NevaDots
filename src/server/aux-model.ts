import { observeCaught } from './observability.js';
import {
  retargetChatCompletions,
  sameChatTarget,
  type ChatTarget,
} from './model-failover.js';
import { findProvider, type ProviderConfig } from './providers.js';
import {
  AUX_REASONING_EFFORTS,
  isAuxReasoningEffort,
  type AuxModelServerView,
  type AuxReasoningEffort,
  type DotAuxModel,
} from '../shared/aux-model.js';

export { AUX_REASONING_EFFORTS, type AuxReasoningEffort };

/**
 * Lot tokens 6 — modèle des appels annexes (résumé des notes de session,
 * résumés de compaction native et magic).
 *
 * - `AGENT_AUX_MODEL` : modèle à utiliser (ex. un modèle « flash » sans
 *   réflexion). Absent = modèle du tour, comme avant.
 * - `AGENT_AUX_PROVIDER` : id du provider de ce modèle. Absent ou inconnu =
 *   provider du tour.
 * - `AGENT_AUX_REASONING_EFFORT` : `none|minimal|low|medium|high`, envoyé en
 *   `reasoning_effort` sur ces appels seulement. Absent = champ non envoyé.
 *
 * Un refus du modèle annexe (statut HTTP d'erreur ou panne réseau) relance
 * une fois la requête d'origine sur le modèle du tour, sans effort ajouté :
 * un mauvais réglage coûte un appel, jamais une note ni une compaction.
 */
export interface AuxModelConfig {
  auxModel?: string;
  auxProvider?: string;
  auxReasoningEffort?: AuxReasoningEffort;
}

export function auxConfigFromEnv(
  env: Record<string, string | undefined>,
): AuxModelConfig {
  const out: AuxModelConfig = {};
  const model = env.AGENT_AUX_MODEL?.trim();
  if (model) out.auxModel = model;
  const provider = env.AGENT_AUX_PROVIDER?.trim();
  if (provider) out.auxProvider = provider;
  const effort = env.AGENT_AUX_REASONING_EFFORT?.trim().toLowerCase();
  if (effort) {
    if (isAuxReasoningEffort(effort)) out.auxReasoningEffort = effort;
    else
      console.warn(
        `[model] AGENT_AUX_REASONING_EFFORT="${effort}" ignoré (attendu : ${AUX_REASONING_EFFORTS.join('|')})`,
      );
  }
  return out;
}

/** Vue client du réglage serveur (env) : ids seulement, jamais de clé. */
export function auxServerView(server: AuxModelConfig): AuxModelServerView {
  return {
    model: server.auxModel?.trim() || null,
    provider: server.auxProvider?.trim() || null,
    reasoningEffort: server.auxReasoningEffort ?? null,
  };
}

/**
 * Réglage effectif d'un tour. Le choix du Dot (paramètres) gagne sur l'env :
 * `'off'` coupe le modèle annexe même si l'env en définit un, `null` laisse
 * l'env décider. Un choix devenu interdit pour le compte (limites changées
 * après coup) retombe sur le modèle du tour plutôt que d'envoyer les
 * extraits à un fournisseur non autorisé.
 */
export function effectiveAuxConfig(
  dotAux: DotAuxModel | undefined,
  server: AuxModelConfig,
  limits?: {
    allowedProviders: string[] | null;
    allowedModels: string[] | null;
  },
): AuxModelConfig {
  if (dotAux === 'off') return {};
  if (!dotAux) {
    const out: AuxModelConfig = {};
    if (server.auxModel) out.auxModel = server.auxModel;
    if (server.auxProvider) out.auxProvider = server.auxProvider;
    if (server.auxReasoningEffort)
      out.auxReasoningEffort = server.auxReasoningEffort;
    return out;
  }
  if (
    (limits?.allowedProviders &&
      !limits.allowedProviders.includes(dotAux.provider)) ||
    (limits?.allowedModels && !limits.allowedModels.includes(dotAux.model))
  )
    return {};
  const out: AuxModelConfig = {
    auxModel: dotAux.model,
    auxProvider: dotAux.provider,
  };
  if (dotAux.reasoningEffort) out.auxReasoningEffort = dotAux.reasoningEffort;
  return out;
}

/** Cible des appels annexes ; sans réglage, celle du tour telle quelle. */
export function resolveAuxTarget(
  main: ChatTarget,
  config: Pick<AuxModelConfig, 'auxModel' | 'auxProvider'>,
  providers: ProviderConfig[] | undefined,
): ChatTarget {
  const model = config.auxModel?.trim();
  if (!model) return main;
  const provider = findProvider(providers, config.auxProvider?.trim());
  if (!provider || provider.id === main.providerId) return { ...main, model };
  return {
    providerId: provider.id,
    model,
    apiKey: provider.apiKey ?? '',
    baseUrl: provider.baseUrl,
  };
}

function isAbort(error: unknown, signal?: AbortSignal | null): boolean {
  return (
    Boolean(signal?.aborted) ||
    (error instanceof Error &&
      (error.name === 'AbortError' || error.name === 'TimeoutError'))
  );
}

export interface AuxFetch {
  fetch: typeof fetch;
  /** Modèle qui a réellement servi le dernier appel (coût imputé). */
  servedModel(): string;
}

export function createAuxFetch(
  base: typeof fetch,
  options: {
    main: ChatTarget;
    aux: ChatTarget;
    reasoningEffort?: AuxReasoningEffort;
  },
): AuxFetch {
  const { main, aux, reasoningEffort } = options;
  const changed = !sameChatTarget(aux, main) || reasoningEffort !== undefined;
  let served = aux.model;
  let warned = false;
  const toAux = (init: RequestInit | undefined) => {
    const moved = retargetChatCompletions(init, aux);
    if (!moved || reasoningEffort === undefined) return moved;
    const body = JSON.parse(String(moved.init.body)) as Record<string, unknown>;
    body.reasoning_effort = reasoningEffort;
    return {
      url: moved.url,
      init: { ...moved.init, body: JSON.stringify(body) },
    };
  };
  const fallBack = async (init: RequestInit | undefined, why: string) => {
    const moved = retargetChatCompletions(init, main);
    if (!moved) throw new Error(why);
    if (!warned) {
      warned = true;
      console.warn(
        `[model] appel annexe refusé par ${aux.model} (${why}) → repli sur ${main.model}`,
      );
    }
    served = main.model;
    return base(moved.url, moved.init);
  };
  const wrapped = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const moved = changed ? toAux(init) : null;
    if (!moved) {
      served = main.model;
      return base(input, init);
    }
    served = aux.model;
    let response: Response;
    try {
      response = await base(moved.url, moved.init);
    } catch (error) {
      if (isAbort(error, init?.signal)) throw error;
      return fallBack(init, error instanceof Error ? error.message : 'réseau');
    }
    if (response.ok) return response;
    await response.body
      ?.cancel()
      .catch((error) => observeCaught('aux-model', 'promise_cleanup', error));
    return fallBack(init, `HTTP ${response.status}`);
  }) as typeof fetch;
  return { fetch: wrapped, servedModel: () => served };
}
