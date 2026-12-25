import { describe, expect, it, vi } from 'vitest';
import {
  FramePacer,
  TierController,
  isFrameAck,
  parseFrameAck,
  parseUpstreamFrame,
} from '../src/server/computer-stream-frames';
import {
  screencastPolicy,
  screencastTiers,
} from '../src/shared/browser-stream';

describe('trames du screencast', () => {
  it('reconnaît une trame JSON OpenBot et ignore le reste', () => {
    const raw = Buffer.from(
      JSON.stringify({
        type: 'frame',
        data: '/9j/AAAA',
        width: 1280,
        height: 800,
      }),
    );
    expect(parseUpstreamFrame(raw, false)).toMatchObject({
      width: 1280,
      height: 800,
      base64: '/9j/AAAA',
    });
    expect(parseUpstreamFrame(raw, true)).toBeNull();
    expect(
      parseUpstreamFrame(
        Buffer.from(JSON.stringify({ type: 'error', error: 'x' })),
        false,
      ),
    ).toBeNull();
    expect(parseUpstreamFrame(Buffer.from('pas du json'), false)).toBeNull();
    expect(
      parseUpstreamFrame(
        Buffer.from(JSON.stringify({ type: 'frame', data: '' })),
        false,
      ),
    ).toBeNull();
  });

  it('reconnaît l’acquittement client avec ou sans séquence', () => {
    expect(parseFrameAck(Buffer.from('{"type":"frame-ack"}'), false)).toEqual({
      seq: undefined,
    });
    expect(
      parseFrameAck(Buffer.from('{"type":"frame-ack","seq":4}'), false),
    ).toEqual({ seq: 4 });
    expect(parseFrameAck(Buffer.from('{"type":"frame-ack"}'), true)).toBeNull();
    expect(parseFrameAck(Buffer.from('{"type":"mouse"}'), false)).toBeNull();
    expect(parseFrameAck(Buffer.from('x'), false)).toBeNull();
    expect(isFrameAck(Buffer.from('{"type":"frame-ack"}'), false)).toBe(true);
  });
});

