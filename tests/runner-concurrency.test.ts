import { afterEach, expect, it, vi } from 'vitest';
import { Runner } from '../src/server/runner.js';
import { Store } from '../src/server/store.js';
import type { Result } from '../src/shared/types.js';

/**
 * Tâches planifiées en parallèle : une tâche longue ne bloque plus les
 * autres, et son bail est renouvelé tant qu'elle tourne (sinon un claim
 * concurrent l'interromprait au bout de 3 min).
 */

const config = {
  mode: 'live' as const,
  apiKey: 'k',
  model: 'm',
  baseUrl: 'https://unused.invalid/v1',
};
const ok: Result = { text: 'fini', sources: [], sample: false };
afterEach(() => {
  vi.useRealTimers();
});

it('lance jusqu’à `concurrency` tâches en parallèle', async () => {
  const store = new Store(':memory:').forUser('owner');
  store.createTask('A');
  store.createTask('B');
  store.createTask('C');
  const releases: Array<() => void> = [];
  let started = 0;
  const runner = new Runner(
    store,
    config,
    () =>
      new Promise<Result>((resolve) => {
        started += 1;
        releases.push(() => resolve(ok));
      }),
    { concurrency: 2 },
  );
  const tick = runner.tick();
  await vi.waitFor(() => expect(started).toBe(2));
  releases.splice(0).forEach((release) => release());
  await tick;
  expect(store.tasks().filter((t) => t.status === 'completed')).toHaveLength(2);
  const next = runner.tick();
  await vi.waitFor(() => expect(started).toBe(3));
  releases.splice(0).forEach((release) => release());
  await next;
  runner.stop();
  store.close();
});

it('par défaut, reste mono-tâche', async () => {
  const store = new Store(':memory:').forUser('owner');
  store.createTask('A');
  store.createTask('B');
  let started = 0;
  let release = () => {};
  const runner = new Runner(
    store,
    config,
    () =>
      new Promise<Result>((resolve) => {
        started += 1;
        release = () => resolve(ok);
      }),
  );
  const tick = runner.tick();
  await vi.waitFor(() => expect(started).toBe(1));
  await runner.tick();
  expect(started).toBe(1);
  release();
  await tick;
  runner.stop();
  store.close();
});

it('renouvelle le bail d’une tâche longue : un claim concurrent ne l’interrompt pas', async () => {
  vi.useFakeTimers();
  const store = new Store(':memory:').forUser('owner');
  const long = store.createTask('longue');
  let aborted = false;
  let release = () => {};
  const runner = new Runner(
    store,
    { ...config, timeoutMs: 30 * 60_000 },
    (claim, _memories, signal) =>
      new Promise<Result>((resolve, reject) => {
        if (claim.id !== long.id) return resolve(ok);
        release = () => resolve(ok);
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(signal.reason);
          },
          { once: true },
        );
      }),
    { concurrency: 2 },
  );
  const first = runner.tick();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  store.createTask('courte');
  await runner.tick();
  expect(aborted).toBe(false);
  expect(store.detail(long.id)?.task.status).toBe('running');
  release();
  await first;
  expect(store.detail(long.id)?.task.status).toBe('completed');
  runner.stop();
  store.close();
});
