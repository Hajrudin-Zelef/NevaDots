import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  describeError,
  emitStructuredLog,
  redactLogText,
  sanitizeLogValue,
  type ErrorSummary,
  type StructuredLogLevel,
} from './logger.js';

/**
 * Process-wide observability registry for NevaDots.
 *
 * - bounded in-memory ring + optional SQLite persistence for events/errors;
 * - bounded-cardinality counters, gauges and histograms in JSON and
 *   Prometheus/OpenMetrics form;
 * - no prompts, tool payloads, credentials or secrets are stored or exposed.
 */

export type ObservabilityLevel = StructuredLogLevel;

export interface ObservabilityEvent {
  id: string;
  ts: string;
  level: ObservabilityLevel;
  component: string;
  event: string;
  outcome?: string;
  message?: string;
  requestId?: string;
  userId?: string;
  dotId?: string;
  threadId?: string;
  taskId?: string;
  runId?: string;
  durationMs?: number;
  error?: ErrorSummary;
  meta?: Record<string, unknown>;
}

export interface ObservabilityFields {
  outcome?: string;
  message?: string;
  requestId?: string;
  userId?: string;
  dotId?: string;
  threadId?: string;
  taskId?: string;
  runId?: string;
  durationMs?: number;
  error?: unknown;
  meta?: Record<string, unknown>;
}

export interface CounterSnapshot {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export interface GaugeSnapshot {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export interface HistogramSnapshot {
  name: string;
  labels: Record<string, string>;
  count: number;
  sum: number;
  buckets: Array<{ le: number | '+Inf'; count: number }>;
}

export interface ObservabilitySnapshot {
  generatedAt: string;
  uptimeSeconds: number;
  runtime: {
    pid: number;
    node: string;
    commit: string | null;
    memoryBytes: NodeJS.MemoryUsage;
  };
  health: { status: 'ok' | 'error'; lastCheckAt: string | null };
  counters: CounterSnapshot[];
  gauges: GaugeSnapshot[];
  histograms: HistogramSnapshot[];
}

const MAX_MEMORY_EVENTS = 1000;
const HISTOGRAM_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

interface CounterEntry {
  name: string;
  labels: Record<string, string>;
  value: number;
}
interface GaugeEntry {
  name: string;
  labels: Record<string, string>;
  value: number;
}
interface HistogramEntry {
  name: string;
  labels: Record<string, string>;
  count: number;
  sum: number;
  buckets: number[];
}

const counters = new Map<string, CounterEntry>();
const gauges = new Map<string, GaugeEntry>();
const histograms = new Map<string, HistogramEntry>();
let memoryEvents: ObservabilityEvent[] = [];
let healthStatus: 'ok' | 'error' = 'ok';
let healthLastCheckAt: string | null = null;

let storage: DatabaseSync | undefined;
let storageInsertCount = 0;

const SENSITIVE_LABEL_RE =
  /token|secret|password|authorization|cookie|prompt|content|message|key/i;

function safeLabel(value: string | number): string {
  const text = redactLogText(String(value), 80);
  if (SENSITIVE_LABEL_RE.test(text)) return '[redacted]';
  return text;
}

function labelsKey(labels: Record<string, string>): string {
  return Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\u0000');
}

function normalizeLabels(
  labels: Record<string, string | number> | undefined,
): Record<string, string> {
  if (!labels) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels))
    out[key] = safeLabel(value);
  return Object.fromEntries(
    Object.entries(out).sort(([a], [b]) => a.localeCompare(b)),
  );
}

export function incrementCounter(
  name: string,
  labels?: Record<string, string | number>,
  value = 1,
): void {
  const normalized = normalizeLabels(labels);
  const key = `${name}|${labelsKey(normalized)}`;
  const current = counters.get(key);
  const delta = Number.isFinite(value) ? value : 1;
  if (current) current.value += delta;
  else counters.set(key, { name, labels: normalized, value: delta });
}

export function setGauge(
  name: string,
  value: number,
  labels?: Record<string, string | number>,
): void {
  const normalized = normalizeLabels(labels);
  const key = `${name}|${labelsKey(normalized)}`;
  gauges.set(key, {
    name,
    labels: normalized,
    value: Number.isFinite(value) ? value : 0,
  });
}

export function observeHistogram(
  name: string,
  valueSeconds: number,
  labels?: Record<string, string | number>,
): void {
  const normalized = normalizeLabels(labels);
  const key = `${name}|${labelsKey(normalized)}`;
  const value =
    Number.isFinite(valueSeconds) && valueSeconds >= 0 ? valueSeconds : 0;
  let entry = histograms.get(key);
  if (!entry) {
    entry = {
      name,
      labels: normalized,
      count: 0,
      sum: 0,
      buckets: HISTOGRAM_BUCKETS.map(() => 0),
    };
    histograms.set(key, entry);
  }
  entry.count += 1;
  entry.sum += value;
  HISTOGRAM_BUCKETS.forEach((bound, index) => {
    if (value <= bound) entry!.buckets[index] += 1;
  });
}

