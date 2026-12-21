import { observeCaught, observeError, recordEvent } from './observability.js';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { safeJsonParse } from './safe-json.js';
import { nextCronRun } from './cron.js';
import {
  containsSecret,
  MEMORY_LIMIT,
  MEMORY_MAX_CHARS,
  normalizeMemoryText,
} from './memory-capture.js';
import { ProjectMemoryStore } from './project-memory.js';
import { dirname } from 'node:path';
import type {
  Action,
  Detail,
  DotUsage,
  Feedback,
  Memory,
  Result,
  Run,
  Settings,
  Task,
  TaskEvent,
  UsageReport,
  UsageSummary,
} from '../shared/types.js';

export type Claim = Task & { lease: string };
/** Retard au-delà duquel un run est signalé « en retard » (comme Nod). */
const LATE_AFTER_MS = 10 * 60_000;
/** Bail d'un run planifié ; renouvelé par le Runner tant qu'il tourne. */
const LEASE_MS = 180_000;
/** Backoff d'échec : 2^n minutes, plafonné à 24 h. */
const MAX_BACKOFF_MS = 24 * 3600_000;

/** Fuseau du serveur (repli quand la tâche n'en précise pas). */
function serverTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  } catch (error) {
    observeCaught('store', 'serverTimeZone', error);
    return 'UTC';
  }
}

/** Une tâche se répète-t-elle (intervalle ou cron) ? */
function isRecurring(task: Task): boolean {
  return !!task.intervalSeconds || !!task.cron;
}

/** Prochaine échéance d'une tâche récurrente (null = one-shot). */
export function nextOccurrence(task: Task, fromMs: number): number | null {
  if (task.cron) {
    try {
      return nextCronRun(task.cron, task.timezone || serverTimeZone(), fromMs);
    } catch (error) {
      observeCaught('store', 'nextOccurrence', error);
      return null;
    }
  }
  if (task.intervalSeconds) return fromMs + task.intervalSeconds * 1000;
  return null;
}
function sqliteErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

/** Migrations additives : une colonne déjà présente est un état normal. */
function reportMigrationError(error: unknown): void {
  const message = sqliteErrorMessage(error);
  if (/duplicate column name/i.test(message)) {
    recordEvent('debug', 'store', 'migration_column_exists', { message });
    return;
  }
  observeError('store', 'migration_failed', error);
}

/** Tables optionnelles absentes en test isolé / base partielle. */
function reportOptionalTableError(event: string, error: unknown): void {
  const message = sqliteErrorMessage(error);
  if (/no such table/i.test(message)) {
    recordEvent('debug', 'store', event, { message });
    return;
  }
  observeError('store', event, error);
}

const defaults: Settings = {
  name: 'Dot',
  paused: false,
  researchAllowed: true,
  memoryAllowed: true,
  memoryAutoExtract: true,
  memoryInjectionEnabled: true,
  replyStyle: 'standard',
  replyLanguage: 'fr',
  ttsMode: 'browser',
  ttsVoice: '',
  ttsRate: 1,
  ttsPauseSentenceMs: 300,
  ttsPauseParagraphMs: 600,
  ttsProvider: null,
  ttsModel: null,
};
/**
 * Store — Phase C1 : isolation par compte (même contrat que WorkspaceStore).
 * Un store NON porté ne voit rien ; ses écritures lèvent. claim() est
 * l'opération système du runner : elle choisit une tâche tous comptes
 * (en respectant les réglages DE SON propriétaire) puis l'exécution se
 * fait sur le store porté par task.userId.
 */
function memoryFromRow(row: Record<string, unknown>): Memory {
  const { user_id, ...rest } = row;
  delete rest.fingerprint;
  return {
    ...(rest as unknown as Memory),
    userId: typeof user_id === 'string' ? user_id : '',
  } as Memory;
}

