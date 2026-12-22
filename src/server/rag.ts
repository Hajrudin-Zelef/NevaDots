import {
  incrementCounter,
  observeError,
  observeHistogram,
  recordEvent,
} from './observability.js';
import type { PlatformConfig } from './platform-config.js';

/** Un extrait du corpus renvoyé par `/rag/search`. */
export interface RagHit {
  title: string;
  path: string;
  snippet: string;
  /** Date de publication (YYYY-MM-DD) quand la fiche en porte une. */
  dates?: string;
}

/** Métadonnées de fraîcheur exposées par NWS (optionnelles, compat ancien service). */
export interface RagFreshness {
  /** Dernière mise à jour du contenu indexé (date/heure ISO). */
  corpusUpdatedAt?: string;
  /** Dernier build d'index (date/heure ISO). */
  indexedAt?: string;
  /** Dernière collection importée. */
  latestCollection?: string;
  /** Vrai si NWS a classé la requête comme intention de fraîcheur. */
  recencyMatch?: boolean;
}

export interface RagResult extends RagFreshness {
  covered: boolean;
  /**
   * Signal d'injection : `quality` (BM25 au-dessus du seuil du service),
   * pas `covered`. Un résultat `covered=true, quality=false` est du bruit
   * mesuré (question hors corpus qui matche par coïncidence lexicale).
   * Absent du service (ancien contrat) → repli sur `covered`.
   */
  quality: boolean;
  /** Score BM25 du meilleur extrait, quand le service le fournit. */
  bm25Top?: number;
  corpusVersion: string;
  hits: RagHit[];
  /** Échec technique (timeout/erreur/annulation), distinct d'un non couvert. */
  failure?: 'timeout' | 'error' | 'aborted';
}

/** Résultat neutre : corpus non consulté ou question non couverte. */
export const EMPTY_RAG: RagResult = {
  covered: false,
  quality: false,
  corpusVersion: 'unknown',
  hits: [],
};

function failedRag(failure: NonNullable<RagResult['failure']>): RagResult {
  return { ...EMPTY_RAG, failure };
}

/** Cache court : évite de marteler le service sur une même question. */
const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 100;
const DEFAULT_HITS_LIMIT = 3;
const MAX_HITS_LIMIT = 8;
const cache = new Map<string, { at: number; result: RagResult }>();

const TAG = '[corpus]';

function short(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 90 ? `${one.slice(0, 87)}…` : one;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function cacheKey(query: string, limit: number): string {
  return `${query.trim().toLowerCase().slice(0, 200)}\u0000${limit}`;
}

function normalizeLimit(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return DEFAULT_HITS_LIMIT;
  return Math.min(MAX_HITS_LIMIT, Math.max(1, Math.trunc(value)));
}

const RECENT_QUERY_RE =
  /\b(?:dernier|derni[eè]re|derniers|derni[eè]res|actuel|actuelle|actuels|actuelles|r[eé]cent|r[eé]cente|r[eé]cents|r[eé]centes|nouveau|nouvelle|nouveaux|nouvelles|aujourd['’]hui|maintenant|latest|current|new)\b/i;

/** Vrai si la question ou le service demande un classement par récence. */
export function prefersRecentHits(
  query: string,
  recencyMatch?: boolean,
): boolean {
  return recencyMatch === true || RECENT_QUERY_RE.test(query);
}

function normalizeSnippetKey(snippet: string): string {
  return snippet.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Clé de doublon d'un extrait (120 premiers caractères normalisés). */
export function hitKey(hit: RagHit): string {
  return normalizeSnippetKey(hit.snippet ?? '');
}

/**
 * Sélectionne les extraits à garder : dédoublonnage par les 120 premiers
 * caractères normalisés du snippet — jamais par chemin seul, car plusieurs
 * extraits distincts d'une même fiche (grille de prix, architecture…)
 * partagent le même chemin ; sans préférence récence,
 * l'ordre du service est conservé ; sinon les plus récents d'abord (sans date
 * = les plus anciens).
 */
export function selectHits(
  hits: RagHit[],
  keep = DEFAULT_HITS_LIMIT,
  preferRecent = false,
): RagHit[] {
  const limit = Math.max(0, Math.trunc(keep));
  if (limit === 0) return [];
  const seenSnippets = new Set<string>();
  const deduped: Array<{ hit: RagHit; index: number }> = [];
  for (const hit of hits) {
    const snippetKey = hitKey(hit);
    if (snippetKey) {
      if (seenSnippets.has(snippetKey)) continue;
      seenSnippets.add(snippetKey);
    }
    deduped.push({ hit, index: deduped.length });
  }
  if (!preferRecent) return deduped.slice(0, limit).map((entry) => entry.hit);
  const ordered = [...deduped].sort((a, b) => {
    const da = a.hit.dates?.trim() ?? '';
    const db = b.hit.dates?.trim() ?? '';
    if (da === db) return a.index - b.index;
    if (!da) return 1;
    if (!db) return -1;
    return db.localeCompare(da);
  });
  return ordered.slice(0, limit).map((entry) => entry.hit);
}

function readCache(key: string): RagResult | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return entry.result;
}

function writeCache(key: string, result: RagResult): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), result });
}

