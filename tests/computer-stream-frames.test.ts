import { describe, expect, it, vi } from 'vitest';
import {
  FramePacer,
  isFrameAck,
  parseUpstreamFrame,
} from '../src/server/computer-stream-frames';
import { screencastPolicy } from '../src/shared/browser-stream';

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

  it('reconnaît l’acquittement client sans le confondre avec une entrée', () => {
    expect(isFrameAck(Buffer.from('{"type":"frame-ack"}'), false)).toBe(true);
    expect(isFrameAck(Buffer.from('{"type":"frame-ack"}'), true)).toBe(false);
    expect(isFrameAck(Buffer.from('{"type":"mouse"}'), false)).toBe(false);
    expect(isFrameAck(Buffer.from('x'), false)).toBe(false);
  });
});

describe('FramePacer', () => {
  it('envoie tout de suite puis ne garde que la dernière trame au rythme imposé', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      const pacer = new FramePacer<{ id: number }>((f) => sent.push(f.id), {
        policy: screencastPolicy('standard'),
        requireAck: false,
        isOpen: () => true,
        bufferedBytes: () => 0,
      });
      pacer.push({ id: 1 });
      pacer.push({ id: 2 });
      pacer.push({ id: 3 });
      expect(sent).toEqual([1]);
      vi.advanceTimersByTime(100);
      expect(sent).toEqual([1, 3]);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('attend l’acquittement du client avant d’envoyer la suite (mobile)', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      const pacer = new FramePacer<number>((id) => sent.push(id), {
        policy: screencastPolicy('mobile'),
        requireAck: true,
        isOpen: () => true,
        bufferedBytes: () => 0,
      });
      pacer.push(1);
      expect(sent).toEqual([1]);
      pacer.push(2);
      pacer.push(3);
      pacer.push(4);
      vi.advanceTimersByTime(500);
      // Pas d'ack : aucune trame intermédiaire ne part.
      expect(sent).toEqual([1]);
      pacer.ack();
      expect(sent).toEqual([1, 4]);
      pacer.ack();
      expect(sent).toEqual([1, 4]);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('débloque après le délai d’ack si le client ne répond plus', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      const pacer = new FramePacer<number>((id) => sent.push(id), {
        policy: screencastPolicy('mobile'),
        requireAck: true,
        isOpen: () => true,
        bufferedBytes: () => 0,
      });
      pacer.push(1);
      pacer.push(2);
      vi.advanceTimersByTime(screencastPolicy('mobile').ackTimeoutMs - 1);
      expect(sent).toEqual([1]);
      vi.advanceTimersByTime(1);
      expect(sent).toEqual([1, 2]);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retient la dernière trame quand le tampon client est saturé', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      let buffered = 0;
      const pacer = new FramePacer<number>((id) => sent.push(id), {
        policy: screencastPolicy('mobile'),
        requireAck: false,
        isOpen: () => true,
        bufferedBytes: () => buffered,
      });
      buffered = 500_000;
      pacer.push(1);
      pacer.push(2);
      expect(sent).toEqual([]);
      vi.advanceTimersByTime(400);
      expect(sent).toEqual([]);
      buffered = 0;
      pacer.push(3);
      vi.advanceTimersByTime(200);
      expect(sent).toEqual([3]);
      pacer.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop annule les envois en attente', () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      const pacer = new FramePacer<number>((id) => sent.push(id), {
        policy: screencastPolicy('standard'),
        requireAck: false,
        isOpen: () => true,
        bufferedBytes: () => 0,
      });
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
