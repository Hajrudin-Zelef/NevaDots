import { expect, it } from 'vitest';
import { waitForIdleThread } from '../src/server/headless.js';

/**
 * Tour headless (tâche planifiée, voix) sur une conversation occupée :
 * il attend qu'elle se libère au lieu d'échouer sur « Thread already running ».
 */

it('attend que la conversation se libère', async () => {
  let checks = 0;
  await waitForIdleThread(
    async () => ++checks < 3,
    new AbortController().signal,
    1,
  );
  expect(checks).toBe(3);
});

it('rend la main tout de suite sur une conversation libre', async () => {
  let checks = 0;
  await waitForIdleThread(
    async () => (checks++, false),
    new AbortController().signal,
    1,
  );
  expect(checks).toBe(1);
});

it('s’arrête à l’annulation sans laisser d’écouteur', async () => {
  const controller = new AbortController();
  const waiting = waitForIdleThread(async () => true, controller.signal, 5);
  setTimeout(() => controller.abort(new Error('stop')), 20);
  await expect(waiting).rejects.toThrow('stop');
});