function observabilityTableSql(): string {
  return `CREATE TABLE IF NOT EXISTS observability_events (
      id TEXT PRIMARY KEY,
      ts INTEGER NOT NULL,
      level TEXT NOT NULL,
      component TEXT NOT NULL,
      event TEXT NOT NULL,
      request_id TEXT,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS observability_events_ts ON observability_events(ts DESC);`;
}

function retentionMs(): number {
  const days = Number(process.env.OBSERVABILITY_RETENTION_DAYS ?? '7');
  return (Number.isFinite(days) && days > 0 ? days : 7) * 86_400_000;
}

function maxPersistedEvents(): number {
  const value = Number(process.env.OBSERVABILITY_MAX_EVENTS ?? '5000');
  return Number.isFinite(value) && value >= 100 ? Math.trunc(value) : 5000;
}

function pruneStorage(): void {
  if (!storage) return;
  try {
    storage
      .prepare('DELETE FROM observability_events WHERE ts < ?')
      .run(Date.now() - retentionMs());
    storage
      .prepare(
        `DELETE FROM observability_events WHERE rowid NOT IN (
          SELECT rowid FROM observability_events ORDER BY ts DESC, rowid DESC LIMIT ?
        )`,
      )
      .run(maxPersistedEvents());
  } catch (error) {
    // La persistance ne doit jamais casser le process ni récurser.
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        service: 'nevadots',
        level: 'error',
        component: 'observability',
        event: 'storage_prune_failed',
        error: describeError(error),
      }),
    );
  }
}

export function attachObservabilityStorage(
  pathOrDb: string | DatabaseSync,
): void {
  closeObservabilityStorage();
  const eventStoragePath = process.env.OBSERVABILITY_DB_PATH ?? '';
  const path =
    typeof pathOrDb === 'string'
      ? pathOrDb || eventStoragePath || 'data/opendots.sqlite'
      : undefined;
  try {
    storage = path ? new DatabaseSync(path) : (pathOrDb as DatabaseSync);
    storage.exec(observabilityTableSql());
    pruneStorage();
  } catch (error) {
    storage = undefined;
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        service: 'nevadots',
        level: 'error',
        component: 'observability',
        event: 'storage_attach_failed',
        error: describeError(error),
      }),
    );
  }
}

export function closeObservabilityStorage(): void {
  if (!storage) return;
  try {
    storage.close();
  } catch {
    /* fermeture idempotente */
  }
  storage = undefined;
}

function persistEvent(event: ObservabilityEvent): void {
  if (!storage) return;
  try {
    storage
      .prepare(
        'INSERT INTO observability_events (id, ts, level, component, event, request_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        event.id,
        Date.parse(event.ts),
        event.level,
        event.component,
        event.event,
        event.requestId ?? null,
        JSON.stringify(event),
      );
    storageInsertCount += 1;
    if (storageInsertCount % 100 === 0) pruneStorage();
  } catch (error) {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        service: 'nevadots',
        level: 'error',
        component: 'observability',
        event: 'storage_write_failed',
        error: describeError(error),
      }),
    );
  }
}

export function recordEvent(
  level: ObservabilityLevel,
  component: string,
  event: string,
  fields: ObservabilityFields = {},
): ObservabilityEvent {
  const record: ObservabilityEvent = {
    id: randomUUID(),
    ts: new Date().toISOString(),
    level,
    component: safeLabel(component),
    event: safeLabel(event),
  };
  if (fields.outcome) record.outcome = redactLogText(fields.outcome, 120);
  if (fields.message) record.message = redactLogText(fields.message, 500);
  if (fields.requestId) record.requestId = redactLogText(fields.requestId, 120);
  if (fields.userId) record.userId = redactLogText(fields.userId, 120);
  if (fields.dotId) record.dotId = redactLogText(fields.dotId, 120);
  if (fields.threadId) record.threadId = redactLogText(fields.threadId, 120);
  if (fields.taskId) record.taskId = redactLogText(fields.taskId, 120);
  if (fields.runId) record.runId = redactLogText(fields.runId, 120);
  if (
    typeof fields.durationMs === 'number' &&
    Number.isFinite(fields.durationMs)
  )
    record.durationMs = Math.round(fields.durationMs);
  if (fields.error !== undefined) record.error = describeError(fields.error);
  if (fields.meta) {
    const cleaned = sanitizeLogValue(fields.meta);
    if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned))
      record.meta = cleaned as Record<string, unknown>;
  }

  memoryEvents.push(record);
  if (memoryEvents.length > MAX_MEMORY_EVENTS)
    memoryEvents = memoryEvents.slice(-MAX_MEMORY_EVENTS);
  persistEvent(record);
  emitStructuredLog(level, record as unknown as Record<string, unknown>);
  incrementCounter('events_total', { level });
  return record;
}

