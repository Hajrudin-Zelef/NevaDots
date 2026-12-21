import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { AuthStore } from '../src/server/auth-store.js';
import { Runner } from '../src/server/runner.js';
import type { Config } from '../src/server/research.js';
import {
  attachObservabilityStorage,
  closeObservabilityStorage,
  formatPrometheus,
  listEvents,
  observeError,
  recordEvent,
  recordHealthCheck,
  recordHttpRequest,
  resetObservability,
  snapshotMetrics,
} from '../src/server/observability.js';
import {
  redactLogText,
  sanitizeLogValue,
  setStructuredLogWriter,
} from '../src/server/logger.js';
import { clearRagCache, searchRag } from '../src/server/rag.js';

const CANARY = 'fai_SECRETCANARY1234567890';
const config: Config = { mode: 'sample', baseUrl: 'https://api.openai.com/v1' };
const stores: Array<{ close(): void }> = [];
const dirs: string[] = [];

function fixture() {
  const store = new Store(':memory:').forUser('owner');
  const auth = new AuthStore(':memory:');
  stores.push(store, auth);
  const runner = new Runner(store, config);
  const app = createApp({ store, runner, config, auth });
  return { app, store, auth, runner };
}

function authHeaders(token = 'nevaeye-test-token') {
  return { Authorization: `Bearer ${token}` };
}

beforeEach(() => {
  resetObservability();
  delete process.env.NEVAEYE_TOKEN;
  delete process.env.NEVAEYE_ALLOWED_IPS;
  delete process.env.TRUST_PROXY;
});

