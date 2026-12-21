import { observeCaught } from './observability.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  InMemoryAgentRunner,
  ɵGLOBAL_STORE,
  type AgentRunnerConnectRequest,
  type AgentRunnerRunRequest,
} from '@copilotkit/runtime/v2';
import { EventType, type BaseEvent } from '@ag-ui/core';
import { ReplaySubject } from 'rxjs';

/** A completed run as the internal store keeps it (events already compacted). */
interface PersistedRun {
  runId: string;
  agentId: string | null;
  parentRunId: string | null;
  events: unknown[];
  messages: unknown[];
  createdAt: number;
}

interface ThreadSubject {
  subscribe(observer: {
    next?: (event: unknown) => void;
    error?: (error: unknown) => void;
    complete?: () => void;
  }): { unsubscribe(): void };
}

interface ThreadState {
  historicRuns: PersistedRun[];
  messagesSnapshot: unknown[];
  isRunning?: boolean;
  stopRequested?: boolean;
  subject?: ThreadSubject | null;
}

interface GlobalThreadStore {
  getOrCreate(threadId: string): unknown;
  peek(threadId: string): ThreadState | undefined;
  appendRun(threadId: string, run: PersistedRun): void;
}

const globalStore = ɵGLOBAL_STORE as unknown as GlobalThreadStore;

/**
 * Durable AgentRunner: it reuses CopilotKit's in-memory run/connect machinery
 * (single `ɵGLOBAL_STORE`) but mirrors every completed run to SQLite and
 * rehydrates that store on construction, so transcripts survive restarts —
 * with no external service. Used by `Platform` in SSE mode (no Intelligence).
 */
export class SqliteAgentRunner extends InMemoryAgentRunner {
  private readonly db: DatabaseSync;