export function observeError(
  component: string,
  event: string,
  error: unknown,
  fields: ObservabilityFields = {},
): ObservabilityEvent {
  const summary = describeError(error);
  incrementCounter('errors_total', { component, event });
  return recordEvent('error', component, event, {
    ...fields,
    message: fields.message ?? summary.message,
    error,
  });
}

/**
 * Point d'entrée des `catch` : même les chemins best-effort laissent une
 * trace structurée + compteur. Ne lève jamais.
 */
export function observeCaught(
  component: string,
  event: string,
  error?: unknown,
  fields: ObservabilityFields = {},
): ObservabilityEvent {
  incrementCounter('caught_errors_total', { component, event });
  return observeError(
    component,
    event,
    error ?? new Error('Caught exception'),
    fields,
  );
}

export function recordHttpRequest(input: {
  method: string;
  route: string;
  status: number;
  durationMs: number;
  requestId: string;
  userId?: string;
}): void {
  const method = safeLabel(input.method);
  const route = safeLabel(input.route);
  const status = String(input.status);
  incrementCounter('http_requests_total', { method, route, status });
  if (input.status >= 500)
    incrementCounter('http_request_errors_total', { method, route, status });
  observeHistogram('http_request_duration_seconds', input.durationMs / 1000, {
    method,
    route,
  });
  recordEvent(
    input.status >= 500 ? 'error' : input.status >= 400 ? 'warn' : 'info',
    'http',
    'http_request',
    {
      outcome: `${method} ${status}`,
      requestId: input.requestId,
      userId: input.userId,
      durationMs: input.durationMs,
      meta: { method, route, status: input.status },
    },
  );
}

export function recordHealthCheck(
  ok: boolean,
  durationMs = 0,
  error?: unknown,
): void {
  incrementCounter('health_checks_total', { outcome: ok ? 'ok' : 'error' });
  setGauge('health_status', ok ? 1 : 0);
  observeHistogram('health_check_duration_seconds', durationMs / 1000);
  healthStatus = ok ? 'ok' : 'error';
  healthLastCheckAt = new Date().toISOString();
  if (ok) {
    recordEvent('info', 'health', 'health_check', {
      outcome: 'ok',
      durationMs,
    });
  } else {
    observeError(
      'health',
      'health_check_failed',
      error ?? new Error('Health check failed'),
      { durationMs },
    );
  }
}

export function getObservabilityHealth(): {
  status: 'ok' | 'error';
  lastCheckAt: string | null;
} {
  return { status: healthStatus, lastCheckAt: healthLastCheckAt };
}

export function resetObservability(): void {
  counters.clear();
  gauges.clear();
  histograms.clear();
  memoryEvents = [];
  healthStatus = 'ok';
  healthLastCheckAt = null;
  storageInsertCount = 0;
}

export function snapshotMetrics(): ObservabilitySnapshot {
  const memory = process.memoryUsage();
  return {
    generatedAt: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    runtime: {
      pid: process.pid,
      node: process.version,
      commit: process.env.NEVADOTS_COMMIT ?? process.env.GIT_COMMIT ?? null,
      memoryBytes: memory,
    },
    health: getObservabilityHealth(),
    counters: [...counters.values()]
      .map((entry) => ({
        name: entry.name,
        labels: { ...entry.labels },
        value: entry.value,
      }))
      .sort((a, b) =>
        `${a.name}|${labelsKey(a.labels)}`.localeCompare(
          `${b.name}|${labelsKey(b.labels)}`,
        ),
      ),
    gauges: [
      ...[...gauges.values()].map((entry) => ({
        name: entry.name,
        labels: { ...entry.labels },
        value: entry.value,
      })),
      {
        name: 'process_uptime_seconds',
        labels: {},
        value: Math.round(process.uptime()),
      },
      {
        name: 'process_resident_memory_bytes',
        labels: {},
        value: memory.rss,
      },
      {
        name: 'process_heap_used_bytes',
        labels: {},
        value: memory.heapUsed,
      },
    ],
    histograms: [...histograms.values()].map((entry) => ({
      name: entry.name,
      labels: { ...entry.labels },
      count: entry.count,
      sum: entry.sum,
      buckets: [
        ...HISTOGRAM_BUCKETS.map((bound, index) => ({
          le: bound,
          count: entry.buckets[index],
        })),
        { le: '+Inf' as const, count: entry.count },
      ],
    })),
  };
}

