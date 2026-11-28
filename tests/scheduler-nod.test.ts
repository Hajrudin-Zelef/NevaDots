import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/server/store.js';
import { nextCronRun } from '../src/server/cron.js';

const databases: Array<{ close(): void }> = [];
afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
});

function harness() {
  const store = new Store(':memory:');
  databases.push(store);
  return { store, user: store.forUser('owner') };
}

describe('planificateur Dots-V4 (esprit Nod)', () => {
  it("l'échec d'une tâche récurrente garde la prochaine échéance", () => {
    const { store, user } = harness();
    const task = user.createTask('toutes les heures', 3600);
    const claim = store.claim()!;
    expect(claim.id).toBe(task.id);
    user.fail(claim, 'provider en panne');
    const after = user.task(task.id)!;
    // Avant le correctif : status='failed' sans nextRunAt → mort définitive.
    expect(after.status).toBe('completed');
    expect(after.nextRunAt).toBeGreaterThan(Date.now());
    expect(after.nextRunAt).toBeLessThanOrEqual(Date.now() + 3600 * 1000);
    expect(after.lastStatus).toBe('failed');
    expect(after.lastError).toBe('provider en panne');
    expect(after.failCount).toBe(1);
    expect(after.error).toBeNull();
  });

  it('le 2e échec consécutif ajoute un backoff, le succès remet à zéro', () => {
    const { store, user } = harness();
    const task = user.createTask('minute', 60);
    const first = store.claim()!;
    user.fail(first, 'panne 1');
    const afterFirst = user.task(task.id)!;
    // Premier échec : prochaine échéance normale (pas de pénalité).
    expect(afterFirst.nextRunAt).toBeLessThanOrEqual(Date.now() + 60 * 1000);
    // Force l'échéance pour rejouer immédiatement.
    const second = store.claim(Date.now() + 61_000)!;
    expect(second.id).toBe(task.id);
    user.fail(second, 'panne 2');
    const afterSecond = user.task(task.id)!;
    expect(afterSecond.failCount).toBe(2);
    // Backoff 2^2 min = 4 min minimum.
    expect(afterSecond.nextRunAt as number).toBeGreaterThan(
      Date.now() + 3 * 60_000,
    );
    // Succès : compteur remis à zéro.
    const third = store.claim((afterSecond.nextRunAt as number) + 1000)!;
    user.finish(third, { text: 'ok', sources: [], sample: false });
    const done = user.task(task.id)!;
    expect(done.failCount).toBe(0);
    expect(done.lastStatus).toBe('ok');
    expect(done.nextRunAt).toBeGreaterThan(Date.now());
  });

  it("l'échec d'un one-shot reste définitif (pas de récurrence inventée)", () => {
    const { store, user } = harness();
    const task = user.createTask('une fois');
    const claim = store.claim()!;
    user.fail(claim, 'raté');
    const after = user.task(task.id)!;
    expect(after.status).toBe('failed');
    expect(after.nextRunAt).toBeNull();
    expect(store.claim()).toBeNull();
  });

  it('resume reprend la récurrence sans exécution immédiate', () => {
    const { store, user } = harness();
    const task = user.createTask('horaire', 3600);
    const claim = store.claim()!;
    user.fail(claim, 'panne');
    user.action(task.id, 'pause');
    expect(user.task(task.id)!.status).toBe('paused');
    const resumed = user.action(task.id, 'resume')!;
    expect(resumed.status).toBe('completed');
    expect(resumed.nextRunAt).toBeGreaterThan(Date.now());
    expect(resumed.error).toBeNull();
    // Pas d'exécution immédiate : rien à réclamer avant l'échéance.
    expect(store.claim()).toBeNull();
  });

  it('schedule accepte un cron + fuseau et calcule la prochaine échéance', () => {
    const { store, user } = harness();
    const task = user.createTask('quotidien');
    // D'abord une exécution pour passer en 'completed' (requis).
    const claim = store.claim()!;
    user.finish(claim, { text: 'ok', sources: [], sample: false });
    const scheduled = user.schedule(task.id, null, {
      cron: '0 9 * * *',
      timezone: 'Europe/Paris',
    })!;
    expect(scheduled.cron).toBe('0 9 * * *');
    expect(scheduled.timezone).toBe('Europe/Paris');
    expect(scheduled.intervalSeconds).toBeNull();
    const expected = nextCronRun('0 9 * * *', 'Europe/Paris', Date.now());
    expect(Math.abs((scheduled.nextRunAt as number) - expected)).toBeLessThan(
      5000,
    );
    // Le cron décide seul : l'intervalle est effacé.
    const back = user.schedule(task.id, 3600)!;
    expect(back.intervalSeconds).toBe(3600);
    expect(back.cron).toBeNull();
  });

  it('un run très en retard est signalé late mais exécuté', () => {
    const { store, user } = harness();
    const task = user.createTask('horaire', 3600);
    const claim = store.claim()!;
    user.finish(claim, { text: 'ok', sources: [], sample: false });
    // 2 h plus tard : l'échéance (1 h) est dépassée depuis 1 h.
    const late = store.claim(Date.now() + 2 * 3600_000);
    expect(late).not.toBeNull();
    const after = user.task(task.id)!;
    expect(after.lastStatus).toBe('late');
    user.finish(late!, { text: 'ok', sources: [], sample: false });
  });
});
