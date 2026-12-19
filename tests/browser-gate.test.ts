import { afterEach, expect, it, vi } from 'vitest';
import { BrowserGate, envInt } from '../src/browser/gate.js';

afterEach(() => {
  vi.useRealTimers();
});

it('laisse passer jusqu’à la limite de concurrence', async () => {
  const gate = new BrowserGate(2, 4, 1000);
  const a = await gate.acquire();
  const b = await gate.acquire();
  expect(a).toBeTypeOf('function');
  expect(b).toBeTypeOf('function');
  expect(gate.running).toBe(2);
});

it('met en file la requête en trop puis lui donne le créneau libéré', async () => {
  const gate = new BrowserGate(1, 4, 1000);
  const first = (await gate.acquire())!;
  const second = gate.acquire();
  expect(gate.queued).toBe(1);
  first();
  const release = await second;
  expect(release).toBeTypeOf('function');
  expect(gate.running).toBe(1);
  expect(gate.queued).toBe(0);
  release!();
  expect(gate.running).toBe(0);
});

it('sert la file dans l’ordre d’arrivée', async () => {
  const gate = new BrowserGate(1, 4, 1000);
  const first = (await gate.acquire())!;
  const order: string[] = [];
  const b = gate.acquire().then((r) => (order.push('b'), r));
  const c = gate.acquire().then((r) => (order.push('c'), r));
  first();
  (await b)!();
  (await c)!();
  expect(order).toEqual(['b', 'c']);
  expect(gate.running).toBe(0);
});

it('refuse tout de suite quand la file est pleine', async () => {
  const gate = new BrowserGate(1, 1, 1000);
  await gate.acquire();
  void gate.acquire();
  await expect(gate.acquire()).resolves.toBeNull();
});

it('refuse après le délai d’attente sans consommer de créneau', async () => {
  vi.useFakeTimers();
  const gate = new BrowserGate(1, 4, 500);
  const first = (await gate.acquire())!;
  const waiting = gate.acquire();
  vi.advanceTimersByTime(500);
  await expect(waiting).resolves.toBeNull();
  expect(gate.queued).toBe(0);
  first();
  expect(gate.running).toBe(0);
});

it('retire de la file une requête annulée par le client', async () => {
  const gate = new BrowserGate(1, 4, 1000);
  const first = (await gate.acquire())!;
  const controller = new AbortController();
  const waiting = gate.acquire(controller.signal);
  controller.abort();
  await expect(waiting).resolves.toBeNull();
  expect(gate.queued).toBe(0);
  first();
  expect(gate.running).toBe(0);
});

it('ignore un double release', async () => {
  const gate = new BrowserGate(1, 4, 1000);
  const release = (await gate.acquire())!;
  release();
  release();
  expect(gate.running).toBe(0);
});

it('envInt borne et retombe sur le défaut', () => {
  expect(envInt(undefined, 2, 1, 16)).toBe(2);
  expect(envInt('', 2, 1, 16)).toBe(2);
  expect(envInt('abc', 2, 1, 16)).toBe(2);
  expect(envInt('1.5', 2, 1, 16)).toBe(2);
  expect(envInt('0', 2, 1, 16)).toBe(1);
  expect(envInt('99', 2, 1, 16)).toBe(16);
  expect(envInt('4', 2, 1, 16)).toBe(4);
});
