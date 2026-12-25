/**
 * Contrat partagé du screencast du navigateur du Dot.
 *
 * Le serveur relaie les trames CDP d'OpenBot vers le navigateur de
 * l'utilisateur ; sur données mobiles, la cadence, la taille et la qualité
 * des trames doivent être bornées et adaptées à la connexion réelle. Ce module
 * porte les profils, les paliers de qualité, les indices de connexion et le
 * format binaire (en-tête dimensions + séquence + JPEG) pour éviter le
 * surcoût base64 côté réseau.
 */

export type ScreencastProfile = 'standard' | 'mobile';

export interface ScreencastTier {
  /** Largeur maximale après redimensionnement ; null = trame d'origine sans réencodage. */
  maxWidth: number | null;
  /** Qualité JPEG (utilisée seulement si maxWidth n'est pas null). */
  quality: number;
  /** Intervalle minimal entre deux trames envoyées au client. */
  minIntervalMs: number;
}

export interface ScreencastPolicy {
  profile: ScreencastProfile;
  /** Au-delà, on garde seulement la dernière trame tant que le tampon client est plein. */
  maxBufferedBytes: number;
  /** Délai maximal d'attente de l'acquittement client avant de poursuivre. */
  ackTimeoutMs: number;
}

export const SCREENCAST_POLICIES: Record<ScreencastProfile, ScreencastPolicy> =
  {
    standard: {
      profile: 'standard',
      maxBufferedBytes: 512 * 1024,
      ackTimeoutMs: 1500,
    },
    mobile: {
      profile: 'mobile',
      maxBufferedBytes: 256 * 1024,
      ackTimeoutMs: 2500,
    },
  };

export const SCREENCAST_TIERS: Record<
  ScreencastProfile,
  readonly ScreencastTier[]
> = {
  standard: [
    { maxWidth: 640, quality: 46, minIntervalMs: 200 },
    { maxWidth: 800, quality: 54, minIntervalMs: 125 },
    { maxWidth: 1024, quality: 62, minIntervalMs: 100 },
    { maxWidth: null, quality: 70, minIntervalMs: 100 },
  ],
  mobile: [
    { maxWidth: 480, quality: 40, minIntervalMs: 250 },
    { maxWidth: 640, quality: 46, minIntervalMs: 167 },
    { maxWidth: 800, quality: 52, minIntervalMs: 125 },
  ],
};

export function normalizeScreencastProfile(
  value: string | null | undefined,
): ScreencastProfile {
  return value === 'mobile' ? 'mobile' : 'standard';
}

export function screencastPolicy(profile: ScreencastProfile): ScreencastPolicy {
  return SCREENCAST_POLICIES[profile];
}

export function screencastTiers(
  profile: ScreencastProfile,
): readonly ScreencastTier[] {
  return SCREENCAST_TIERS[profile];
}

export interface ConnectionHints {
  saveData?: boolean;
  effectiveType?: string;
  viewportWidth?: number;
  /** Débit estimé du navigateur (Mbps, Network Information API). */
  downlink?: number;
  /** Latence estimée du navigateur (ms). */
  rtt?: number;
}

const SLOW_EFFECTIVE_TYPES = new Set(['slow-2g', '2g', '3g']);

function isSlowEffectiveType(type: string | undefined): boolean {
  return type !== undefined && SLOW_EFFECTIVE_TYPES.has(type);
}

function finiteNumber(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/** Choisit le profil de flux selon le terminal et la connexion annoncée. */
export function screenProfile(
  options: ConnectionHints = {},
): ScreencastProfile {
  if (options.saveData) return 'mobile';
  if (isSlowEffectiveType(options.effectiveType)) return 'mobile';
  const downlink = finiteNumber(options.downlink);
  if (downlink !== undefined && downlink <= 5) return 'mobile';
  if (typeof options.viewportWidth === 'number' && options.viewportWidth <= 760)
    return 'mobile';
  return 'standard';
}

/** Palier de départ : un lien faible démarre directement en qualité légère. */
export function initialTierLevel(
  profile: ScreencastProfile,
  hints: ConnectionHints = {},
): number {
  const levels = SCREENCAST_TIERS[profile];
  const downlink = finiteNumber(hints.downlink);
  const rtt = finiteNumber(hints.rtt);
  const constrained =
    hints.saveData === true ||
    isSlowEffectiveType(hints.effectiveType) ||
    (downlink !== undefined && downlink < 2) ||
    (rtt !== undefined && rtt > 500);
  if (constrained) return 0;
  if (profile === 'mobile') return Math.min(1, levels.length - 1);
  if (
    (downlink !== undefined && downlink < 8) ||
    (rtt !== undefined && rtt > 250)
  )
    return Math.min(2, levels.length - 1);
  return levels.length - 1;
}

/** Chemin WebSocket du screencast (relatif, même origine que l'app). */
export function screencastStreamPath(
  dotId: string,
  ticket: string,
  profile: ScreencastProfile,
  hints: Pick<ConnectionHints, 'downlink' | 'rtt'> = {},
): string {
  const query = new URLSearchParams({
    ticket,
    profile,
    ack: '1',
    frames: 'binary',
    v: '2',
  });
  const downlink = finiteNumber(hints.downlink);
  const rtt = finiteNumber(hints.rtt);
  if (downlink !== undefined) query.set('downlink', String(downlink));
  if (rtt !== undefined) query.set('rtt', String(rtt));
  return `/api/dots/${encodeURIComponent(dotId)}/computer/stream?${query.toString()}`;
}

/** En-tête binaire v2 : largeur, hauteur, séquence (3 × u32 BE) puis JPEG. */
export const SCREENCAST_FRAME_HEADER_BYTES = 12;
/** En-tête historique sans séquence (8 octets), pour les anciens clients. */
export const SCREENCAST_FRAME_HEADER_LEGACY_BYTES = 8;

export function encodeScreencastFrame(
  width: number,
  height: number,
  jpeg: Uint8Array,
  seq?: number,
): Uint8Array {
  const headerBytes =
    seq === undefined
      ? SCREENCAST_FRAME_HEADER_LEGACY_BYTES
      : SCREENCAST_FRAME_HEADER_BYTES;
  const out = new Uint8Array(headerBytes + jpeg.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, width >>> 0);
  view.setUint32(4, height >>> 0);
  if (seq !== undefined) view.setUint32(8, seq >>> 0);
  out.set(jpeg, headerBytes);
  return out;
}

export function readScreencastFrameHeader(
  buffer: ArrayBuffer,
): { width: number; height: number; seq: number } | null {
  if (buffer.byteLength <= SCREENCAST_FRAME_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  return {
    width: view.getUint32(0),
    height: view.getUint32(4),
    seq: view.getUint32(8),
  };
}

/** Vue sur la partie JPEG d'un message binaire v2 (après l'en-tête 12 octets). */
export function screencastJpegBytes(
  buffer: ArrayBuffer,
): Uint8Array<ArrayBuffer> {
  return new Uint8Array(buffer, SCREENCAST_FRAME_HEADER_BYTES);
}
