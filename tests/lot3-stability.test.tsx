import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createLatestOnlyQueue,
  reconnectDelay,
} from '../src/client/browser-frames';
import { RunStats } from '../src/client/RunClock';
import { ChatTranscript } from '../src/client/ChatTranscript';

describe('écran navigateur (lot 3)', () => {
  it('reconnexion à délai croissant, plafonnée à 15 s', () => {
    expect([0, 1, 2, 3, 4, 10].map(reconnectDelay)).toEqual([
      1000, 2000, 4000, 8000, 15000, 15000,
    ]);
  });

  it('ne traite que la dernière image quand le décodage est en retard', async () => {
    const done: number[] = [];
    const releases: Array<() => void> = [];
    const queue = createLatestOnlyQueue<number>(
      (frame) =>
        new Promise<void>((resolve) => {
          done.push(frame);
          releases.push(resolve);
        }),
    );
    queue.push(1);
    queue.push(2);
    queue.push(3);
    queue.push(4);
    expect(done).toEqual([1]);
    releases[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 2 et 3 sont jetées : seule la plus récente est décodée ensuite.
    expect(done).toEqual([1, 4]);
    releases[1]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toEqual([1, 4]);
  });

  it('une image qui échoue ne bloque pas la suivante', async () => {
    const done: number[] = [];
    const queue = createLatestOnlyQueue<number>(async (frame) => {
      done.push(frame);
      if (frame === 1) throw new Error('illisible');
    });
    queue.push(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    queue.push(2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toEqual([1, 2]);
  });
});

describe('minuteur isolé (lot 3)', () => {
  it('affiche la durée et le débit seulement pendant un tour', () => {
    const live = renderToStaticMarkup(
      <RunStats running content={'x'.repeat(40)} />,
    );
    expect(live).toContain('⏱ 0s');
    expect(live).toContain('~10 tok');
    expect(
      renderToStaticMarkup(<RunStats running={false} content="abc" />),
    ).toBe('');
  });

  it('le transcript est mémoïsé (une frappe dans le composer ne le recalcule plus)', () => {
    expect((ChatTranscript as unknown as { $$typeof: symbol }).$$typeof).toBe(
      Symbol.for('react.memo'),
    );
  });
});
