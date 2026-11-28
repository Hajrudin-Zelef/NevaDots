import { afterEach, describe, expect, it } from 'vitest';
import { Runner } from '../src/server/runner.js';
import { Store } from '../src/server/store.js';
import type { Claim } from '../src/server/store.js';
import type { Memory, Result } from '../src/shared/types.js';

const databases: Array<{ close(): void }> = [];
afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
});

describe('Runner abort scopé par compte (Dots-V4)', () => {
  it('abortUser ne tue que les runs du compte appelant', async () => {
    const store = new Store(':memory:');
    databases.push(store);
    const storeA = store.forUser('alice');
    const storeB = store.forUser('bob');
    storeA.createTask('tâche alice');
    storeB.createTask('tâche bob');
    const aborted: string[] = [];
    const releases = new Map<string, () => void>();
    let started = 0;
    const runner = new Runner(
      store,
      {
        mode: 'live' as const,
        apiKey: 'k',
        model: 'm',
        baseUrl: 'https://unused.invalid/v1',
      },
      async (
        claim: Claim,
        _memories: Memory[],
        signal: AbortSignal,
      ): Promise<Result> => {
        started += 1;
        const userId = claim.userId;
        return new Promise<Result>((resolve, reject) => {
          releases.set(userId, () =>
            resolve({ text: 'fini', sources: [], sample: false }),
          );
          if (signal.aborted) {
            aborted.push(userId);
            reject(new Error('aborted'));
            return;
          }
          signal.addEventListener(
            'abort',
            () => {
              aborted.push(userId);
              reject(new Error('aborted'));
            },
            { once: true },
          );
        });
      },
    );
    // Le worker est mono-tâche : le run d'alice part, celui de bob attend.
    const tickA = runner.tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started).toBe(1);
    // Avant le correctif (abortAll), les réglages de Bob tuaient le run
    // d'Alice. Après : le run d'Alice survit.
    runner.abortUser('bob');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(aborted).toEqual([]);
    // Les réglages d'Alice tuent son propre run.
    runner.abortUser('alice');
    await tickA;
    expect(aborted).toEqual(['alice']);
    expect(storeA.tasks()[0].status).toBe('failed');
    // Le run de Bob part ensuite et se termine proprement.
    const tickB = runner.tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started).toBe(2);
    releases.get('bob')!();
    await tickB;
    expect(aborted).toEqual(['alice']);
    expect(storeB.tasks()[0].status).toBe('completed');
    runner.stop();
  });
});
