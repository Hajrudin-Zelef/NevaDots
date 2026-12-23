import { hitKey, selectHits, type RagHit } from './rag.js';

export const TURN_FACTS_TTL_MS = 30 * 60_000;
export const TURN_FACTS_MAX_PER_THREAD = 6;
export const TURN_FACTS_MAX_GLOBAL = 200;

interface TurnFactsEntry {
  hits: RagHit[];
  expiresAt: number;
}

const entries = new Map<string, TurnFactsEntry>();

function purgeExpired(now = Date.now()): void {
  for (const [threadId, entry] of entries) {
    if (entry.expiresAt <= now) entries.delete(threadId);
  }
}

/**
 * Mémorise les faits du tour (injectés + rendus par `search_corpus`) en RAM
 * par fil : au plus 6 faits par fil, 200 fils, TTL 30 min. Perdu au
 * redémarrage.
 */
export function rememberTurnFacts(threadId: string, hits: RagHit[]): void {
  if (!threadId || !hits.length) return;
  const now = Date.now();
  purgeExpired(now);
  const existing = entries.get(threadId);
  entries.delete(threadId);
  const combined = [...hits, ...(existing?.hits ?? [])];
  const selected = selectHits(combined, TURN_FACTS_MAX_PER_THREAD, false);
  if (!selected.length) return;
  entries.set(threadId, {
    hits: selected,
    expiresAt: now + TURN_FACTS_TTL_MS,
  });
  while (entries.size > TURN_FACTS_MAX_GLOBAL) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Relit les faits mémorisés pour ce fil (copie, vide si expiré/absent). */
export function recallTurnFacts(threadId: string): RagHit[] {
  const entry = entries.get(threadId);
  if (!entry) return [];
  if (entry.expiresAt <= Date.now()) {
    entries.delete(threadId);
    return [];
  }
  return [...entry.hits];
}

/**
 * Fusion pour une relance courte : les faits du tour courant passent
 * d'abord (ils répondent à la question posée), puis les faits mémorisés,
 * du plus récent au plus ancien, jusqu'à `max`. `slimDocuments` conserve
 * cet ordre de priorité (le tour courant et son 1er extrait d'abord).
 */
export function mergeTurnFacts(
  current: RagHit[],
  previous: RagHit[],
  max = 5,
): RagHit[] {
  const head = selectHits(current, max, false);
  const seen = new Set(head.map(hitKey));
  const tail = selectHits(
    previous.filter((hit) => !seen.has(hitKey(hit))),
    max - head.length,
    true,
  );
  return [...head, ...tail];
}

export function clearTurnFactsForThread(threadId: string): void {
  entries.delete(threadId);
}

export function clearTurnFacts(): void {
  entries.clear();
}
