import { Hono } from 'hono';
import type { Context } from 'hono';
import { timingSafeEqual } from 'node:crypto';
import type { AppVariables } from './request-context.js';
import { systemMetrics } from './metrics.js';
import {
  formatPrometheus,
  getObservabilityHealth,
  incrementCounter,
  listEvents,
  recordEvent,
  snapshotMetrics,
  type ObservabilityLevel,
} from './observability.js';

const DEFAULT_NEVAEYE_RATE_LIMIT = 240;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function clientIp(c: Context): string {
  if (process.env.TRUST_PROXY === 'true') {
    return (
      c.req
        .header('x-forwarded-for')
        ?.split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .at(-1) || 'unknown'
    );
  }
  const incoming = (
    c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  )?.incoming;
  return incoming?.socket?.remoteAddress || 'local';
}

function allowedIps(): string[] {
  return (process.env.NEVAEYE_ALLOWED_IPS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

function rateLimit(): number {
  const value = Number.parseInt(
    process.env.NEVAEYE_RATE_LIMIT_PER_MIN ??
      String(DEFAULT_NEVAEYE_RATE_LIMIT),
    10,
  );
  return Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_NEVAEYE_RATE_LIMIT;
}

function tokenMatches(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function authorizeMachine(c: Context): Response | undefined {
  const expected = process.env.NEVAEYE_TOKEN?.trim();
  if (!expected) {
    // Fail-closed and indistinguishable from an unknown route.
    return c.json({ error: 'Not found.' }, 404);
  }
  const ip = clientIp(c);
  const allowlist = allowedIps();
  if (allowlist.length && !allowlist.includes(ip)) {
    incrementCounter('observability_auth_failures_total', { reason: 'ip' });
    recordEvent('warn', 'observability', 'access_denied', {
      meta: { reason: 'ip' },
    });
    return c.json({ error: 'Forbidden.' }, 403);
  }
  const limit = rateLimit();
  if (limit > 0) {
    const now = Date.now();
    if (rateBuckets.size > 5000) {
      for (const [key, bucket] of rateBuckets)
        if (now > bucket.resetAt) rateBuckets.delete(key);
    }
    const bucket = rateBuckets.get(ip);
    if (!bucket || now > bucket.resetAt)
      rateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    else if (++bucket.count > limit) {
      incrementCounter('observability_rate_limited_total');
      return c.json({ error: 'Too many requests.' }, 429);
    }
  }
  const header = c.req.header('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const provided = match?.[1]?.trim() ?? '';
  if (!provided || !tokenMatches(provided, expected)) {
    incrementCounter('observability_auth_failures_total', { reason: 'token' });
    recordEvent('warn', 'observability', 'auth_failed');
    return c.json({ error: 'Unauthorized.' }, 401);
  }
  incrementCounter('observability_requests_total');
  return undefined;
}

function parseSince(value: string | undefined): number | undefined | null {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseIntParam(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (!value) return fallback;
  if (!/^\d+$/.test(value)) return null;
  return Math.max(min, Math.min(max, Number(value)));
}

const LEVELS = new Set<ObservabilityLevel>(['debug', 'info', 'warn', 'error']);

function queryEvents(c: Context, errorsOnly: boolean): Response {
  const since = parseSince(c.req.query('since'));
  if (since === null) return c.json({ error: 'Invalid since.' }, 400);
  const limit = parseIntParam(c.req.query('limit'), 100, 1, 500);
  if (limit === null) return c.json({ error: 'Invalid limit.' }, 400);
  const level = c.req.query('level');
  if (level !== undefined && !LEVELS.has(level as ObservabilityLevel))
    return c.json({ error: 'Invalid level.' }, 400);
  const component = c.req.query('component')?.trim().slice(0, 80) || undefined;
  const events = listEvents({
    level: errorsOnly ? undefined : (level as ObservabilityLevel | undefined),
    component,
    sinceMs: since,
    errorsOnly,
    limit,
  });
  c.header('Cache-Control', 'no-store');
  return c.json({ generatedAt: new Date().toISOString(), events });
}

/**
 * Routes machine, montées sous `/api`. L'authentification est un Bearer
 * dédié (NEVAEYE_TOKEN), jamais une session navigateur ; l'allowlist IP et
 * le rate-limit sont optionnels et fail-closed si le jeton est absent.
 */
export function observabilityApiRoutes() {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use('/observability/*', async (c, next) => {
    const denied = authorizeMachine(c);
    if (denied) return denied;
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.get('/observability/metrics', async (c) => {
    const snapshot = snapshotMetrics();
    return c.json({
      ...snapshot,
      service: 'nevadots',
      health: getObservabilityHealth(),
      system: await systemMetrics(),
    });
  });
  app.get('/observability/errors', (c) => queryEvents(c, true));
  app.get('/observability/events', (c) => queryEvents(c, false));
  return app;
}

export async function prometheusMetricsHandler(c: Context): Promise<Response> {
  const denied = authorizeMachine(c);
  if (denied) return denied;
  c.header('Cache-Control', 'no-store');
  return c.text(formatPrometheus(), 200, {
    'content-type': 'text/plain; version=0.0.4; charset=utf-8',
  });
}

/** Vide les buckets de rate-limit (tests). */
export function resetObservabilityRateLimit(): void {
  rateBuckets.clear();
}
