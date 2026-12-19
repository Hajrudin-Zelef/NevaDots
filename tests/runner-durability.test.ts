import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { ɵGLOBAL_STORE } from '@copilotkit/runtime/v2';
import { SqliteAgentRunner } from '../src/server/sqlite-runner.js';

/**
 * Le store mémoire de CopilotKit est borné (100 runs/thread, 1000 threads,
 * 512 Mo) : SQLite doit rester la source de vérité, jamais un miroir tronqué.
 */

interface MemThread {
  historicRuns: { runId: string }[];
  messagesSnapshot: unknown[];
}
const store = ɵGLOBAL_STORE as unknown as {
  getOrCreate(threadId: string): unknown;
  peek(threadId: string): MemThread | undefined;
  appendRun(threadId: string, run: unknown): void;
  removeThread(threadId: string, thread: unknown): void;
};

const dirs: string[] = [];
const runners: SqliteAgentRunner[] = [];
afterEach(() => {
  runners.splice(0).forEach((runner) => runner.close());
  dirs
    .splice(0)
    .forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  vi.restoreAllMocks();
});
const dbPath = () => {
  const dir = mkdtempSync(join(tmpdir(), 'runner-durability-'));
  dirs.push(dir);
  return join(dir, 'runner.sqlite');
};
const open = (path: string) => {
  const runner = new SqliteAgentRunner(path);
  runners.push(runner);
  return runner;
};
const persist = (runner: SqliteAgentRunner, threadId: string) =>
  (runner as unknown as { persist(id: string): void }).persist(threadId);
const messages = [
  { id: 'u1', role: 'user', content: 'Salut' },
  { id: 'a1', role: 'assistant', content: 'Bonjour.' },
];
const seed = (path: string, threadId: string, runs: number) => {
  open(path).close();
  const raw = new DatabaseSync(path);
  raw
    .prepare(
      'INSERT INTO runner_threads (thread_id, messages, created_at) VALUES (?, ?, ?)',
    )
    .run(threadId, JSON.stringify(messages), 1);
  const insert = raw.prepare(
    'INSERT INTO runner_runs (thread_id, run_id, agent_id, parent_run_id, events, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (let i = 0; i < runs; i++)
    insert.run(threadId, `r${i}`, 'dot', null, '[]', i + 1);
  raw.close();
};
const runCount = (path: string, threadId: string) => {
  const raw = new DatabaseSync(path);
  const row = raw
    .prepare('SELECT COUNT(*) c FROM runner_runs WHERE thread_id=?')
    .get(threadId) as { c: number };
  raw.close();
  return row.c;
};

it('ne supprime pas de SQLite les runs sortis du plafond mémoire (100/thread)', () => {
  const path = dbPath();
  const threadId = `cap-${Date.now()}`;
  seed(path, threadId, 100);
  const runner = open(path);
  store.appendRun(threadId, {
    runId: 'r-new',
    agentId: 'dot',
    parentRunId: 'r99',
    events: [],
    messages,
    createdAt: Date.now(),
  });
  expect(store.peek(threadId)?.historicRuns).toHaveLength(100);
  persist(runner, threadId);
  expect(runCount(path, threadId)).toBe(101);
});

it('recharge depuis SQLite un thread évincé de la mémoire', () => {
  const path = dbPath();
  const threadId = `evicted-${Date.now()}`;
  seed(path, threadId, 3);
  const runner = open(path);
  store.removeThread(threadId, store.peek(threadId));
  expect(store.peek(threadId)).toBeUndefined();
  expect(runner.getThreadMessages(threadId)).toEqual(messages);
  expect(store.peek(threadId)?.historicRuns).toHaveLength(3);
  // Un nouveau run sur ce thread ne doit pas écraser l'historique.
  persist(runner, threadId);
  expect(runCount(path, threadId)).toBe(3);
});

it('un échec SQLite à la persistance ne remonte pas en exception', () => {
  const path = dbPath();
  const threadId = `closed-${Date.now()}`;
  const runner = open(path);
  store.getOrCreate(threadId);
  store.appendRun(threadId, {
    runId: 'r1',
    agentId: 'dot',
    parentRunId: null,
    events: [],
    messages,
    createdAt: Date.now(),
  });
  runner.close();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => persist(runner, threadId)).not.toThrow();
  expect(error).toHaveBeenCalled();
});