function promLabels(labels: Record<string, string>): string {
  const entries = Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, value]) =>
        `${key}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`,
    );
  return entries.length ? `{${entries.join(',')}}` : '';
}

function promMetricName(name: string): string {
  return name.startsWith('nevadots_') ? name : `nevadots_${name}`;
}

export function formatPrometheus(): string {
  const snapshot = snapshotMetrics();
  const lines: string[] = [];
  const seenTypes = new Set<string>();
  const addType = (name: string, type: string) => {
    const metric = promMetricName(name);
    if (seenTypes.has(`${metric}:${type}`)) return;
    seenTypes.add(`${metric}:${type}`);
    lines.push(`# TYPE ${metric} ${type}`);
  };
  for (const counter of snapshot.counters) {
    addType(counter.name, 'counter');
    lines.push(
      `${promMetricName(counter.name)}${promLabels(counter.labels)} ${counter.value}`,
    );
  }
  for (const gauge of snapshot.gauges) {
    addType(gauge.name, 'gauge');
    lines.push(
      `${promMetricName(gauge.name)}${promLabels(gauge.labels)} ${gauge.value}`,
    );
  }
  for (const histogram of snapshot.histograms) {
    addType(histogram.name, 'histogram');
    const base = promMetricName(histogram.name);
    for (const bucket of histogram.buckets) {
      const labels = {
        ...histogram.labels,
        le: String(bucket.le),
      };
      lines.push(`${base}_bucket${promLabels(labels)} ${bucket.count}`);
    }
    const labelText = promLabels(histogram.labels);
    lines.push(`${base}_sum${labelText} ${histogram.sum}`);
    lines.push(`${base}_count${labelText} ${histogram.count}`);
  }
  lines.push('# TYPE nevadots_health_status gauge');
  lines.push(`nevadots_health_status ${healthStatus === 'ok' ? 1 : 0}`);
  return `${lines.join('\n')}\n`;
}

function queryPersistedEvents(filter: {
  level?: string;
  component?: string;
  requestId?: string;
  sinceMs?: number;
  errorsOnly?: boolean;
  limit?: number;
}): ObservabilityEvent[] | undefined {
  if (!storage) return undefined;
  try {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.sinceMs !== undefined) {
      clauses.push('ts >= ?');
      params.push(filter.sinceMs);
    }
    if (filter.level) {
      clauses.push('level = ?');
      params.push(filter.level);
    }
    if (filter.component) {
      clauses.push('component = ?');
      params.push(filter.component);
    }
    if (filter.requestId) {
      clauses.push('request_id = ?');
      params.push(filter.requestId);
    }
    params.push(Math.min(5000, Math.max((filter.limit ?? 100) * 5, 500)));
    const sql = `SELECT payload FROM observability_events ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY ts DESC, rowid DESC LIMIT ?`;
    const rows = storage.prepare(sql).all(...params) as Array<{
      payload?: unknown;
    }>;
    const events: ObservabilityEvent[] = [];
    for (const row of rows) {
      if (typeof row.payload !== 'string') continue;
      try {
        const event = JSON.parse(row.payload) as ObservabilityEvent;
        if (filter.errorsOnly && event.level !== 'error' && !event.error)
          continue;
        events.push(event);
        if (events.length >= Math.min(500, filter.limit ?? 100)) break;
      } catch {
        /* ligne corrompue : ignorée */
      }
    }
    return events;
  } catch (error) {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        service: 'nevadots',
        level: 'error',
        component: 'observability',
        event: 'storage_read_failed',
        error: describeError(error),
      }),
    );
    return undefined;
  }
}

export function listEvents(
  filter: {
    level?: ObservabilityLevel;
    component?: string;
    requestId?: string;
    sinceMs?: number;
    errorsOnly?: boolean;
    limit?: number;
  } = {},
): ObservabilityEvent[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(filter.limit ?? 100)));
  const stored = queryPersistedEvents({ ...filter, limit });
  if (stored) return stored;
  return memoryEvents
    .filter((event) => {
      if (filter.level && event.level !== filter.level) return false;
      if (filter.component && event.component !== filter.component)
        return false;
      if (filter.requestId && event.requestId !== filter.requestId)
        return false;
      if (filter.sinceMs !== undefined && Date.parse(event.ts) < filter.sinceMs)
        return false;
      if (filter.errorsOnly && event.level !== 'error' && !event.error)
        return false;
      return true;
    })
    .slice(-limit)
    .reverse();
}
