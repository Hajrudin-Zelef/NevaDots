import { expect, it } from 'vitest';
import {
  AVATAR_ASSET_VERSION,
  AVATAR_FILES,
  AVATAR_IDS,
  AVATAR_QUALITY_FPS,
  AVATAR_QUALITY_SETTINGS,
  DEFAULT_AVATAR,
  DEFAULT_AVATAR_QUALITY,
  DEFAULT_AVATAR_QUALITY_SETTING,
  PROTECTED_AVATARS,
  avatarPoster,
  avatarSrc,
  avatarStateCandidates,
  avatarStateFiles,
  avatarStateSrc,
  hasValidateOverlay,
  isAvatarVideo,
  isProtectedAvatar,
} from '../src/shared/avatars';

/** Expected cache-busted URL for a file under public/dots. */
const u = (file: string) => `/dots/${file}?v=${AVATAR_ASSET_VERSION}`;

it('exposes only the three NevaDots Dots and the three kept classics', () => {
  expect(AVATAR_IDS).toEqual([
    'sam',
    'aline',
    'leo',
    'mint',
    'orange',
    'purple',
  ]);
  // retired avatars are gone
  expect(AVATAR_IDS).not.toContain('blue');
  expect(AVATAR_IDS).not.toContain('pink');
  expect(AVATAR_IDS).not.toContain('green');
  expect(AVATAR_IDS).not.toContain('robot');
  expect(AVATAR_IDS).not.toContain('robot-blue');
});

it('defaults to the main Dot "leo" and to the standard animation tier', () => {
  expect(DEFAULT_AVATAR).toBe('leo');
  expect(AVATAR_IDS).toContain(DEFAULT_AVATAR);
  expect(DEFAULT_AVATAR_QUALITY).toBe('standard');
  expect(DEFAULT_AVATAR_QUALITY_SETTING).toBe('auto');
  expect(AVATAR_QUALITY_SETTINGS).toEqual(['auto', 'low', 'standard', 'high']);
  expect(AVATAR_QUALITY_FPS).toEqual({ low: 12, standard: 15, high: 30 });
});

it('maps every id to a cache-busted file in /dots (default tier)', () => {
  for (const id of AVATAR_IDS) {
    expect(AVATAR_FILES[id]).toBeTruthy();
    // the default tier is standard; stills are unchanged
    const expected = AVATAR_FILES[id].endsWith('.webp')
      ? AVATAR_FILES[id].replace(/\.webp$/, '.15.webp')
      : AVATAR_FILES[id];
    expect(avatarSrc(id)).toBe(u(expected));
  }
});

it('groups assets under a per-family folder, tiers the animated WebP only', () => {
  expect(avatarSrc('mint')).toBe(u('classic/mint.png'));
  expect(avatarSrc('sam')).toBe(u('raven-2026/sam/idle.mp4'));
  expect(avatarSrc('leo')).toBe(u('raven-2026/leo/idle.mp4'));
  expect(avatarSrc('aline')).toBe(u('raven-2026/aline/idle.mp4'));
  // MP4 clips are served as-is for every quality tier.
  expect(avatarSrc('leo', 'high')).toBe(u('raven-2026/leo/idle.mp4'));
  expect(avatarSrc('leo', 'low')).toBe(u('raven-2026/leo/idle.mp4'));
  expect(avatarSrc('leo', 'standard')).toBe(u('raven-2026/leo/idle.mp4'));
  expect(avatarSrc('mint', 'low')).toBe(u('classic/mint.png'));
  expect(avatarSrc('mint', 'high')).toBe(u('classic/mint.png'));
});

it('recognises MP4 avatar clips', () => {
  expect(isAvatarVideo(avatarSrc('leo'))).toBe(true);
  expect(isAvatarVideo(avatarPoster('leo'))).toBe(false);
  expect(isAvatarVideo('classic/mint.png')).toBe(false);
  expect(isAvatarVideo(null)).toBe(false);
});

it('returns null for null, unknown and retired ids', () => {
  expect(avatarSrc(null)).toBeNull();
  expect(avatarSrc(undefined)).toBeNull();
  expect(avatarSrc('nope')).toBeNull();
  expect(avatarSrc('blue')).toBeNull();
  expect(avatarSrc('robot')).toBeNull();
});

it('offers the still poster avatar.webp for animated avatars, else the avatar', () => {
  expect(avatarPoster('leo')).toBe(u('raven-2026/leo/avatar.webp'));
  expect(avatarPoster('sam')).toBe(u('raven-2026/sam/avatar.webp'));
  expect(avatarPoster('aline')).toBe(u('raven-2026/aline/avatar.webp'));
  // still avatars have no poster → the still file
  expect(avatarPoster('mint')).toBe(u('classic/mint.png'));
  expect(avatarPoster(null)).toBeNull();
  expect(avatarPoster('nope')).toBeNull();
});

