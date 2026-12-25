/**
 * Single source of truth for Dot avatars, shared by client and server.
 *
 * The avatar stored on a Dot is a bare id (see `Dot.avatar`). The extension
 * lives here, so an avatar may be a still PNG or an animated WebP. Server code
 * imports this file with a `.js` suffix (node16 build); client code may omit it.
 *
 * Assets are grouped by family under `public/dots/` (served at `/dots/<path>`):
 *   classic/      the remaining still PNG avatars (mint, orange, purple)
 *   raven-2026/   Raven 2026 art (bleu → leo, vert → sam, roseRose → aline):
 *                 `avatar.webp` poster + 7 MP4 state clips, served as-is.
 *
 * Animated clips ship in three fps tiers (see `AvatarQuality`): the base
 * `<state>.webp` is "high", `<state>.15.webp` "standard" and `<state>.12.webp`
 * "low". MP4 clips are not tiered (the same file is served for every tier).
 * Each animated avatar also has a still poster used as an instant placeholder
 * while the clip loads.
 */
export const AVATAR_IDS = [
  'sam',
  'aline',
  'leo',
  'mint',
  'orange',
  'purple',
] as const;

export type AvatarId = (typeof AVATAR_IDS)[number];

/** The avatar shown when a Dot has none (or an unknown/retired id). */
export const DEFAULT_AVATAR: AvatarId = 'leo';

/**
 * Bump this whenever a file under `public/dots/` changes. Avatar URLs carry it
 * as a query so the browser (which caches `/dots/` for a day) fetches the new
 * art instead of a stale copy.
 */
export const AVATAR_ASSET_VERSION = '12';

/** Concrete animation tiers, cheapest first. */
export type AvatarQuality = 'low' | 'standard' | 'high';

/** The user's stored preference: a concrete tier, or automatic selection. */
export type AvatarQualitySetting = 'auto' | AvatarQuality;

export const AVATAR_QUALITY_SETTINGS: readonly AvatarQualitySetting[] = [
  'auto',
  'low',
  'standard',
  'high',
];

/** Default preference (auto-adapts to the connection/device). */
export const DEFAULT_AVATAR_QUALITY_SETTING: AvatarQualitySetting = 'auto';

/** Tier used when nothing else is known (no Network/Device API, etc.). */
export const DEFAULT_AVATAR_QUALITY: AvatarQuality = 'standard';

/** fps of each tier (the file suffix used for non-high tiers). */
export const AVATAR_QUALITY_FPS: Record<AvatarQuality, number> = {
  low: 12,
  standard: 15,
  high: 30,
};

/** File name for a clip at a given tier (high keeps the bare name). */
function tierFile(file: string, quality: AvatarQuality): string {
  if (quality === 'high' || !file.endsWith('.webp')) return file;
  return file.replace(/\.webp$/, `.${AVATAR_QUALITY_FPS[quality]}.webp`);
}

/** URL of a file under `public/dots/`, cache-busted. */
function dotUrl(file: string): string {
  return `/dots/${file}?v=${AVATAR_ASSET_VERSION}`;
}

