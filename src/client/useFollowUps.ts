import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Message } from '@ag-ui/core';
import { api } from './api';

/** Intervalle entre deux lectures du serveur après la fin d'un tour. */
export const FOLLOWUP_POLL_MS = 1500;
/** Nombre maximal de lectures (~20 s) : la génération est asynchrone. */
export const FOLLOWUP_MAX_ATTEMPTS = 14;

type FollowUpAnswer = {
  suggestions?: unknown;
  enabled?: unknown;
};

function pickLastAssistantId(messages: Message[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (
      message.role === 'assistant' &&
      typeof message.content === 'string' &&
      message.content.trim()
    )
      return message.id;
  }
  return undefined;
}

/**
 * Questions de suivi du dernier message assistant.
 *
 * - Au chargement d'un fil (ou quand le dernier message assistant change
 *   hors tour) : un seul appel immédiat, sans polling.
 * - Quand un tour se termine (`running` passé de true à false) : lecture
 *   immédiate puis toutes les 1,5 s, au plus 14 tentatives, arrêt dès
 *   qu'une suggestion arrive ou que le serveur répond `enabled: false`.
 * - `running` repasse à true, le fil change ou le composant se démonte :
 *   le polling est annulé et les suggestions sont vidées.
 * - Erreurs réseau ignorées (best-effort, aucun message d'erreur).
 */
export function useFollowUps({
  threadId,
  messages,
  running,
}: {
  threadId: string;
  messages: Message[];
  running: boolean;
}): { suggestions: string[]; clear: () => void } {
  const lastAssistantId = useMemo(
    () => pickLastAssistantId(messages),
    [messages],
  );
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const clear = useCallback(() => setSuggestions([]), []);
  const prevRunning = useRef(running);
  const prevThreadId = useRef(threadId);

  useEffect(() => {
    const wasRunning = prevRunning.current;
    const threadChanged = prevThreadId.current !== threadId;
    prevRunning.current = running;
    prevThreadId.current = threadId;

    if (running || !lastAssistantId) {
      setSuggestions([]);
      return;
    }

    const poll = wasRunning && !threadChanged;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const controller = new AbortController();
    const path = `/conversations/${encodeURIComponent(threadId)}/followups?after=${encodeURIComponent(lastAssistantId)}`;
    setSuggestions([]);

    const readOnce = async (): Promise<boolean> => {
      try {
        const answer = await api<FollowUpAnswer>(
          path,
          'GET',
          undefined,
          controller.signal,
        );
        if (cancelled) return false;
        if (answer?.enabled === false) {
          setSuggestions([]);
          return false;
        }
        const list = Array.isArray(answer?.suggestions)
          ? answer.suggestions.filter(
              (item): item is string =>
                typeof item === 'string' && item.trim().length > 0,
            )
          : [];
        if (list.length > 0) {
          setSuggestions(list);
          return false;
        }
      } catch {
        if (cancelled) return false;
      }
      return true;
    };

    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      const keepGoing = await readOnce();
      if (cancelled || !keepGoing) return;
      if (!poll || attempts >= FOLLOWUP_MAX_ATTEMPTS) return;
      timer = setTimeout(() => {
        void tick();
      }, FOLLOWUP_POLL_MS);
    };
    void tick();

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    };
  }, [threadId, lastAssistantId, running]);

  return { suggestions, clear };
}