it('maps the Raven clips to the app mascot states (sam)', () => {
  expect(avatarStateSrc('sam', 'idle')).toBe(u('raven-2026/sam/idle.mp4'));
  expect(avatarStateSrc('sam', 'listening')).toBe(
    u('raven-2026/sam/waking.mp4'),
  );
  expect(avatarStateSrc('sam', 'thinking')).toBe(
    u('raven-2026/sam/connecting.mp4'),
  );
  expect(avatarStateSrc('sam', 'writing')).toBe(
    u('raven-2026/sam/making_something.mp4'),
  );
  expect(avatarStateSrc('sam', 'analyzing')).toBe(
    u('raven-2026/sam/waiting_for_subagents.mp4'),
  );
  expect(avatarStateSrc('sam', 'searching')).toBe(
    u('raven-2026/sam/working.mp4'),
  );
  expect(avatarStateSrc('sam', 'working')).toBe(
    u('raven-2026/sam/working.mp4'),
  );
  expect(avatarStateSrc('sam', 'complete')).toBe(
    u('raven-2026/sam/milestone_level_up.mp4'),
  );
  // MP4 clips ignore the tier suffix.
  expect(avatarStateSrc('sam', 'listening', 'high')).toBe(
    u('raven-2026/sam/waking.mp4'),
  );
  expect(avatarStateSrc('sam', 'paused')).toBeNull();
  expect(avatarStateSrc('sam', 'error')).toBeNull();
});

it('gives "leo" its Raven state clips', () => {
  expect(avatarStateCandidates('leo', 'idle')).toEqual([
    u('raven-2026/leo/idle.mp4'),
  ]);
  expect(avatarStateCandidates('leo', 'listening')).toEqual([
    u('raven-2026/leo/waking.mp4'),
  ]);
  expect(avatarStateCandidates('leo', 'listening', 'low')).toEqual([
    u('raven-2026/leo/waking.mp4'),
  ]);
  expect(avatarStateCandidates('leo', 'analyzing')).toEqual([
    u('raven-2026/leo/waiting_for_subagents.mp4'),
  ]);
  expect(avatarStateCandidates('leo', 'writing')).toEqual([
    u('raven-2026/leo/making_something.mp4'),
  ]);
  expect(avatarStateCandidates('leo', 'working')).toEqual([
    u('raven-2026/leo/working.mp4'),
  ]);
  expect(avatarStateCandidates('leo', 'complete')).toEqual([
    u('raven-2026/leo/milestone_level_up.mp4'),
  ]);
  expect(avatarStateCandidates('leo', 'paused')).toEqual([]);
  expect(avatarStateSrc('leo', 'listening')).toBe(
    u('raven-2026/leo/waking.mp4'),
  );
});

it('has no state clips for still avatars, and animates aline', () => {
  expect(avatarStateSrc('mint', 'listening')).toBeNull();
  expect(avatarStateSrc('mint', 'working')).toBeNull();
  expect(avatarStateCandidates('mint', 'listening')).toEqual([]);
  expect(avatarStateSrc(null, 'listening')).toBeNull();
  expect(avatarStateSrc('aline', 'working')).toBe(
    u('raven-2026/aline/working.mp4'),
  );
});

it('flags which avatars draw the completion "Valider" badge', () => {
  expect(hasValidateOverlay('sam')).toBe(true);
  expect(hasValidateOverlay('leo')).toBe(true);
  expect(hasValidateOverlay('aline')).toBe(true);
  expect(hasValidateOverlay('mint')).toBe(false);
  expect(hasValidateOverlay(null)).toBe(false);
});

it('protects only the NevaDots avatars against right-click / drag', () => {
  expect(PROTECTED_AVATARS).toEqual(['leo', 'sam', 'aline']);
  expect(isProtectedAvatar('leo')).toBe(true);
  expect(isProtectedAvatar('sam')).toBe(true);
  expect(isProtectedAvatar('aline')).toBe(true);
  // static classics stay unhindered
  expect(isProtectedAvatar('mint')).toBe(false);
  expect(isProtectedAvatar('orange')).toBe(false);
  expect(isProtectedAvatar('purple')).toBe(false);
  expect(isProtectedAvatar(null)).toBe(false);
  expect(isProtectedAvatar(undefined)).toBe(false);
});

it('lists every state clip of an avatar for preloading', () => {
  expect(avatarStateFiles('sam')).toContain(u('raven-2026/sam/waking.mp4'));
  expect(avatarStateFiles('sam')).toContain(u('raven-2026/sam/working.mp4'));
  expect(avatarStateFiles('leo')).toContain(
    u('raven-2026/leo/making_something.mp4'),
  );
  expect(avatarStateFiles('leo', 'high')).toContain(
    u('raven-2026/leo/connecting.mp4'),
  );
  expect(avatarStateFiles('aline')).toContain(
    u('raven-2026/aline/milestone_level_up.mp4'),
  );
  expect(avatarStateFiles('mint')).toEqual([]);
  expect(avatarStateFiles(undefined)).toEqual([]);
});