describe('TierController', () => {
  it('descend immédiatement sur un acquittement très lent', () => {
    vi.useFakeTimers();
    try {
      const controller = new TierController({
        levels: screencastTiers('mobile'),
        initialLevel: 2,
      });
      controller.recordAck(1000);
      expect(controller.levelIndex()).toBe(1);
      controller.recordAck(1000);
      expect(controller.levelIndex()).toBe(0);
      controller.recordAck(1000);
      expect(controller.levelIndex()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('descend après une fenêtre avec un ack lent, remonte après des acks rapides stables', () => {
    vi.useFakeTimers();
    try {
      const controller = new TierController({
        levels: screencastTiers('mobile'),
        initialLevel: 1,
        windowMs: 1000,
        minAcksForUpgrade: 3,
      });
      controller.recordAck(600);
      expect(controller.levelIndex()).toBe(1);
      vi.advanceTimersByTime(1000);
      controller.recordAck(600);
      expect(controller.levelIndex()).toBe(0);
      // 3 acquittements rapides dans la fenêtre : remonte d'un palier.
      controller.recordAck(100);
      controller.recordAck(120);
      controller.recordAck(150);
      vi.advanceTimersByTime(1000);
      controller.recordAck(120);
      expect(controller.levelIndex()).toBe(1);
      // Un seul ack rapide ne suffit pas à remonter.
      vi.advanceTimersByTime(1000);
      controller.recordAck(120);
      expect(controller.levelIndex()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('descend sur timeout et sur saturation du tampon', () => {
    vi.useFakeTimers();
    try {
      const controller = new TierController({
        levels: screencastTiers('standard'),
        initialLevel: 2,
      });
      controller.recordTimeout();
      expect(controller.levelIndex()).toBe(1);
      controller.recordBackpressure();
      expect(controller.levelIndex()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('FramePacer', () => {
  it('envoie tout de suite puis ne garde que la dernière trame au rythme du palier', () => {
    vi.useFakeTimers();
    try {
      const sent: Array<{ id: number; seq: number; level: number }> = [];
      const levels = screencastTiers('standard');
      const controller = new TierController({ levels, initialLevel: 2 });
      const pacer = new FramePacer<{ id: number }>(
        (f, meta) => {
          sent.push({
            id: f.id,
            seq: meta.seq,
            level: controller.levelIndex(),
          });
        },
        {
          controller,
          policy: screencastPolicy('standard'),
          requireAck: false,
          isOpen: () => true,
          bufferedBytes: () => 0,
        },
      );
      pacer.push({ id: 1 });
      pacer.push({ id: 2 });
      pacer.push({ id: 3 });
      expect(sent).toEqual([{ id: 1, seq: 1, level: 2 }]);
      vi.advanceTimersByTime(100);
      expect(sent).toEqual([
        { id: 1, seq: 1, level: 2 },
        { id: 3, seq: 2, level: 2 },
      ]);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('attend l’acquittement séquencé et ignore les acquittements périmés', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      const controller = new TierController({
        levels: screencastTiers('mobile'),
        initialLevel: 1,
      });
      const pacer = new FramePacer<number>(
        (id, meta) => {
          sent.push(id);
          return void meta;
        },
        {
          controller,
          policy: screencastPolicy('mobile'),
          requireAck: true,
          isOpen: () => true,
          bufferedBytes: () => 0,
        },
      );
      pacer.push(1);
      expect(sent).toEqual([1]);
      pacer.push(2);
      pacer.push(3);
      vi.advanceTimersByTime(500);
      expect(sent).toEqual([1]);
      pacer.ack(99);
      expect(sent).toEqual([1]);
      pacer.ack(1);
      expect(sent).toEqual([1, 3]);
      pacer.ack(1);
      expect(sent).toEqual([1, 3]);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('débloque après le délai d’ack si le client ne répond plus, et descend de palier', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      const controller = new TierController({
        levels: screencastTiers('mobile'),
        initialLevel: 1,
      });
      const pacer = new FramePacer<number>(
        (id) => {
          sent.push(id);
        },
        {
          controller,
          policy: screencastPolicy('mobile'),
          requireAck: true,
          isOpen: () => true,
          bufferedBytes: () => 0,
        },
      );
      pacer.push(1);
      pacer.push(2);
      vi.advanceTimersByTime(screencastPolicy('mobile').ackTimeoutMs - 1);
      expect(sent).toEqual([1]);
      vi.advanceTimersByTime(1);
      expect(sent).toEqual([1, 2]);
      expect(controller.levelIndex()).toBe(0);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retient la dernière trame quand le tampon client est saturé et descend de palier', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      let buffered = 0;
      const controller = new TierController({
        levels: screencastTiers('mobile'),
        initialLevel: 2,
      });
      const pacer = new FramePacer<number>(
        (id) => {
          sent.push(id);
        },
        {
          controller,
          policy: screencastPolicy('mobile'),
          requireAck: false,
          isOpen: () => true,
          bufferedBytes: () => buffered,
        },
      );
      buffered = 500_000;
      pacer.push(1);
      expect(sent).toEqual([]);
      expect(controller.levelIndex()).toBe(1);
      vi.advanceTimersByTime(400);
      expect(sent).toEqual([]);
      buffered = 0;
      pacer.push(3);
      vi.advanceTimersByTime(250);
      expect(sent).toEqual([3]);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sérialise un envoi asynchrone : pas de chevauchement, la dernière trame attend', async () => {
    vi.useFakeTimers();
    try {
      const started: number[] = [];
      const finished: number[] = [];
      let release!: () => void;
      const controller = new TierController({
        levels: screencastTiers('mobile'),
        initialLevel: 1,
      });
      const pacer = new FramePacer<number>(
        (id) => {
          started.push(id);
          return new Promise<void>((resolve) => {
            if (id === 1) release = resolve;
            else resolve();
          });
        },
        {
          controller,
          policy: screencastPolicy('mobile'),
          requireAck: false,
          isOpen: () => true,
          bufferedBytes: () => 0,
        },
      );
      pacer.push(1);
      pacer.push(2);
      pacer.push(3);
      expect(started).toEqual([1]);
      release();
      await Promise.resolve();
      await Promise.resolve();
      finished.push(1);
      // L'intervalle du palier mobile (167 ms) s'applique avant la trame 3.
      expect(started).toEqual([1]);
      vi.advanceTimersByTime(200);
      expect(started).toEqual([1, 3]);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop annule les envois en attente', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      const controller = new TierController({
        levels: screencastTiers('standard'),
        initialLevel: 2,
      });
      const pacer = new FramePacer<number>(
        (id) => {
          sent.push(id);
        },
        {
          controller,
          policy: screencastPolicy('standard'),
          requireAck: false,
          isOpen: () => true,
          bufferedBytes: () => 0,
        },
      );
      pacer.push(1);
      pacer.push(2);
      pacer.stop();
      pacer.push(3);
      vi.advanceTimersByTime(500);
      expect(sent).toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });
});
