/**
 * Contrat partagé du screencast du navigateur du Dot.
 *
 * Le serveur relaie les trames CDP d'OpenBot vers le navigateur de
 * l'utilisateur ; sur données mobiles, la cadence et le poids des trames
 * doivent être bornés. Ce module porte les profils, les politiques de débit
 * et le format binaire (en-tête dimensions + JPEG) pour éviter le surcoût
 * base64 côté réseau.
 */

export type ScreencastProfile = 'standard' | 'mobile';

export interface ScreencastPolicy {
  profile: ScreencastProfile;
  /** Intervalle minimal entre deux trames envoyées au client. */
  minIntervalMs: number;
  /** Au-delà, on garde seulement la dernière trame tant que le tampon client est plein. */
  maxBufferedBytes: number;
  /** Délai maximal d'attente de l'acquittement client avant de poursuivre. */
  ackTimeoutMs: number;
}

export const SCREENCAST_POLICIES: Record<ScreencastProfile, ScreencastPolicy> =
  {
    standard: {
      profile: 'standard',
      minIntervalMs: 100,
      maxBufferedBytes: 512 * 1024,
      ackTimeoutMs: 1500,
    },
    mobile: {
      profile: 'mobile',
      minIntervalMs: 200,
      maxBufferedBytes: 256 * 1024,
      ackTimeoutMs: 2500,
    },
  };

export function normalizeScreencastProfile(
  value: string | null | undefined,
): ScreencastProfile {
  return value === 'mobile' ? 'mobile' : 'standard';
}

export function screencastPolicy(profile: ScreencastProfile): ScreencastPolicy {
  return SCREENCAST_POLICIES[profile];
}

/** Choisit le profil de flux selon le terminal (petit écran, saveData, réseau lent). */
export function screenProfile(
  options: {
    saveData?: boolean;
    effectiveType?: string;
    viewportWidth?: number;
  } = {},
): ScreencastProfile {
  if (options.saveData) return 'mobile';
  if (
    options.effectiveType &&
    ['slow-2g', '2g', '3g'].includes(options.effectiveType)
  )
    return 'mobile';
  if (typeof options.viewportWidth === 'number' && options.viewportWidth <= 760)
    return 'mobile';
  return 'standard';
}

/** Chemin WebSocket du screencast (relatif, même origine que l'app). */
export function screencastStreamPath(
  dotId: string,
  ticket: string,
  profile: ScreencastProfile,
): string {
  const query = new URLSearchParams({
    ticket,
    profile,
    ack: '1',
    frames: 'binary',
  });
  return `/api/dots/${encodeURIComponent(dotId)}/computer/stream?${query.toString()}`;
}

export const SCREENCAST_FRAME_HEADER_BYTES = 8;

/** Encode une trame JPEG en message binaire : largeur (u32 BE), hauteur (u32 BE), octets JPEG. */
export function encodeScreencastFrame(
  width: number,
  height: number,
  jpeg: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(SCREENCAST_FRAME_HEADER_BYTES + jpeg.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, width >>> 0);
  view.setUint32(4, height >>> 0);
  out.set(jpeg, SCREENCAST_FRAME_HEADER_BYTES);
  return out;
}

export function readScreencastFrameHeader(
  buffer: ArrayBuffer,
): { width: number; height: number } | null {
  if (buffer.byteLength <= SCREENCAST_FRAME_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  return { width: view.getUint32(0), height: view.getUint32(4) };
}

/** Vue sur la partie JPEG d'un message binaire (après l'en-tête). */
export function screencastJpegBytes(
  buffer: ArrayBuffer,
): Uint8Array<ArrayBuffer> {
  return new Uint8Array(buffer, SCREENCAST_FRAME_HEADER_BYTES);
}
