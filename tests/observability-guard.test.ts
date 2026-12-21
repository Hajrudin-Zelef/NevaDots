import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

const TRACE_RE =
  /observeCaught|observeError|recordEvent|recordHealthCheck|finishRunTrace|reportMigrationError|reportOptionalTableError|console\.|logFailure|reportChannelFailure|safeJsonParse|errorResponse|\bthrow\b/;

function extractCatchBodies(source: string): string[] {
  const bodies: string[] = [];
  const pattern = /\bcatch\s*(?:\([^)]*\))?\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    let index = pattern.lastIndex;
    let depth = 1;
    while (index < source.length && depth > 0) {
      if (source[index] === '{') depth += 1;
      else if (source[index] === '}') depth -= 1;
      index += 1;
    }
    bodies.push(source.slice(match.index, index));
  }
  return bodies;
}

describe('garde observabilité — aucune erreur silencieuse', () => {
  it('chaque catch de src/server trace ou propage l’erreur', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles('src/server')) {
      const base = relative('src/server', file);
      if (base === 'observability.ts' || base === 'logger.ts') continue;
      const source = readFileSync(file, 'utf8');
      for (const body of extractCatchBodies(source)) {
        if (!TRACE_RE.test(body)) {
          offenders.push(`${base}: ${body.replace(/\s+/g, ' ').slice(0, 140)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('aucun .catch muet dans src/server', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles('src/server')) {
      const base = relative('src/server', file);
      if (base === 'observability.ts' || base === 'logger.ts') continue;
      const source = readFileSync(file, 'utf8');
      const pattern = /\.catch\(\s*\(\s*\)\s*=>\s*(?:\{\s*\}|undefined)\s*\)/g;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source))) {
        const line = source.slice(0, match.index).split('\n').length;
        offenders.push(`${base}:${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
