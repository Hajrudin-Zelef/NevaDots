import type { DotAuxModel } from './aux-model.js';
export type Status =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';
/** Global reply style applied to every Dot's system prompt. */
export type ReplyStyle = 'concise' | 'standard' | 'detailed';
/** Global reply language: 'fr' pins French, 'auto' follows the user. */
export type ReplyLanguage = 'fr' | 'auto';
/** Moteur de lecture vocale : synthèse du navigateur (gratuite) ou
 *  modèle neuronal via la passerelle (qualité top, coût réel). */
export type TtsMode = 'browser' | 'model';
export interface Settings {
  name: string;
  paused: boolean;
  researchAllowed: boolean;
  memoryAllowed: boolean;
  /** Autorise l'extraction automatique de faits (0–2 par tour éligible). */
  memoryAutoExtract: boolean;
  /** Autorise l'injection des souvenirs dans les nouvelles conversations. */
  memoryInjectionEnabled: boolean;
  /** Reply verbosity hint injected into the system prompt (default 'standard'). */
  replyStyle: ReplyStyle;
  /** Reply language hint injected into the system prompt (default 'fr'). */
  replyLanguage: ReplyLanguage;
  /** Moteur de lecture vocale des réponses (défaut 'browser'). */
  ttsMode: TtsMode;
  /** Voix : URI de voix navigateur OU id de voix modèle (ex. 'alloy'). */
  ttsVoice: string;
  /** Vitesse de lecture 0.5–2 (défaut 1). */
  ttsRate: number;
  /** Pause entre phrases en ms 0–1000 (défaut 300). */
  ttsPauseSentenceMs: number;
  /** Pause entre paragraphes en ms 0–2000 (défaut 600). */
  ttsPauseParagraphMs: number;
  /** Provider neuronal (clé serveur) ou null. */
  ttsProvider: string | null;
  /** Modèle TTS neuronal compatible ou null. */
  ttsModel: string | null;
}
/** Aggregated model usage over a window (tokens + estimated cost). */
export interface UsageSummary {
  costUsd: number;
  promptTokens: number;
  /** Somme des tokens d'entrée relus depuis le cache provider. */
  cachedTokens: number;
  completionTokens: number;
  runs: number;
  /** Vrai si au moins un appel a des tokens mais un coût inconnu
   *  (modèle non tarifé — le total est partiel, F7). */
  unknownCost: boolean;
}
/** Usage attributed to one Dot over the reporting window. */
export interface DotUsage extends UsageSummary {
  dotId: string;
}
/** Response of GET /api/usage. */
export interface UsageReport {
  today: UsageSummary;
  week: UsageSummary;
  byDot: DotUsage[];
}
/** Vote + commentaire optionnel sur une réponse d'un Dot (retours à corriger). */
export interface Feedback {
  id: string;
  ts: number;
  userId: string | null;
  username: string | null;
  dotId: string | null;
  threadId: string | null;
  messageId: string;
  vote: 1 | -1;
  comment: string | null;
  model: string | null;
  /** Modèle réellement servi s'il diffère de l'alias (routeurs). */
  resolvedModel?: string | null;
}
/** Corps de POST /api/feedback (upsert par compte + message). */
export interface FeedbackInput {
  dotId?: string | null;
  threadId?: string | null;
  messageId: string;
  vote: 1 | -1;
  comment?: string | null;
  model?: string | null;
}
/** Provider configuré pouvant porter la synthèse vocale neuronale.
 *  `gateway` = passerelle (amont TTS incertain, à valider par l'extrait),
 *  `unknown` = modèle à découvrir via le catalogue live. Seuls les
 *  providers réellement configurés (clé présente) sont listés. */