afterEach(() => {
  closeObservabilityStorage();
  resetObservability();
  clearRagCache();
  setStructuredLogWriter(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  stores.splice(0).forEach((store) => store.close());
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  delete process.env.NEVAEYE_TOKEN;
  delete process.env.NEVAEYE_ALLOWED_IPS;
  delete process.env.TRUST_PROXY;
});

describe('logger structuré et sanitisation', () => {
  it('expurge les secrets, Bearer, query tokens et retours ligne', () => {
    const raw = [
      `Bearer ${CANARY}`,
      'sk-live-secret-1234567890',
      'ws_client_secret_123456',
      'https://example.test/callback?token=SECRET_QUERY&ok=1',
      'password=SUPER_SECRET_PASSWORD',
      'ligne1\nligne2',
    ].join('\n');
    const clean = redactLogText(raw);
    expect(clean).not.toContain(CANARY);
    expect(clean).not.toContain('sk-live-secret-1234567890');
    expect(clean).not.toContain('ws_client_secret_123456');
    expect(clean).not.toContain('SECRET_QUERY');
    expect(clean).not.toContain('SUPER_SECRET_PASSWORD');
    expect(clean).not.toContain('\n');
  });

  it('sanitise récursivement les objets et les clés sensibles', () => {
    const clean = sanitizeLogValue({
      component: 'freeai',
      apiKey: CANARY,
      nested: {
        authorization: `Bearer ${CANARY}`,
        message: `Erreur avec ${CANARY}`,
        count: 2,
      },
    });
    expect(clean).toEqual({
      component: 'freeai',
      apiKey: '[redacted]',
      nested: {
        authorization: '[redacted]',
        message: 'Erreur avec [redacted]',
        count: 2,
      },
    });
  });

  it('écrit une ligne JSON structurée sans le secret canari', () => {
    const lines: string[] = [];
    setStructuredLogWriter((_level, line) => lines.push(line));
    recordEvent('warn', 'rag', 'timeout', {
      message: `Bearer ${CANARY}`,
      requestId: 'req-1',
      meta: { token: CANARY },
    });
    expect(lines).toHaveLength(1);
    const line = lines[0];
    expect(line).toContain('"component":"rag"');
    expect(line).not.toContain(CANARY);
    expect(JSON.parse(line).event).toBe('timeout');
  });

  it('n’expose jamais un jeton dans les événements stockés', () => {
    observeError('provider', 'call_failed', new Error(`401 ${CANARY}`), {
      requestId: 'req-2',
      meta: { apiKey: CANARY },
    });
    const serialized = JSON.stringify(listEvents());
    expect(serialized).not.toContain(CANARY);
  });
});

describe('observabilité applicative', () => {
  it('agrège compteurs, gauges, histogrammes et événements', () => {
    recordHttpRequest({
      method: 'GET',
      route: '/api/state',
      status: 500,
      durationMs: 120,
      requestId: 'req-http',
    });
    recordEvent('info', 'runner', 'tick', { outcome: 'ok' });
    const snapshot = snapshotMetrics();
    expect(snapshot.counters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'http_requests_total',
          value: 1,
        }),
        expect.objectContaining({
          name: 'http_request_errors_total',
          value: 1,
        }),
      ]),
    );
    expect(snapshot.histograms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'http_request_duration_seconds' }),
      ]),
    );
    expect(listEvents({ requestId: 'req-http' })).not.toHaveLength(0);
  });

  it('formate les métriques au format Prometheus/OpenMetrics', () => {
    recordHttpRequest({
      method: 'GET',
      route: '/api/state',
      status: 200,
      durationMs: 12,
      requestId: 'req-prom',
    });
    const text = formatPrometheus();
    expect(text).toContain('# TYPE nevadots_http_requests_total counter');
    expect(text).toContain(
      'nevadots_http_requests_total{method="GET",route="/api/state",status="200"} 1',
    );
    expect(text).toContain('nevadots_http_request_duration_seconds_bucket');
  });

  it('trace les erreurs et l’état de santé', () => {
    observeError('db', 'write_failed', new Error('SQLITE_BUSY'), {
      requestId: 'req-db',
    });
    recordHealthCheck(false, 15, new Error('db down'));
    const errors = listEvents({ errorsOnly: true });
    expect(errors.some((e) => e.component === 'db')).toBe(true);
    expect(errors.some((e) => e.component === 'health')).toBe(true);
    expect(
      snapshotMetrics().gauges.find((g) => g.name === 'health_status')?.value,
    ).toBe(0);
  });

  it('trace les recherches RAG et leurs métriques', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              covered: true,
              quality: true,
              corpusVersion: 'v1',
              bm25Top: 12.5,
              hits: [
                {
                  title: 'T',
                  path: 'p',
                  snippet: 'Fait corpus.',
                  dates: '2026-12-21',
                },
              ],
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    const result = await searchRag('question corpus', {
      ragUrl: 'https://rag.test',
    });
    expect(result.quality).toBe(true);
    expect(
      snapshotMetrics().counters.some(
        (counter) =>
          counter.name === 'rag_requests_total' &&
          counter.labels.outcome === 'ok',
      ),
    ).toBe(true);
    expect(
      listEvents({ component: 'rag' }).some(
        (event) => event.event === 'search',
      ),
    ).toBe(true);
  });

  it('persiste les événements bornés dans SQLite quand attaché', () => {
    const dir = mkdtempSync(join(tmpdir(), 'observability-'));
    dirs.push(dir);
    const path = join(dir, 'obs.sqlite');
    attachObservabilityStorage(path);
    recordEvent('warn', 'storage', 'test_event', {
      outcome: 'ok',
      requestId: 'persist-1',
    });
    closeObservabilityStorage();
    resetObservability();
    attachObservabilityStorage(path);
    const events = listEvents({ component: 'storage' });
    expect(events.some((event) => event.requestId === 'persist-1')).toBe(true);
  });
});

