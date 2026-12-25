import type { RawData } from 'ws';
import type {
  ScreencastPolicy,
  ScreencastTier,
} from '../shared/browser-stream.js';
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

/** Acquittement d'affichage envoyé par le client (`{type:'frame-ack', seq?}`). */
export function parseFrameAck(
  data: RawData,
  binary: boolean,
): { seq?: number } | null {
  if (binary) return null;
  const text = rawText(data).trim();
  if (!text.startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    observeCaught('computer-stream', 'parseFrameAck', error);
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const ack = parsed as { type?: unknown; seq?: unknown };
  if (ack.type !== 'frame-ack') return null;
  const seq =
    typeof ack.seq === 'number' && Number.isFinite(ack.seq)
      ? ack.seq
      : undefined;
  return { seq };
}

export function isFrameAck(data: RawData, binary: boolean): boolean {
  return parseFrameAck(data, binary) !== null;
}

export interface TierControllerOptions {
  levels: readonly ScreencastTier[];
  initialLevel?: number;
  now?: () => number;
  /** Fenêtre d'observation avant de monter ou descendre d'un palier. */
  windowMs?: number;
  /** Nombre minimal d'acks rapides dans la fenêtre pour monter. */
  minAcksForUpgrade?: number;
  /** Ack ≤ ce seuil = rapide (compte pour une montée). */
  upgradeBelowMs?: number;
  /** Ack > ce seuil = lent (provoque une descente à l'évaluation). */
  downgradeAboveMs?: number;
  /** Ack ≥ ce seuil = descente immédiate. */
  immediateDowngradeMs?: number;
}

/** Adapte le palier de qualité au débit réel mesuré par les acquittements. */
export class TierController {
  private readonly levels: readonly ScreencastTier[];
  private level: number;
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly minAcksForUpgrade: number;
  private readonly upgradeBelowMs: number;
  private readonly downgradeAboveMs: number;
  private readonly immediateDowngradeMs: number;
  private windowStart: number;
  private acks = 0;
  private fast = 0;
  private slow = 0;

  constructor(options: TierControllerOptions) {
    if (options.levels.length === 0)
      throw new Error('TierController requires at least one level.');
    this.levels = options.levels;
    const initial = options.initialLevel ?? 0;
    this.level = Math.min(
      this.levels.length - 1,
      Math.max(0, Math.floor(initial)),
    );
    this.now = options.now ?? Date.now;
    this.windowMs = options.windowMs ?? 1500;
    this.minAcksForUpgrade = options.minAcksForUpgrade ?? 3;
    this.upgradeBelowMs = options.upgradeBelowMs ?? 250;
    this.downgradeAboveMs = options.downgradeAboveMs ?? 450;
    this.immediateDowngradeMs = options.immediateDowngradeMs ?? 900;
    this.windowStart = this.now();
  }

  levelIndex(): number {
    return this.level;
  }

  current(): ScreencastTier {
    return this.levels[this.level]!;
  }

  recordAck(latencyMs: number): void {
    const now = this.now();
    this.acks += 1;
    if (latencyMs <= this.upgradeBelowMs) this.fast += 1;
    if (latencyMs >= this.immediateDowngradeMs) {
      this.downgrade();
      this.reset(now);
      return;
    }
    if (latencyMs > this.downgradeAboveMs) this.slow += 1;
    if (now - this.windowStart < this.windowMs) return;
    if (this.slow > 0) this.downgrade();
    else if (this.acks >= this.minAcksForUpgrade && this.fast === this.acks)
      this.upgrade();
    this.reset(now);
  }

  recordTimeout(): void {
    this.downgrade();
    this.reset(this.now());
  }

  recordBackpressure(): void {
    this.downgrade();
    this.reset(this.now());
  }

  private downgrade(): void {
    if (this.level > 0) this.level -= 1;
  }

  private upgrade(): void {
    if (this.level < this.levels.length - 1) this.level += 1;
  }

  private reset(now: number): void {
    this.windowStart = now;
    this.acks = 0;
    this.fast = 0;
    this.slow = 0;
  }
}

export interface FrameSendMeta {
  seq: number;
  tier: ScreencastTier;
}

export interface FramePacerOptions {
  controller: TierController;
  policy: ScreencastPolicy;
  /** Si vrai, au plus une trame en vol tant que le client n'a pas acquitté. */
  requireAck: boolean;
  isOpen: () => boolean;
  bufferedBytes: () => number;
  now?: () => number;
}

/**
 * Cadenceur « dernière trame seulement » : borne la fréquence selon le palier
 * adaptatif, attend l'acquittement séquencé du client (avec délai de secours),
 * sérialise les envois asynchrones (compression) et saute les trames
 * intermédiaires dès que le client est en retard.
 */
export class FramePacer<T> {
  private latest: T | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private inFlightSeq: number | null = null;
  private sending = false;
  private lastSent = -Infinity;
  private sentAt = 0;
  private nextSeq = 1;
  private lastBackpressureAt = -Infinity;
  private stopped = false;
  private readonly now: () => number;

  constructor(
    private readonly send: (
      frame: T,
      meta: FrameSendMeta,
    ) => void | Promise<void>,
    private readonly options: FramePacerOptions,
  ) {
    this.now = options.now ?? Date.now;
  }

  push(frame: T): void {
    if (this.stopped) return;
    this.latest = frame;
    this.pump();
  }

  ack(seq?: number): void {
    if (this.stopped || !this.inFlight) return;
    if (seq !== undefined && seq !== this.inFlightSeq) return;
    const latency = Math.max(0, this.now() - this.sentAt);
    this.inFlight = false;
    this.inFlightSeq = null;
    if (this.ackTimer) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    this.options.controller.recordAck(latency);
    this.pump();
  }

  stop(): void {
    this.stopped = true;
    this.latest = null;
    this.inFlight = false;
    this.inFlightSeq = null;
    this.sending = false;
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
    if (
      this.stopped ||
      this.timer ||
      this.sending ||
      this.inFlight ||
      this.latest === null
    )
      return;
    if (!this.options.isOpen()) {
      this.latest = null;
      return;
    }
    const now = this.now();
    const tier = this.options.controller.current();
    const wait = Math.max(0, this.lastSent + tier.minIntervalMs - now);
    if (wait > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, wait);
      return;
    }
    if (this.options.bufferedBytes() > this.options.policy.maxBufferedBytes) {
      // Client en retard : garder seulement la dernière trame, réessayer.
      if (now - this.lastBackpressureAt >= 1000) {
        this.lastBackpressureAt = now;
        this.options.controller.recordBackpressure();
      }
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, 100);
      return;
    }
    const frame = this.latest;
    this.latest = null;
    const seq = this.nextSeq++;
    this.lastSent = now;
    let result: void | Promise<void>;
    try {
      result = this.send(frame, { seq, tier });
    } catch (error) {
      observeCaught('computer-stream', 'framePacerSend', error);
      result = undefined;
    }
    if (result && typeof (result as Promise<void>).then === 'function') {
      this.sending = true;
      void Promise.resolve(result)
        .catch((error) => {
          observeCaught('computer-stream', 'framePacerSend', error);
        })
        .finally(() => {
          this.sending = false;
          if (!this.stopped) this.afterSend(seq);
        });
      return;
    }
    this.afterSend(seq);
  }

  private afterSend(seq: number): void {
    if (this.stopped) return;
    this.sentAt = this.now();
    if (this.options.requireAck) {
      this.inFlight = true;
      this.inFlightSeq = seq;
      if (this.ackTimer) clearTimeout(this.ackTimer);
      this.ackTimer = setTimeout(() => {
        this.ackTimer = null;
        if (this.stopped) return;
        this.inFlight = false;
        this.inFlightSeq = null;
        this.options.controller.recordTimeout();
        this.pump();
      }, this.options.policy.ackTimeoutMs);
      return;
    }
    this.pump();
  }
}
