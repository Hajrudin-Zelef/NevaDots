import { useEffect, useState } from 'react';
import { shouldShowLocalPrefillNotice } from './turn-status';

/**
 * Minuteur d'un tour, isolé dans de petits composants (lot 3) : avant, il
 * vivait dans Chat.tsx et re-rendait tout le chat deux fois par seconde
 * pendant chaque tour. Maintenant seule la ligne qui l'affiche bouge.
 */
export function useRunClock(running: boolean): number {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!running) return;
    const start = Date.now();
    setElapsed(0);
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - start) / 1000)),
      500,
    );
    return () => clearInterval(timer);
  }, [running]);
  return running ? elapsed : 0;
}

/**
 * `⏱ 12s (dont 3s de pré-remplissage) · ~240 tok · 20 tok/s · ` pendant un
 * tour. Le débit ne compte que la génération : le pré-remplissage (lecture
 * du prompt, long sur CPU local) n'est pas du tok/s.
 */
export function RunStats({
  running,
  content,
}: {
  running: boolean;
  /** Texte de la réponse en cours (estimation : 4 caractères ≈ 1 token). */
  content: string;
}) {
  const elapsed = useRunClock(running);
  const [firstTokOffset, setFirstTokOffset] = useState<number | null>(null);
  useEffect(() => {
    if (running) setFirstTokOffset(null);
  }, [running]);
  useEffect(() => {
    if (running && firstTokOffset === null && content.length > 0)
      setFirstTokOffset(elapsed);
  }, [running, content, elapsed, firstTokOffset]);
  if (!running) return null;
  const liveOut = Math.round(content.length / 4);
  const decodeSecs = Math.max(1, elapsed - (firstTokOffset ?? 0));
  const liveRate = liveOut > 0 ? Math.round(liveOut / decodeSecs) : 0;
  return (
    <>
      ⏱ {elapsed}s
      {firstTokOffset != null && firstTokOffset > 0
        ? ` (dont ${firstTokOffset}s de pré-remplissage)`
        : ''}{' '}
      · ~{liveOut} tok · {liveRate} tok/s ·{' '}
    </>
  );
}

/** Notice « cache froid » d'un backend local, avec son propre minuteur. */
export function LocalPrefillNotice({
  running,
  providerLocal,
  hasContent,
  reasoningCount,
  runStartReasoningCount,
}: {
  running: boolean;
  providerLocal: boolean;
  hasContent: boolean;
  reasoningCount: number;
  runStartReasoningCount: number;
}) {
  const elapsed = useRunClock(running && providerLocal);
  if (
    !shouldShowLocalPrefillNotice({
      running,
      providerLocal,
      elapsed,
      firstTokOffset: hasContent ? elapsed : null,
      reasoningCount,
      runStartReasoningCount,
    })
  )
    return null;
  return (
    <div className="local-prefill-note" role="status">
      Pré-remplissage du modèle local en cours… Premier tour plus long (cache
      froid), les suivants sont instantanés.
    </div>
  );
}
