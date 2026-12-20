import type { WebConfig } from './parallel.js';
import type { ProviderConfig, ProviderRegistry } from './providers.js';
import type { ExternalAccounts } from './external-accounts.js';
import type { SetupStatus } from '../shared/types.js';
import type { AuxModelConfig } from './aux-model.js';

/** `AuxModelConfig` : modèle des appels annexes (env AGENT_AUX_*). */
export interface PlatformConfig extends WebConfig, AuxModelConfig {
  /** SQLite file shared by the stores and the durable transcript runner. */
  databasePath?: string;
  /** Default model for the default provider. */
  model?: string;
  /** Selectable model ids of the default provider; falls back to [model]. */
  models?: string[];
  /** Model context window in tokens, used for automatic compaction. */
  contextWindow?: number;
  /** Max output tokens per completion. Too low truncates tool arguments
   * mid-JSON (large files); default 8192, env MAX_COMPLETION_TOKENS. */
  maxCompletionTokens?: number;
  /** Safety cap on model turns inside one chat turn. Default 200,
   * env AGENT_MAX_ITERATIONS. The loop still stops naturally when the
   * model returns a final answer (no tool call). */
  maxAgentIterations?: number;
  /** Wall-clock ceiling for one chat turn in milliseconds. Default
   * 60 min, env AGENT_TURN_TIMEOUT_MS. */
  turnTimeLimitMs?: number;
  /** Hard ceiling on the estimated cost of one chat turn in USD.
   * Default 1.00, env AGENT_MAX_TURN_COST_USD. Unknown-price models
   * cannot be cost-guarded. */
  maxTurnCostUsd?: number;
  /** Bibliothèque de skills locale (host). Défaut `data/skills`. */
  skillsDir?: string;
  /** URL de l'app vue depuis le conteneur (bridge Docker) pour les bundles
   * de skills. Défaut `http://172.17.0.1:<PORT>`. */
  computerHostUrl?: string;
  apiKey?: string;
  baseUrl: string;
  /** Model providers the agent can use (OpenCode, OpenRouter, DeepSeek…). */
  providers?: ProviderConfig[];
  /** Mutable registry backing `providers`; owns keys, models and the default. */
  providerRegistry?: ProviderRegistry;
  /** External service accounts (GitHub…) with encrypted tokens. */
  externalAccounts?: ExternalAccounts;
  computerSupervisorUrl?: string;
  computerSupervisorToken?: string;
  computerToken?: string;
  computerNamespace?: string;
  browserUrl?: string;
  browserSecret?: string;
  /** Service corpus (websearch_agent) : retrieval `/rag/search`. */
  ragUrl?: string;
  /** Clé client `ws_…` présentée au service corpus. */
  ragKey?: string;
  /** Timeout de la pré-recherche corpus (défaut 300 ms). */
  ragTimeoutMs?: number;
  /** Timeout du premier token avant bascule vers le modèle de secours (ms).
   * 0/absent = désactivé. Env AGENT_TTFT_TIMEOUT_MS. */
  ttftTimeoutMs?: number;
  /** Inactivité max d'un flux modèle après son premier morceau (ms) ; au-delà
   * le flux est coupé. Défaut 300 000 ; 0 = désactivé.
   * Env AGENT_STREAM_IDLE_TIMEOUT_MS. */
  streamIdleTimeoutMs?: number;
  /** Modèle de secours quand le premier token dépasse le timeout.
   * Env AGENT_FALLBACK_MODEL. */
  fallbackModel?: string;
  /** Provider du modèle de secours (défaut : provider courant).
   * Env AGENT_FALLBACK_PROVIDER. */
  fallbackProvider?: string;
  voiceKey?: string;
  voiceModel?: string;
  voiceName: string;
  slackChannel?: string;
  slackTeam?: string;
  slackUsers: string[];
  slackDotId?: string;
  runtimeUrl: string;
  /** Questions de suivi (génération en fin de tour) ; absent = désactivé côté Platform. */
  followUpsEnabled?: boolean;
  /** Extraction automatique de mémoire en fin de tour ; absent = désactivé côté Platform. */
  memoryExtractionEnabled?: boolean;
}
/** Lit `FOLLOWUPS_ENABLED` : défaut activé ; `0`/`false`/`off` = coupé. */
export function followUpsEnabledFromEnv(
  env: Record<string, string | undefined>,
): boolean {
  const raw = env.FOLLOWUPS_ENABLED?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}
/** Lit `MEMORY_EXTRACTION_ENABLED` : défaut activé ; `0`/`false`/`off` = coupé. */
export function memoryExtractionEnabledFromEnv(
  env: Record<string, string | undefined>,
): boolean {
  const raw = env.MEMORY_EXTRACTION_ENABLED?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}
export function setupStatus(
  config: PlatformConfig,
  slack = 'not_configured',
  activationFailed = false,
): SetupStatus {
  const missing = [
    !config.apiKey && 'OPENAI_API_KEY',
    !config.model && 'OPENAI_MODEL',
  ].filter((item): item is string => !!item);
  const declaredSlack = !!(
    config.slackChannel &&
    config.slackTeam &&
    config.slackUsers.length
  );
  slack = declaredSlack
    ? activationFailed && slack !== 'online'
      ? 'activation_failed'
      : slack
    : config.slackChannel || config.slackTeam || config.slackUsers.length
      ? 'setup_required'
      : 'not_configured';
  return {
    model: !!(config.apiKey && config.model),
    browser: !!(config.browserUrl && config.browserSecret),
    voice: !!(config.voiceKey && config.voiceModel && !missing.length),
    slack,
    missing,
  };
}