function freshnessLog(freshness: RagFreshness): string {
  return [
    freshness.corpusUpdatedAt ? `updated=${freshness.corpusUpdatedAt}` : '',
    freshness.indexedAt ? `indexed=${freshness.indexedAt}` : '',
    freshness.latestCollection ? `latest=${freshness.latestCollection}` : '',
    freshness.recencyMatch ? 'recency=true' : '',
  ]
    .filter(Boolean)
    .map((part) => `, ${part}`)
    .join('');
}

/** Vide le cache (tests, changement de corpus). */
export function clearRagCache(): void {
  cache.clear();
}

/**
 * Interroge le corpus distant (websearch_agent, `/rag/search`).
 *
 * Fail-open absolu : service coupé, lent, en erreur ou question non couverte
 * → résultat vide. Le Dot répond alors avec sa connaissance propre ; le corpus
 * est une connaissance supplémentaire, jamais une dépendance.
 *
 * Chaque échec est **journalisé** (`[corpus]` dans le journal systemd) : aucun
 * échec silencieux. La clé `RAG_KEY` n'est jamais écrite dans les logs.
 */
export async function searchRag(
  query: string,
  config: Pick<PlatformConfig, 'ragUrl' | 'ragKey' | 'ragTimeoutMs'>,
  signal?: AbortSignal,
  options: { quiet?: boolean; limit?: number } = {},
): Promise<RagResult> {
  const limit = normalizeLimit(options.limit);
  // Préchargement silencieux : jamais le texte des questions préchauffées
  // dans les logs. Par défaut, comportement et logs inchangés.
  const log =
    options.quiet === true
      ? {
          debug: (_message: string) => {},
          info: (_message: string) => {},
          warn: (_message: string) => {},
        }
      : console;
  const baseUrl = config.ragUrl?.trim();
  const trimmed = query.trim();
  if (!baseUrl) {
    log.debug(`${TAG} non configuré (RAG_URL vide) — question ignorée`);
    return EMPTY_RAG;
  }
  if (!trimmed) {
    log.debug(`${TAG} question vide — ignorée`);
    return EMPTY_RAG;
  }
  if (signal?.aborted) {
    log.debug(`${TAG} tour déjà annulé avant la pré-recherche`);
    incrementCounter('rag_requests_total', { outcome: 'aborted' });
    recordEvent('debug', 'rag', 'search_skipped', {
      outcome: 'aborted',
    });
    return failedRag('aborted');
  }

  const key = cacheKey(trimmed, limit);
  const cached = readCache(key);
  if (cached) {
    log.debug(
      `${TAG} cache: "${short(trimmed)}" → couvert=${cached.covered} (${cached.hits.length} extrait(s))`,
    );
    incrementCounter('rag_cache_hits_total');
    recordEvent('debug', 'rag', 'cache_hit', {
      meta: { covered: cached.covered, hits: cached.hits.length },
    });
    return cached;
  }

  const timeoutMs = config.ragTimeoutMs ?? 300;
  const startedAt = Date.now();
  const url = `${baseUrl.replace(/\/$/, '')}/rag/search`;
  const requestBody = JSON.stringify({
    query: trimmed.slice(0, 2000),
    limit,
  });
  let response: Response | undefined;
  let data:
    | {
        covered?: unknown;
        quality?: unknown;
        bm25Top?: unknown;
        corpusVersion?: unknown;
        corpusUpdatedAt?: unknown;
        indexedAt?: unknown;
        latestCollection?: unknown;
        recencyMatch?: unknown;
        hits?: unknown;
      }
    | undefined;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const forwardAbort = () => controller.abort();
    signal?.addEventListener('abort', forwardAbort, { once: true });
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.ragKey
            ? { authorization: `Bearer ${config.ragKey}` }
            : {}),
        },
        body: requestBody,
        signal: controller.signal,
      });
      if (!response.ok) break;
      try {
        data = (await response.json()) as typeof data;
      } catch (error) {
        if (timedOut || signal?.aborted) throw error;
        const elapsed = Date.now() - startedAt;
        log.warn(
          `${TAG} réponse JSON invalide après ${elapsed} ms: ${errorMessage(error)} — "${short(trimmed)}"`,
        );
        incrementCounter('rag_requests_total', { outcome: 'invalid_json' });
        observeError('rag', 'invalid_json', error, {
          durationMs: elapsed,
          meta: { limit },
        });
        return failedRag('error');
      }
      break;
    } catch (error) {
      const elapsed = Date.now() - startedAt;
      if (signal?.aborted) {
        log.debug(
          `${TAG} annulé avec le tour après ${elapsed} ms — "${short(trimmed)}"`,
        );
        incrementCounter('rag_requests_total', { outcome: 'aborted' });
        recordEvent('debug', 'rag', 'search_aborted', {
          durationMs: elapsed,
        });
        return failedRag('aborted');
      }
      if (timedOut && attempt === 1) {
        log.warn(
          `${TAG} timeout après ${timeoutMs} ms (${elapsed} ms écoulés) — nouvelle tentative (1/2) — "${short(trimmed)}"`,
        );
        incrementCounter('rag_retries_total');
        recordEvent('warn', 'rag', 'timeout_retry', {
          outcome: 'retry',
          durationMs: elapsed,
          meta: { attempt, timeoutMs },
        });
        continue;
      }
      if (timedOut) {
        log.warn(
          `${TAG} timeout après ${timeoutMs} ms (${elapsed} ms écoulés, 2 tentatives) — "${short(trimmed)}"`,
        );
        incrementCounter('rag_requests_total', { outcome: 'timeout' });
        observeError('rag', 'timeout', error, {
          durationMs: elapsed,
          meta: { timeoutMs, attempts: attempt },
        });
      } else {
        log.warn(
          `${TAG} erreur réseau après ${elapsed} ms: ${errorMessage(error)} — "${short(trimmed)}"`,
        );
        incrementCounter('rag_requests_total', { outcome: 'network_error' });
        observeError('rag', 'network_error', error, {
          durationMs: elapsed,
          meta: { limit },
        });
      }
      // Fail-open : timeout, réseau, JSON invalide — jamais d'erreur au Dot.
      return failedRag(timedOut ? 'timeout' : 'error');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }
  if (!response) {
    incrementCounter('rag_requests_total', { outcome: 'empty' });
    return failedRag('error');
  }
  const elapsed = Date.now() - startedAt;
  if (!response.ok) {
    log.warn(
      `${TAG} HTTP ${response.status} sur /rag/search après ${elapsed} ms — "${short(trimmed)}"`,
    );
    incrementCounter('rag_requests_total', { outcome: 'http_error' });
    observeError('rag', 'http_error', new Error(`HTTP ${response.status}`), {
      durationMs: elapsed,
      meta: { status: response.status, limit },
    });
    return failedRag('error');
  }
  if (!data) {
    incrementCounter('rag_requests_total', { outcome: 'invalid_payload' });
    return failedRag('error');
  }
  const corpusVersion = String(data.corpusVersion ?? 'unknown');
  // `quality` prime ; sans lui (service non mis à jour), la couverture fait
  // foi — un 103 plus ancien ne doit pas casser l'injection.
  const quality =
    typeof data.quality === 'boolean' ? data.quality : data.covered === true;
  const bm25Top =
    typeof data.bm25Top === 'number' && Number.isFinite(data.bm25Top)
      ? data.bm25Top
      : undefined;
  const optionalText = (value: unknown, max: number): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const clean = value.trim();
    return clean ? clean.slice(0, max) : undefined;
  };
  const corpusUpdatedAt = optionalText(data.corpusUpdatedAt, 80);
  const indexedAt = optionalText(data.indexedAt, 80);
  const latestCollection = optionalText(data.latestCollection, 160);
  const recencyMatch =
    typeof data.recencyMatch === 'boolean' ? data.recencyMatch : undefined;
  const freshness: RagFreshness = {
    ...(corpusUpdatedAt ? { corpusUpdatedAt } : {}),
    ...(indexedAt ? { indexedAt } : {}),
    ...(latestCollection ? { latestCollection } : {}),
    ...(recencyMatch !== undefined ? { recencyMatch } : {}),
  };
  if (data.covered === false) {
    log.info(
      `${TAG} non couvert en ${elapsed} ms (version ${corpusVersion}) — "${short(trimmed)}"`,
    );
    const result: RagResult = {
      covered: false,
      quality: false,
      bm25Top,
      corpusVersion,
      ...freshness,
      hits: [],
    };
    writeCache(key, result);
    incrementCounter('rag_requests_total', { outcome: 'not_covered' });
    recordEvent('info', 'rag', 'search', {
      outcome: 'not_covered',
      durationMs: elapsed,
      meta: { version: corpusVersion, limit },
    });
    return result;
  }
  if (data.covered !== true || !Array.isArray(data.hits)) {
    log.warn(
      `${TAG} réponse inattendue en ${elapsed} ms (covered=${String(data.covered)}, hits=${Array.isArray(data.hits) ? 'array' : typeof data.hits}, version ${corpusVersion}) — "${short(trimmed)}"`,
    );
    incrementCounter('rag_requests_total', { outcome: 'unexpected_response' });
    observeError(
      'rag',
      'unexpected_response',
      new Error('Unexpected RAG response shape'),
      { durationMs: elapsed, meta: { version: corpusVersion, limit } },
    );
    return failedRag('error');
  }
  const hits = (data.hits as Array<Partial<RagHit>>)
    .filter((hit) => hit && typeof hit.snippet === 'string')
    .slice(0, limit)
    .map((hit) => ({
      title: String(hit.title ?? '').slice(0, 200),
      path: String(hit.path ?? '').slice(0, 400),
      snippet: String(hit.snippet ?? '').trim(),
      dates: String(hit.dates ?? '').slice(0, 40),
    }))
    .filter((hit) => hit.snippet.length > 0);
  if (!hits.length) {
    log.warn(
      `${TAG} couvert sans extrait exploitable en ${elapsed} ms (version ${corpusVersion}) — "${short(trimmed)}"`,
    );
    const result: RagResult = {
      covered: false,
      quality: false,
      bm25Top,
      corpusVersion,
      ...freshness,
      hits: [],
      failure: 'error',
    };
    writeCache(key, result);
    incrementCounter('rag_requests_total', { outcome: 'no_usable_extract' });
    observeError(
      'rag',
      'no_usable_extract',
      new Error('Covered response without usable extract'),
      { durationMs: elapsed, meta: { version: corpusVersion } },
    );
    return result;
  }
  const freshLog = freshnessLog(freshness);
  const outcome = quality ? 'ok' : 'low_quality';
  if (!quality) {
    log.info(
      `${TAG} couvert mais bruit BM25 (quality=false, bm25=${bm25Top ?? '?'}) en ${elapsed} ms (version ${corpusVersion}${freshLog}) — "${short(trimmed)}"`,
    );
  } else {
    log.info(
      `${TAG} couvert: ${hits.length} extrait(s) en ${elapsed} ms (version ${corpusVersion}${freshLog}, bm25=${bm25Top ?? '?'}) — "${short(trimmed)}"`,
    );
  }
  incrementCounter('rag_requests_total', { outcome });
  observeHistogram('rag_duration_seconds', elapsed / 1000);
  recordEvent('info', 'rag', 'search', {
    outcome,
    durationMs: elapsed,
    meta: {
      version: corpusVersion,
      quality,
      bm25Top: bm25Top ?? null,
      hits: hits.length,
      limit,
    },
  });
  const result: RagResult = {
    covered: true,
    quality,
    bm25Top,
    corpusVersion,
    ...freshness,
    hits,
  };
  writeCache(key, result);
  return result;
}
