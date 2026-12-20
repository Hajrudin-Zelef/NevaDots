import { describe, expect, it } from 'vitest';
import { mergeTurnFacts } from '../src/server/corpus-memory.js';

// Fichier séparé : n'importe pas DotAgent (module natif re2 inutile ici).
function fact(index: number, snippet = `Fait ${index}.`) {
  return {
    title: `T${index}`,
    path: `p${index}.md`,
    snippet,
    dates: `2026-12-${String(index + 1).padStart(2, '0')}`,
  };
}

describe('corpus-memory — fusion sur relance courte', () => {
  it('garde les faits du tour courant même plus anciens que les faits mémorisés', () => {
    const current = [
      {
        title: 'C',
        path: 'v4.md',
        snippet: 'Grille V4 0731.',
        dates: '2026-07-31',
      },
    ];
    const previous = Array.from({ length: 6 }, (_, index) => fact(index + 10));
    const merged = mergeTurnFacts(current, previous, 5);
    expect(merged).toHaveLength(5);
    expect(merged[0].snippet).toBe('Grille V4 0731.');
    // Le reste : faits mémorisés les plus récents d'abord.
    expect(merged.slice(1).map((hit) => hit.dates)).toEqual([
      '2026-12-16',
      '2026-12-15',
      '2026-12-14',
      '2026-12-13',
    ]);
  });

  it('ne duplique pas un fait présent dans les deux listes', () => {
    const shared = fact(1);
    const merged = mergeTurnFacts([shared], [shared, fact(2)], 5);
    expect(merged.map((hit) => hit.snippet)).toEqual(['Fait 1.', 'Fait 2.']);
  });
});
