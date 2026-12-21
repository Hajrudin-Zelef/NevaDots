import { observeCaught } from './observability.js';
/**
 * Garde « premier token » (TTFT) pour les appels modèle en streaming.
 *
 * Un modèle lourd peut mettre une minute avant le premier morceau. On lit le
 * premier morceau avec un délai borné ; s'il n'arrive pas, on annule le flux
 * pour rejouer la requête sur un modèle de secours plus rapide.
 *
 * Le flux est reconstruit (premier morceau déjà lu + le reste) sans toucher
 * aux octets : le parseur SSE du client reçoit exactement le même contenu.
 */

export type FirstChunk =
  | {
      kind: 'chunk';
      value: Uint8Array;
      reader: ReadableStreamDefaultReader<Uint8Array>;
    }
  | { kind: 'done'; reader: ReadableStreamDefaultReader<Uint8Array> }
  | { kind: 'timeout' }
  | { kind: 'none' };

/**
 * Attend le premier morceau du corps pendant au plus `ms`.
 * En cas de timeout, le flux est annulé et `timeout` est retourné.
 */
export async function readFirstChunk(
  response: Response,
  ms: number,
): Promise<FirstChunk> {
  if (!response.body) return { kind: 'none' };
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      reader.read().then((chunk) => ({ kind: 'read' as const, chunk })),
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), ms);
      }),
    ]);
    if (result === 'timeout') {
      await reader
        .cancel()
        .catch((error) => observeCaught('ttft', 'promise_cleanup', error));
      return { kind: 'timeout' };
    }
    if (result.chunk.done) return { kind: 'done', reader };
    return { kind: 'chunk', value: result.chunk.value, reader };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Reconstruit une réponse dont le premier morceau a déjà été lu.
 * `content-encoding`/`content-length` sont retirés : le corps de `fetch` est
 * déjà décompressé, les conserver provoquerait une double décompression.
 */
export function rebuildResponse(
  response: Response,
  first: FirstChunk,
): Response {
  if (first.kind === 'none') return response;
  if (first.kind === 'timeout') throw new Error('ttft-timeout');
  const reader = first.reader;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (first.kind === 'done') controller.close();
      else controller.enqueue(first.value);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      void reader.cancel(reason);
    },
  });
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Erreur levée quand un flux modèle ne renvoie plus rien. */
export class StreamIdleError extends Error {
  constructor(ms: number) {
    super(
      `Le modèle n’envoie plus rien depuis ${Math.round(ms / 1000)} s : flux coupé. Dis « continue » pour reprendre.`,
    );
    this.name = 'StreamIdleError';
  }
}

/**
 * Coupe un flux qui reste muet plus de `ms` après son premier morceau. Le
 * premier morceau n'est pas borné ici (pré-remplissage long, raisonnement :
 * c'est le rôle du garde TTFT et de la limite de tour). Sans cette garde, un
 * provider figé en plein flux bloquait le tour jusqu'à sa limite (60 min).
 */
export function withIdleTimeout(response: Response, ms: number): Response {
  if (!response.body || !(ms > 0)) return response;
  const reader = response.body.getReader();
  let started = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const read = reader.read();
        const result = started
          ? await Promise.race([
              read,
              new Promise<'idle'>((resolve) => {
                timer = setTimeout(() => resolve('idle'), ms);
              }),
            ])
          : await read;
        if (result === 'idle') {
          void reader
            .cancel()
            .catch((error) => observeCaught('ttft', 'promise_cleanup', error));
          controller.error(new StreamIdleError(ms));
          return;
        }
        if (result.done) controller.close();
        else {
          started = true;
          controller.enqueue(result.value);
        }
      } catch (error) {
        observeCaught('ttft', 'pull', error);
        controller.error(error);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    cancel(reason) {
      void reader
        .cancel(reason)
        .catch((error) => observeCaught('ttft', 'promise_cleanup', error));
    },
  });
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