export interface TtsProvider {
  id: string;
  label: string;
  support: 'gateway' | 'unknown';
}
export interface Task {
  id: string;
  /** Compte propriétaire (Phase C1) : une tâche appartient à un seul compte. */
  userId: string;
  prompt: string;
  status: Status;
  intervalSeconds: number | null;
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
  error: string | null;
  lease: string | null;
  leaseUntil: number | null;
  /** Dots-V4 : cron 5 champs optionnel (exclusif avec intervalSeconds). */
  cron?: string | null;
  /** Dots-V4 : fuseau IANA du cron (défaut : fuseau du serveur). */
  timezone?: string | null;
  /** Dots-V4 : sort du dernier run ('ok' | 'failed' | 'late' | 'skipped_busy' | 'interrupted'). */
  lastStatus?: string | null;
  /** Dots-V4 : dernière erreur (gardée même quand la récurrence survit). */
  lastError?: string | null;
  /** Dots-V4 : échecs consécutifs (backoff exponentiel, reset au succès). */
  failCount?: number;
}
export interface Source {
  title: string;
  url: string;
  excerpt: string;
}
export interface Result {
  text: string;
  sources: Source[];
  sample: boolean;
  screenshot?: string;
}
export interface Run {
  id: string;
  taskId: string;
  status: string;
  startedAt: number;
  finishedAt: number | null;
  result: Result | null;
  error: string | null;
}
export interface TaskEvent {
  id: number;
  taskId: string;
  runId: string | null;
  text: string;
  createdAt: number;
}
export interface Memory {
  id: string;
  /** Compte propriétaire (Phase C1) : une mémoire appartient à un seul compte. */
  userId: string;
  text: string;
  createdAt: number;
  /** `manual` (Réglages), `explicit` (demande en chat) ou `extracted` (extraction de tour). */
  source?: 'manual' | 'explicit' | 'extracted';
  /** Conversation d'origine d'une mémoire apprise. */
  threadId?: string | null;
  /** Message d'origine d'une mémoire apprise. */
  messageId?: string | null;
  /** Surface d'origine : `settings` ou `chat`. */
  origin?: 'settings' | 'chat';
}
/** Périmètre d'une mémoire de projet (Lot 11), distinct de la mémoire du compte. */
export type ProjectMemoryScopeType = 'space' | 'dot';
/** Trois réglages opt-in par scope projet (défauts false). */
export interface ProjectMemorySettings {
  enabled: boolean;
  autoExtract: boolean;
  injectEnabled: boolean;
}
/** Fait durable rattaché à un Espace ou un Dot, séparé de `memories`. */
export interface ProjectMemory {
  id: string;
  /** Compte propriétaire : la mémoire projet ne traverse jamais les comptes. */
  userId: string;
  scopeType: ProjectMemoryScopeType;
  scopeId: string;
  text: string;
  createdAt: number;
  /** `manual` (ajout UI), `explicit` (capture explicite outil) ou `extracted`. */
  source?: 'manual' | 'explicit' | 'extracted';
  /** Conversation d'origine d'un fait appris. */
  threadId?: string | null;
  /** Message d'origine d'un fait appris. */
  messageId?: string | null;
  /** Surface d'origine : `settings` ou `chat`. */
  origin?: 'settings' | 'chat';
}
export interface Detail {
  task: Task;
  runs: Run[];
  events: TaskEvent[];
}
export interface State {
  settings: Settings;
  tasks: Task[];
  memories: Memory[];
  /** Capacité serveur (MEMORY_EXTRACTION_ENABLED) en lecture seule. */
  memoryExtractionAvailable?: boolean;
  mode: 'sample' | 'live';
  configured: boolean;
}
export type Action = 'run' | 'pause' | 'cancel' | 'resume';
export interface Space {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  /** Number of pages in the space (only set by GET /workspace). */
  pageCount?: number;
}
export interface Dot {
  id: string;
  /** Compte propriétaire (Phase C1) : un Dot appartient à un seul compte. */
  userId: string;
  /** Default destination for saved pages, not ownership. */
  spaceId: string;
  spaceIds: string[];
  name: string;
  instructions: string;
  researchAllowed: boolean;
  memoryAllowed: boolean;
  /**
   * Mémoire de projet (Lot 11) : autorise ce Dot à utiliser/apprendre la
   * mémoire de son Espace actif ou de son propre scope Dot. Distinct de
   * `memoryAllowed` (mémoire du compte). Défaut true (scope projet reste
   * désactivé par défaut côté réglages).
   */
  projectMemoryAllowed?: boolean;
  createdAt: number;
  /**
   * Interrupteur « outils de coding » du composer (séparation chat
   * général / coding, comme Cetas). OFF = aucun outil exposé au modèle
   * (pas de load_tools, prompt toolsAvailable:false). Défaut true
   * (comportement actuel, fail-open) quand absent.
   */
  toolsEnabled?: boolean;
  learningContainerId?: string | null;
  skillDeliveryEnabled?: boolean;
  /**
   * Skills locaux (host `data/skills`) : autorise search_skills/load_skill
   * pour ce Dot. OFF par défaut (fail-closed) ; le kill switch global et
   * l'allowlist du compte s'appliquent en plus.
   */
  skillsEnabled?: boolean;
  /**
   * Corpus RAG (websearch_agent `/rag/search`) : autorise la pré-recherche
   * silencieuse et l'injection de quelques extraits dans le prompt. OFF par
   * défaut ; le corpus reste une connaissance supplémentaire, jamais une
   * dépendance (fail-open).
   */
  documentsEnabled?: boolean;
  /**
   * Per-Dot provider id (see the server provider registry); null/undefined
   * uses the server default provider.
   */
  provider?: string | null;
  /** Per-Dot model override; null/undefined uses the global default. */
  model?: string | null;
  /**
   * Reasoning effort sent to the model: 'none' disables thinking, 'low' /
   * 'medium' / 'high' enable it. null/undefined uses the model default.
   */
  reasoningEffort?: string | null;
  /**
   * Avatar id (see `AVATAR_IDS` in `./avatars`); null = identity-derived.
   */
  avatar?: string | null;
  /**
   * Budget de contexte en tokens (phase 6) : 32768/65536/131072 pour le chat
   * général ; null/undefined = Max (agentique, contexte natif maximal).
   */
  contextBudget?: number | null;
  /**
   * Stratégie de compaction (phase 9) : 'native' (défaut) ou 'magic-compact'.
   */
  compactionStrategy?: 'native' | 'magic-compact' | null;
  /**
   * Modèle des appels annexes (notes de session, résumés de compaction) :
   * null = réglage du serveur (env AGENT_AUX_*), 'off' = modèle du tour,
   * sinon modèle dédié prioritaire sur l'env. Voir `./aux-model`.
   */
  auxModel?: DotAuxModel;
}
export interface Conversation {
  id: string;
  dotId: string;
  ownerId: string;
  title: string;
  createdAt: number;
  /** Phase D : true = la session maître du compte (sa 1ère requête). */
  isMaster: boolean;
  /** Last turn time; falls back to createdAt in the UI when absent. */
  updatedAt?: number | null;
  /** One-line outcome of the last turn (Muse-style activity card subtitle). */
  summary?: string | null;
  /** Frozen at creation; null means this conversation does not participate. */
  learningContainerId?: string | null;
}
export interface CallReceipt {
  anchorMessageId?: string | null;
  id: string;
  threadId: string;
  startedAt: number;
  endedAt: number | null;
  status: 'connecting' | 'active' | 'ended' | 'failed';
  transcript: string;
  error: string | null;
}
export interface SetupStatus {
  model: boolean;
  browser: boolean;
  voice: boolean;
  slack: string;
  missing: string[];
}
export interface WorkspaceState {
  spaces: Space[];
  dots: Dot[];
  conversations: Conversation[];
  setup: SetupStatus;
  calls: CallReceipt[];
}
