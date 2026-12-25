import type { RawData } from 'ws';
import type { ScreencastPolicy } from '../shared/browser-stream.js';
import { observeCaught } from './observability.js';

export interface ParsedUpstreamFrame {
  width: number;
  height: number;
  base64: string;
  raw: RawData;
}

function rawText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/** Trame CDP d'OpenBot (`{type:'frame',data,width,height}`), sinon null. */
export function parseUpstreamFrame(
  data: RawData,
  binary: boolean,
): ParsedUpstreamFrame | null {
  if (binary) return null;
  const text = rawText(data);
  if (!text.startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    observeCaught('computer-stream', 'parseUpstreamFrame', error);
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const frame = parsed as {
    type?: unknown;
    data?: unknown;
    width?: unknown;
    height?: unknown;
  };
  if (frame.type !== 'frame' || typeof frame.data !== 'string' || !frame.data)
    return null;
  const width =
    typeof frame.width === 'number' && Number.isFinite(frame.width)
      ? frame.width
      : 0;
  const height =
    typeof frame.height === 'number' && Number.isFinite(frame.height)
      ? frame.height
      : 0;
  return { width, height, base64: frame.data, raw: data };
}

/** Acquittement d'affichage envoyé par le client (`{type:'frame-ack'}`). */
export function isFrameAck(data: RawData, binary: boolean): boolean {
  if (binary) return false;
  const text = rawText(data).trim();
  if (!text.startsWith('{')) return false;
  try {
    const parsed = JSON.parse(text) as { type?: unknown };
    return parsed?.type === 'frame-ack';
  } catch (error) {
    observeCaught('computer-stream', 'isFrameAck', error);
    return false;
  }
}

export interface FramePacerOptions {
  policy: ScreencastPolicy;
  /** Si vrai, au plus une trame en vol tant que le client n'a pas acquitté. */
  requireAck: boolean;
  isOpen: () => boolean;
  bufferedBytes: () => number;
  now?: () => number;
}

/**
 * Cadenceur « dernière trame seulement » : borne la fréquence, attend
 * l'acquittement du client (avec délai de secours) et saute les trames
 * intermédiaires dès que le client est en retard. Les trames non-image ne
 * passent pas par ici.
 */
export class FramePacer<T> {
  private latest: T | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private lastSent = -Infinity;
  private stopped = false;
  private readonly now: () => number;

  constructor(
    private readonly send: (frame: T) => void,
    private readonly options: FramePacerOptions,
  ) {
    this.now = options.now ?? Date.now;
  }

  push(frame: T): void {
    if (this.stopped) return;
    this.latest = frame;
    this.pump();
  }

  ack(): void {
    if (this.stopped || !this.inFlight) return;
    this.inFlight = false;
    if (this.ackTimer) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    this.pump();
  }

  stop(): void {
    this.stopped = true;
    this.latest = null;
    this.inFlight = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.ackTimer) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
  }

  private pump(): void {
    if (this.stopped || this.timer || this.latest === null) return;
    if (!this.options.isOpen()) {
      this.latest = null;
      return;
    }
    if (this.inFlight) return;
    const now = this.now();
    const wait = Math.max(
      0,
      this.lastSent + this.options.policy.minIntervalMs - now,
    );
    if (wait > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, wait);
      return;
    }
    if (this.options.bufferedBytes() > this.options.policy.maxBufferedBytes) {
      // Client en retard : garder seulement la dernière trame, réessayer.
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, 100);
      return;
    }
    const frame = this.latest;
    this.latest = null;
    this.lastSent = now;
    this.send(frame);
    if (this.options.requireAck) {
      this.inFlight = true;
      this.ackTimer = setTimeout(() => {
        this.ackTimer = null;
        if (this.stopped) return;
        this.inFlight = false;
        this.pump();
      }, this.options.policy.ackTimeoutMs);
    }
  }
}
