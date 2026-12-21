import { defineTool } from '@copilotkit/runtime/v2';
import type { ToolDefinition } from '@copilotkit/runtime/v2';
import { z } from 'zod';
import type { PlatformConfig } from './platform-config.js';
import {
  prefersRecentHits,
  searchRag,
  selectHits,
  type RagHit,
} from './rag.js';
import { formatCorpusFact } from './agent-prompt.js';

/** Plafond d'appels `search_corpus` par tour. */
export const MAX_CORPUS_TOOL_CALLS = 2;

export interface CorpusToolBudget {
  used: number;
  max: number;
}

export interface CorpusToolDeps {
  config: Pick<PlatformConfig, 'ragUrl' | 'ragKey' | 'ragTimeoutMs'>;
  signal?: AbortSignal;
  budget: CorpusToolBudget;
  onFacts?: (hits: RagHit[]) => void;
}

export interface CorpusToolResult {
  status: 'ok' | 'no_facts' | 'limit';
  facts: string[];
}

function factsFromHits(hits: RagHit[]): string[] {
  return hits.map(formatCorpusFact).filter(Boolean);
}

/**
 * Outil de recherche corpus pour les modèles avec outils : reformule une
 * requête autonome et récupère des faits récents du corpus. Fail-open,
 * plafonné par tour, sans provenance (titre/chemin/URL) dans la sortie.
 */
export function createCorpusTool(deps: CorpusToolDeps): ToolDefinition {
  const { config, signal, budget, onFacts } = deps;
  return defineTool({
    name: 'search_corpus',
    description:
      'Search the documentary corpus with a self-contained query (names, versions, what is asked) when the facts already provided do not cover the question or refer to earlier turns. Returns facts without titles, paths or URLs. At most twice per turn.',
    parameters: z.object({
      query: z
        .string()
        .trim()
        .min(3)
        .max(300)
        .describe(
          'Self-contained query: names, versions, what is asked. No pronouns.',
        ),
    }),
    execute: async ({ query }): Promise<CorpusToolResult> => {
      if (budget.used >= budget.max) return { status: 'limit', facts: [] };
      budget.used += 1;
      try {
        const result = await searchRag(query, config, signal, { limit: 6 });
        if (!result.quality || !result.hits.length)
          return { status: 'no_facts', facts: [] };
        const hits = selectHits(
          result.hits,
          5,
          prefersRecentHits(query, result.recencyMatch),
        );
        const facts = factsFromHits(hits);
        if (!facts.length) return { status: 'no_facts', facts: [] };
        onFacts?.(hits);
        return { status: 'ok', facts };
      } catch {
        return { status: 'no_facts', facts: [] };
      }
    },
  });
}