/** Whether an avatar URL points at a video clip (MP4 served as-is). */
export function isAvatarVideo(url: string | null | undefined): boolean {
  return typeof url === 'string' && /\.mp4(?:$|[?#])/i.test(url);
}

/** Still poster (instant placeholder) for the animated avatars. */
const AVATAR_POSTER_FILES: Partial<Record<AvatarId, string>> = {
  sam: 'raven-2026/sam/avatar.webp',
  leo: 'raven-2026/leo/avatar.webp',
  aline: 'raven-2026/aline/avatar.webp',
};

/** id → file under `public/dots/` (served at `/dots/<file>`). */
export const AVATAR_FILES: Record<AvatarId, string> = {
  mint: 'classic/mint.png',
  orange: 'classic/orange.png',
  purple: 'classic/purple.png',
  sam: 'raven-2026/sam/idle.mp4',
  leo: 'raven-2026/leo/idle.mp4',
  aline: 'raven-2026/aline/idle.mp4',
};

/** Directory of an avatar's assets under `public/dots/`. */
function avatarDir(id: AvatarId): string {
  return AVATAR_FILES[id].replace(/\/[^/]+$/, '');
}

/** Public URL for an avatar id at a tier, or `null` when the id is unknown. */
export function avatarSrc(
  id: string | null | undefined,
  quality: AvatarQuality = DEFAULT_AVATAR_QUALITY,
): string | null {
  if (!id || !(id in AVATAR_FILES)) return null;
  return dotUrl(tierFile(AVATAR_FILES[id as AvatarId], quality));
}

/**
 * Small still used as a thumbnail (pickers) and as an instant placeholder while
 * an animated clip loads. Falls back to the avatar itself for still avatars.
 */
export function avatarPoster(
  id: string | null | undefined,
  quality: AvatarQuality = DEFAULT_AVATAR_QUALITY,
): string | null {
  if (!id || !(id in AVATAR_FILES)) return null;
  const avatarId = id as AvatarId;
  const animated = !!AVATAR_STATE_FILES[avatarId];
  if (!animated) return avatarSrc(id, quality);
  const poster =
    AVATAR_POSTER_FILES[avatarId] ?? `${avatarDir(avatarId)}/poster.webp`;
  return dotUrl(poster);
}

/**
 * Optional per-state animation clips, keyed by the app's mascot state. A value
 * is either one file or several interchangeable variants; the client picks one
 * at random on each state entry (see `Mascot.tsx`). Missing states fall back to
 * the base file (see `avatarStateCandidates`). Files live under `public/dots/`.
 */
/**
 * Raven 2026 state clips (7 MP4 per colour variant, served as-is; no tier
 * suffixes, `tierFile` leaves `.mp4` untouched). Keys are the mascot's real
 * states:
 *   idle                 → ne fait rien, attend
 *   waking               → se réveille / démarre
 *   connecting           → début de tour, connexion au modèle
 *   working              → travaille sur la demande
 *   making_something     → crée un fichier, une image, une archive, une page…
 *   waiting_for_subagents → attend un travail d'arrière-plan (RÉSERVÉ : aucun
 *                           déclencheur tant que ce volet n'est pas développé)
 *   milestone_level_up   → tâche réussie / terminée (célébration)
 * Aucun clip `listening` : la voix retombe sur le clip de base (`idle.mp4`).
 * `paused`/`error` restent absents et retombent aussi sur le clip de base.
 */
function ravenStateFiles(dir: string): Record<string, string> {
  return {
    idle: `${dir}/idle.mp4`,
    waking: `${dir}/waking.mp4`,
    connecting: `${dir}/connecting.mp4`,
    working: `${dir}/working.mp4`,
    making_something: `${dir}/making_something.mp4`,
    waiting_for_subagents: `${dir}/waiting_for_subagents.mp4`,
    milestone_level_up: `${dir}/milestone_level_up.mp4`,
  };
}

export const AVATAR_STATE_FILES: Partial<
  Record<AvatarId, Record<string, string | string[]>>
> = {
  sam: ravenStateFiles('raven-2026/sam'),
  leo: ravenStateFiles('raven-2026/leo'),
  aline: ravenStateFiles('raven-2026/aline'),
};

/**
 * Avatars that show a green "Valider" badge on top when the mascot finishes.
 * Vide désormais : les clips Raven ont leur propre célébration
 * (`milestone_level_up.mp4`).
 */
export const AVATAR_VALIDATE_OVERLAY: readonly AvatarId[] = [];

/** Whether an avatar draws the completion "Valider" badge. */
export function hasValidateOverlay(id: string | null | undefined): boolean {
  return !!id && (AVATAR_VALIDATE_OVERLAY as readonly string[]).includes(id);
}

/**
 * NevaDots avatars are the owner's private art: the client blocks the browser
 * context menu ("Save image as…") and drag on them. The static classics
 * (mint/orange/purple) stay unhindered.
 */
export const PROTECTED_AVATARS: readonly AvatarId[] = ['leo', 'sam', 'aline'];

/** Whether an avatar is protected against right-click / drag. */
export function isProtectedAvatar(id: string | null | undefined): boolean {
  return !!id && (PROTECTED_AVATARS as readonly string[]).includes(id);
}

/** Every clip URL declared for an avatar state at a tier (one per variant). */
export function avatarStateCandidates(
  id: string | null | undefined,
  state: string,
  quality: AvatarQuality = DEFAULT_AVATAR_QUALITY,
): string[] {
  if (!id) return [];
  const file = AVATAR_STATE_FILES[id as AvatarId]?.[state];
  if (!file) return [];
  return (Array.isArray(file) ? file : [file]).map((f) =>
    dotUrl(tierFile(f, quality)),
  );
}

/** First declared clip URL for a state, or `null` to fall back to the base. */
export function avatarStateSrc(
  id: string | null | undefined,
  state: string,
  quality: AvatarQuality = DEFAULT_AVATAR_QUALITY,
): string | null {
  return avatarStateCandidates(id, state, quality)[0] ?? null;
}

/** Every state-clip URL declared for an avatar at a tier (for preloading). */
export function avatarStateFiles(
  id: string | null | undefined,
  quality: AvatarQuality = DEFAULT_AVATAR_QUALITY,
): string[] {
  if (!id) return [];
  const map = AVATAR_STATE_FILES[id as AvatarId];
  if (!map) return [];
  return Object.values(map)
    .flatMap((file) => (Array.isArray(file) ? file : [file]))
    .map((f) => dotUrl(tierFile(f, quality)));
}
