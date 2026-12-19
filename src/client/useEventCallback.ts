import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Callback à identité stable qui appelle toujours la dernière version de
 * `handler` : les composants mémoïsés (transcript) ne se recalculent pas
 * quand le parent se re-rend. À appeler depuis un événement, pas pendant
 * le rendu.
 */
export function useEventCallback<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
): (...args: Args) => Result {
  const ref = useRef(handler);
  useLayoutEffect(() => {
    ref.current = handler;
  });
  return useCallback((...args: Args) => ref.current(...args), []);
}
