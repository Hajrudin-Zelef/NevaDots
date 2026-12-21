/**
 * Structured, secret-safe logging primitives for NevaDots.
 *
 * Every log line is a single JSON object on stdout/stderr (captured by
 * systemd/journald in production). Values are redacted before they reach
 * the sink or the observability event store: API keys, bearer tokens,
 * cookies, passwords, query tokens and user content must never leak.
 */

export type StructuredLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type StructuredLogWriter = (
  level: StructuredLogLevel,
  line: string,
) => void;

const SENSITIVE_KEY_RE =
  /(?:^|[_-])(?:api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|secret|client[_-]?secret|password|passwd|authorization|cookie|set[_-]?cookie|credential|prompt|prompts|messages|content|body|email|username)(?:$|[_-])/i;

const TOKEN_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [
    /\b(?:sk|pk|fai|ws|ghp|gho|github_pat|xox[bp]?|AKIA)[_-][A-Za-z0-9_-]{6,}\b/gi,
    '[redacted]',
  ],
  [
    /([?&](?:key|api[_-]?key|token|access_token|refresh_token|secret|password|auth)=)[^&#\s]+/gi,
    '$1[redacted]',
  ],
  [
    /\b(API[_-]?KEY|TOKEN|SECRET|PASSWORD|AUTHORIZATION|COOKIE)\s*[:=]\s*[^\s,;]+/gi,
    '$1=[redacted]',
  ],
  [/:\/\/[^/@\s]+@/g, '://[redacted]@'],
];

export function redactLogText(text: string, maxLength = 500): string {
  let clean = String(text ?? '');
  for (const [pattern, replacement] of TOKEN_PATTERNS)
    clean = clean.replace(pattern, replacement);
  clean = clean.replace(/[\r\n]+/g, '\\n');
  return clean.length > maxLength
    ? `${clean.slice(0, Math.max(0, maxLength - 1))}…`
    : clean;
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

export function sanitizeLogValue(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (depth > 5) return '[truncated]';
  if (value == null) return value;
  if (typeof value === 'string') return redactLogText(value);
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol')
    return undefined;
  if (value instanceof Error) return describeError(value);
  if (typeof value !== 'object') return redactLogText(String(value));
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    const result = value
      .slice(0, 50)
      .map((entry) => sanitizeLogValue(entry, depth + 1, seen));
    return result;
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(value)) {
    if (count >= 40) break;
    count += 1;
    if (isSensitiveKey(key)) {
      out[key] = '[redacted]';
      continue;
    }
    const cleaned = sanitizeLogValue(entry, depth + 1, seen);
    if (cleaned !== undefined) out[key] = cleaned;
  }
  return out;
}

export interface ErrorSummary {
  name: string;
  code?: string;
  message: string;
}

export function describeError(error: unknown): ErrorSummary {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const summary: ErrorSummary = {
      name: error.name || 'Error',
      message: redactLogText(error.message || error.name || 'Error'),
    };
    if (typeof code === 'string' || typeof code === 'number')
      summary.code = String(code);
    return summary;
  }
  return {
    name: 'Error',
    message: redactLogText(
      typeof error === 'string' ? error : String(error ?? 'Unknown error'),
    ),
  };
}

let structuredLogWriter: StructuredLogWriter | undefined;

/** Test/embedding hook; `undefined` restores the stdout/stderr sink. */
export function setStructuredLogWriter(
  writer: StructuredLogWriter | undefined,
): void {
  structuredLogWriter = writer;
}

export function emitStructuredLog(
  level: StructuredLogLevel,
  record: Record<string, unknown>,
): void {
  let line: string;
  try {
    line = JSON.stringify({
      ts: new Date().toISOString(),
      service: 'nevadots',
      level,
      ...record,
    });
  } catch {
    line = JSON.stringify({
      ts: new Date().toISOString(),
      service: 'nevadots',
      level,
      component: 'logger',
      event: 'serialize_failed',
    });
  }
  if (structuredLogWriter) {
    structuredLogWriter(level, line);
    return;
  }
  // Les tests n'ont pas besoin de polluer stdout ; la production écrit tout.
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
  const sink =
    level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : level === 'debug'
          ? console.debug
          : console.info;
  sink.call(console, line);
}
