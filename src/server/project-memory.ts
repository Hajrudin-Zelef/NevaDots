import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  containsSecret,
  MEMORY_LIMIT,
  MEMORY_MAX_CHARS,
  normalizeMemoryText,
} from './memory-capture.js';
import type {
  ProjectMemory,
  ProjectMemoryScopeType,
  ProjectMemorySettings,
} from '../shared/types.js';

const DEFAULT_SETTINGS: ProjectMemorySettings = {
  enabled: false,
  autoExtract: false,
  injectEnabled: false,
};

function normalizeScope(
  scopeType: ProjectMemoryScopeType,
  scopeId: string,
): { scopeType: ProjectMemoryScopeType; scopeId: string } {
  if (scopeType !== 'space' && scopeType !== 'dot')
    throw new Error('Invalid project memory scope.');
  const clean = typeof scopeId === 'string' ? scopeId.trim() : '';
  if (!clean) throw new Error('Invalid project memory scope.');
  return { scopeType, scopeId: clean };
}

function memoryFromRow(row: Record<string, unknown>): ProjectMemory {
  return {
    id: String(row.id),
    userId: typeof row.user_id === 'string' ? row.user_id : '',
    scopeType: row.scope_type === 'dot' ? 'dot' : 'space',
    scopeId: String(row.scope_id),
    text: String(row.text),
    createdAt: Number(row.created_at),
    source:
      row.source === 'explicit' || row.source === 'extracted'
        ? row.source
        : 'manual',
    threadId: row.thread_id == null ? null : String(row.thread_id),
    messageId: row.message_id == null ? null : String(row.message_id),
    origin: row.origin === 'chat' ? 'chat' : 'settings',
  };
}

/**
 * Mémoire de projet (Lot 11) — stockage séparé de la mémoire du compte
 * (`memories`), filtré par `user_id` et dédupliqué par
 * `(user_id, scope_type, scope_id, fingerprint)`. Chaque scope (Espace ou
 * Dot) a ses propres réglages opt-in ; aucun transfert automatique entre
 * compte et projet, ni entre scopes.
 */