export class Store {
  private db: DatabaseSync;
  readonly projectMemory: ProjectMemoryStore;
  constructor(
    pathOrDb: string | DatabaseSync,
    readonly userId: string | null = null,
  ) {
    if (typeof pathOrDb === 'string') {
      if (pathOrDb !== ':memory:')
        mkdirSync(dirname(pathOrDb), { recursive: true });
      this.db = new DatabaseSync(pathOrDb);
    } else {
      this.db = pathOrDb;
    }
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS setup_telemetry (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (userId TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, prompt TEXT NOT NULL, status TEXT NOT NULL, intervalSeconds INTEGER, nextRunAt INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, error TEXT, lease TEXT, leaseUntil INTEGER, user_id TEXT);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, taskId TEXT NOT NULL, status TEXT NOT NULL, startedAt INTEGER NOT NULL, finishedAt INTEGER, result TEXT, error TEXT, user_id TEXT);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, taskId TEXT NOT NULL, runId TEXT, text TEXT NOT NULL, createdAt INTEGER NOT NULL, user_id TEXT);
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        user_id TEXT,
        source TEXT NOT NULL DEFAULT 'manual',
        threadId TEXT,
        messageId TEXT,
        origin TEXT NOT NULL DEFAULT 'settings',
        fingerprint TEXT
      );
      CREATE TABLE IF NOT EXISTS attachment_users (attachmentId TEXT PRIMARY KEY, userId TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, model TEXT NOT NULL, promptTokens INTEGER, completionTokens INTEGER, costUsd REAL);
      CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user_id TEXT, username TEXT, dotId TEXT, threadId TEXT, messageId TEXT NOT NULL, vote INTEGER NOT NULL, comment TEXT, model TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS feedback_user_message ON feedback(user_id, messageId);
      CREATE INDEX IF NOT EXISTS feedback_ts ON feedback(ts);
      CREATE INDEX IF NOT EXISTS tasks_due ON tasks(status, nextRunAt);
      CREATE INDEX IF NOT EXISTS runs_task ON runs(taskId, startedAt);
      CREATE INDEX IF NOT EXISTS events_task ON events(taskId, id);
      CREATE INDEX IF NOT EXISTS usage_ts ON usage(ts);`);
    // Per-Dot attribution was added later; migrate old databases in place.
    try {
      this.db.exec('ALTER TABLE usage ADD COLUMN dotId TEXT');
    } catch (error) {
      reportMigrationError(error);
    }
    // Provider prompt-cache accounting (2026-10-16): cache-hit input tokens.
    try {
      this.db.exec('ALTER TABLE usage ADD COLUMN cachedTokens INTEGER');
    } catch (error) {
      reportMigrationError(error);
    }
    // Modèle réellement servi (routeurs type openrouter/auto) quand il
    // diffère de l'alias demandé (2026-11-08) ; NULL = identique/inconnu.
    try {
      this.db.exec('ALTER TABLE usage ADD COLUMN resolvedModel TEXT');
    } catch (error) {
      reportMigrationError(error);
    }
    // Même chose pour les retours (lier un avis au vrai modèle servi).
    try {
      this.db.exec('ALTER TABLE feedback ADD COLUMN resolvedModel TEXT');
    } catch (error) {
      reportMigrationError(error);
    }
    // F9 : lier l'usage au message assistant servi (vote → vrai modèle).
    try {
      this.db.exec('ALTER TABLE usage ADD COLUMN messageId TEXT');
    } catch (error) {
      reportMigrationError(error);
    }
    // Mémoire explicite (2026-11-19) : provenance d'une note apprise en chat.
    for (const [column, definition] of [
      ['source', "TEXT NOT NULL DEFAULT 'manual'"],
      ['threadId', 'TEXT'],
      ['messageId', 'TEXT'],
      ['origin', "TEXT NOT NULL DEFAULT 'settings'"],
      ['fingerprint', 'TEXT'],
    ] as const) {
      if (
        !this.db
          .prepare('PRAGMA table_info(memories)')
          .all()
          .some((row) => row.name === column)
      )
        this.db.exec(`ALTER TABLE memories ADD COLUMN ${column} ${definition}`);
    }
    // Empreinte normalisée pour la déduplication SQL (ancienne base : backfill).
    this.db.exec(
      'CREATE INDEX IF NOT EXISTS memories_user_fingerprint ON memories(user_id, fingerprint)',
    );
    const missingFingerprints = this.db
      .prepare('SELECT id, text FROM memories WHERE fingerprint IS NULL')
      .all() as Array<{ id: string; text?: string }>;
    const setFingerprint = this.db.prepare(
      'UPDATE memories SET fingerprint=? WHERE id=?',
    );
    for (const row of missingFingerprints)
      setFingerprint.run(normalizeMemoryText(String(row.text ?? '')), row.id);
    // settings : singleton (id=1) -> une ligne par compte (userId).
    const settingsSql = this.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='settings'",
      )
      .get() as { sql?: string } | undefined;
    if (settingsSql?.sql && !/userId/i.test(settingsSql.sql)) {
      this.db.exec(`BEGIN;
        CREATE TABLE settings_new(userId TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO settings_new SELECT NULL, value FROM settings;
        DROP TABLE settings;
        ALTER TABLE settings_new RENAME TO settings;
        COMMIT;`);
    }
    for (const table of ['tasks', 'runs', 'events', 'memories']) {
      if (
        !this.db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .some((row) => row.name === 'user_id')
      )
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
    }
    // C3 : la consommation est attribuée au compte (via le Dot).
    if (
      !this.db
        .prepare('PRAGMA table_info(usage)')
        .all()
        .some((row) => row.name === 'user_id')
    )
      this.db.exec('ALTER TABLE usage ADD COLUMN user_id TEXT');
    // Dots-V4 (planificateur Nod) : cron/fuseau + suivi du dernier sort.
    for (const [column, definition] of [
      ['cron', 'TEXT'],
      ['timezone', 'TEXT'],
      ['lastStatus', 'TEXT'],
      ['lastError', 'TEXT'],
      ['failCount', 'INTEGER NOT NULL DEFAULT 0'],
    ] as const) {
      if (
        !this.db
          .prepare('PRAGMA table_info(tasks)')
          .all()
          .some((row) => row.name === column)
      )
        this.db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${definition}`);
    }
    this.projectMemory = new ProjectMemoryStore(this.db, userId);
  }
  /** Nouvelle instance portée par cet utilisateur, même connexion DB. */
  forUser(userId: string): Store {
    return new Store(this.db, userId);
  }
  private requireUser(): string {
    if (this.userId === null)
      throw new Error('Store: no user bound (call forUser first).');
    return this.userId;
  }
  /** Migration (système) : réclame les lignes orphelines. Idempotente. */
  claimOrphans(userId: string) {
    for (const table of [
      'tasks',
      'runs',
      'events',
      'memories',
      'project_memories',
      'project_memory_settings',
    ])
      this.db
        .prepare(`UPDATE ${table} SET user_id=? WHERE user_id IS NULL`)
        .run(userId);
    this.db
      .prepare('UPDATE settings SET userId=? WHERE userId IS NULL')
      .run(userId);
    try {
      this.db
        .prepare(
          'UPDATE settings_quarantine SET user_id=? WHERE user_id IS NULL',
        )
        .run(userId);
    } catch (error) {
      reportOptionalTableError('claim_orphans_skipped', error);
    }
    // C3 : la consommation est réclamée via le Dot propriétaire (la table
    // dots vit dans le même fichier DB en prod ; absente en test isolé).
    try {
      this.db
        .prepare(
          'UPDATE usage SET user_id=(SELECT user_id FROM dots WHERE dots.id=usage.dotId) WHERE user_id IS NULL AND dotId IS NOT NULL',
        )
        .run();
    } catch (error) {
      reportOptionalTableError('claim_orphans_skipped', error);
    }
  }
  setupTelemetryState(): string | undefined {
    return (
      this.db.prepare('SELECT value FROM setup_telemetry WHERE id=1').get() as
        { value: string } | undefined
    )?.value;
  }
  saveSetupTelemetryState(value: string) {
    this.db
      .prepare('INSERT OR REPLACE INTO setup_telemetry VALUES (1, ?)')
      .run(value);
  }
  clearSetupTelemetry() {
    this.db.prepare('DELETE FROM setup_telemetry').run();
  }
  close() {
    try {
      this.db.close();
    } catch (error) {
      observeCaught('store', 'close', error);
      /* déjà fermé : close idempotent pour un shutdown sans erreur */
    }
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  /** Réglages du compte porté (graine paresseuse aux défauts) ; défauts si non porté. */
  settings(): Settings {
    if (this.userId === null) return { ...defaults };
    const row = this.db
      .prepare('SELECT value FROM settings WHERE userId=?')
      .get(this.userId) as { value: string } | undefined;
    if (!row) {
      this.db
        .prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)')
        .run(this.userId, JSON.stringify(defaults));
      return { ...defaults };
    }
    // Merge defaults so settings rows written before a field existed keep a
    // sane value for the new field.
    try {
      return { ...defaults, ...(JSON.parse(row.value) as Partial<Settings>) };
    } catch {
      // Ligne corrompue : mise de côté append-only (jamais supprimée) puis
      // réinitialisation de la ligne aux défauts, pour que l'avertissement ne
      // se répète pas à chaque boot. Restauration manuelle possible depuis
      // settings_quarantine (la plus récente en dernier).
      this.quarantineSettings(row.value, 'unreadable settings JSON');
      this.db
        .prepare('UPDATE settings SET value=? WHERE userId=?')
        .run(JSON.stringify(defaults), this.userId);
      console.warn(
        'Store: ligne settings illisible, défauts appliqués (original mis de côté dans settings_quarantine pour restauration manuelle).',
      );
      return { ...defaults };
    }
  }
  /** Lecture système : les réglages d'un compte (pour le runner). */
  private settingsForUser(userId: string): Settings {
    const row = this.db
      .prepare('SELECT value FROM settings WHERE userId=?')
      .get(userId) as { value: string } | undefined;
    if (!row) return { ...defaults };
    try {
      return { ...defaults, ...(JSON.parse(row.value) as Partial<Settings>) };
    } catch (error) {
      observeCaught('store', 'settingsForUser', error);
      return { ...defaults };
    }
  }
  /** Append-only quarantine: a second corruption never overwrites the first. */
  private quarantineSettings(value: string, reason: string) {
    try {
      const existing = this.db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type='table' AND name='settings_quarantine'",
        )
        .get() as { sql: string } | undefined;
      // Legacy single-row schema (id CHECK(id=1)): rename + copy so a
      // previously quarantined value is preserved, never dropped.
      if (existing && !/AUTOINCREMENT/i.test(existing.sql)) {
        this.db.exec(
          'ALTER TABLE settings_quarantine RENAME TO settings_quarantine_legacy',
        );
        this.db.exec(
          'CREATE TABLE settings_quarantine(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL, quarantinedAt INTEGER NOT NULL, reason TEXT, user_id TEXT)',
        );
        try {
          this.db.exec(
            "INSERT INTO settings_quarantine(value, quarantinedAt, reason) SELECT value, quarantinedAt, 'legacy' FROM settings_quarantine_legacy",
          );
        } catch (error) {
          observeCaught('store', 'quarantineSettings', error);
          /* copy best-effort */
        }
        this.db.exec('DROP TABLE settings_quarantine_legacy');
      }
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS settings_quarantine(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL, quarantinedAt INTEGER NOT NULL, reason TEXT, user_id TEXT)',
      );
      this.db
        .prepare(
          'INSERT INTO settings_quarantine(value, quarantinedAt, reason, user_id) VALUES (?, ?, ?, ?)',
        )
        .run(value, Date.now(), reason, this.userId ?? null);
    } catch (error) {
      observeCaught('store', 'quarantineSettings', error);
      /* mise de côté best-effort */
    }
  }
  updateSettings(patch: Partial<Settings>): Settings {
    const userId = this.requireUser();
    return this.transaction(() => {
      const previous = this.settings();
      const settings = { ...previous, ...patch };
      this.db
        .prepare('UPDATE settings SET value=? WHERE userId=?')
        .run(JSON.stringify(settings), userId);
      if (
        (!previous.paused && settings.paused) ||
        (previous.researchAllowed && !settings.researchAllowed) ||
        (previous.memoryAllowed && !settings.memoryAllowed)
      ) {
        const running = this.tasks().filter((t) => t.status === 'running');
        for (const task of running) {
          this.invalidate(
            task,
            'interrupted',
            'Run interrupted because settings changed. Review completed effects before retrying.',
          );
        }
      }
      return settings;
    });
  }
  private mapTask(row: Record<string, unknown>): Task {
    const { user_id, ...rest } = row;
    return {
      ...(rest as unknown as Task),
      userId: typeof user_id === 'string' ? user_id : '',
    } as unknown as Task;
  }
  tasks(): Task[] {
    return this.db
      .prepare('SELECT * FROM tasks WHERE user_id=? ORDER BY createdAt DESC')
      .all(this.userId)
      .map((row) =>
        this.mapTask(row as Record<string, unknown>),
      ) as unknown as Task[];
  }
  /** Liste système (runner) : toutes les tâches, tous comptes. */
  tasksAll(): Task[] {
    return this.db
      .prepare('SELECT * FROM tasks ORDER BY createdAt DESC')
      .all()
      .map((row) =>
        this.mapTask(row as Record<string, unknown>),
      ) as unknown as Task[];
  }
  task(id: string): Task | undefined {
    const row = this.db
      .prepare('SELECT * FROM tasks WHERE id=? AND user_id=?')
      .get(id, this.userId) as Record<string, unknown> | undefined;
    return row ? this.mapTask(row) : undefined;
  }
  createTask(
    prompt: string,
    intervalSeconds: number | null = null,
    runAt: number | null = null,
  ): Task {
    const userId = this.requireUser();
    const now = Date.now();
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO tasks (id, prompt, status, intervalSeconds, nextRunAt, createdAt, updatedAt, error, lease, leaseUntil, user_id) VALUES (?, ?, 'queued', ?, ?, ?, ?, NULL, NULL, NULL, ?)",
      )
      .run(id, prompt, intervalSeconds, runAt, now, now, userId);
    this.event(
      id,
      null,
      runAt
        ? `Task scheduled for ${new Date(runAt).toISOString()}.`
        : 'Task added to the queue.',
    );
    return this.task(id)!;
  }
  detail(id: string): Detail | undefined {
    const task = this.task(id);
    if (!task) return undefined;
    const rows = this.db
      .prepare(
        'SELECT * FROM runs WHERE taskId=? AND user_id=? ORDER BY startedAt DESC, rowid DESC',
      )
      .all(id, this.userId) as unknown as (Omit<Run, 'result'> & {
      result: string | null;
    })[];
    return {
      task,
      runs: rows.map((row) => ({
        ...row,
        result: row.result
          ? safeJsonParse<Result>(row.result, null as never, 'runs.result')
          : null,
      })),
      events: this.db
        .prepare(
          'SELECT * FROM events WHERE taskId=? AND user_id=? ORDER BY id',
        )
        .all(id, this.userId) as unknown as TaskEvent[],
    };
  }
  /** Événement dans le périmètre du store porté. */
  event(taskId: string, runId: string | null, text: string) {
    const userId = this.requireUser();
    this.eventFor(taskId, runId, text, userId);
  }
  /** Événement système (runner) : l'utilisateur vient de la tâche. */
  private eventFor(
    taskId: string,
    runId: string | null,
    text: string,
    userId: string,
  ) {
    this.db
      .prepare(
        'INSERT INTO events (taskId, runId, text, createdAt, user_id) VALUES (?, ?, ?, ?, ?)',
      )
      .run(taskId, runId, text, Date.now(), userId);
  }
  private invalidate(task: Task, status: string, reason: string) {
    const now = Date.now();
    if (task.lease)
      this.db
        .prepare(
          "UPDATE runs SET status='interrupted', finishedAt=?, error=? WHERE id=? AND status='running' AND user_id=?",
        )
        .run(now, reason, task.lease, task.userId);
    this.db
      .prepare(
        'UPDATE tasks SET status=?, lease=NULL, leaseUntil=NULL, updatedAt=?, error=?, lastStatus=? WHERE id=? AND user_id=?',
      )
      .run(
        status,
        now,
        status === 'interrupted' ? reason : null,
        // Un run interrompu n'est jamais rejoué (comme Nod).
        status === 'interrupted' ? 'interrupted' : (task.lastStatus ?? null),
        task.id,
        task.userId,
      );
    this.eventFor(task.id, task.lease, reason, task.userId);
  }
  action(id: string, action: Action): Task | undefined {
    return this.transaction(() => {
      const task = this.task(id);
      if (!task) return undefined;
      if (action === 'run' && task.status === 'running') return task;
      if (action === 'resume') {
        // Pas de reprise sur un run actif : l'UI la cache, mais l'API ne
        // doit pas invalider un lease en cours (course avec l'ownershipCheck).
        if (task.status === 'running' || task.status === 'queued') return task;
        // Reprise sans exécution immédiate : la récurrence repart au
        // prochain créneau (one-shot = file d'attente).
        const now = Date.now();
        const next = isRecurring(task) ? nextOccurrence(task, now) : null;
        this.invalidate(
          task,
          isRecurring(task) ? 'completed' : 'queued',
          'Task resumed for its next scheduled run.',
        );
        this.db
          .prepare(
            'UPDATE tasks SET error=NULL, nextRunAt=?, lastStatus=NULL, failCount=0, updatedAt=? WHERE id=? AND user_id=?',
          )
          .run(next, now, id, task.userId);
        return this.task(id);
      }
      const status =
        action === 'run'
          ? 'queued'
          : action === 'pause'
            ? 'paused'
            : 'cancelled';
      this.invalidate(
        task,
        status,
        action === 'run' ? 'Task queued for a new run.' : `Task ${status}.`,
      );
      this.db
        .prepare(
          'UPDATE tasks SET error=NULL, nextRunAt=NULL WHERE id=? AND user_id=?',
        )
        .run(id, task.userId);
      return this.task(id);
    });
  }
  schedule(
    id: string,
    intervalSeconds: number | null,
    opts?: { cron?: string | null; timezone?: string | null },
  ): Task | undefined {
    const task = this.task(id);
    if (!task) return undefined;
    // Intervalle et cron sont exclusifs : poser l'un efface l'autre.
    const cron = opts?.cron ?? null;
    const timezone = cron ? (opts?.timezone ?? null) : null;
    const interval = cron ? null : intervalSeconds;
    const next =
      task.status === 'completed'
        ? nextOccurrence(
            { ...task, intervalSeconds: interval, cron, timezone },
            Date.now(),
          )
        : null;
    this.db
      .prepare(
        'UPDATE tasks SET intervalSeconds=?, cron=?, timezone=?, nextRunAt=?, updatedAt=? WHERE id=? AND user_id=?',
      )
      .run(interval, cron, timezone, next, Date.now(), id, task.userId);
    this.event(
      id,
      null,
      cron
        ? `Repeats on cron schedule (${cron}).`
        : interval
          ? `Repeats every ${interval / 60} minutes after a successful run.`
          : 'Repeat schedule removed.',
    );
    return this.task(id);
  }
  /**
   * Réclame la prochaine tâche due. Système : sur un store non porté,
   * tous comptes (en respectant les réglages de chaque propriétaire) ;
   * sur un store porté, ce compte seulement.
   */
  claim(now = Date.now()): Claim | null {
    return this.transaction(() => {
      const user = this.userId ?? null;
      const expired = this.db
        .prepare(
          "SELECT * FROM tasks WHERE status='running' AND leaseUntil<=? AND (? IS NULL OR user_id=?)",
        )
        .all(now, user, user) as unknown as Task[];
      for (const task of expired)
        this.invalidate(
          this.mapTask(task as unknown as Record<string, unknown>),
          'interrupted',
          'Worker lease expired. Review completed effects before retrying.',
        );
      // Les tâches des comptes en pause / sans recherche sont sautées
      // (jamais réclamées), sans bloquer les autres comptes.
      // Parenthèses : le filtre compte s'applique aux deux branches
      // (queued OU completed), pas seulement à la seconde.
      const due = this.db
        .prepare(
          "SELECT * FROM tasks WHERE ((status='queued' AND (nextRunAt IS NULL OR nextRunAt<=?)) OR (status='completed' AND nextRunAt IS NOT NULL AND nextRunAt<=?)) AND (? IS NULL OR user_id=?) ORDER BY createdAt",
        )
        .all(now, now, user, user) as unknown as Task[];
      for (const raw of due) {
        const task = this.mapTask(raw as unknown as Record<string, unknown>);
        const ownerSettings = this.settingsForUser(task.userId);
        if (ownerSettings.paused || !ownerSettings.researchAllowed) continue;
        const lease = randomUUID();
        // Retard > 10 min (panne, serveur éteint) : on exécute quand même
        // mais on le signale dans l'historique (event + lastStatus late).
        const late =
          task.status === 'completed' &&
          task.nextRunAt != null &&
          now - task.nextRunAt > LATE_AFTER_MS;
        this.db
          .prepare(
            "UPDATE tasks SET status='running', lease=?, leaseUntil=?, nextRunAt=NULL, error=NULL, lastStatus=?, updatedAt=? WHERE id=? AND user_id=?",
          )
          .run(
            lease,
            now + LEASE_MS,
            late ? 'late' : (task.lastStatus ?? null),
            now,
            task.id,
            task.userId,
          );
        this.db
          .prepare(
            "INSERT INTO runs VALUES (?, ?, 'running', ?, NULL, NULL, NULL, ?)",
          )
          .run(lease, task.id, now, task.userId);
        this.eventFor(
          task.id,
          lease,
          late
            ? `Run started late (scheduled for ${new Date(task.nextRunAt as number).toISOString()}).`
            : 'Run started.',
          task.userId,
        );
        const updated = this.db
          .prepare('SELECT * FROM tasks WHERE id=?')
          .get(task.id) as Record<string, unknown>;
        return { ...this.mapTask(updated), lease };
      }
      return null;
    });
  }
  /** Prolonge le bail d'un run en cours (même durée qu'au claim). */
  renewLease(claim: Claim, now = Date.now()): boolean {
    const userId = this.requireUser();
    return (
      Number(
        this.db
          .prepare(
            "UPDATE tasks SET leaseUntil=? WHERE id=? AND lease=? AND status='running' AND user_id=?",
          )
          .run(now + LEASE_MS, claim.id, claim.lease, userId).changes,
      ) > 0
    );
  }
  owns(claim: Claim): boolean {
    const task = this.task(claim.id);
    return task?.status === 'running' && task.lease === claim.lease;
  }
  finish(claim: Claim, result: Result, now = Date.now()): boolean {
    return this.transaction(() => {
      if (!this.owns(claim)) return false;
      const task = this.task(claim.id)!;
      this.db
        .prepare(
          "UPDATE runs SET status='completed', finishedAt=?, result=? WHERE id=? AND user_id=?",
        )
        .run(now, JSON.stringify(result), claim.lease, task.userId);
      this.db
        .prepare(
          "UPDATE tasks SET status='completed', lease=NULL, leaseUntil=NULL, updatedAt=?, nextRunAt=?, lastStatus='ok', lastError=NULL, failCount=0 WHERE id=? AND user_id=?",
        )
        .run(now, nextOccurrence(task, now), claim.id, task.userId);
      this.event(
        claim.id,
        claim.lease,
        result.sample ? 'Fictional sample brief ready.' : 'Run completed.',
      );
      return true;
    });
  }
  interrupt(claim: Claim, reason: string) {
    this.transaction(() => {
      if (this.owns(claim)) this.invalidate(claim, 'interrupted', reason);
    });
  }
  fail(claim: Claim, error: string) {
    this.transaction(() => {
      if (!this.owns(claim)) return;
      const now = Date.now();
      const task = this.task(claim.id)!;
      this.db
        .prepare(
          "UPDATE runs SET status='failed', finishedAt=?, error=? WHERE id=? AND user_id=?",
        )
        .run(now, error, claim.lease, task.userId);
      if (isRecurring(task)) {
        // La récurrence survit à l'échec (comme Nod) : prochaine échéance
        // conservée, avec backoff exponentiel dès le 2e échec consécutif
        // (2^n minutes, plafonné) pour ne pas marteler un provider en panne.
        const failCount = (task.failCount ?? 0) + 1;
        const backoff =
          failCount >= 2
            ? Math.min(2 ** failCount * 60_000, MAX_BACKOFF_MS)
            : 0;
        const base = nextOccurrence(task, now) ?? now + backoff;
        const nextRunAt = Math.max(base, now + backoff);
        this.db
          .prepare(
            "UPDATE tasks SET status='completed', lease=NULL, leaseUntil=NULL, error=NULL, updatedAt=?, nextRunAt=?, lastStatus='failed', lastError=?, failCount=? WHERE id=? AND user_id=?",
          )
          .run(now, nextRunAt, error, failCount, claim.id, task.userId);
        this.event(
          claim.id,
          claim.lease,
          `Run failed (${error}). Next run scheduled.`,
        );
        return;
      }
      this.db
        .prepare(
          "UPDATE tasks SET status='failed', lease=NULL, leaseUntil=NULL, error=?, updatedAt=?, lastStatus='failed', lastError=?, failCount=? WHERE id=? AND user_id=?",
        )
        .run(
          error,
          now,
          error,
          (task.failCount ?? 0) + 1,
          claim.id,
          task.userId,
        );
      this.event(claim.id, claim.lease, error);
    });
  }
  memories(): Memory[] {
    return this.db
      .prepare('SELECT * FROM memories WHERE user_id=? ORDER BY createdAt DESC')
      .all(this.userId)
      .map((row) => memoryFromRow(row as Record<string, unknown>));
  }
  private memoryById(id: string, userId: string): Memory | undefined {
    const row = this.db
      .prepare('SELECT * FROM memories WHERE id=? AND user_id=?')
      .get(id, userId) as Record<string, unknown> | undefined;
    return row ? memoryFromRow(row) : undefined;
  }
  saveMemory(text: string, id: string = randomUUID()): Memory {
    const userId = this.requireUser();
    const clean = text.trim();
    if (!clean) throw new Error('Memory is empty.');
    if (containsSecret(clean)) throw new Error('Memory contains a secret.');
    const fingerprint = normalizeMemoryText(clean);
    if (!fingerprint) throw new Error('Memory is empty.');
    // Un id existant chez un AUTRE compte ne doit jamais être écrasé :
    // l'upsert ci-dessous ne touche que la ligne de ce compte.
    const existing = this.db
      .prepare('SELECT user_id FROM memories WHERE id=?')
      .get(id) as { user_id?: string } | undefined;
    if (existing && existing.user_id !== userId)
      throw new Error('Memory not found.');
    let targetId = id;
    if (existing) {
      this.db
        .prepare(
          'UPDATE memories SET text=?, fingerprint=? WHERE id=? AND user_id=?',
        )
        .run(clean, fingerprint, id, userId);
    } else {
      const duplicate = this.db
        .prepare(
          'SELECT id FROM memories WHERE user_id=? AND fingerprint=? ORDER BY createdAt DESC LIMIT 1',
        )
        .get(userId, fingerprint) as { id?: string } | undefined;
      if (duplicate?.id) {
        targetId = duplicate.id;
        this.db
          .prepare(
            "UPDATE memories SET text=?, createdAt=?, source='manual', threadId=NULL, messageId=NULL, origin='settings', fingerprint=? WHERE id=? AND user_id=?",
          )
          .run(clean, Date.now(), fingerprint, targetId, userId);
      } else {
        this.db
          .prepare(
            "INSERT INTO memories(id, text, createdAt, user_id, source, threadId, messageId, origin, fingerprint) VALUES (?, ?, ?, ?, 'manual', NULL, NULL, 'settings', ?)",
          )
          .run(id, clean, Date.now(), userId, fingerprint);
      }
    }
    return this.memoryById(targetId, userId)!;
  }
  /**
   * Mémoire apprise en chat : déclaration explicite (« retiens que… ») ou
   * extraction bornée d'un tour. La provenance est obligatoire (threadId +
   * messageId), les secrets refusés (fail-closed) et la déduplication passe
   * par l'empreinte normalisée en SQL : un fait déjà connu est mis à jour,
   * jamais dupliqué. Renvoie `null` si invalide ou si le compte a atteint
   * `MEMORY_LIMIT` (aucune éviction silencieuse).
   */
  learnMemory(input: {
    text: string;
    threadId?: string | null;
    messageId?: string | null;
    source?: 'explicit' | 'extracted';
  }): Memory | null {
    const userId = this.requireUser();
    const text = input.text.trim();
    if (!text || text.length > MEMORY_MAX_CHARS) return null;
    const threadId = input.threadId?.trim();
    const messageId = input.messageId?.trim();
    if (!threadId || !messageId) return null;
    if (containsSecret(text)) return null;
    const fingerprint = normalizeMemoryText(text);
    if (!fingerprint) return null;
    const source = input.source === 'extracted' ? 'extracted' : 'explicit';
    const existing = this.db
      .prepare(
        'SELECT id FROM memories WHERE user_id=? AND fingerprint=? ORDER BY createdAt DESC LIMIT 1',
      )
      .get(userId, fingerprint) as { id?: string } | undefined;
    if (existing?.id) {
      this.db
        .prepare(
          'UPDATE memories SET text=?, createdAt=?, source=?, threadId=?, messageId=?, origin=?, fingerprint=? WHERE id=? AND user_id=?',
        )
        .run(
          text,
          Date.now(),
          source,
          threadId,
          messageId,
          'chat',
          fingerprint,
          existing.id,
          userId,
        );
      return this.memoryById(existing.id, userId) ?? null;
    }
    const count = (
      this.db
        .prepare('SELECT count(*) AS n FROM memories WHERE user_id=?')
        .get(userId) as { n: number }
    ).n;
    if (count >= MEMORY_LIMIT) return null;
    const id = randomUUID();
    this.db
      .prepare(
        'INSERT INTO memories(id, text, createdAt, user_id, source, threadId, messageId, origin, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        text,
        Date.now(),
        userId,
        source,
        threadId,
        messageId,
        'chat',
        fingerprint,
      );
    return this.memoryById(id, userId) ?? null;
  }
  deleteMemory(id: string): boolean {
    this.requireUser();
    return (
      this.db
        .prepare('DELETE FROM memories WHERE id=? AND user_id=?')
        .run(id, this.userId).changes > 0
    );
  }
  deleteAllMemories(): number {
    this.requireUser();
    return this.db
      .prepare('DELETE FROM memories WHERE user_id=?')
      .run(this.userId).changes as number;
  }
  /**
   * C2 — pièces jointes (fichiers disque) : la table `attachment_users`
   * relie chaque pièce jointe à son compte. Les routes vérifient la
   * propriété via `attachmentOwner` (porté : ne renvoie que si c'est
   * à ce compte) ; `claimAttachment` (système) attribue une pièce
   * jointe sans propriétaire, sans jamais voler celle d'un autre compte
   * (garde NOT EXISTS).
   */
  attachmentOwner(attachmentId: string): string | undefined {
    const row = this.db
      .prepare(
        'SELECT userId FROM attachment_users WHERE attachmentId=? AND userId=?',
      )
      .get(attachmentId, this.userId) as { userId?: string } | undefined;
    return typeof row?.userId === 'string' ? row.userId : undefined;
  }
  /** Système : le propriétaire, quel que soit le compte (pour le claim). */
  attachmentOwnerAny(attachmentId: string): string | undefined {
    const row = this.db
      .prepare('SELECT userId FROM attachment_users WHERE attachmentId=?')
      .get(attachmentId) as { userId?: string } | undefined;
    return typeof row?.userId === 'string' ? row.userId : undefined;
  }
  claimAttachment(attachmentId: string, userId: string): void {
    this.db
      .prepare(
        'INSERT INTO attachment_users (attachmentId, userId) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM attachment_users WHERE attachmentId=?)',
      )
      .run(attachmentId, userId, attachmentId);
  }
  deleteAttachmentOwner(attachmentId: string): boolean {
    this.requireUser();
    return (
      this.db
        .prepare(
          'DELETE FROM attachment_users WHERE attachmentId=? AND userId=?',
        )
        .run(attachmentId, this.userId).changes > 0
    );
  }
  /** Phase E (suppression de compte) : les pièces jointes du compte. */
  attachmentIdsForUser(userId: string): string[] {
    return (
      this.db
        .prepare('SELECT attachmentId FROM attachment_users WHERE userId=?')
        .all(userId) as Array<{ attachmentId: string }>
    ).map((row) => row.attachmentId);
  }
  /**
   * Phase E (suppression de compte) : efface les données du Store d'un
   * compte (opération système, prend le userId en paramètre). Les
   * fichiers des pièces jointes sont effacés par
   * Platform.deleteUserData (via attachmentIdsForUser, AVANT cet appel).
   */
  deleteUserData(userId: string) {
    this.db.prepare('DELETE FROM settings WHERE userId=?').run(userId);
    // attachment_users utilise userId (pas user_id).
    this.db.prepare('DELETE FROM attachment_users WHERE userId=?').run(userId);
    for (const table of [
      'tasks',
      'runs',
      'events',
      'memories',
      'project_memories',
      'project_memory_settings',
      'usage',
    ])
      this.db.prepare(`DELETE FROM ${table} WHERE user_id=?`).run(userId);
    // settings_quarantine n'existe que si une valeur a été mise de côté.
    if (
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings_quarantine'",
        )
        .get()
    )
      this.db
        .prepare('DELETE FROM settings_quarantine WHERE user_id=?')
        .run(userId);
  }
  /** Record one model completion's token usage (best-effort, no throw). */
  recordUsage(entry: {
    ts: number;
    dotId: string | null;
    model: string;
    /** Modèle réellement servi s'il diffère de l'alias (routeurs). */
    resolvedModel?: string | null;
    /** Message assistant servi par cet appel (vote → vrai modèle, F9). */
    messageId?: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
    cachedTokens?: number | null;
    costUsd: number | null;
  }): void {
    // C3 : la consommation est attribuée au compte porté par ce store
    // (le DotAgent écrit via le store porté du Dot). Best-effort : un
    // store non lié écrit un orphelin (NULL), réclamé via le Dot au boot.
    this.db
      .prepare(
        'INSERT INTO usage (ts, dotId, model, resolvedModel, messageId, promptTokens, completionTokens, cachedTokens, costUsd, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        entry.ts,
        entry.dotId,
        entry.model,
        entry.resolvedModel ?? null,
        entry.messageId ?? null,
        entry.promptTokens,
        entry.completionTokens,
        entry.cachedTokens ?? null,
        entry.costUsd,
        this.userId,
      );
  }
  /** Retours sur les réponses : un vote par (compte, message), re-vote =
   *  mise à jour (le commentaire du dislike aide à corriger). */
  recordFeedback(entry: {
    dotId?: string | null;
    threadId?: string | null;
    messageId: string;
    vote: 1 | -1;
    comment?: string | null;
    model?: string | null;
    resolvedModel?: string | null;
    username?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO feedback (id, ts, user_id, username, dotId, threadId, messageId, vote, comment, model, resolvedModel)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, messageId) DO UPDATE SET
           ts = excluded.ts, username = excluded.username, dotId = excluded.dotId,
           threadId = excluded.threadId, vote = excluded.vote,
           comment = excluded.comment, model = excluded.model,
           resolvedModel = excluded.resolvedModel`,
      )
      .run(
        randomUUID(),
        Date.now(),
        this.userId,
        entry.username ?? null,
        entry.dotId ?? null,
        entry.threadId ?? null,
        entry.messageId,
        entry.vote,
        entry.comment ?? null,
        entry.model ?? null,
        entry.resolvedModel ?? null,
      );
  }
  /** Liste admin (tous comptes) : sans filtre user — route réservée Admin. */
  listAllFeedback(limit = 200, onlyNegative = false): Feedback[] {
    const rows = this.db
      .prepare(
        `SELECT id, ts, user_id AS userId, username, dotId, threadId, messageId,
                vote, comment, model, resolvedModel
           FROM feedback ${onlyNegative ? 'WHERE vote = -1' : ''}
          ORDER BY ts DESC LIMIT ?`,
      )
      .all(limit) as unknown as Feedback[];
    return rows;
  }
  /** Dernier modèle réellement servi pour ce Dot (vote → vrai modèle). */
  latestResolvedModel(dotId: string | null | undefined): string | null {
    if (!dotId) return null;
    const row = this.db
      .prepare(
        `SELECT resolvedModel FROM usage
          WHERE user_id = ? AND dotId = ? AND resolvedModel IS NOT NULL
          ORDER BY ts DESC, rowid DESC LIMIT 1`,
      )
      .get(this.userId, dotId) as { resolvedModel?: string } | undefined;
    return typeof row?.resolvedModel === 'string' ? row.resolvedModel : null;
  }
  /** Relie les appels d'un tour aux messages assistant servis (F9) :
   *  les lignes du tour sans messageId sont attribuées dans l'ordre
   *  chronologique aux ids de messages (le surplus va au dernier —
   *  cas standard : un appel → un message). */
  bindUsageMessages(
    messageIds: string[],
    dotId: string | null,
    sinceTs: number,
  ): void {
    if (!messageIds.length || !this.userId) return;
    const rows = this.db
      .prepare(
        `SELECT id FROM usage
          WHERE user_id = ? AND dotId IS ? AND ts >= ? AND messageId IS NULL
          ORDER BY rowid`,
      )
      .all(this.userId, dotId, sinceTs) as Array<{ id: number }>;
    if (!rows.length) return;
    const update = this.db.prepare(
      'UPDATE usage SET messageId = ? WHERE id = ?',
    );
    const last = messageIds[messageIds.length - 1];
    rows.forEach((row, index) => {
      update.run(
        messageIds[Math.min(index, messageIds.length - 1)] ?? last,
        row.id,
      );
    });
  }
  /** Modèle réellement servi pour le message voté (F9) : jointure par
   *  messageId d'abord, repli sur le dernier du Dot (compatibilité). */
  resolvedModelForMessage(
    messageId: string,
    dotId: string | null | undefined,
  ): string | null {
    const row = this.db
      .prepare(
        `SELECT resolvedModel FROM usage
          WHERE user_id = ? AND messageId = ? AND resolvedModel IS NOT NULL
          ORDER BY ts DESC, rowid DESC LIMIT 1`,
      )
      .get(this.userId, messageId) as { resolvedModel?: string } | undefined;
    if (typeof row?.resolvedModel === 'string') return row.resolvedModel;
    return this.latestResolvedModel(dotId);
  }
  /** Suppression admin (modération du volet Feedback). */
  deleteFeedback(id: string): void {
    this.db.prepare('DELETE FROM feedback WHERE id = ?').run(id);
  }
  /** Retrait du vote par son auteur : suppression par (compte, message),
   *  jamais par id de ligne (H3 — l'id est inconnu du client). */
  deleteOwnFeedbackByMessage(messageId: string): boolean {
    const userId = this.requireUser();
    const result = this.db
      .prepare('DELETE FROM feedback WHERE user_id = ? AND messageId = ?')
      .run(userId, messageId);
    return result.changes > 0;
  }
  /** Phase E : coût du mois calendaire en cours (UTC) pour ce compte. */
  monthCostUsd(now = Date.now()): number {
    const start = new Date(now);
    start.setUTCDate(1);
    start.setUTCHours(0, 0, 0, 0);
    const row = this.db
      .prepare(
        'SELECT COALESCE(SUM(costUsd), 0) AS cost FROM usage WHERE ts >= ? AND user_id=?',
      )
      .get(start.getTime(), this.userId) as { cost: number };
    return row.cost;
  }
  /** Totals for two windows: the current calendar day and the last 7 days. */
  usageSummary(now = Date.now()): UsageReport {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    const weekStart = now - 7 * 24 * 60 * 60 * 1000;
    const aggregate = (since: number): UsageSummary => {
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS runs,
                  COALESCE(SUM(promptTokens), 0) AS promptTokens,
                  COALESCE(SUM(cachedTokens), 0) AS cachedTokens,
                  COALESCE(SUM(completionTokens), 0) AS completionTokens,
                  COALESCE(SUM(costUsd), 0) AS costUsd,
                  MAX(CASE WHEN costUsd IS NULL
                    AND (COALESCE(promptTokens, 0) + COALESCE(completionTokens, 0)) > 0
                    THEN 1 ELSE 0 END) AS unknownCost
             FROM usage WHERE ts >= ? AND user_id=?`,
        )
        .get(since, this.userId) as {
        runs: number;
        promptTokens: number;
        cachedTokens: number;
        completionTokens: number;
        costUsd: number;
        unknownCost: number;
      };
      return {
        runs: row.runs,
        promptTokens: row.promptTokens,
        cachedTokens: row.cachedTokens,
        completionTokens: row.completionTokens,
        costUsd: row.costUsd,
        unknownCost: row.unknownCost === 1,
      };
    };
    const byDot = this.db
      .prepare(
        `SELECT dotId,
                COUNT(*) AS runs,
                COALESCE(SUM(promptTokens), 0) AS promptTokens,
                COALESCE(SUM(cachedTokens), 0) AS cachedTokens,
                COALESCE(SUM(completionTokens), 0) AS completionTokens,
                COALESCE(SUM(costUsd), 0) AS costUsd,
                MAX(CASE WHEN costUsd IS NULL
                  AND (COALESCE(promptTokens, 0) + COALESCE(completionTokens, 0)) > 0
                  THEN 1 ELSE 0 END) AS unknownCost
           FROM usage WHERE ts >= ? AND dotId IS NOT NULL AND user_id=?
          GROUP BY dotId ORDER BY costUsd DESC`,
      )
      .all(weekStart, this.userId) as Array<
      Omit<DotUsage, 'unknownCost'> & { unknownCost: number }
    >;
    const byDotKnown = byDot.map((row) => ({
      ...row,
      unknownCost: row.unknownCost === 1,
    }));
    return {
      today: aggregate(startOfDay.getTime()),
      week: aggregate(weekStart),
      byDot: byDotKnown,
    };
  }
}