describe('tracing HTTP et routes NevaEye', () => {
  it('propage x-request-id, trace la requête et incrémente les métriques', async () => {
    const { app } = fixture();
    const res = await app.request('/api/state', {
      headers: { 'x-request-id': 'req-trace-123' },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('x-request-id')).toBe('req-trace-123');
    const events = listEvents({ requestId: 'req-trace-123' });
    expect(events.some((e) => e.event === 'http_request')).toBe(true);
    expect(
      snapshotMetrics().counters.some(
        (counter) =>
          counter.name === 'http_requests_total' &&
          counter.labels.route === '/api/state' &&
          counter.labels.status === '401',
      ),
    ).toBe(true);
  });

  it('trace les échecs de /health sans les rendre silencieux', async () => {
    const { app, store } = fixture();
    expect((await app.request('/health')).status).toBe(200);
    store.close();
    expect((await app.request('/health')).status).toBe(503);
    const healthCounters = snapshotMetrics().counters.filter(
      (counter) => counter.name === 'health_checks_total',
    );
    expect(
      healthCounters.some((counter) => counter.labels.outcome === 'error'),
    ).toBe(true);
    expect(
      listEvents({ errorsOnly: true }).some((e) => e.component === 'health'),
    ).toBe(true);
  });

  it('refuse l’API observabilité sans jeton ou avec un mauvais jeton', async () => {
    const { app } = fixture();
    process.env.NEVAEYE_TOKEN = 'nevaeye-test-token';
    expect((await app.request('/api/observability/metrics')).status).toBe(401);
    expect(
      (
        await app.request('/api/observability/metrics', {
          headers: authHeaders('wrong-token'),
        })
      ).status,
    ).toBe(401);
    const ok = await app.request('/api/observability/metrics', {
      headers: authHeaders(),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      generatedAt: string;
      counters: unknown[];
      system: unknown;
    };
    expect(body.generatedAt).toBeTruthy();
    expect(Array.isArray(body.counters)).toBe(true);
  });

  it('est fail-closed quand NEVAEYE_TOKEN est absent', async () => {
    const { app } = fixture();
    expect(
      (
        await app.request('/api/observability/metrics', {
          headers: authHeaders('anything'),
        })
      ).status,
    ).toBe(404);
    expect(
      (await app.request('/metrics', { headers: authHeaders('anything') }))
        .status,
    ).toBe(404);
  });

  it('expose erreurs et événements récents avec jeton lecture seule', async () => {
    const { app } = fixture();
    process.env.NEVAEYE_TOKEN = 'nevaeye-test-token';
    observeError('agent', 'turn_failed', new Error(`boom ${CANARY}`), {
      requestId: 'req-err',
    });
    recordEvent('info', 'runner', 'tick', { requestId: 'req-ev' });
    const errors = await app.request('/api/observability/errors', {
      headers: authHeaders(),
    });
    expect(errors.status).toBe(200);
    const errorsBody = (await errors.json()) as { events: unknown[] };
    expect(JSON.stringify(errorsBody)).not.toContain(CANARY);
    expect(JSON.stringify(errorsBody)).toContain('turn_failed');
    const events = await app.request('/api/observability/events?limit=10', {
      headers: authHeaders(),
    });
    expect(events.status).toBe(200);
    expect(JSON.stringify(await events.json())).toContain('tick');
  });

  it('expose /metrics Prometheus avec le jeton dédié', async () => {
    const { app } = fixture();
    process.env.NEVAEYE_TOKEN = 'nevaeye-test-token';
    await app.request('/health');
    const res = await app.request('/metrics', { headers: authHeaders() });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    expect(text).toContain('nevadots_health_checks_total');
    expect(text).toContain('nevadots_health_status');
  });

  it('applique l’allowlist IP optionnelle', async () => {
    const { app } = fixture();
    process.env.NEVAEYE_TOKEN = 'nevaeye-test-token';
    process.env.NEVAEYE_ALLOWED_IPS = '203.0.113.7';
    process.env.TRUST_PROXY = 'true';
    const denied = await app.request('/api/observability/metrics', {
      headers: {
        ...authHeaders(),
        'x-forwarded-for': '198.51.100.9',
      },
    });
    expect(denied.status).toBe(403);
    const allowed = await app.request('/api/observability/metrics', {
      headers: {
        ...authHeaders(),
        'x-forwarded-for': '198.51.100.9, 203.0.113.7',
      },
    });
    expect(allowed.status).toBe(200);
  });
});
