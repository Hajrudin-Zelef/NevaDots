import {
  incrementCounter,
  observeCaught,
  observeError,
  observeHistogram,
  recordEvent,
} from './observability.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { parallelSources } from './parallel.js';
import { pageReviewTool } from '../shared/page-review.js';
import { estimateCostUsd } from '../shared/pricing.js';
import { ComputerService } from './computer-service.js';
import { computerTools } from './computer-tools.js';
import {
  EXTERNAL_APPROVAL_PREFIX,
  EXTERNAL_TOOL_NAME,
  externalAccountTools,
} from './external-tools.js';
import { ConnectionService } from './connections.js';
import { connectionTools } from './connection-tools.js';
import { connectionActionTool } from '../shared/connection-types.js';
import { pageAccess, pageTools } from './page-tools.js';
import { cachePage, grepPage, slicePage, summarizePage } from './page-cache.js';
import {
  archiveResult,
  hasArchives,
  recallArchived,
  searchArchived,
} from './tool-archive.js';
import {
  compactMessages,
  compactionWindow,
  estimateReserveTokens,
  type ChatMessage,
} from './context-compaction.js';
import { magicCompactMessages } from './magic-compaction.js';
import {
  createAuxFetch,
  effectiveAuxConfig,
  resolveAuxTarget,
} from './aux-model.js';
import {
  EMPTY_RAG,
  prefersRecentHits,
  searchRag,
  selectHits,
  type RagFreshness,
  type RagHit,
} from './rag.js';
import { createCorpusTool, MAX_CORPUS_TOOL_CALLS } from './corpus-tool.js';
import { prefetchRagForThread, takePrefetchedRag } from './rag-prefetch.js';
import {
  mergeTurnFacts,
  recallTurnFacts,
  rememberTurnFacts,
} from './corpus-memory.js';
import { rewriteCorpusQuery } from './corpus-rewrite.js';
import { calculateTool } from './calculator.js';
import { readFirstChunk, rebuildResponse, withIdleTimeout } from './ttft.js';
import { modelSupportsTools } from './model-capabilities.js';
import { classifyModelError } from './model-errors.js';
import {
  isTransientStatus,
  retargetChatCompletions,
  retryDelayMs,
  sameChatTarget,
  shouldFailover,
  sleep,
  type ChatTarget,
} from './model-failover.js';
import { AbstractAgent } from '@ag-ui/client';
import {
  type BaseEvent,
  type RunAgentInput,
  type ToolCallEndEvent,
  type ToolCallStartEvent,
  EventType,
} from '@ag-ui/core';
import {
  BuiltInAgent,
  type ToolDefinition,
  defineTool,
  convertInputToTanStackAI,
} from '@copilotkit/runtime/v2';
import {
  chat,
  maxIterations,
  type AnyServerTool,
  type ChatMiddleware,
} from '@tanstack/ai';
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import { tanstackTools } from './tanstack-tools.js';
import { Observable } from 'rxjs';
import { z } from 'zod';
import { Store } from './store.js';
import { WorkspaceStore } from './workspace.js';
import type { PlatformConfig } from './platform-config.js';
import { defaultProvider, findProvider } from './providers.js';
import { browserResponse } from './research.js';
import { answerObserver, type SetupTelemetry } from './setup-telemetry.js';
import {
  buildReasoningStats,
  createReasoningFetch,
  getReasoningStats,
  saveReasoningStats,
} from './reasoning.js';
import { StepTracker, stepLabelForTool } from './agent-steps.js';
import { pickAutoReasoningEffort } from './reasoning-effort.js';
import { buildPromptParts } from './agent-prompt.js';
import {
  lastUserText,
  isContextualFollowUp,
  messageText,
  ragQueriesForTurn,
  topicHint,
} from './thread-context.js';
import type { FollowUpScheduler } from './follow-ups.js';
import type { MemoryExtractor } from './memory-extractor.js';
import { projectMemoryNoteTool } from './project-memory-tools.js';
import {
  clipHeadTail,
  prependTurnContext,
  withCacheSession,
} from './prompt-cache.js';
import { asksToRemember, captureExplicitMemory } from './memory-capture.js';
import { ATTACHMENT_BLOCK_PREFIX } from '../shared/message-injection.js';
import { suggestSkills } from './skills-routing.js';
import { injectAttachedImages } from './attached-images.js';
import { screenshotMiddleware } from './screenshot-middleware.js';
import { generateArchiveTool, generateFileTool } from './generate-file.js';
import { pdfTools } from './pdf-tools.js';
import { pdfWriteTools } from './pdf-write-tools.js';
import { skillTools } from './skill-tools.js';
import { sessionBrainTools } from './session-brain-tools.js';
import {
  createToolGroupRuntime,
  filterToolCollisions,
  type ToolGroup,
  type ToolGroupState,
} from './tool-groups.js';
import type { SessionBrainStore } from './session-brain.js';
import type { SessionBrainSummarizer } from './session-brain-summarizer.js';
import type { SkillLibrary } from './skills-library.js';
const channelError = () => ({
  type: EventType.RUN_ERROR,
  message:
    'NevaDots could not complete this request. Please check the app and try again.',
});
/** Wall-clock ceiling for one chat turn (env AGENT_TURN_TIMEOUT_MS). */
const DEFAULT_TURN_TIME_LIMIT_MS = 60 * 60_000;
/** Flux modèle muet après son premier morceau : coupé au-delà (5 min). */
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 5 * 60_000;
/** Relances d'une erreur passagère du provider (429/5xx/réseau), hors loopback. */
const MODEL_TRANSIENT_RETRIES = 2;
/**
 * Safety cap on model turns inside one chat turn (env
 * AGENT_MAX_ITERATIONS). The loop stops naturally as soon as the model
 * returns a final answer (no tool call); this only guards runaway loops.
 */