export class ProjectMemoryStore {
  constructor(
    private db: DatabaseSync,
    readonly userId: string | null = null,
  ) {
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS project_memories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        scope_type TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        thread_id TEXT,
        message_id TEXT,
        origin TEXT NOT NULL DEFAULT 'settings',
        fingerprint TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_memory_settings (
        user_id TEXT NOT NULL,
        scope_type TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        auto_extract INTEGER NOT NULL DEFAULT 0,
        inject_enabled INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, scope_type, scope_id)
      );
      CREATE INDEX IF NOT EXISTS project_memories_scope_fp
        ON project_memories(user_id, scope_type, scope_id, fingerprint);`);
  }

  private requireUser(): string {
    if (this.userId === null)
      throw new Error(
        'ProjectMemoryStore: no user bound (call forUser first).',
      );
    return this.userId;
  }

  settings(
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
  ): ProjectMemorySettings {
    const scope = normalizeScope(scopeType, scopeId);
    const row = this.db
      .prepare(
        'SELECT enabled, auto_extract, inject_enabled FROM project_memory_settings WHERE user_id=? AND scope_type=? AND scope_id=?',
      )
      .get(this.userId, scope.scopeType, scope.scopeId) as
      | {
          enabled?: unknown;
          auto_extract?: unknown;
          inject_enabled?: unknown;
        }
      | undefined;
    if (!row) return { ...DEFAULT_SETTINGS };
    return {
      enabled: !!row.enabled,
      autoExtract: !!row.auto_extract,
      injectEnabled: !!row.inject_enabled,
    };
  }

  updateSettings(
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
    patch: Partial<ProjectMemorySettings>,
  ): ProjectMemorySettings {
    const userId = this.requireUser();
    const scope = normalizeScope(scopeType, scopeId);
    const current = this.settings(scope.scopeType, scope.scopeId);
    const next: ProjectMemorySettings = {
      enabled: patch.enabled ?? current.enabled,
      autoExtract: patch.autoExtract ?? current.autoExtract,
      injectEnabled: patch.injectEnabled ?? current.injectEnabled,
    };
    this.db
      .prepare(
        `INSERT INTO project_memory_settings(user_id, scope_type, scope_id, enabled, auto_extract, inject_enabled)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, scope_type, scope_id) DO UPDATE SET
           enabled=excluded.enabled,
           auto_extract=excluded.auto_extract,
           inject_enabled=excluded.inject_enabled`,
      )
      .run(
        userId,
        scope.scopeType,
        scope.scopeId,
        +next.enabled,
        +next.autoExtract,
        +next.injectEnabled,
      );
    return next;
  }

  memories(
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
  ): ProjectMemory[] {
    const scope = normalizeScope(scopeType, scopeId);
    return this.db
      .prepare(
        'SELECT * FROM project_memories WHERE user_id=? AND scope_type=? AND scope_id=? ORDER BY created_at DESC, rowid DESC',
      )
      .all(this.userId, scope.scopeType, scope.scopeId)
      .map((row) => memoryFromRow(row as Record<string, unknown>));
  }

  memoryById(id: string): ProjectMemory | null {
    const row = this.db
      .prepare('SELECT * FROM project_memories WHERE id=? AND user_id=?')
      .get(id, this.userId) as Record<string, unknown> | undefined;
    return row ? memoryFromRow(row) : null;
  }

  saveMemory(
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
    text: string,
    id: string = randomUUID(),
  ): ProjectMemory {
    const userId = this.requireUser();
    const scope = normalizeScope(scopeType, scopeId);
    const clean = text.trim();
    if (!clean) throw new Error('Memory is empty.');
    if (containsSecret(clean)) throw new Error('Memory contains a secret.');
    const fingerprint = normalizeMemoryText(clean);
    if (!fingerprint) throw new Error('Memory is empty.');

    const existing = this.db
      .prepare(
        'SELECT user_id, scope_type, scope_id FROM project_memories WHERE id=?',
      )
      .get(id) as
      { user_id?: string; scope_type?: string; scope_id?: string } | undefined;
    if (
      existing &&
      (existing.user_id !== userId ||
        existing.scope_type !== scope.scopeType ||
        existing.scope_id !== scope.scopeId)
    )
      throw new Error('Memory not found.');

    let targetId = id;
    if (existing) {
      this.db
        .prepare(
          'UPDATE project_memories SET text=?, fingerprint=? WHERE id=? AND user_id=?',
        )
        .run(clean, fingerprint, id, userId);
    } else {
      const duplicate = this.db
        .prepare(
          'SELECT id FROM project_memories WHERE user_id=? AND scope_type=? AND scope_id=? AND fingerprint=? ORDER BY created_at DESC LIMIT 1',
        )
        .get(userId, scope.scopeType, scope.scopeId, fingerprint) as
        { id?: string } | undefined;
      if (duplicate?.id) {
        targetId = duplicate.id;
        this.db
          .prepare(
            "UPDATE project_memories SET text=?, created_at=?, source='manual', thread_id=NULL, message_id=NULL, origin='settings', fingerprint=? WHERE id=? AND user_id=?",
          )
          .run(clean, Date.now(), fingerprint, targetId, userId);
      } else {
        this.db
          .prepare(
            "INSERT INTO project_memories(id, user_id, scope_type, scope_id, text, created_at, source, thread_id, message_id, origin, fingerprint) VALUES (?, ?, ?, ?, ?, ?, 'manual', NULL, NULL, 'settings', ?)",
          )
          .run(
            id,
            userId,
            scope.scopeType,
            scope.scopeId,
            clean,
            Date.now(),
            fingerprint,
          );
      }
    }
    return this.memoryById(targetId)!;
  }

  learnMemory(input: {
    scopeType: ProjectMemoryScopeType;
    scopeId: string;
    text: string;
    threadId?: string | null;
    messageId?: string | null;
    source?: 'explicit' | 'extracted';
  }): ProjectMemory | null {
    const userId = this.requireUser();
    const scope = normalizeScope(input.scopeType, input.scopeId);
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
        'SELECT id FROM project_memories WHERE user_id=? AND scope_type=? AND scope_id=? AND fingerprint=? ORDER BY created_at DESC LIMIT 1',
      )
      .get(userId, scope.scopeType, scope.scopeId, fingerprint) as
      { id?: string } | undefined;
    if (existing?.id) {
      this.db
        .prepare(
          'UPDATE project_memories SET text=?, created_at=?, source=?, thread_id=?, message_id=?, origin=?, fingerprint=? WHERE id=? AND user_id=?',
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
      return this.memoryById(existing.id);
    }
    const count = (
      this.db
        .prepare(
          'SELECT count(*) AS n FROM project_memories WHERE user_id=? AND scope_type=? AND scope_id=?',
        )
        .get(userId, scope.scopeType, scope.scopeId) as { n: number }
    ).n;
    if (count >= MEMORY_LIMIT) return null;
    const id = randomUUID();
    this.db
      .prepare(
        'INSERT INTO project_memories(id, user_id, scope_type, scope_id, text, created_at, source, thread_id, message_id, origin, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        userId,
        scope.scopeType,
        scope.scopeId,
        text,
        Date.now(),
        source,
        threadId,
        messageId,
        'chat',
        fingerprint,
      );
    return this.memoryById(id);
  }

  editMemory(id: string, text: string): ProjectMemory | null {
    const userId = this.requireUser();
    const current = this.memoryById(id);
    if (!current) return null;
    const clean = text.trim();
    if (!clean) throw new Error('Memory is empty.');
    if (containsSecret(clean)) throw new Error('Memory contains a secret.');
    const fingerprint = normalizeMemoryText(clean);
    if (!fingerprint) throw new Error('Memory is empty.');
    const duplicate = this.db
      .prepare(
        'SELECT id FROM project_memories WHERE user_id=? AND scope_type=? AND scope_id=? AND fingerprint=? AND id<>? ORDER BY created_at DESC LIMIT 1',
      )
      .get(userId, current.scopeType, current.scopeId, fingerprint, id) as
      { id?: string } | undefined;
    if (duplicate?.id) {
      this.db
        .prepare(
          'UPDATE project_memories SET text=?, created_at=?, fingerprint=? WHERE id=? AND user_id=?',
        )
        .run(clean, Date.now(), fingerprint, duplicate.id, userId);
      this.db
        .prepare('DELETE FROM project_memories WHERE id=? AND user_id=?')
        .run(id, userId);
      return this.memoryById(duplicate.id);
    }
    this.db
      .prepare(
        'UPDATE project_memories SET text=?, fingerprint=? WHERE id=? AND user_id=?',
      )
      .run(clean, fingerprint, id, userId);
    return this.memoryById(id);
  }

  deleteMemory(id: string): boolean {
    this.requireUser();
    return (
      this.db
        .prepare('DELETE FROM project_memories WHERE id=? AND user_id=?')
        .run(id, this.userId).changes > 0
    );
  }

  /** Efface les faits et réinitialise les réglages d'un scope (jamais les autres). */
  deleteScope(scopeType: ProjectMemoryScopeType, scopeId: string): number {
    const userId = this.requireUser();
    const scope = normalizeScope(scopeType, scopeId);
    const removed = this.db
      .prepare(
        'DELETE FROM project_memories WHERE user_id=? AND scope_type=? AND scope_id=?',
      )
      .run(userId, scope.scopeType, scope.scopeId).changes;
    this.db
      .prepare(
        'DELETE FROM project_memory_settings WHERE user_id=? AND scope_type=? AND scope_id=?',
      )
      .run(userId, scope.scopeType, scope.scopeId);
    return Number(removed);
  }
}
