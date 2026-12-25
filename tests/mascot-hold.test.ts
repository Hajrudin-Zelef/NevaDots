import { describe, expect, it } from 'vitest';
import {
  MASCOT_HOLD_MS,
  drainMascotHold,
  enqueueMascotState,
  initialMascotHold,
} from '../src/client/useHeldMascotState';

const T = MASCOT_HOLD_MS;

describe('mascot hold', () => {
  it('keeps a held state on screen for the minimum time', () => {
    const state = initialMascotHold('connecting', 0);
    const enqueued = enqueueMascotState(state, 'working', 200);
    // Too early to switch: still connecting, working queued.
    const blocked = drainMascotHold(enqueued, 200);
    expect(blocked.shown).toBe('connecting');
    expect(blocked.queue).toEqual(['working']);
    // After the floor elapses, working takes over.
    const released = drainMascotHold(blocked, T);
    expect(released.shown).toBe('working');
    expect(released.queue).toEqual([]);
  });

  it('shows connecting then working then milestone for a fast run', () => {
    let state = initialMascotHold('connecting', 0);
    state = drainMascotHold(enqueueMascotState(state, 'working', 100), 100);
    expect(state.shown).toBe('connecting'); // floor not elapsed
    state = drainMascotHold(state, T); // working released at the floor
    expect(state.shown).toBe('working');
    state = drainMascotHold(
      enqueueMascotState(state, 'milestone_level_up', 900),
      900,
    );
    expect(state.shown).toBe('working'); // celebration queued behind work
    state = drainMascotHold(state, 900 + T);
    expect(state.shown).toBe('milestone_level_up');
  });

  it('does not let the completion flash skip working', () => {
    let state = initialMascotHold('connecting', 0);
    state = enqueueMascotState(state, 'working', 100);
    state = drainMascotHold(state, T); // working released
    expect(state.shown).toBe('working');
    state = enqueueMascotState(state, 'milestone_level_up', T + 200);
    // Celebration queues behind working; it must not preempt it.
    state = drainMascotHold(state, T + 200);
    expect(state.shown).toBe('working');
    state = drainMascotHold(state, T + 200 + T);
    expect(state.shown).toBe('milestone_level_up');
  });

  it('lets voice take over instantly and clears the queue', () => {
    let state = initialMascotHold('connecting', 0);
    state = drainMascotHold(enqueueMascotState(state, 'working', 100), 100);
    expect(state.queue).toEqual(['working']);
    state = enqueueMascotState(state, 'listening', 120);
    expect(state.shown).toBe('listening');
    expect(state.queue).toEqual([]);
  });

  it('ignores duplicate raw states', () => {
    const state = initialMascotHold('idle', 0);
    const same = enqueueMascotState(state, 'idle', 50);
    expect(same).toBe(state);
    let queued = enqueueMascotState(state, 'working', 60);
    queued = enqueueMascotState(queued, 'working', 70);
    expect(queued.queue).toEqual(['working']);
  });
});
