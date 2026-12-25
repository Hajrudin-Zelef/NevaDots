import {
  readScreencastFrameHeader,
  screencastJpegBytes,
} from '../shared/browser-stream';

/**
 * Décodage des images de l'écran navigateur (flux CDP en JSON + base64 ou
 * trame binaire dimensions + JPEG).
 * Lot 3 : décodage hors fil principal (worker) quand c'est possible, une
 * seule image en cours de décodage, et seulement la plus récente ensuite :
 * quand le navigateur bouge vite, les images en retard sont jetées au lieu
 * de s'empiler (saccades). Module pur côté logique, testable seul.
 */

/** Délai avant la n-ième reconnexion (0 = première) : 1 s, 2 s, 4 s… 15 s max. */
export function reconnectDelay(attempt: number): number {
  return Math.min(15_000, 1000 * 2 ** Math.max(0, Math.floor(attempt)));
}

export interface LatestOnlyQueue<T> {
  push(item: T): void;
  stop(): void;
}

/**
 * File « dernière valeur seulement » : un seul traitement à la fois ; ce
 * qui arrive pendant ce temps remplace l'élément en attente. Une erreur de
 * traitement n'arrête pas la file.
 */
export function createLatestOnlyQueue<T>(
  process: (item: T) => Promise<void> | void,
): LatestOnlyQueue<T> {
  let busy = false;
  let pending: { item: T } | null = null;
  let stopped = false;
  const run = (item: T) => {
    busy = true;
    let job: Promise<void>;
    try {
      job = Promise.resolve(process(item));
    } catch (cause) {
      job = Promise.reject(cause);
    }
    void job
      .catch(() => {
        /* image illisible : on passe à la suivante */
      })
      .finally(() => {
        busy = false;
        if (stopped || !pending) return;
        const next = pending.item;
        pending = null;
        run(next);
      });
  };
  return {
    push(item) {
      if (stopped) return;
      if (busy) pending = { item };
      else run(item);
    },
    stop() {
      stopped = true;
      pending = null;
    },
  };
}

export interface DecodedFrame {
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

export type FrameInput = string | ArrayBuffer;

/** Texte d'un message WebSocket → image décodée (`null` si ce n'est pas une image). */
export async function decodeFrameText(
  text: string,
): Promise<DecodedFrame | null> {
  const frame = JSON.parse(text) as {
    type?: unknown;
    data?: unknown;
    width?: unknown;
    height?: unknown;
  };
  if (frame.type !== 'frame' || typeof frame.data !== 'string' || !frame.data)
    return null;
  const binary = atob(frame.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const bitmap = await createImageBitmap(
    new Blob([bytes], { type: 'image/jpeg' }),
  );
  return {
    bitmap,
    width: typeof frame.width === 'number' ? frame.width : bitmap.width,
    height: typeof frame.height === 'number' ? frame.height : bitmap.height,
  };
}

/** Trame binaire (dimensions + JPEG) ou legacy JSON+base64 → image décodée. */
export async function decodeFrameData(
  data: FrameInput,
): Promise<DecodedFrame | null> {
  if (typeof data === 'string') return decodeFrameText(data);
  const header = readScreencastFrameHeader(data);
  if (!header) return null;
  const jpeg = screencastJpegBytes(data);
  const bitmap = await createImageBitmap(
    new Blob([jpeg], { type: 'image/jpeg' }),
  );
  return {
    bitmap,
    width: header.width || bitmap.width,
    height: header.height || bitmap.height,
  };
}

/** Décodeur : dans un worker si le navigateur le permet, sinon sur place. */
export function createFrameDecoder(): {
  decode(data: FrameInput): Promise<DecodedFrame | null>;
  dispose(): void;
} {
  let worker: Worker | null = null;
  try {
    if (typeof Worker !== 'undefined')
      worker = new Worker(
        new URL('./browser-frame.worker.ts', import.meta.url),
        { type: 'module' },
      );
  } catch {
    worker = null;
  }
  if (!worker) return { decode: decodeFrameData, dispose: () => {} };
  const active = worker;
  // La file garantit un seul décodage à la fois : une seule réponse attendue.
  let waiting: ((frame: DecodedFrame | null) => void) | null = null;
  active.onmessage = (event: MessageEvent<DecodedFrame | null>) => {
    const resolve = waiting;
    waiting = null;
    resolve?.(event.data);
  };
  active.onerror = () => {
    const resolve = waiting;
    waiting = null;
    resolve?.(null);
  };
  return {
    decode(data) {
      return new Promise((resolve) => {
        waiting = resolve;
        active.postMessage(data, typeof data === 'string' ? [] : [data]);
      });
    },
    dispose() {
      waiting?.(null);
      waiting = null;
      active.terminate();
    },
  };
}