  constructor(path?: string) {
    super();
    const file = path || ':memory:';
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    // Même régime que les autres stores : WAL + busy_timeout, sinon
    // « database is locked » dès que le runner et l'UI écrivent ensemble.
    if (file !== ':memory:')
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runner_runs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        agent_id TEXT,
        parent_run_id TEXT,
        events TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        user_id TEXT
      );
      CREATE TABLE IF NOT EXISTS runner_threads (
        thread_id TEXT PRIMARY KEY,
        messages TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        user_id TEXT
      );
      CREATE INDEX IF NOT EXISTS runner_runs_thread
        ON runner_runs(thread_id, seq);
    `);
    // Migration C2 : les bases créées avant C2 n'ont pas user_id.
    for (const table of ['runner_runs', 'runner_threads']) {
      if (
        !this.db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .some((row) => row.name === 'user_id')
      )
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
    }
    this.rehydrate();
  }

  /** Ferme la connexion SQLite (shutdown). Idempotent : double close = no-op. */
  close() {
    try {
      this.db.close();
    } catch (error) {
      observeCaught('sqlite-runner', 'close', error);
      /* déjà fermé */
    }
  }

  /**
   * Charge au boot les threads persistés, du moins récemment actif au plus
   * récent : le store mémoire étant LRU et borné (1000 threads, 512 Mo),
   * ce sont les threads récents qui restent chargés. Les autres sont
   * rechargés à la demande (`ensureLoaded`).
   */
  private rehydrate() {
    let skipped = 0;
    const threads = this.db
      .prepare(
        `SELECT t.thread_id, t.messages FROM runner_threads t
         LEFT JOIN (SELECT thread_id, MAX(seq) AS last FROM runner_runs GROUP BY thread_id) r
           ON r.thread_id = t.thread_id
         ORDER BY COALESCE(r.last, 0), t.created_at`,
      )
      .all() as Array<Record<string, unknown>>;
    for (const thread of threads)
      skipped += this.loadThread(String(thread.thread_id), thread.messages);
    if (skipped)
      console.warn(
        `SqliteAgentRunner: ${skipped} ligne(s) corrompue(s) ignorée(s) au boot (conservées en DB pour restauration manuelle).`,
      );
  }

  /**
   * Charge un thread persisté dans le store mémoire. Retourne le nombre de
   * lignes corrompues ignorées (jamais supprimées — restauration manuelle).
   */
  private loadThread(threadId: string, rawMessages: unknown): number {
    let messages: unknown[];
    try {
      messages = JSON.parse(String(rawMessages)) as unknown[];
    } catch (error) {
      observeCaught('sqlite-runner', 'loadThread', error);
      return 1;
    }
    let skipped = 0;
    const runs = this.db
      .prepare(
        'SELECT run_id, agent_id, parent_run_id, events, created_at FROM runner_runs WHERE thread_id = ? ORDER BY seq',
      )
      .all(threadId) as Array<Record<string, unknown>>;
    const parsed: PersistedRun[] = [];
    for (const run of runs) {
      try {
        parsed.push({
          runId: String(run.run_id),
          agentId: run.agent_id == null ? null : String(run.agent_id),
          parentRunId:
            run.parent_run_id == null ? null : String(run.parent_run_id),
          events: JSON.parse(String(run.events)) as unknown[],
          messages: [],
          createdAt: Number(run.created_at),
        });
      } catch (error) {
        observeCaught('sqlite-runner', 'loadThread', error);
        skipped += 1;
      }
    }
    globalStore.getOrCreate(threadId);
    // Le snapshot n'est porté que par le dernier run : le sérialiser à chaque
    // run (estimation d'octets) rendait le boot quadratique.
    if (parsed.length) parsed[parsed.length - 1].messages = messages;
    for (const run of parsed) globalStore.appendRun(threadId, run);
    // Thread sans run lisible : le snapshot reste la source de l'affichage.
    if (!parsed.length) {
      const state = globalStore.peek(threadId);
      if (state) state.messagesSnapshot = messages;
    }
    return skipped;
  }

  /**
   * Recharge depuis SQLite un thread absent du store mémoire (évincé par la
   * borne LRU de CopilotKit). Sans cela, un vieux thread s'affichait vide et
   * le run suivant écrasait son historique persisté.
   */
  private ensureLoaded(threadId: string) {
    if (globalStore.peek(threadId)) return;
    try {
      const row = this.db
        .prepare('SELECT messages FROM runner_threads WHERE thread_id = ?')
        .get(threadId) as { messages?: unknown } | undefined;
      if (row) this.loadThread(threadId, row.messages);
    } catch (error) {
      console.error(
        'SqliteAgentRunner: rechargement du thread impossible.',
        error instanceof Error ? error.message : error,
      );
    }
  }

  /**
   * C2 — le propriétaire d'un thread = celui de sa fiche (thread_bindings).
   * Le runner partage le fichier DB du workspace, donc il peut le lire
   * directement. Un thread sans fiche (jamais lié) est orphelin (NULL) :
   * il sera réclamé au boot / au bootstrap.
   */
  private ownerOfThread(threadId: string): string | null {
    try {
      const row = this.db
        .prepare('SELECT ownerId FROM thread_bindings WHERE id=?')
        .get(threadId) as { ownerId?: unknown } | undefined;
      return typeof row?.ownerId === 'string' ? row.ownerId : null;
    } catch (error) {
      observeCaught('sqlite-runner', 'ownerOfThread', error);
      return null;
    }
  }

  /** Migration (système) : réclame les threads/runs orphelins. */
  claimOrphans(userId: string) {
    this.db
      .prepare('UPDATE runner_threads SET user_id=? WHERE user_id IS NULL')
      .run(userId);
    this.db
      .prepare('UPDATE runner_runs SET user_id=? WHERE user_id IS NULL')
      .run(userId);
  }

  /**
   * Persiste un thread à la fin d'un run : append-only (seuls les runs
   * absents de la base sont insérés), en une transaction. La mémoire est
   * bornée (100 runs/thread) : réécrire la base depuis la mémoire perdait les
   * anciens runs, et coûtait O(N) écritures par tour.
   *
   * Appelée depuis un callback rxjs : une exception ici deviendrait une
   * erreur non gérée asynchrone (uncaughtException → arrêt du serveur).
   */
  private persist(threadId: string) {
    try {
      const thread = globalStore.peek(threadId);
      if (!thread) return;
      const owner = this.ownerOfThread(threadId);
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const known = new Set(
          (
            this.db
              .prepare('SELECT run_id FROM runner_runs WHERE thread_id = ?')
              .all(threadId) as Array<{ run_id: unknown }>
          ).map((row) => String(row.run_id)),
        );
        const insert = this.db.prepare(
          'INSERT INTO runner_runs (thread_id, run_id, agent_id, parent_run_id, events, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        );
        for (const run of thread.historicRuns) {
          if (known.has(run.runId)) continue;
          insert.run(
            threadId,
            run.runId,
            run.agentId ?? 'default',
            run.parentRunId ?? null,
            JSON.stringify(run.events ?? []),
            run.createdAt ?? Date.now(),
            owner,
          );
        }
        // Propriétaire aligné sur la fiche (comme l'ancienne réécriture).
        this.db
          .prepare(
            'UPDATE runner_runs SET user_id = ? WHERE thread_id = ? AND user_id IS NOT ?',
          )
          .run(owner, threadId, owner);
        const createdAt = thread.historicRuns[0]?.createdAt ?? Date.now();
        this.db
          .prepare(
            'INSERT INTO runner_threads (thread_id, messages, created_at, user_id) VALUES (?, ?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET messages = excluded.messages, user_id = excluded.user_id',
          )
          .run(
            threadId,
            JSON.stringify(thread.messagesSnapshot ?? []),
            createdAt,
            owner,
          );
        this.db.exec('COMMIT');
      } catch (error) {
        try {
          this.db.exec('ROLLBACK');
        } catch (error) {
          observeCaught('sqlite-runner', 'persist', error);
          /* transaction déjà annulée */
        }
        throw error;
      }
    } catch (error) {
      console.error(
        `SqliteAgentRunner: persistance du thread ${threadId} échouée (réessayée au prochain run).`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  /**
   * Connexion d'un client à un thread.
   *
   * La bibliothèque rejoue **tous** les événements passés : coûteux sur un
   * long historique (des milliers d'événements, gros résultats d'outils) et
   * non idempotent côté client (les deltas de texte s'ajoutent aux messages
   * déjà présents → réponse en double). On émet donc un `MESSAGES_SNAPSHOT`
   * — remplacement par id, idempotent — puis on relaie le run en cours.
   */
  override connect(request: AgentRunnerConnectRequest) {
    const subject = new ReplaySubject<BaseEvent>(Infinity);
    subject.next({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: this.getThreadMessages(request.threadId),
    } as unknown as BaseEvent);
    const store = globalStore.peek(request.threadId);
    if (store?.subject && (store.isRunning || store.stopRequested)) {
      store.subject.subscribe({
        next: (event) => subject.next(event as BaseEvent),
        error: (error) => subject.error(error),
        complete: () => subject.complete(),
      });
    } else subject.complete();
    return subject.asObservable();
  }

  override run(request: AgentRunnerRunRequest) {
    this.ensureLoaded(request.threadId);
    const observable = super.run(request);
    observable.subscribe({ complete: () => this.persist(request.threadId) });
    return observable;
  }

  override getThreadMessages(threadId: string) {
    this.ensureLoaded(threadId);
    return super.getThreadMessages(threadId);
  }

  override getThreadEvents(threadId: string) {
    this.ensureLoaded(threadId);
    return super.getThreadEvents(threadId);
  }

  /** Drop a thread's persisted and in-memory history. */
  deleteThread(threadId: string) {
    this.db
      .prepare('DELETE FROM runner_runs WHERE thread_id = ?')
      .run(threadId);
    this.db
      .prepare('DELETE FROM runner_threads WHERE thread_id = ?')
      .run(threadId);
    const thread = globalStore.peek(threadId);
    if (thread) {
      thread.historicRuns.length = 0;
      thread.messagesSnapshot = [];
    }
  }

  /** Phase E (suppression de compte) : efface les threads du compte. */
  deleteUserThreads(userId: string) {
    const rows = this.db
      .prepare('SELECT thread_id FROM runner_threads WHERE user_id = ?')
      .all(userId) as Array<{ thread_id: string }>;
    for (const row of rows) this.deleteThread(row.thread_id);
  }

  override clearThreads() {
    super.clearThreads();
    this.db.exec('DELETE FROM runner_runs; DELETE FROM runner_threads;');
  }
}
