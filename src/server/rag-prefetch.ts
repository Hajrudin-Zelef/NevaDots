import { observeCaught } from './observability.js';
import {
  prefersRecentHits,
  searchRag,
  selectHits,
  type RagResult,
} from './rag.js';
import type { PlatformConfig } from './platform-config.js';

type PrefetchConfig = Pick<
  PlatformConfig,
  'ragUrl' | 'ragKey' | 'ragTimeoutMs'
>;

export const PREFETCH_TTL_MS = 10 * 60_000;
export const PREFETCH_MAX_PER_THREAD = 3;
export const PREFETCH_MAX_GLOBAL = 200;
const PREFETCH_CONCURRENCY = 2;

interface Entry {
  threadId: string;
  question: string;
  query: string;
  generation: number;
  status: 'pending' | 'ready';
  result?: RagResult;
  expiresAt: number;
}

const entries = new Map<string, Entry>();
const threadKeys = new Map<string, Set<string>>();
const generations = new Map<string, number>();
const inflight = new Map<string, Promise<RagResult | undefined>>();
const queue: Array<() => Promise<void>> = [];
let active = 0;

function normalizeQuestion(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function entryKey(threadId: string, question: string): string {
  return `${threadId}\u0000${question}`;
}

function deleteEntry(key: string, threadId: string): void {
  entries.delete(key);
  const keys = threadKeys.get(threadId);
  if (!keys) return;
  keys.delete(key);
  if (keys.size === 0) threadKeys.delete(threadId);
}

function clearThreadEntries(threadId: string): void {
  const keys = threadKeys.get(threadId);
  if (!keys) return;
  for (const key of keys) entries.delete(key);
  threadKeys.delete(threadId);
}

function evictGlobalOverflow(): void {
  while (entries.size > PREFETCH_MAX_GLOBAL) {
    const oldest = entries.entries().next().value;
    if (!oldest) break;
    deleteEntry(oldest[0], oldest[1].threadId);
  }
}

function pump(): void {
  while (active < PREFETCH_CONCURRENCY && queue.length > 0) {
    const task = queue.shift()!;
    active += 1;
    void task().finally(() => {
      active -= 1;
      pump();
    });
  }
}

async function runEntry(
  key: string,
  entry: Entry,
  config: PrefetchConfig,
): Promise<void> {
  // Une série remplacée ou évincée avant son départ ne lance pas de fetch.
  if (entries.get(key) !== entry) return;
  if (generations.get(entry.threadId) !== entry.generation) return;

  const fetchKey = normalizeQuestion(entry.query);
  let promise = inflight.get(fetchKey);
  if (!promise) {
    const created = searchRag(entry.query, config, undefined, {
      quiet: true,
      limit: 6,
    }).catch((error) => {
      observeCaught('rag-prefetch', 'promise_cleanup', error);
      return undefined;
    });
    inflight.set(fetchKey, created);
    void created.finally(() => {
      if (inflight.get(fetchKey) === created) inflight.delete(fetchKey);
    });
    promise = created;
  }
  const result = await promise;
  if (entries.get(key) !== entry) return;
  if (generations.get(entry.threadId) !== entry.generation) return;
  if (!result || !result.quality) {
    deleteEntry(key, entry.threadId);
    return;
  }
  const hits = selectHits(
    result.hits,
    5,
    prefersRecentHits(entry.query, result.recencyMatch),
  );
  if (!hits.length) {
    deleteEntry(key, entry.threadId);
    return;
  }
  entry.status = 'ready';
  entry.result = { ...result, hits };
  entry.expiresAt = Date.now() + PREFETCH_TTL_MS;
  console.debug(`[corpus] prefetch: résultat prêt (${hits.length} extrait(s))`);
}

/**
 * Précharge le corpus pour les questions de suivi d'un fil (RAM seulement).
 * Une nouvelle série remplace la précédente : les réponses d'une ancienne
 * génération ne peuvent jamais écraser la nouvelle. Concurrence globale
 * bornée à 2, fail-open silencieux, TTL 10 min, 3 entrées/fil, 200 globales.
 */
export function prefetchRagForThread(
  threadId: string,
  questions: string[],
  topic: string,
  config: PrefetchConfig,
): void {
  if (!threadId) return;
  const generation = (generations.get(threadId) ?? 0) + 1;
  generations.set(threadId, generation);
  clearThreadEntries(threadId);

  const seen = new Set<string>();
  const list: Array<{ question: string; raw: string }> = [];
  for (const rawQuestion of questions) {
    if (typeof rawQuestion !== 'string') continue;
    const raw = rawQuestion.trim();
    const question = normalizeQuestion(raw);
    if (!question || seen.has(question)) continue;
    seen.add(question);
    list.push({ question, raw });
    if (list.length >= PREFETCH_MAX_PER_THREAD) break;
  }
  if (list.length === 0) return;

  const now = Date.now();
  let keys = threadKeys.get(threadId);
  if (!keys) {
    keys = new Set<string>();
    threadKeys.set(threadId, keys);
  }
  for (const item of list) {
    const key = entryKey(threadId, item.question);
    const entry: Entry = {
      threadId,
      question: item.question,
      query: `${item.raw} ${topic}`.trim(),
      generation,
      status: 'pending',
      expiresAt: now + PREFETCH_TTL_MS,
    };
    entries.delete(key);
    entries.set(key, entry);
    keys.add(key);
    queue.push(() => runEntry(key, entry, config));
  }
  evictGlobalOverflow();
  console.debug(`[corpus] prefetch: ${list.length} question(s) planifiée(s)`);
  pump();
}

/**
 * Récupère (et consomme) le résultat préchargé pour une question, quelle que
 * soit la casse ou les espaces. `undefined` si absent, expiré ou en cours.
 */
export function takePrefetchedRag(
  threadId: string,
  question: string,
): RagResult | undefined {
  const normalized = normalizeQuestion(question);
  if (!threadId || !normalized) return undefined;
  const key = entryKey(threadId, normalized);
  const entry = entries.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    deleteEntry(key, threadId);
    return undefined;
  }
  if (entry.status !== 'ready' || !entry.result) return undefined;
  deleteEntry(key, threadId);
  return entry.result;
}

export function clearRagPrefetchForThread(threadId: string): void {
  generations.set(threadId, (generations.get(threadId) ?? 0) + 1);
  clearThreadEntries(threadId);
}

export function clearRagPrefetch(): void {
  entries.clear();
  threadKeys.clear();
  generations.clear();
  inflight.clear();
  queue.length = 0;
}