const DEFAULT_MAX_AGENT_ITERATIONS = 200;
/** Hard ceiling on the estimated cost of one turn (env AGENT_MAX_TURN_COST_USD). */
const DEFAULT_MAX_TURN_COST_USD = 1;
function formatDuration(ms: number): string {
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.round(ms / 1000)} s`;
}
/**
 * Isolation des runs concurrents : un répartiteur `fetch` installé une seule
 * fois délègue au wrapper du run courant (contexte asynchrone porté par
 * `runFetchStorage`), sinon au `fetch` racine capturé à l'installation.
 * Fini l'écrasement mutuel de `globalThis.fetch` entre deux tours (mauvais
 * hooks reasoning, mauvaise cible modèle, garde-coût et abort du voisin).
 */
const runFetchStorage = new AsyncLocalStorage<typeof fetch>();
let fetchDispatcherRoot: typeof fetch = globalThis.fetch;
function fetchDispatcher(
  this: unknown,
  ...args: Parameters<typeof fetch>
): ReturnType<typeof fetch> {
  const scoped = runFetchStorage.getStore();
  const impl = scoped ?? fetchDispatcherRoot;
  return (impl as typeof fetch).apply(this, args);
}
function ensureFetchDispatcher(): typeof fetch {
  if (globalThis.fetch !== fetchDispatcher) {
    // Un stub de test (ou un autre patch) a remplacé le global : il devient
    // la nouvelle racine, puis le répartiteur est reposé par-dessus.
    fetchDispatcherRoot = globalThis.fetch;
    globalThis.fetch = fetchDispatcher;
  }
  return fetchDispatcherRoot;
}
/**
 * Couture de test (isolation fetch) : le stockage du run courant et
 * l'installation du répartiteur. Usage réservé aux tests.
 */
export const __fetchIsolation = {
  storage: runFetchStorage,
  ensureDispatcher: ensureFetchDispatcher,
};
/**
 * Cap the size of a tool result fed back to the model. Large page/terminal
 * outputs are kept in full for the UI (capture/brief) but resent to the model
 * on every agent iteration; truncating here keeps each prompt small so turns
 * stay fast (the model only needs a representative excerpt).
 */
const TOOL_RESULT_LIMIT = 6000;
/**
 * Combine le toggle « outils de coding » du Dot avec la capacité du
 * modèle (sonde LiteLLM) : le modèle ne voit des outils que si les deux
 * sont vrais. `dot.toolsEnabled` absent (Dots historiques) = ON
 * (fail-open : comportement actuel conservé).
 */
export function resolveEffectiveTools(
  dotToolsEnabled: boolean | undefined,
  toolsAllowed: boolean,
): boolean {
  return dotToolsEnabled !== false && toolsAllowed;
}
export class DotAgent extends AbstractAgent {
  private inner?: BuiltInAgent;
  private controller?: AbortController;
  constructor(
    private store: Store,
    private workspace: WorkspaceStore,
    private config: PlatformConfig,
    private dotId: string,
    private channel = false,
    private setupTelemetry?: SetupTelemetry,
    private skills?: SkillLibrary,
    private sessionBrains?: SessionBrainStore,
    private sessionSummarizer?: SessionBrainSummarizer,
    private toolGroupState?: ToolGroupState,
    private followUps?: FollowUpScheduler,
    private memoryExtractor?: MemoryExtractor,
    private projectMemoryExtractor?: MemoryExtractor,
  ) {
    super({ agentId: dotId });
  }
  clone() {
    return new DotAgent(
      this.store,
      this.workspace,
      this.config,
      this.dotId,
      this.channel,
      this.setupTelemetry,
      this.skills,
      this.sessionBrains,
      this.sessionSummarizer,
      this.toolGroupState,
      this.followUps,
      this.memoryExtractor,
      this.projectMemoryExtractor,
    );
  }
  abortRun() {
    this.controller?.abort();
    this.inner?.abortRun();
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable((subscriber) => {
      const controller = new AbortController();
      this.controller = controller;
      let subscription: { unsubscribe(): void } | undefined;
      let watcher: ReturnType<typeof setInterval> | undefined;
      let timedOut = false;
      let costExceeded = false;
      let iterationsExhausted = false;
      let finished = false;
      let configurationFailure = false;
      // RUN_ERROR déjà poussé par l'interception (next) : l'erreur de flux
      // qui suit ne doit pas le dupliquer.
      let runErrorShown = false;
      let sessionNotesBefore: string | undefined;
      let sessionNotes: string | undefined;
      let assistantText = '';
      const assistantMessageIds = new Set<string>();
      // Dernier message assistant ayant reçu du texte : un TEXT_MESSAGE_START
      // sans contenu (avant des appels d'outils) ne doit pas servir d'ancre.
      let lastTextAssistantId: string | undefined;
      const turnStartedAt = Date.now();
      const runId = (input as { runId?: string }).runId;
      let runTraceClosed = false;
      const finishRunTrace = (outcome: string, error?: unknown) => {
        if (runTraceClosed) return;
        runTraceClosed = true;
        incrementCounter('agent_runs_total', { outcome });
        if (error) {
          observeError('agent', 'run_failed', error, {
            runId,
            threadId: input.threadId,
            dotId: this.dotId,
            durationMs: Date.now() - turnStartedAt,
          });
        } else {
          recordEvent('info', 'agent', 'run_finished', {
            outcome,
            runId,
            threadId: input.threadId,
            dotId: this.dotId,
            durationMs: Date.now() - turnStartedAt,
          });
        }
      };
      recordEvent('info', 'agent', 'run_started', {
        runId,
        threadId: input.threadId,
        dotId: this.dotId,
      });
      const turnUsage = {
        promptTokens: 0,
        completionTokens: 0,
        cachedTokens: 0,
        calls: 0,
        resolvedModel: null as string | null,
      };
      const userTurnText = lastUserText(input.messages);
      // Phase 3 : associe chaque appel d'outil à son libellé d'étape
      // (TOOL_CALL_END ne porte pas le nom de l'outil). Le compteur
      // garantit un protocole équilibré même en cas d'appels parallèles.
      const stepTracker = new StepTracker();
      const observe = answerObserver((event) =>
        this.setupTelemetry?.capture(event),
      );
      const turnTimeLimitMs =
        this.config.turnTimeLimitMs ?? DEFAULT_TURN_TIME_LIMIT_MS;
      const timeout = setTimeout(() => {
        timedOut = true;
        observe({ type: EventType.RUN_ERROR });
        this.abortRun();
      }, turnTimeLimitMs);
      const maxTurnCostUsd =
        this.config.maxTurnCostUsd ?? DEFAULT_MAX_TURN_COST_USD;
      /** Ce qui a été consommé avant l'arrêt (« 42 tours, 0,87 $ estimés »). */
      const consumed = (): string => {
        const parts: string[] = [];
        if (turnUsage.calls > 0)
          parts.push(
            `${turnUsage.calls} tour${turnUsage.calls > 1 ? 's' : ''}`,
          );
        const cost = estimateCostUsd(
          turnUsage.resolvedModel ??
            this.workspace.dot(this.dotId)?.model ??
            '',
          turnUsage.promptTokens,
          turnUsage.completionTokens,
          turnUsage.cachedTokens,
        );
        if (cost != null) parts.push(`${cost.toFixed(2)} $ estimés`);
        return parts.join(', ');
      };
      const timeLimitError = () => {
        const used = consumed();
        return {
          type: EventType.RUN_ERROR,
          message: `Ce tour a atteint la limite de temps (${formatDuration(turnTimeLimitMs)})${used ? ` après ${used}` : ''} et a été arrêté. Dis « continue » pour reprendre, ou découpe la demande.`,
        };
      };
      const costLimitError = () => {
        const used = consumed();
        return {
          type: EventType.RUN_ERROR,
          message: `Ce tour a dépassé la limite de coût (${maxTurnCostUsd.toFixed(2)} $)${used ? ` après ${used}` : ''} et a été arrêté. Dis « continue » pour reprendre, ou augmente AGENT_MAX_TURN_COST_USD.`,
        };
      };
      const iterationsLimitError = () => {
        const used = consumed();
        return {
          type: EventType.RUN_ERROR,
          message: `Ce tour a atteint la limite de tours de modèle${used ? ` (${used})` : ''} et a été arrêté. Dis « continue » pour reprendre, ou découpe la demande.`,
        };
      };
      // Reasoning capture teardown hooks (assigned inside try when used).
      let closeReasoning: () => void = () => {};
      let restoreFetch: () => void = () => {};
      try {
        const dot = this.workspace.dot(this.dotId);
        if (!dot) throw new Error('Specialist Dot not found.');
        // Phase E : limite de consommation mensuelle (dure) — un tour
        // qui démarre alors que la limite est atteinte est refusé.
        const limits = this.workspace.userLimits();
        if (
          limits?.monthlyLimitUsd != null &&
          this.store.monthCostUsd() >= limits.monthlyLimitUsd
        )
          throw new Error('Monthly usage limit reached.');
        if (
          this.channel &&
          !this.workspace
            .conversations()
            .some((thread) => thread.id === input.threadId)
        )
          this.workspace.bindThread(
            input.threadId,
            dot.id,
            'Slack conversation',
          );
        this.workspace.requireThread(input.threadId, dot.id);
        // Resolve the Dot's provider (falling back to the server default) and
        // use its endpoint + key. `dot.model` may override the provider default.
        const fallbackDefault =
          this.config.providerRegistry?.effectiveDefault();
        const explicitProvider = findProvider(
          this.config.providers,
          dot.provider,
        );
        const provider =
          explicitProvider ??
          findProvider(this.config.providers, fallbackDefault?.provider) ??
          defaultProvider(this.config.providers);
        const apiKey = provider?.apiKey ?? this.config.apiKey;
        const baseUrl =
          provider?.baseUrl ??
          this.config.baseUrl ??
          'https://api.openai.com/v1';
        const model =
          dot.model ??
          (explicitProvider
            ? explicitProvider.models[0]
            : fallbackDefault?.model) ??
          this.config.model ??
          provider?.models[0];
        // Phase E : provider / modèle autorisés pour ce compte (le
        // modèle résolu — explicite ou défaut — doit être autorisé).
        if (
          limits?.allowedProviders &&
          provider &&
          !limits.allowedProviders.includes(provider.id)
        )
          throw new Error(
            `Provider "${provider.id}" is not allowed for this account.`,
          );
        if (
          limits?.allowedModels &&
          model &&
          !limits.allowedModels.includes(model)
        )
          throw new Error(`Model "${model}" is not allowed for this account.`);
        if (!apiKey || !model) {
          configurationFailure = true;
          this.setupTelemetry?.capture({
            kind: 'setup_failed',
            step: 'setup_required',
            error_class: 'configuration_missing',
          });
          throw new Error('Model configuration is required.');
        }
        const initialSettings = this.store.settings();
        const initialConnections = this.workspace.connections.fingerprint(
          dot.id,
        );
        const initialSkillsAllowed = this.workspace.skillsAllowed();
        const check = () => {
          const settings = this.store.settings();
          const current = this.workspace.dot(dot.id);
          if (
            settings.paused ||
            !current ||
            settings.researchAllowed !== initialSettings.researchAllowed ||
            settings.memoryAllowed !== initialSettings.memoryAllowed ||
            current.memoryAllowed !== dot.memoryAllowed ||
            current.projectMemoryAllowed !== dot.projectMemoryAllowed ||
            current.learningContainerId !== dot.learningContainerId ||
            current.skillDeliveryEnabled !== dot.skillDeliveryEnabled ||
            current.skillsEnabled !== dot.skillsEnabled ||
            this.workspace.skillsAllowed() !== initialSkillsAllowed ||
            current.researchAllowed !== dot.researchAllowed ||
            (current.toolsEnabled ?? true) !== (dot.toolsEnabled ?? true) ||
            current.spaceId !== dot.spaceId ||
            this.workspace.connections.fingerprint(dot.id) !==
              initialConnections ||
            JSON.stringify(current.spaceIds) !== JSON.stringify(dot.spaceIds)
          )
            this.abortRun();
          controller.signal.throwIfAborted();
        };
        check();
        watcher = setInterval(() => {
          try {
            check();
          } catch (error) {
            observeCaught('dot-agent', 'run', error);
            this.abortRun();
          }
        }, 100);
        const computer = new ComputerService(
          this.workspace,
          this.config,
          () => this.store.settings().paused,
        );
        const tools: ToolDefinition[] =
          dot.researchAllowed &&
          initialSettings.researchAllowed &&
          this.config.webSearchProvider === 'browser' &&
          !computer.configured
            ? [
                defineTool({
                  name: 'read_public_page',
                  description:
                    'Read a provided canonical public HTTP(S) URL in a separate read-only browser. Returns a compact outline and a short head excerpt with a pageId; use read_page_slice or grep_page to read more. No web search, redirects, authenticated sites, or write actions.',
                  parameters: z.object({ url: z.string().url().max(2048) }),
                  execute: async ({ url }) => {
                    check();
                    if (!this.store.settings().researchAllowed)
                      throw new Error('Research permission is disabled.');
                    if (!this.config.browserUrl || !this.config.browserSecret)
                      throw new Error(
                        'Browser is not configured: set BROWSER_URL and BROWSER_SECRET.',
                      );
                    const response = await fetch(
                      `${this.config.browserUrl.replace(/\/$/, '')}/browse`,
                      {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: `Bearer ${this.config.browserSecret}`,
                        },
                        body: JSON.stringify({ url }),
                        signal: controller.signal,
                      },
                    );
                    if (response.status === 429)
                      throw new Error(
                        'Browser is busy (too many pages being read at once). Retry this URL in a few seconds.',
                      );
                    if (!response.ok)
                      throw new Error(
                        `Browser returned HTTP ${response.status}. Provide a public canonical page URL; redirects and private addresses are blocked.`,
                      );
                    const page = browserResponse.parse(await response.json());
                    check();
                    this.workspace.saveCapture(input.threadId, {
                      sample: false,
                      text: page.text,
                      sources: [
                        {
                          title: page.title,
                          url: page.url,
                          excerpt: page.text.slice(0, 320),
                        },
                      ],
                      screenshot: page.screenshot,
                    });
                    return summarizePage(
                      cachePage(page.title, page.url, page.text),
                    );
                  },
                }),
              ]
            : [];
        if (
          dot.researchAllowed &&
          initialSettings.researchAllowed &&
          (this.config.webSearchProvider ?? 'parallel') === 'parallel'
        ) {
          const capture = async (
            objective: string,
            urls?: string[],
            searchQueries?: string[],
          ) => {
            const limitations: string[] = [];
            check();
            const sources = await parallelSources(
              {
                objective,
                urls,
                sessionId: input.threadId,
                searchQueries,
                onWarning: (message) => limitations.push(message),
              },
              this.config,
              controller.signal,
            );
            check();
            this.workspace.saveCapture(input.threadId, {
              sample: false,
              text:
                sources
                  .map((page) => `${page.title}\n${page.url}\n${page.text}`)
                  .join('\n\n') +
                (limitations.length
                  ? `\n\nSource limitations: ${limitations.join(' ')}`
                  : ''),
              sources: sources.map((page) => ({
                title: page.title,
                url: page.url,
                excerpt: page.text.slice(0, 320),
              })),
            });
            const pages = sources.map((page) =>
              summarizePage(cachePage(page.title, page.url, page.text)),
            );
            return { pages, limitations };
          };
          tools.push(
            defineTool({
              name: 'search_web',
              description:
                'Search public web sources for a research question. Returns a compact outline and a short head excerpt per source with a pageId; use read_page_slice or grep_page to read more. Return source URLs for citations. Sends the question to Parallel.',
              parameters: z.object({
                objective: z.string().min(1).max(4000),
                search_queries: z
                  .array(z.string().min(1).max(200))
                  .min(1)
                  .max(3)
                  .describe(
                    'One to three concise keyword queries, ideally 3–6 words each.',
                  ),
              }),
              execute: ({ objective, search_queries }) =>
                capture(objective, undefined, search_queries),
            }),
            defineTool({
              name: 'read_public_page',
              description:
                'Read a public HTTP(S) URL with Parallel. Returns a compact outline and a short head excerpt with a pageId; use read_page_slice or grep_page to read more. No authenticated browsing or write actions.',
              parameters: z.object({ url: z.string().url().max(2048) }),
              execute: ({ url }) =>
                capture('Read the page for relevant source evidence.', [url]),
            }),
          );
        }
        if (dot.researchAllowed && initialSettings.researchAllowed) {
          tools.push(
            defineTool({
              name: 'read_page_slice',
              description:
                'Read a line range from a page previously returned by read_public_page or search_web, using its pageId. Prefer this to re-fetching a URL.',
              parameters: z.object({
                pageId: z.string(),
                from: z.number().int().min(1).describe('First line, 1-based.'),
                to: z
                  .number()
                  .int()
                  .min(1)
                  .optional()
                  .describe('Last line, inclusive. Defaults to 120 lines.'),
              }),
              execute: async ({ pageId, from, to }) => {
                check();
                return slicePage(pageId, from, to);
              },
            }),
            defineTool({
              name: 'grep_page',
              description:
                'Search a page previously returned by read_public_page or search_web for a keyword, using its pageId. Returns matching line numbers for read_page_slice.',
              parameters: z.object({
                pageId: z.string(),
                query: z.string().min(1).max(200),
              }),
              execute: async ({ pageId, query }) => {
                check();
                return grepPage(pageId, query);
              },
            }),
          );
        }
        // Recall tools only appear once a truncated tool result was archived in
        // an earlier turn (saves schema tokens otherwise).
        if (hasArchives(input.threadId)) {
          const recallExecute = async ({ id }: { id: string }) => {
            check();
            const entry = recallArchived(id);
            if (!entry)
              throw new Error(
                'Unknown or expired archive id. Read it again instead.',
              );
            return {
              id: entry.id,
              label: entry.label,
              text: entry.text.slice(0, 20000),
            };
          };
          tools.push(
            defineTool({
              name: 'recall',
              description:
                'Retrieve the full text of a tool result archived earlier because it was too large to keep in context. The id appears in a "[résultat tronqué …]" marker.',
              parameters: z.object({ id: z.string() }),
              execute: recallExecute,
            }),
            // Phase 9 : alias Magic Compact pour le contenu omis.
            defineTool({
              name: 'read_omitted_content',
              description:
                'Retrieve omitted tool I/O archived during Magic Compact compaction. The id appears in a "[contenu omis …]" marker.',
              parameters: z.object({ id: z.string() }),
              execute: recallExecute,
            }),
            defineTool({
              name: 'recall_search',
              description:
                'Search tool results archived earlier in this conversation for a keyword, returning matching ids to recall.',
              parameters: z.object({
                query: z.string().min(1).max(200),
              }),
              execute: async ({ query }) => {
                check();
                const matches = searchArchived(input.threadId, query).map(
                  (entry) => ({
                    id: entry.id,
                    label: entry.label,
                    excerpt: entry.text.slice(0, 240),
                  }),
                );
                return {
                  matches,
                  note: matches.length
                    ? 'Use recall(id=…) for the full text.'
                    : 'No archived result matched. Try a shorter keyword.',
                };
              },
            }),
          );
        }
        // Owner approval happens in the web app's chat, so channel turns and
        // headless runs cannot use approval-gated connection tools.
        const clientTools = this.channel
          ? []
          : input.tools.filter((tool) =>
              [pageReviewTool.name, connectionActionTool.name].includes(
                tool.name,
              ),
            );
        const approvals = clientTools.some(
          (tool) => tool.name === connectionActionTool.name,
        );
        const connected = connectionTools(
          new ConnectionService(
            this.workspace.connections,
            undefined,
            undefined,
            () => this.workspace.isAdmin(),
          ),
          dot.id,
          input.threadId,
          check,
          controller.signal,
          approvals,
        );
        const pages = pageAccess(
          this.workspace,
          dot.spaceId,
          input.threadId,
          check,
        );
        const pageContext = pages.context();
        const memories =
          initialSettings.memoryAllowed &&
          initialSettings.memoryInjectionEnabled &&
          dot.memoryAllowed
            ? this.store.memories().map((memory) => memory.text)
            : [];
        // Mémoire de projet (Lot 11) : Espace explicitement actif uniquement
        // (page liée à la conversation), jamais dot.spaceIds ; le scope Dot
        // reste indépendant. Les deux blocs sont séparés du compte.
        const projectMemoryBlocks: Array<{
          scopeType: 'space' | 'dot';
          scopeName: string;
          memories: string[];
        }> = [];
        if (dot.projectMemoryAllowed !== false) {
          const activeSpaceId = pageContext?.spaceId;
          if (activeSpaceId) {
            const activeSpace = this.workspace.space(activeSpaceId);
            if (
              activeSpace &&
              this.workspace.canAccessSpace(dot.id, activeSpaceId)
            ) {
              const spaceSettings = this.store.projectMemory.settings(
                'space',
                activeSpaceId,
              );
              if (spaceSettings.enabled && spaceSettings.injectEnabled) {
                const facts = this.store.projectMemory
                  .memories('space', activeSpaceId)
                  .map((memory) => memory.text);
                if (facts.length)
                  projectMemoryBlocks.push({
                    scopeType: 'space',
                    scopeName: activeSpace.name,
                    memories: facts,
                  });
              }
            }
          }
          const dotSettings = this.store.projectMemory.settings('dot', dot.id);
          if (dotSettings.enabled && dotSettings.injectEnabled) {
            const facts = this.store.projectMemory
              .memories('dot', dot.id)
              .map((memory) => memory.text);
            if (facts.length)
              projectMemoryBlocks.push({
                scopeType: 'dot',
                scopeName: dot.name,
                memories: facts,
              });
          }
        }
        // Mémoire explicite (« retiens que… ») : déterministe, sans modèle.
        // Le fait est enregistré avec sa provenance et visible dès ce tour.
        const explicitRequest = captureExplicitMemory(userTurnText);
        const explicitMemory =
          initialSettings.memoryAllowed && dot.memoryAllowed
            ? explicitRequest
            : null;
        const savedMemory = explicitMemory
          ? this.store.learnMemory({
              text: explicitMemory,
              threadId: input.threadId,
              messageId: lastUserMessageId(input.messages),
            })
          : null;
        if (
          savedMemory &&
          initialSettings.memoryInjectionEnabled &&
          dot.memoryAllowed
        )
          memories.push(savedMemory.text);
        // Un Dot est une surface publique : il ne reçoit jamais le cerveau
        // Operator de développement (`.operator`/`~/.operator`). Seules les
        // mémoires SQLite, explicitement autorisées, sont injectées.
        // --- Reasoning capture -------------------------------------------------
        // Tee the provider SSE stream for reasoning deltas and re-emit them as
        // AG-UI REASONING_* events. If the provider emits no reasoning, nothing
        // is emitted and the client panel never opens.
        const reasoningMessageId = `reasoning-${input.threadId}-${Date.now()}`;
        // The TanStack adapter also emits its own reasoning message, but it
        // never closes it, which left the AG-UI stream malformed and swallowed
        // the assistant reply. We emit the canonical reasoning events from the
        // SSE tee below and drop the adapter's duplicates in the subscription.
        let reasoningLive = false;
        let reasoningClosed = false;
        // Corpus réellement injecté dans le prompt de ce tour (null tant que
        // la pré-recherche n'a pas eu lieu) — exposé dans les stats du message.
        let ragCorpusStats:
          { hits: number; version: string; bm25Top?: number } | undefined;
        let ragCorpusVersion = 'unknown';
        const emitReasoning = (event: BaseEvent) => {
          if (finished || reasoningClosed) return;
          try {
            subscriber.next(event);
          } catch (error) {
            observeCaught('dot-agent', 'emitReasoning', error);
            // Subscriber gone; the teardown below closes the phase.
          }
        };
        closeReasoning = () => {
          if (!reasoningLive || reasoningClosed) return;
          reasoningClosed = true;
          emitReasoning({
            type: EventType.REASONING_MESSAGE_END,
            messageId: reasoningMessageId,
          });
          emitReasoning({ type: EventType.REASONING_END });
        };
        const reasoningHooks = {
          onStart: () => {
            reasoningLive = true;
            emitReasoning({
              type: EventType.REASONING_START,
              messageId: reasoningMessageId,
            });
            emitReasoning({
              type: EventType.REASONING_MESSAGE_START,
              messageId: reasoningMessageId,
              role: 'reasoning',
            });
          },
          onDelta: (text: string) => {
            emitReasoning({
              type: EventType.REASONING_MESSAGE_CONTENT,
              messageId: reasoningMessageId,
              delta: text,
            });
          },
          onAnswerStart: () => closeReasoning(),
          onUsage: (info: {
            promptTokens: number | null;
            completionTokens: number | null;
            cachedTokens: number | null;
            resolvedModel: string | null;
          }) => {
            turnUsage.promptTokens += info.promptTokens ?? 0;
            turnUsage.completionTokens += info.completionTokens ?? 0;
            turnUsage.cachedTokens += info.cachedTokens ?? 0;
            turnUsage.calls += 1;
            if (info.resolvedModel)
              turnUsage.resolvedModel = info.resolvedModel;
            // Modèle réellement servi (routeurs) s'il diffère de l'alias
            // demandé ; coût calculé sur le servi quand il est connu.
            // `effectiveTarget` suit une bascule à chaud en cours de tour.
            const servedModel = info.resolvedModel ?? effectiveTarget.model;
            // Une ligne par appel modèle (y compris sans reasoning).
            // messageId opportuniste (souvent null : l'adaptateur n'a
            // pas encore émis les ids) — le RUN_FINISHED relie (F9).
            const servedIds = [...assistantMessageIds];
            try {
              this.store.recordUsage({
                ts: Date.now(),
                dotId: dot.id,
                model: effectiveTarget.model,
                resolvedModel:
                  info.resolvedModel &&
                  info.resolvedModel !== effectiveTarget.model
                    ? info.resolvedModel
                    : null,
                messageId: servedIds.length
                  ? servedIds[servedIds.length - 1]
                  : null,
                promptTokens: info.promptTokens,
                completionTokens: info.completionTokens,
                cachedTokens: info.cachedTokens,
                costUsd: estimateCostUsd(
                  servedModel,
                  info.promptTokens,
                  info.completionTokens,
                  info.cachedTokens,
                ),
              });
            } catch (error) {
              observeCaught('dot-agent', 'onUsage', error);
              // Usage is best-effort; never break a run on a metrics write.
            }
            const turnCostUsd = estimateCostUsd(
              servedModel,
              turnUsage.promptTokens,
              turnUsage.completionTokens,
              turnUsage.cachedTokens,
            );
            if (
              !costExceeded &&
              turnCostUsd != null &&
              turnCostUsd > maxTurnCostUsd
            ) {
              costExceeded = true;
              console.warn(
                `[agent] turn cost limit reached ($${turnCostUsd.toFixed(4)} > $${maxTurnCostUsd}) for dot ${dot.id}`,
              );
              observe({ type: EventType.RUN_ERROR });
              this.abortRun();
            }
          },
          onEnd: (info: {
            promptTokens: number | null;
            completionTokens: number | null;
            cachedTokens: number | null;
            durationMs: number;
          }) => {
            const stats = buildReasoningStats(effectiveTarget.model, {
              promptTokens:
                turnUsage.calls > 0
                  ? turnUsage.promptTokens
                  : info.promptTokens,
              completionTokens:
                turnUsage.calls > 0
                  ? turnUsage.completionTokens
                  : info.completionTokens,
              cachedTokens:
                turnUsage.calls > 0
                  ? turnUsage.cachedTokens
                  : info.cachedTokens,
              durationMs: info.durationMs,
              resolvedModel: turnUsage.resolvedModel,
              corpus: ragCorpusStats,
            });
            saveReasoningStats(reasoningMessageId, stats);
            // F9 : relie les appels du tour aux messages servis.
            if (assistantMessageIds.size)
              try {
                this.store.bindUsageMessages(
                  [...assistantMessageIds],
                  dot.id,
                  turnStartedAt,
                );
              } catch (error) {
                observeCaught('dot-agent', 'onEnd', error);
                // Best-effort.
              }
            closeReasoning();
          },
        };
        const previousFetch = ensureFetchDispatcher();
        // Sonde facultative (LiteLLM) démarrée tôt, attendue dans la factory.
        // Fail-open : seuls les modèles explicitement sans outils sont restreints.
        const capabilityPromise = modelSupportsTools({
          providerId: provider?.id,
          baseUrl,
          model,
          apiKey,
          fetchImpl: previousFetch,
          signal: controller.signal,
        });
        const chatCompletionsUrl = baseUrl
          .replace(/\/$/, '')
          .concat('/chat/completions');
        const isChatCompletions = (url: string) =>
          url.startsWith(chatCompletionsUrl);
        const reasoningFetch = createReasoningFetch(
          previousFetch,
          isChatCompletions,
          reasoningHooks,
        );
        // Bascule à chaud : le tour est parti avec `model` / `baseUrl`,
        // mais le Dot peut changer de modèle en cours de route (modèle en
        // erreur API, quota épuisé…). On relit la cible courante à chaque
        // requête et on réécrit celle-ci vers elle : le tour continue avec
        // le nouveau modèle, sur le même historique, sans rupture visible.
        // Le wrapper vit dans le contexte asynchrone du run (jamais dans le
        // global partagé) : deux runs concurrents ne se mélangent plus.
        let effectiveTarget: ChatTarget = {
          providerId: provider?.id ?? null,
          model: model ?? '',
          apiKey: apiKey ?? '',
          baseUrl,
        };
        const currentTarget = (): ChatTarget | null => {
          const current = this.workspace.dot(this.dotId);
          if (!current) return null;
          const explicit = findProvider(
            this.config.providers,
            current.provider,
          );
          const target =
            explicit ??
            findProvider(this.config.providers, fallbackDefault?.provider) ??
            defaultProvider(this.config.providers);
          const key = target?.apiKey ?? this.config.apiKey;
          const base =
            target?.baseUrl ??
            this.config.baseUrl ??
            'https://api.openai.com/v1';
          const name =
            current.model ??
            (explicit ? explicit.models[0] : fallbackDefault?.model) ??
            this.config.model ??
            target?.models[0];
          return key && name
            ? {
                providerId: target?.id ?? null,
                model: name,
                apiKey: key,
                baseUrl: base,
              }
            : null;
        };
        /** Réécrit la requête si le Dot a changé de modèle depuis le départ. */
        const moveToCurrentModel = (init?: RequestInit) => {
          const target = currentTarget();
          if (!target || sameChatTarget(target, effectiveTarget)) return null;
          const moved = retargetChatCompletions(init, target);
          return moved ? { ...moved, target } : null;
        };
        /**
         * Modèle de secours quand le premier token dépasse `ttftTimeoutMs`.
         * `AGENT_FALLBACK_MODEL` (+ `AGENT_FALLBACK_PROVIDER` optionnel).
         * Absent = pas de bascule TTFT.
         */
        const ttftTimeoutMs = this.config.ttftTimeoutMs ?? 0;
        const fallbackTarget = (): ChatTarget | null => {
          const fallbackModel = this.config.fallbackModel?.trim();
          if (!fallbackModel) return null;
          const providerId =
            this.config.fallbackProvider?.trim() ||
            effectiveTarget.providerId ||
            undefined;
          const target =
            findProvider(this.config.providers, providerId) ??
            findProvider(this.config.providers, fallbackDefault?.provider) ??
            defaultProvider(this.config.providers);
          const key = target?.apiKey ?? this.config.apiKey;
          const base = target?.baseUrl ?? this.config.baseUrl;
          if (!key || !base) return null;
          return {
            providerId: target?.id ?? null,
            model: fallbackModel,
            apiKey: key,
            baseUrl: base,
          };
        };
        /** Lot tokens 6 : fetch des appels annexes depuis la cible `main`.
         *  Réglage du Dot (paramètres) prioritaire sur l'env AGENT_AUX_*. */
        const auxConfig = effectiveAuxConfig(dot.auxModel, this.config, limits);
        const auxFetchFor = (main: ChatTarget) =>
          createAuxFetch(previousFetch, {
            main,
            aux: resolveAuxTarget(main, auxConfig, this.config.providers),
            reasoningEffort: auxConfig.auxReasoningEffort,
          });
        const failureText = async (response: Response) => {
          const body = await response
            .clone()
            .text()
            .catch(() => '');
          return `${response.status} ${body}`
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 600);
        };
        /** Loopback (llama.cpp local, LiteLLM local…) : distingue un backend
         *  local en (re)chargement d'une vraie panne — le message dit
         *  d'attendre au lieu d'accuser les identifiants. */
        const isAbortLike = (
          error: unknown,
          signal?: AbortSignal | null,
        ): boolean =>
          Boolean(signal?.aborted) ||
          (error instanceof Error && error.name === 'AbortError');
        const isLoopbackTarget = (): boolean => {
          try {
            const host = new URL(effectiveTarget.baseUrl).hostname;
            return (
              host === 'localhost' || host === '127.0.0.1' || host === '::1'
            );
          } catch (error) {
            observeCaught('dot-agent', 'isLoopbackTarget', error);
            return false;
          }
        };
        const localDownError = (status: number | null): Error =>
          new Error(
            status === 503
              ? 'Le modèle local charge encore (changement de modèle ou redémarrage en cours ?). Attends une minute puis réessaie.'
              : status === 404
                ? 'Modèle inconnu du serveur local : vérifiez l’alias branché et le modèle du Dot.'
                : 'Le modèle local ne répond pas (éteint ou en redémarrage ?). Vérifie llama-server puis réessaie.',
          );
        /** Marque les erreurs déjà diagnostiquées (évite que le catch
         *  ci-dessous ne les réinterprète comme des pannes réseau). */
        const LOCAL_DOWN = Symbol.for('nevadots.localDown');
        const markLocalDown = (error: Error): Error => {
          (error as unknown as Record<symbol, boolean>)[LOCAL_DOWN] = true;
          return error;
        };
        const isLocalDown = (error: unknown): boolean =>
          !!(
            error instanceof Error &&
            (error as unknown as Record<symbol, boolean>)[LOCAL_DOWN]
          );
        /**
         * Dernier échec constaté sur un appel modèle. L'adaptateur TanStack
         * normalise tout échec fetch en « Connection error. » : on rejoue
         * ici le diagnostic précis (loopback en panne) au lieu de laisser
         * passer le message générique.
         */
        let lastModelFailure: { status: number | null } | null = null;
        const mapLoopbackFailure = (chatError: unknown): Error | null => {
          if (!isLoopbackTarget() || !lastModelFailure) return null;
          if (
            controller.signal.aborted ||
            (chatError instanceof Error && chatError.name === 'AbortError')
          )
            return null;
          return localDownError(lastModelFailure.status);
        };
        // Classify provider/model HTTP failures into actionable messages while
        // preserving abort signals and non-model errors untouched.
        // Le wrapper est scopé au run via AsyncLocalStorage (voir
        // `ensureFetchDispatcher`) : le global reste le répartiteur stable.
        /**
         * Relance la même requête sur une erreur passagère (429/5xx, panne
         * réseau), en respectant `Retry-After`. Remplace les relances du SDK
         * (`maxRetries: 0`) : celui-ci voyait nos erreurs HTTP comme des
         * pannes réseau et relançait aussi les 400/401/403, sans attendre
         * `Retry-After`. Pas de relance en loopback (diagnostic local direct)
         * ni quand le Dot a changé de modèle (la bascule prend le relais).
         */
        // Lot tokens : clé de conversation pour le routage collant d'OpenRouter.
        const cacheSessionId = input.threadId;
        const fetchModelWithRetry = async (
          input: RequestInfo | URL,
          init?: RequestInit,
        ): Promise<Response> => {
          for (let attempt = 0; ; attempt++) {
            const last =
              attempt >= MODEL_TRANSIENT_RETRIES ||
              isLoopbackTarget() ||
              moveToCurrentModel(init) !== null;
            let response: Response;
            try {
              response = await reasoningFetch(input as never, init);
            } catch (error) {
              if (last || isAbortLike(error, init?.signal)) throw error;
              await sleep(retryDelayMs(null, attempt) ?? 0, init?.signal);
              continue;
            }
            if (response.ok || last || !isTransientStatus(response.status))
              return response;
            const delay = retryDelayMs(
              response.headers.get('retry-after'),
              attempt,
            );
            if (delay === null) return response;
            await response.body
              ?.cancel()
              .catch((error) =>
                observeCaught('dot-agent', 'promise_cleanup', error),
              );
            console.warn(
              `[model] HTTP ${response.status} — relance ${attempt + 1}/${MODEL_TRANSIENT_RETRIES} dans ${delay} ms`,
            );
            incrementCounter('provider_retries_total', {
              status: response.status,
            });
            recordEvent('warn', 'provider', 'http_retry', {
              outcome: 'retry',
              meta: {
                status: response.status,
                attempt: attempt + 1,
                delayMs: delay,
              },
            });
            await sleep(delay, init?.signal);
          }
        };
        const baseFetch = (async (
          input: RequestInfo | URL,
          init?: RequestInit,
        ) => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          // Requête de modèle ? (calculé AVANT une éventuelle réécriture,
          // qui change l'URL du provider).
          const isModelCall = isChatCompletions(url);
          let requestInput: RequestInfo | URL = input;
          let requestInit = init;
          if (isModelCall) {
            const moved = moveToCurrentModel(requestInit);
            if (moved) {
              requestInput = moved.url;
              requestInit = moved.init;
              effectiveTarget = moved.target;
            }
            requestInit = withCacheSession(
              typeof requestInput === 'string'
                ? requestInput
                : requestInput instanceof URL
                  ? requestInput.href
                  : requestInput.url,
              requestInit,
              cacheSessionId,
            );
          }
          try {
            const response = isModelCall
              ? await fetchModelWithRetry(requestInput, requestInit)
              : await reasoningFetch(requestInput as never, requestInit);
            if (isModelCall && !response.ok) {
              lastModelFailure = { status: response.status };
              // Échec du provider : si le Dot a changé de modèle, on
              // rejoue la MÊME requête (même historique) sur le nouveau.
              const moved = shouldFailover(response.status)
                ? moveToCurrentModel(requestInit)
                : null;
              if (moved) {
                effectiveTarget = moved.target;
                const retried = await reasoningFetch(
                  moved.url as never,
                  moved.init,
                );
                if (retried.ok) return retried;
                if (isLoopbackTarget() && retried.status === 503)
                  throw markLocalDown(localDownError(503));
                throw new Error(await failureText(retried));
              }
              if (isLoopbackTarget() && response.status === 503)
                throw markLocalDown(localDownError(503));
              if (isLoopbackTarget() && response.status === 404)
                throw markLocalDown(localDownError(404));
              throw new Error(await failureText(response));
            }
            if (isModelCall && response.ok && ttftTimeoutMs > 0) {
              const fallback = fallbackTarget();
              // Jamais de bascule pour un backend local : un pré-remplissage
              // lent est normal sur CPU (gros prompt système + outils), et
              // le modèle de repli (souvent cloud) n'existe pas forcément
              // sur le serveur local → 404 garanti (constaté : fallback vers
              // un modèle cloud sur llama.cpp = « Model not in the catalog »).
              // On laisse le tour suivre son cours (timeout de tour en garde).
              const allowFallback = !isLoopbackTarget();
              if (
                fallback &&
                !sameChatTarget(fallback, effectiveTarget) &&
                allowFallback
              ) {
                const first = await readFirstChunk(response, ttftTimeoutMs);
                if (first.kind === 'timeout') {
                  console.warn(
                    `[model] premier token > ${ttftTimeoutMs} ms — bascule vers ${fallback.model}`,
                  );
                  incrementCounter('provider_ttft_fallbacks_total');
                  recordEvent('warn', 'provider', 'ttft_fallback', {
                    outcome: 'fallback',
                    meta: { timeoutMs: ttftTimeoutMs },
                  });
                  const moved = retargetChatCompletions(requestInit, fallback);
                  if (moved) {
                    effectiveTarget = fallback;
                    return reasoningFetch(moved.url as never, moved.init);
                  }
                }
                return rebuildResponse(response, first);
              }
            }
            return response;
          } catch (requestError) {
            // Déjà diagnostiquée (voir ci-dessus) : ne pas réinterpréter.
            if (isLocalDown(requestError)) throw requestError;
            const aborted =
              Boolean(init?.signal?.aborted) ||
              (requestError instanceof Error &&
                requestError.name === 'AbortError');
            if (!isModelCall || aborted) throw requestError;
            // Échec réseau sans réponse : on note pour le diagnostic final
            // (l'adaptateur aplatira tout en « Connection error. »).
            lastModelFailure = { status: null };
            // Panne réseau (DNS, connexion refusée, flux coupé) : si le
            // Dot a changé de modèle, le nouveau provider est peut-être
            // joignable — on rejoue une fois avant d'abandonner.
            const moved = moveToCurrentModel(requestInit);
            if (moved) {
              effectiveTarget = moved.target;
              try {
                return await reasoningFetch(moved.url as never, moved.init);
              } catch (retryError) {
                if (isLocalDown(retryError)) throw retryError;
                if (
                  isLoopbackTarget() &&
                  !isAbortLike(retryError, init?.signal)
                )
                  throw markLocalDown(localDownError(null));
                throw new Error(classifyModelError(retryError), {
                  cause: retryError,
                });
              }
            }
            if (isLocalDown(requestError)) throw requestError;
            if (isLoopbackTarget() && !isAbortLike(requestError, init?.signal))
              throw markLocalDown(localDownError(null));
            throw new Error(classifyModelError(requestError), {
              cause: requestError,
            });
          }
        }) as typeof fetch;
        const streamIdleTimeoutMs =
          this.config.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
        const wrappedFetch = (async (
          input: RequestInfo | URL,
          init?: RequestInit,
        ) => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          const isModel = isChatCompletions(url);
          const startedAt = Date.now();
          try {
            const response = await baseFetch(input, init);
            if (isModel) {
              const provider = effectiveTarget.providerId ?? 'unknown';
              const model = effectiveTarget.model || 'unknown';
              const outcome = response.ok ? 'ok' : `http_${response.status}`;
              incrementCounter('provider_requests_total', {
                provider,
                model,
                outcome,
              });
              observeHistogram(
                'provider_request_duration_seconds',
                (Date.now() - startedAt) / 1000,
                { provider, model },
              );
              recordEvent(
                response.ok ? 'info' : 'warn',
                'provider',
                'model_request',
                {
                  outcome,
                  durationMs: Date.now() - startedAt,
                  meta: { provider, model, status: response.status },
                },
              );
            }
            return response.ok && streamIdleTimeoutMs > 0 && isModel
              ? withIdleTimeout(response, streamIdleTimeoutMs)
              : response;
          } catch (error) {
            if (isModel) {
              const provider = effectiveTarget.providerId ?? 'unknown';
              const model = effectiveTarget.model || 'unknown';
              const aborted =
                Boolean(init?.signal?.aborted) ||
                (error instanceof Error && error.name === 'AbortError');
              incrementCounter('provider_requests_total', {
                provider,
                model,
                outcome: aborted ? 'aborted' : 'error',
              });
              if (aborted)
                recordEvent('info', 'provider', 'model_request_aborted', {
                  outcome: 'aborted',
                  durationMs: Date.now() - startedAt,
                  meta: { provider, model },
                });
              else
                observeError('provider', 'model_request_failed', error, {
                  durationMs: Date.now() - startedAt,
                  meta: { provider, model },
                });
            }
            throw error;
          }
        }) as typeof fetch;
        // Le répartiteur global reste en place (stable entre les runs) : la
        // restauration par run est devenue inutile — le contexte meurt seul.
        restoreFetch = () => {};
        // --- End reasoning capture ---------------------------------------------
        const adapter = openaiCompatibleText(model, {
          apiKey,
          baseURL: baseUrl,
          api: 'chat-completions',
          // Relances gérées par fetchModelWithRetry (statut + Retry-After).
          maxRetries: 0,
        });
        // Un fichier produit (generate_file, pdf_edit/ocr) doit être
        // immédiatement rattaché au compte : sans claim, le lien de
        // téléchargement répond 404 (C2 : une pièce sans propriétaire).
        const claimAttachment = (attachmentId: string) => {
          const userId = this.store.userId;
          if (userId) this.store.claimAttachment(attachmentId, userId);
        };
        // Outils PDF : seules les pièces jointes du compte du Dot (store
        // porté). Store non porté (mono-utilisateur historique) : tout.
        const ownsAttachment = (attachmentId: string) =>
          !this.store.userId ||
          this.store.attachmentOwner(attachmentId) !== undefined;
        // Fail-closed : flag du Dot ET politique admin (kill switch +
        // allowlist). Réévalué à chaque appel d'outil et par le watcher.
        const skillsAllowed = () =>
          !!this.workspace.dot(dot.id)?.skillsEnabled &&
          this.workspace.skillsAllowed();
        // Le watcher aborte le run si le flag ou la politique change : figer
        // ici permet de retirer réellement les outils du schéma quand OFF.
        const skillsActive = skillsAllowed();
        const corpusToolBudget = { used: 0, max: MAX_CORPUS_TOOL_CALLS };
        const coreServerTools: ToolDefinition[] = [
          calculateTool(),
          ...pageTools(pages),
          ...(dot.documentsEnabled && this.config.ragUrl
            ? [
                createCorpusTool({
                  config: this.config,
                  signal: controller.signal,
                  budget: corpusToolBudget,
                  onFacts: (hits) => {
                    if (!hits.length) return;
                    rememberTurnFacts(input.threadId, hits);
                    const current = ragCorpusStats;
                    ragCorpusStats = {
                      hits: (current?.hits ?? 0) + hits.length,
                      version: current?.version ?? ragCorpusVersion,
                      ...(current?.bm25Top !== undefined
                        ? { bm25Top: current.bm25Top }
                        : {}),
                    };
                  },
                }),
              ]
            : []),
          ...(dot.projectMemoryAllowed !== false
            ? [
                projectMemoryNoteTool({
                  workspace: this.workspace,
                  store: this.store,
                  dotId: dot.id,
                  threadId: input.threadId,
                  activeSpaceId: () => pages.context()?.spaceId,
                  messageId: () => lastUserMessageId(input.messages),
                  userAskedToRemember: () => asksToRemember(userTurnText),
                  check,
                }),
              ]
            : []),
          ...(this.sessionBrains
            ? sessionBrainTools(
                this.sessionBrains,
                {
                  userId: dot.userId,
                  dotId: dot.id,
                  threadId: input.threadId,
                },
                check,
              )
            : []),
          ...generateFileTool(claimAttachment),
          ...generateArchiveTool(claimAttachment),
        ];
        // Comptes externes portés par le propriétaire du Dot : l'agent voit
        // les comptes connectés de ce compte — jamais l'instance globale
        // (vide, fail-closed) ni les comptes d'autrui.
        const externalAccounts = this.config.externalAccounts
          ? this.config.externalAccounts.forUser(this.workspace)
          : undefined;
        const groupServerTools: Partial<Record<ToolGroup, ToolDefinition[]>> = {
          research: tools,
          pdf: [
            ...pdfTools(dot.id, controller.signal, ownsAttachment),
            ...pdfWriteTools(
              controller.signal,
              claimAttachment,
              ownsAttachment,
            ),
          ],
          computer: computer.configured
            ? computerTools(
                computer,
                dot.id,
                check,
                controller.signal,
                computer.policy(dot.id),
                claimAttachment,
              )
            : [],
          external: externalAccounts
            ? externalAccountTools(externalAccounts, check, controller.signal, {
                approvals,
                // Même file que les MCP : l'appel exact est stocké, la carte
                // de validation l'affiche, seule la route d'approbation
                // l'exécute.
                request: (call) =>
                  this.workspace.connections.createApproval({
                    threadId: input.threadId,
                    dotId: dot.id,
                    connectionId: `${EXTERNAL_APPROVAL_PREFIX}${call.service}`,
                    tool: EXTERNAL_TOOL_NAME,
                    arguments: { ...call },
                  }),
              })
            : [],
          skills:
            this.skills && skillsActive
              ? skillTools(this.skills, {
                  computer,
                  dotId: dot.id,
                  signal: controller.signal,
                  bundleBaseUrl: this.config.computerHostUrl,
                  isEnabled: skillsAllowed,
                  onLoad: (skillId) =>
                    this.workspace.recordSkillLoad(dot.id, skillId),
                })
              : [],
        };
        const coreTanstack = tanstackTools(coreServerTools);
        const groupTanstack: Partial<Record<ToolGroup, AnyServerTool[]>> = {};
        for (const group of [
          'research',
          'pdf',
          'computer',
          'external',
          'skills',
        ] as const) {
          const definitions = groupServerTools[group] ?? [];
          if (definitions.length)
            groupTanstack[group] = tanstackTools(definitions);
        }
        if (connected.length) groupTanstack.mcp = connected;
        const groupSet = filterToolCollisions(coreTanstack, groupTanstack);
        if (
          this.toolGroupState &&
          userTurnText
            .toLowerCase()
            .includes(ATTACHMENT_BLOCK_PREFIX.pdf.toLowerCase()) &&
          groupSet.available.includes('pdf')
        )
          this.toolGroupState.load(input.threadId, ['pdf']);
        const toolGroupRuntime = this.toolGroupState
          ? createToolGroupRuntime(
              this.toolGroupState,
              input.threadId,
              groupSet,
            )
          : undefined;
        const allGroupTools = Object.values(groupSet.groups).flat();
        const externalServices = externalAccounts?.callableServices() ?? [];
        // Corpus : une seule recherche par tour, fail-open (jamais bloquant).
        // null = pas encore tenté ; [] = tenté sans couverture.
        let ragDocuments: RagHit[] | null = null;
        let ragDocumentsFreshness: RagFreshness = {};
        this.inner = new BuiltInAgent({
          type: 'tanstack',
          factory: async (ctx) => {
            check();
            const toolsAllowed = (await capabilityPromise) !== false;
            // Toggle Wrench du composer (séparation chat / coding) : OFF =
            // aucun outil exposé, combiné en ET avec la capacité modèle.
            const codingActive = dot.toolsEnabled !== false;
            const effectiveTools = codingActive && toolsAllowed;
            if (this.sessionBrains) {
              const scope = {
                userId: dot.userId,
                dotId: dot.id,
                threadId: input.threadId,
              };
              try {
                sessionNotesBefore = await this.sessionBrains.read(scope);
                sessionNotes = (await this.sessionBrains.promptNotes(scope))
                  .text;
              } catch (error) {
                observeCaught('dot-agent', 'factory', error);
                // Le cerveau de session ne doit jamais casser un tour.
                sessionNotesBefore = '';
                sessionNotes = '';
              }
            }
            // Pré-recherche RAG : question courante d'abord, puis repli ancré
            // sur le sujet du fil + les notes de session (budget réservé aux
            // notes) quand la question seule n'est pas couverte.
            const { primary: ragPrimary, fallback: ragFallback } =
              ragQueriesForTurn(
                input.messages,
                userTurnText,
                sessionNotes ?? '',
              );
            const rewriteUserTexts: string[] = [];
            let rewriteLastAnswer = '';
            for (const message of input.messages) {
              const text = messageText(message).trim();
              if (!text) continue;
              if (message.role === 'user') rewriteUserTexts.push(text);
              else if (message.role === 'assistant') rewriteLastAnswer = text;
            }
            const currentUserText = userTurnText.trim();
            if (currentUserText && rewriteUserTexts.at(-1) === currentUserText)
              rewriteUserTexts.pop();
            const rewritePreviousUser = rewriteUserTexts.slice(-2);
            if (ragDocuments === null) {
              ragDocuments = [];
              ragDocumentsFreshness = {};
              if (dot.documentsEnabled) {
                if (!this.config.ragUrl) {
                  console.warn(
                    `[corpus] ${dot.name}: documentsEnabled mais RAG_URL absent — aucun corpus`,
                  );
                } else {
                  // Préchauffage : la question cliquée a déjà été cherchée
                  // pendant que l'utilisateur lisait la réponse.
                  const prefetched = takePrefetchedRag(
                    input.threadId,
                    userTurnText,
                  );
                  const prefetchHit = Boolean(prefetched?.quality);
                  let rag =
                    prefetched && prefetched.quality ? prefetched : undefined;
                  let ragQuery = userTurnText.trim();
                  const fallbackQuery = ragFallback.trim();
                  if (!rag) {
                    if (!fallbackQuery) {
                      console.debug(
                        `[corpus] ${dot.name}: tour sans texte — pas de pré-recherche`,
                      );
                    } else {
                      try {
                        // Question courante d'abord : en multi-messages le contexte
                        // assemblé (ancre + 3 derniers) servait déjà de repli quand
                        // le sujet dérive ; il est désormais enrichi des notes de
                        // session. Au premier message les deux sont égaux : on
                        // cherche quand même, sinon le 1er message n'est jamais
                        // couvert.
                        const firstQuery = ragPrimary.trim() || fallbackQuery;
                        ragQuery = firstQuery;
                        rag = firstQuery
                          ? await searchRag(
                              firstQuery,
                              this.config,
                              controller.signal,
                              { limit: 6 },
                            )
                          : EMPTY_RAG;
                        // Modèles sans outils : si la question courante n'est
                        // pas couverte, le modèle annexe la reformule en une
                        // requête autonome. Fail-open : échec → repli actuel.
                        let rewritten = false;
                        if (
                          !rag.quality &&
                          dot.documentsEnabled &&
                          this.config.ragUrl &&
                          !effectiveTools &&
                          isContextualFollowUp(userTurnText)
                        ) {
                          try {
                            const rewriteTarget = { ...effectiveTarget };
                            const rewriteFetch = auxFetchFor(rewriteTarget);
                            const rewrittenQuery = await rewriteCorpusQuery(
                              {
                                userText: userTurnText,
                                previousUser: rewritePreviousUser,
                                lastAnswer: rewriteLastAnswer,
                              },
                              {
                                model: rewriteTarget.model,
                                baseUrl: rewriteTarget.baseUrl,
                                apiKey: rewriteTarget.apiKey,
                                fetchImpl: rewriteFetch.fetch,
                                signal: controller.signal,
                                timeoutMs: Math.max(
                                  this.config.ragTimeoutMs ?? 300,
                                  3000,
                                ),
                                onUsage: (usage) => {
                                  const served = rewriteFetch.servedModel();
                                  try {
                                    this.store.recordUsage({
                                      ts: Date.now(),
                                      dotId: dot.id,
                                      model: served,
                                      promptTokens: usage.promptTokens,
                                      completionTokens: usage.completionTokens,
                                      cachedTokens: usage.cachedTokens ?? 0,
                                      costUsd: estimateCostUsd(
                                        served,
                                        usage.promptTokens,
                                        usage.completionTokens,
                                        usage.cachedTokens ?? 0,
                                      ),
                                    });
                                  } catch (error) {
                                    observeCaught(
                                      'dot-agent',
                                      'onUsage',
                                      error,
                                    );
                                    // Usage best-effort.
                                  }
                                },
                              },
                            );
                            if (rewrittenQuery) {
                              rewritten = true;
                              ragQuery = rewrittenQuery;
                              rag = await searchRag(
                                rewrittenQuery,
                                this.config,
                                controller.signal,
                                { limit: 6, quiet: true },
                              );
                            }
                          } catch (error) {
                            observeCaught('dot-agent', 'factory', error);
                            // La réécriture ne casse jamais le tour.
                          }
                        }
                        // Repli uniquement pour une question contextuelle courte
                        // et quand la question principale n'est pas couverte :
                        // jamais quand covered=true, quality=false (bruit BM25),
                        // pour ne pas réinjecter un ancien sujet du fil.
                        if (
                          !rewritten &&
                          !rag.quality &&
                          !rag.covered &&
                          fallbackQuery &&
                          fallbackQuery !== firstQuery
                        ) {
                          ragQuery = fallbackQuery;
                          rag = await searchRag(
                            fallbackQuery,
                            this.config,
                            controller.signal,
                            { limit: 6 },
                          );
                        }
                      } catch (error) {
                        console.error(
                          `[corpus] ${dot.name}: pré-recherche échouée: ${error instanceof Error ? error.message : String(error)}`,
                        );
                      }
                    }
                  }
                  if (rag && !prefetchHit) {
                    const hits = selectHits(
                      rag.hits,
                      5,
                      prefersRecentHits(ragQuery, rag.recencyMatch),
                    );
                    rag = { ...rag, hits };
                  }
                  if (rag) ragCorpusVersion = rag.corpusVersion;
                  if (rag?.quality) {
                    incrementCounter(
                      'corpus_extracts_injected_total',
                      {},
                      rag.hits.length,
                    );
                    recordEvent('info', 'corpus', 'extracts_injected', {
                      outcome: prefetchHit ? 'prefetch' : 'search',
                      meta: { hits: rag.hits.length },
                    });
                    rememberTurnFacts(input.threadId, rag.hits);
                    ragDocuments = rag.hits;
                    ragDocumentsFreshness = {
                      ...(rag.corpusUpdatedAt
                        ? { corpusUpdatedAt: rag.corpusUpdatedAt }
                        : {}),
                      ...(rag.indexedAt ? { indexedAt: rag.indexedAt } : {}),
                      ...(rag.latestCollection
                        ? { latestCollection: rag.latestCollection }
                        : {}),
                      ...(rag.recencyMatch !== undefined
                        ? { recencyMatch: rag.recencyMatch }
                        : {}),
                    };
                    ragCorpusStats = {
                      hits: rag.hits.length,
                      version: rag.corpusVersion,
                      ...(rag.bm25Top !== undefined
                        ? { bm25Top: rag.bm25Top }
                        : {}),
                    };
                    const freshnessLog = [
                      rag.corpusUpdatedAt
                        ? `updated=${rag.corpusUpdatedAt}`
                        : '',
                      rag.indexedAt ? `indexed=${rag.indexedAt}` : '',
                      rag.latestCollection
                        ? `latest=${rag.latestCollection}`
                        : '',
                      rag.recencyMatch ? 'recency=true' : '',
                    ]
                      .filter(Boolean)
                      .join(', ');
                    const suffix = freshnessLog ? `, ${freshnessLog}` : '';
                    if (prefetchHit) {
                      console.info(
                        `[corpus] prefetch hit — ${dot.name}: ${rag.hits.length} extrait(s) (version ${rag.corpusVersion}${suffix}, bm25=${rag.bm25Top ?? '?'})`,
                      );
                    } else {
                      console.info(
                        `[corpus] ${dot.name}: ${rag.hits.length} extrait(s) injecté(s) (version ${rag.corpusVersion}${suffix}, bm25=${rag.bm25Top ?? '?'})`,
                      );
                    }
                  } else if (rag) {
                    const reason =
                      rag.failure === 'timeout'
                        ? 'délai dépassé'
                        : rag.failure === 'error'
                          ? 'erreur RAG'
                          : rag.failure === 'aborted'
                            ? 'annulé'
                            : rag.covered
                              ? `couvert mais bruit BM25, bm25=${rag.bm25Top ?? '?'}`
                              : 'non couvert';
                    console.debug(
                      `[corpus] ${dot.name}: pas d'injection (${reason})`,
                    );
                  }
                }
              }
            }
            // Relance courte : les faits du tour précédent restent disponibles
            // en plus des faits du tour courant (dédoublonnés, triés par date,
            // au plus 5 dans le budget du bloc). Question autonome : aucun report.
            if (
              dot.documentsEnabled &&
              this.config.ragUrl &&
              isContextualFollowUp(userTurnText)
            ) {
              const previous = recallTurnFacts(input.threadId);
              if (previous.length) {
                const merged = mergeTurnFacts(ragDocuments ?? [], previous, 5);
                if (merged.length) {
                  ragDocuments = merged;
                  ragCorpusStats = {
                    hits: merged.length,
                    version: ragCorpusStats?.version ?? ragCorpusVersion,
                    ...(ragCorpusStats?.bm25Top !== undefined
                      ? { bm25Top: ragCorpusStats.bm25Top }
                      : {}),
                  };
                }
              }
            }
            // Lot tokens : `prompt` est stable d'un tour à l'autre (préfixe
            // caché chez le fournisseur) ; `turnContext` part après l'historique.
            const { system: prompt, turnContext } = buildPromptParts({
              dotName: dot.name,
              instructions: dot.instructions,
              memories,
              projectMemories: projectMemoryBlocks,
              sessionNotes,
              page: pageContext,
              computerConfigured: computer.configured,
              connectedCount: connected.length,
              connectionActionToolName: connectionActionTool.name,
              externalServices: externalServices.map((s) => s.name),
              spaceId: dot.spaceId,
              skillsAvailable:
                effectiveTools && (this.skills?.size ?? 0) > 0 && skillsActive,
              // Routeur auto : suggestions calculées sur le texte du tour
              // (donnée, le modèle tranche). Vide sur les banalités.
              suggestedSkills:
                effectiveTools && (this.skills?.size ?? 0) > 0 && skillsActive
                  ? suggestSkills(userTurnText)
                  : [],
              toolsAvailable: effectiveTools,
              memorySaved: savedMemory !== null,
              lazyToolGroups:
                effectiveTools && toolGroupRuntime ? groupSet.available : [],
              replyStyle: initialSettings.replyStyle,
              replyLanguage: initialSettings.replyLanguage,
              documents: ragDocuments ?? [],
              documentsFreshness: ragDocumentsFreshness,
              // Stable par Dot : les règles du corpus restent dans le préfixe
              // caché même quand ce tour n'a aucun extrait.
              corpusEnabled: Boolean(
                dot.documentsEnabled && this.config.ragUrl,
              ),
            });
            // Phase 9 : stratégie de compaction par Dot (défaut : native).
            const compact =
              dot.compactionStrategy === 'magic-compact'
                ? magicCompactMessages
                : compactMessages;
            // Réserve calculée une seule fois ; compactionBudgets la soustrait
            // une seule fois (jamais de fenêtre pré-réduite).
            const middleware = (
              effectiveTools && toolGroupRuntime
                ? [toolGroupRuntime.middleware, screenshotMiddleware(dot.id)]
                : [screenshotMiddleware(dot.id)]
            ) as [ChatMiddleware, ...ChatMiddleware[]];
            const reserveTokens = estimateReserveTokens(
              `${prompt}\n\n${turnContext}`,
              effectiveTools
                ? [
                    ...coreServerTools,
                    ...Object.values(groupServerTools).flat(),
                    ...connected,
                    ...ctx.input.tools,
                  ]
                : [],
            );
            // Lot tokens 6 : résumés sur le modèle annexe s'il est réglé.
            const compactionFetch = auxFetchFor(effectiveTarget);
            const compacted = await compact(
              ctx.input.messages as ChatMessage[],
              {
                threadId: input.threadId,
                model,
                apiKey: apiKey ?? '',
                baseUrl,
                // Phase 6 : budget par Dot (chat général 8K–32K) ;
                // null = agentique → fenêtre native (256K par défaut).
                // Lot tokens 8 : OPENAI_CONTEXT_WINDOW borne toujours.
                contextWindow: compactionWindow(
                  dot.contextBudget,
                  this.config.contextWindow,
                ),
                reserveTokens,
                fetchImpl: compactionFetch.fetch,
                signal: ctx.abortSignal,
                // Lot tokens : les résumés de compaction comptent dans l'usage.
                onUsage: (usage) => {
                  const served = compactionFetch.servedModel();
                  try {
                    this.store.recordUsage({
                      ts: Date.now(),
                      dotId: dot.id,
                      model: served,
                      promptTokens: usage.promptTokens,
                      completionTokens: usage.completionTokens,
                      cachedTokens: usage.cachedTokens,
                      costUsd: estimateCostUsd(
                        served,
                        usage.promptTokens,
                        usage.completionTokens,
                        usage.cachedTokens,
                      ),
                    });
                  } catch (error) {
                    observeCaught('dot-agent', 'onUsage', error);
                    // Usage best-effort.
                  }
                },
              },
            );
            check();
            // Phase 5 : injecte les images jointes comme parties multimodales
            // dans le dernier message utilisateur (avant conversion TanStack).
            const withImages = await injectAttachedImages(
              compacted.messages as ChatMessage[],
              // C2 : le store porté par le Dot → seules ses images.
              this.store,
            );
            check();
            // Contexte du tour en tête du dernier message utilisateur ; sans
            // message utilisateur (reprise d'approbation), repli sur
            // l'ancien placement dans le prompt système.
            const placed = prependTurnContext(
              withImages as ChatMessage[],
              turnContext,
            );
            const systemPrompt = placed.injected
              ? prompt
              : `${prompt}\n\n${turnContext}`;
            const converted = convertInputToTanStackAI({
              ...ctx.input,
              // H2 : le convertisseur promeut `context` et `state` en prompts
              // système (contournement du filtre system/developer ci-dessous).
              // Supprimés ici : seul le system prompt serveur s'applique ; un
              // RunAgentInput forgé ne peut rien y injecter.
              context: [],
              state: undefined,
              // Match BuiltInAgent's default trust boundary for client messages.
              messages: (placed.messages as RunAgentInput['messages'])
                .filter(
                  (message) =>
                    message.role !== 'system' && message.role !== 'developer',
                )
                .map((message) => {
                  if (
                    message.role !== 'tool' ||
                    typeof message.content !== 'string' ||
                    message.content.length <= TOOL_RESULT_LIMIT
                  )
                    return message;
                  const key =
                    (message as { id?: string }).id ?? message.content;
                  const { id } = archiveResult(
                    input.threadId,
                    key,
                    'tool result',
                    message.content,
                  );
                  return {
                    ...message,
                    // Début + fin (lot tokens) : la fin porte souvent l'erreur.
                    content: `${clipHeadTail(message.content, TOOL_RESULT_LIMIT)}\n…[résultat tronqué — contenu complet archivé sous l’id "${id}", utilise recall(id="${id}")]`,
                  };
                }),
            });
            const maxAgentIterations =
              this.config.maxAgentIterations ?? DEFAULT_MAX_AGENT_ITERATIONS;
            const loopStrategy = maxIterations(maxAgentIterations);
            return chat({
              adapter,
              messages: converted.messages,
              systemPrompts: [systemPrompt, ...converted.systemPrompts],
              abortController: ctx.abortController,
              threadId: ctx.input.threadId,
              runId: ctx.input.runId,
              modelOptions: {
                // 2200 tronquait les gros arguments d'outils en plein JSON
                // (fichiers > ~7 Ko) : le tour échouait. 8192 par défaut,
                // surchargeable via MAX_COMPLETION_TOKENS.
                max_completion_tokens: this.config.maxCompletionTokens ?? 8192,
                // `null` (Standard) = Défaut auto : heuristique déterministe
                // sur la requête (voir reasoning-effort.ts). LiteLLM ignore
                // le champ pour les modèles qui ne le supportent pas.
                reasoning_effort:
                  dot.reasoningEffort == null || dot.reasoningEffort === 'auto'
                    ? pickAutoReasoningEffort(userTurnText)
                    : dot.reasoningEffort,
              },
              agentLoopStrategy: (state) => {
                const shouldContinue = loopStrategy(state);
                if (!shouldContinue) {
                  iterationsExhausted = true;
                  console.warn(
                    `[agent] max iterations reached (${maxAgentIterations}) for dot ${dot.id}`,
                  );
                }
                return shouldContinue;
              },
              // Phase 5a : injecte les screenshots computer comme images.
              middleware,
              tools: effectiveTools
                ? [
                    ...groupSet.core,
                    ...(toolGroupRuntime
                      ? tanstackTools([toolGroupRuntime.loader])
                      : allGroupTools),
                    ...converted.tools,
                  ]
                : [],
            });
          },
        });
        // Tout le travail asynchrone du tour (boucle chat → fetch modèle)
        // naît de cet abonnement : le wrapper ci-dessus ne s'applique qu'à
        // ce run, même face à un autre tour concurrent.
        const inner = this.inner;
        if (!inner) throw new Error('Agent not initialized.');
        subscription = runFetchStorage.run(wrappedFetch, () =>
          inner
            .run({
              ...input,
              tools: [
                ...(clientTools.some(
                  (tool) => tool.name === pageReviewTool.name,
                )
                  ? [pageReviewTool]
                  : []),
                ...(approvals ? [connectionActionTool] : []),
              ],
              forwardedProps: {},
            })
            .subscribe({
              next: (event) => {
                // Drop the adapter's own REASONING_* events: our SSE tee already
                // emits the canonical, well-closed reasoning message. The
                // adapter's copy left a message open and broke the assistant
                // reply downstream.
                if (String(event.type).startsWith('REASONING')) return;
                if (
                  event.type === EventType.RUN_ERROR &&
                  !this.channel &&
                  !controller.signal.aborted
                ) {
                  // L'adaptateur aplati tout échec fetch en « Connection
                  // error. » : on rejoue le diagnostic précis enregistré par
                  // le wrapper (loopback en panne → message FR actionnable)
                  // dès le premier événement, pour ne jamais afficher le
                  // message générique.
                  const mapped = mapLoopbackFailure(
                    (event as { message?: unknown }).message,
                  );
                  if (mapped) {
                    observe({ type: EventType.RUN_ERROR });
                    subscriber.next({ ...event, message: mapped.message });
                    runErrorShown = true;
                    return;
                  }
                }
                if (
                  event.type === EventType.TEXT_MESSAGE_START ||
                  event.type === EventType.TEXT_MESSAGE_CONTENT ||
                  event.type === EventType.TEXT_MESSAGE_CHUNK
                ) {
                  const messageId = (event as { messageId?: unknown })
                    .messageId;
                  if (typeof messageId === 'string')
                    assistantMessageIds.add(messageId);
                }
                if (
                  event.type === EventType.TEXT_MESSAGE_CONTENT ||
                  event.type === EventType.TEXT_MESSAGE_CHUNK
                ) {
                  const delta = (event as { delta?: unknown }).delta;
                  if (typeof delta === 'string') assistantText += delta;
                  const deltaId = (event as { messageId?: unknown }).messageId;
                  if (
                    typeof delta === 'string' &&
                    delta.trim() &&
                    typeof deltaId === 'string'
                  )
                    lastTextAssistantId = deltaId;
                }
                if (controller.signal.aborted)
                  observe({ type: EventType.RUN_ERROR });
                observe(event);
                if (
                  event.type === EventType.RUN_ERROR ||
                  event.type === EventType.RUN_FINISHED
                ) {
                  if (
                    event.type === EventType.RUN_FINISHED &&
                    !finished &&
                    turnUsage.calls > 0
                  ) {
                    const stats = buildReasoningStats(effectiveTarget.model, {
                      promptTokens: turnUsage.promptTokens,
                      completionTokens: turnUsage.completionTokens,
                      cachedTokens: turnUsage.cachedTokens,
                      durationMs: Date.now() - turnStartedAt,
                      resolvedModel: turnUsage.resolvedModel,
                      corpus: ragCorpusStats,
                    });
                    const ids = assistantMessageIds.size
                      ? assistantMessageIds
                      : new Set([reasoningMessageId]);
                    for (const id of ids)
                      if (!getReasoningStats(id)) saveReasoningStats(id, stats);
                    // F9 : relie les appels du tour aux messages servis.
                    if (assistantMessageIds.size)
                      try {
                        this.store.bindUsageMessages(
                          [...assistantMessageIds],
                          dot.id,
                          turnStartedAt,
                        );
                      } catch (error) {
                        observeCaught('dot-agent', 'next', error);
                        // Best-effort.
                      }
                  }
                  if (
                    event.type === EventType.RUN_FINISHED &&
                    !finished &&
                    sessionNotesBefore !== undefined
                  ) {
                    const brains = this.sessionBrains;
                    const summarizer = this.sessionSummarizer;
                    if (brains && summarizer) {
                      const before = sessionNotesBefore;
                      const scope = {
                        userId: dot.userId,
                        dotId: dot.id,
                        threadId: input.threadId,
                      };
                      const reply = assistantText;
                      // Lot tokens 6 : cible figée en fin de tour, puis
                      // modèle annexe s'il est réglé (repli : celle-ci).
                      const notesTarget = { ...effectiveTarget };
                      const notesFetch = auxFetchFor(notesTarget);
                      void brains
                        .read(scope)
                        .then((current) => {
                          if (current !== before) return;
                          summarizer.schedule({
                            store: brains,
                            scope,
                            beforeNotes: before,
                            userText: userTurnText,
                            assistantText: reply,
                            // Cible courante : le résumé suit une bascule
                            // de modèle faite pendant le tour.
                            model: notesTarget.model,
                            baseUrl: notesTarget.baseUrl,
                            apiKey: notesTarget.apiKey,
                            fetchImpl: notesFetch.fetch,
                            onUsage: (usage) => {
                              const served = notesFetch.servedModel();
                              try {
                                this.store.recordUsage({
                                  ts: Date.now(),
                                  dotId: dot.id,
                                  model: served,
                                  promptTokens: usage.promptTokens,
                                  completionTokens: usage.completionTokens,
                                  cachedTokens: usage.cachedTokens ?? 0,
                                  costUsd: estimateCostUsd(
                                    served,
                                    usage.promptTokens,
                                    usage.completionTokens,
                                    usage.cachedTokens ?? 0,
                                  ),
                                });
                              } catch (error) {
                                observeCaught('dot-agent', 'onUsage', error);
                                // Usage best-effort.
                              }
                            },
                          });
                        })
                        .catch(() => {
                          // Le résumé automatique est optionnel.
                        });
                    }
                  }
                  if (
                    event.type === EventType.RUN_FINISHED &&
                    !finished &&
                    this.memoryExtractor &&
                    initialSettings.memoryAllowed &&
                    initialSettings.memoryAutoExtract &&
                    dot.memoryAllowed &&
                    !this.channel &&
                    !controller.signal.aborted &&
                    !timedOut &&
                    !costExceeded &&
                    !iterationsExhausted &&
                    userTurnText.trim() &&
                    assistantText.trim()
                  ) {
                    const userMessageId = lastUserMessageId(input.messages);
                    if (userMessageId) {
                      const memoryTarget = { ...effectiveTarget };
                      const memoryFetch = auxFetchFor(memoryTarget);
                      try {
                        this.memoryExtractor.schedule({
                          key: input.threadId,
                          existing: this.store
                            .memories()
                            .map((memory) => memory.text),
                          userText: userTurnText,
                          assistantText,
                          model: memoryTarget.model,
                          baseUrl: memoryTarget.baseUrl,
                          apiKey: memoryTarget.apiKey,
                          fetchImpl: memoryFetch.fetch,
                          onUsage: (usage) => {
                            const served = memoryFetch.servedModel();
                            try {
                              this.store.recordUsage({
                                ts: Date.now(),
                                dotId: dot.id,
                                model: served,
                                promptTokens: usage.promptTokens,
                                completionTokens: usage.completionTokens,
                                cachedTokens: usage.cachedTokens ?? 0,
                                costUsd: estimateCostUsd(
                                  served,
                                  usage.promptTokens,
                                  usage.completionTokens,
                                  usage.cachedTokens ?? 0,
                                ),
                              });
                            } catch (error) {
                              observeCaught('dot-agent', 'onUsage', error);
                              // Usage best-effort.
                            }
                          },
                          onResult: (facts) => {
                            try {
                              this.workspace.requireThread(input.threadId);
                              const now = this.store.settings();
                              if (
                                !now.memoryAllowed ||
                                !now.memoryAutoExtract ||
                                this.workspace.dot(dot.id)?.memoryAllowed ===
                                  false
                              )
                                return;
                            } catch (error) {
                              observeCaught('dot-agent', 'onResult', error);
                              return;
                            }
                            let stored = 0;
                            for (const fact of facts) {
                              try {
                                const saved = this.store.learnMemory({
                                  text: fact,
                                  threadId: input.threadId,
                                  messageId: userMessageId,
                                  source: 'extracted',
                                });
                                if (saved) stored += 1;
                              } catch (error) {
                                observeCaught('dot-agent', 'onResult', error);
                                // Une extraction ne casse jamais le tour.
                              }
                            }
                            try {
                              console.info(
                                `[memory] ${dot.name}: ${stored} fait(s) extrait(s)`,
                              );
                            } catch (error) {
                              observeCaught('dot-agent', 'onResult', error);
                              // Log best-effort.
                            }
                          },
                        });
                      } catch (error) {
                        observeCaught('dot-agent', 'next', error);
                        // L'extracteur est optionnel.
                      }
                    }
                  }
                  if (
                    event.type === EventType.RUN_FINISHED &&
                    !finished &&
                    this.projectMemoryExtractor &&
                    dot.projectMemoryAllowed !== false &&
                    !explicitRequest &&
                    !this.channel &&
                    !controller.signal.aborted &&
                    !timedOut &&
                    !costExceeded &&
                    !iterationsExhausted &&
                    userTurnText.trim() &&
                    assistantText.trim()
                  ) {
                    const projectMessageId = lastUserMessageId(input.messages);
                    if (projectMessageId) {
                      const pm = this.store.projectMemory;
                      const targets: Array<{
                        scopeType: 'space' | 'dot';
                        scopeId: string;
                        scopeName: string;
                      }> = [];
                      const activeSpaceId = pageContext?.spaceId;
                      const activeSpace = activeSpaceId
                        ? this.workspace.space(activeSpaceId)
                        : undefined;
                      if (
                        activeSpace &&
                        activeSpaceId &&
                        this.workspace.canAccessSpace(dot.id, activeSpaceId)
                      ) {
                        const spaceSettings = pm.settings(
                          'space',
                          activeSpaceId,
                        );
                        if (spaceSettings.enabled && spaceSettings.autoExtract)
                          targets.push({
                            scopeType: 'space',
                            scopeId: activeSpaceId,
                            scopeName: activeSpace.name,
                          });
                      }
                      const dotSettings = pm.settings('dot', dot.id);
                      if (dotSettings.enabled && dotSettings.autoExtract)
                        targets.push({
                          scopeType: 'dot',
                          scopeId: dot.id,
                          scopeName: dot.name,
                        });
                      for (const target of targets) {
                        const memoryTarget = { ...effectiveTarget };
                        const memoryFetch = auxFetchFor(memoryTarget);
                        try {
                          this.projectMemoryExtractor.schedule({
                            key: `${input.threadId}:project:${target.scopeType}:${target.scopeId}`,
                            target: target.scopeType,
                            scopeName: target.scopeName,
                            existing: pm
                              .memories(target.scopeType, target.scopeId)
                              .map((memory) => memory.text),
                            userText: userTurnText,
                            assistantText,
                            model: memoryTarget.model,
                            baseUrl: memoryTarget.baseUrl,
                            apiKey: memoryTarget.apiKey,
                            fetchImpl: memoryFetch.fetch,
                            onUsage: (usage) => {
                              const served = memoryFetch.servedModel();
                              try {
                                this.store.recordUsage({
                                  ts: Date.now(),
                                  dotId: dot.id,
                                  model: served,
                                  promptTokens: usage.promptTokens,
                                  completionTokens: usage.completionTokens,
                                  cachedTokens: usage.cachedTokens ?? 0,
                                  costUsd: estimateCostUsd(
                                    served,
                                    usage.promptTokens,
                                    usage.completionTokens,
                                    usage.cachedTokens ?? 0,
                                  ),
                                });
                              } catch (error) {
                                observeCaught('dot-agent', 'onUsage', error);
                                // Usage best-effort.
                              }
                            },
                            onResult: (facts) => {
                              try {
                                this.workspace.requireThread(input.threadId);
                                const now = pm.settings(
                                  target.scopeType,
                                  target.scopeId,
                                );
                                if (!now.enabled || !now.autoExtract) return;
                              } catch (error) {
                                observeCaught('dot-agent', 'onResult', error);
                                return;
                              }
                              let stored = 0;
                              for (const fact of facts) {
                                try {
                                  const saved = pm.learnMemory({
                                    scopeType: target.scopeType,
                                    scopeId: target.scopeId,
                                    text: fact,
                                    threadId: input.threadId,
                                    messageId: projectMessageId,
                                    source: 'extracted',
                                  });
                                  if (saved) stored += 1;
                                } catch (error) {
                                  observeCaught('dot-agent', 'onResult', error);
                                  // Une extraction ne casse jamais le tour.
                                }
                              }
                              try {
                                console.info(
                                  `[memory-project] ${dot.name} (${target.scopeType}): ${stored} fait(s) extrait(s)`,
                                );
                              } catch (error) {
                                observeCaught('dot-agent', 'onResult', error);
                                // Log best-effort.
                              }
                            },
                          });
                        } catch (error) {
                          observeCaught('dot-agent', 'next', error);
                          // L'extracteur est optionnel.
                        }
                      }
                    }
                  }
                  if (
                    event.type === EventType.RUN_FINISHED &&
                    !finished &&
                    this.followUps &&
                    !this.channel &&
                    !controller.signal.aborted &&
                    !timedOut &&
                    !costExceeded &&
                    !iterationsExhausted &&
                    assistantText.trim() &&
                    lastTextAssistantId
                  ) {
                    const lastAssistantId = lastTextAssistantId;
                    // Cible figée en fin de tour : le scheduler réutilise la
                    // même chaîne d'appels annexes que les notes/compactions.
                    const followTarget = { ...effectiveTarget };
                    const followFetch = auxFetchFor(followTarget);
                    try {
                      this.followUps.schedule({
                        key: input.threadId,
                        dotName: dot.name,
                        userText: userTurnText,
                        assistantText,
                        sessionNotes: sessionNotes ?? '',
                        model: followTarget.model,
                        baseUrl: followTarget.baseUrl,
                        apiKey: followTarget.apiKey,
                        fetchImpl: followFetch.fetch,
                        onUsage: (usage) => {
                          const served = followFetch.servedModel();
                          try {
                            this.store.recordUsage({
                              ts: Date.now(),
                              dotId: dot.id,
                              model: served,
                              promptTokens: usage.promptTokens,
                              completionTokens: usage.completionTokens,
                              cachedTokens: usage.cachedTokens ?? 0,
                              costUsd: estimateCostUsd(
                                served,
                                usage.promptTokens,
                                usage.completionTokens,
                                usage.cachedTokens ?? 0,
                              ),
                            });
                          } catch (error) {
                            observeCaught('dot-agent', 'onUsage', error);
                            // Usage best-effort.
                          }
                        },
                        onResult: (suggestions) => {
                          let stored = false;
                          try {
                            if (suggestions.length > 0) {
                              this.workspace.setThreadFollowUps(
                                input.threadId,
                                lastAssistantId,
                                suggestions,
                              );
                              stored = true;
                            }
                          } catch (error) {
                            observeCaught('dot-agent', 'onResult', error);
                            // Conversation supprimée entre-temps : rien à préchauffer.
                          }
                          if (
                            stored &&
                            dot.documentsEnabled &&
                            this.config.ragUrl &&
                            suggestions.length > 0
                          ) {
                            try {
                              prefetchRagForThread(
                                input.threadId,
                                suggestions,
                                topicHint(input.messages, sessionNotes ?? ''),
                                this.config,
                              );
                            } catch (error) {
                              observeCaught('dot-agent', 'onResult', error);
                              // Le préchauffage est best-effort.
                            }
                          }
                          try {
                            console.info(
                              `[followups] ${dot.name}: ${
                                suggestions.length > 0
                                  ? `${suggestions.length} suggestion(s)`
                                  : 'aucune'
                              }`,
                            );
                          } catch (error) {
                            observeCaught('dot-agent', 'onResult', error);
                            // Log best-effort.
                          }
                        },
                      });
                    } catch (error) {
                      observeCaught('dot-agent', 'next', error);
                      // Le scheduler est optionnel.
                    }
                  }
                  finished = true;
                  // Solde les étapes restées actives (fins d'outils manquées) :
                  // le protocole reste équilibré pour le run suivant.
                  for (const step of stepTracker.drain())
                    subscriber.next({
                      type: EventType.STEP_FINISHED,
                      stepName: step.stepName,
                      // Lot 4 : l'appariement fin/début se fait par toolCallId
                      // (et non plus par libellé). Les schémas AG-UI sont en
                      // `passthrough` : `metadata` traverse le transport sans
                      // nouvelle route ni nouveau protocole (F1 respecté).
                      metadata: {
                        ndStep: {
                          toolCallId: step.toolCallId,
                          toolName: step.toolName,
                        },
                      },
                    });
                }
                // Phase 3 : dérive des événements d'étape des appels d'outils
                // pour la carte de progression du transcript.
                // (BaseEvent est un schéma passthrough : cast vers les types précis.)
                if (event.type === EventType.TOOL_CALL_START) {
                  const start = event as ToolCallStartEvent;
                  const label = stepLabelForTool(start.toolCallName);
                  // Les arguments ne sont pas dans TOOL_CALL_START (ils
                  // arrivent par TOOL_CALL_ARGS / le transcript) : le résumé
                  // typé est calculé côté client depuis `message.toolCalls[]`
                  // — le serveur ne transmet ici que l'identité de l'appel.
                  const started = stepTracker.start(
                    start.toolCallId,
                    label,
                    start.toolCallName,
                  );
                  if (started.length)
                    subscriber.next({
                      type: EventType.STEP_STARTED,
                      stepName: label,
                      metadata: {
                        ndStep: {
                          toolCallId: start.toolCallId,
                          toolName: start.toolCallName,
                        },
                      },
                    });
                } else if (event.type === EventType.TOOL_CALL_END) {
                  const end = event as ToolCallEndEvent;
                  for (const step of stepTracker.end(end.toolCallId))
                    subscriber.next({
                      type: EventType.STEP_FINISHED,
                      stepName: step.stepName,
                      metadata: {
                        ndStep: {
                          toolCallId: step.toolCallId,
                          toolName: step.toolName,
                        },
                      },
                    });
                }
                subscriber.next(
                  this.channel && event.type === EventType.RUN_ERROR
                    ? channelError()
                    : event,
                );
              },
              error: (error: unknown) => {
                if (
                  controller.signal.aborted ||
                  timedOut ||
                  costExceeded ||
                  iterationsExhausted
                ) {
                  finishRunTrace(
                    controller.signal.aborted
                      ? 'aborted'
                      : timedOut
                        ? 'time_limit'
                        : costExceeded
                          ? 'cost_limit'
                          : 'iterations_limit',
                  );
                } else {
                  finishRunTrace('error', error);
                }
                observe({ type: EventType.RUN_ERROR });
                if (this.channel) {
                  subscriber.next(channelError());
                  subscriber.complete();
                } else if (timedOut && !finished) {
                  subscriber.next(timeLimitError());
                  subscriber.complete();
                } else if (costExceeded && !finished) {
                  subscriber.next(costLimitError());
                  subscriber.complete();
                } else if (iterationsExhausted) {
                  subscriber.next(iterationsLimitError());
                  subscriber.complete();
                } else if (controller.signal.aborted) {
                  // Arrêt demandé : fin propre, sans erreur affichée.
                  subscriber.complete();
                } else {
                  // Erreur générique (connexion coupée, provider en panne…) :
                  // on pousse TOUJOURS un RUN_ERROR explicite avant de fermer
                  // le flux, sinon le client reste bloqué sur « Travail en
                  // cours » (constaté : stream mort sans événement terminal).
                  // L'adaptateur aplati tout échec fetch en « Connection
                  // error. » : on rejoue le diagnostic précis enregistré par
                  // le wrapper (loopback en panne → message FR actionnable).
                  const mapped = mapLoopbackFailure(error);
                  // Déjà montré par l'interception (next) : on ne duplique
                  // pas le RUN_ERROR, mais l'erreur de flux porte quand même
                  // le message diagnostiqué.
                  const message = mapped
                    ? mapped.message
                    : error instanceof Error && error.message
                      ? error.message
                      : 'Dot could not start.';
                  if (!runErrorShown) {
                    try {
                      subscriber.next({ type: EventType.RUN_ERROR, message });
                    } catch (error) {
                      observeCaught('dot-agent', 'error', error);
                      // L'abonné est déjà parti : rien à signaler.
                    }
                  }
                  subscriber.error(mapped ?? error);
                }
              },
              complete: () => {
                finishRunTrace(
                  controller.signal.aborted
                    ? 'aborted'
                    : timedOut
                      ? 'time_limit'
                      : costExceeded
                        ? 'cost_limit'
                        : iterationsExhausted
                          ? 'iterations_limit'
                          : 'ok',
                );
                if (controller.signal.aborted && !finished)
                  observe({ type: EventType.RUN_ERROR });
                if (timedOut && !finished) {
                  observe({ type: EventType.RUN_ERROR });
                  subscriber.next(
                    this.channel ? channelError() : timeLimitError(),
                  );
                } else if (costExceeded && !finished) {
                  observe({ type: EventType.RUN_ERROR });
                  subscriber.next(
                    this.channel ? channelError() : costLimitError(),
                  );
                } else if (iterationsExhausted) {
                  // Le modèle n'a pas rendu de réponse finale : le tour a été
                  // coupé par le plafond de tours, on le dit (avant : un
                  // simple console.warn, invisible pour l'utilisateur).
                  observe({ type: EventType.RUN_ERROR });
                  subscriber.next(
                    this.channel ? channelError() : iterationsLimitError(),
                  );
                }
                subscriber.complete();
              },
            }),
        );
      } catch (error) {
        finishRunTrace('error', error);
        if (!configurationFailure) observe({ type: EventType.RUN_ERROR });
        subscriber.next(
          this.channel
            ? channelError()
            : {
                type: EventType.RUN_ERROR,
                message:
                  error instanceof Error
                    ? error.message
                    : 'Dot could not start.',
              },
        );
        subscriber.complete();
      }
      return () => {
        finishRunTrace(controller.signal.aborted ? 'aborted' : 'cancelled');
        clearTimeout(timeout);
        clearInterval(watcher);
        closeReasoning();
        restoreFetch();
        controller.abort();
        this.inner?.abortRun();
        subscription?.unsubscribe();
      };
    });
  }
}

/** Id du dernier message utilisateur non vide (provenance d'une mémoire). */
function lastUserMessageId(messages: RunAgentInput['messages']): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user' || !messageText(message)) continue;
    const id = (message as { id?: unknown }).id;
    return typeof id === 'string' && id ? id : null;
  }
  return null;
}
