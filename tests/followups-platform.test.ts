import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { Platform } from '../src/server/platform.js';
import { followUpsEnabledFromEnv } from '../src/server/platform-config.js';
import { FollowUpScheduler } from '../src/server/follow-ups.js';

const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function makePlatform(followUpsEnabled?: boolean) {
  const store = new Store(':memory:').forUser('owner');
  const workspace = new WorkspaceStore(':memory:', 'owner');
  workspace.ensureSeed();
  const platform = new Platform(store, workspace, {
    apiKey: 'fixture',
    model: 'fixture-model',
    baseUrl: 'https://unused.invalid/v1',
    runtimeUrl: '',
    voiceName: 'marin',
    slackUsers: [],
    ...(followUpsEnabled === undefined ? {} : { followUpsEnabled }),
  });
  closers.push(
    () => store.close(),
    () => workspace.close(),
    () => platform.stop(),
  );
  return { platform, store, workspace };
}

describe('FOLLOWUPS_ENABLED et câblage plateforme', () => {
  it('lit FOLLOWUPS_ENABLED : activé par défaut, coupé sur 0/false/off', () => {
    expect(followUpsEnabledFromEnv({})).toBe(true);
    expect(followUpsEnabledFromEnv({ FOLLOWUPS_ENABLED: '' })).toBe(true);
    expect(followUpsEnabledFromEnv({ FOLLOWUPS_ENABLED: '1' })).toBe(true);
    expect(followUpsEnabledFromEnv({ FOLLOWUPS_ENABLED: 'true' })).toBe(true);
    for (const value of ['0', 'false', 'off', ' OFF ', 'False']) {
      expect(followUpsEnabledFromEnv({ FOLLOWUPS_ENABLED: value }), value).toBe(
        false,
      );
    }
  });

  it('Platform ne crée le scheduler que si followUpsEnabled === true et le ferme dans stop()', async () => {
    const absent = makePlatform();
    expect(absent.platform.followUps).toBeUndefined();
    const disabled = makePlatform(false);
    expect(disabled.platform.followUps).toBeUndefined();
    const enabled = makePlatform(true);
    expect(enabled.platform.followUps).toBeInstanceOf(FollowUpScheduler);
    await enabled.platform.stop();
    const fetchImpl = vi.fn();
    enabled.platform.followUps!.schedule({
      dotName: 'LEO',
      userText: 'u'.repeat(120),
      assistantText: 'a'.repeat(120),
      model: 'm',
      baseUrl: 'https://aux.invalid/v1',
      apiKey: 'k',
      key: 'thread-closed',
      fetchImpl: fetchImpl as never,
      onResult: vi.fn(),
    });
    await enabled.platform.followUps!.waitForIdle();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
