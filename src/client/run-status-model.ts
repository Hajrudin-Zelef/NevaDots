import { useSyncExternalStore } from 'react';
import type { Message } from '@ag-ui/core';
import { deriveActivity, type ActivityEvent } from '../shared/activity.js';
import {
  drainMascotHold,
  enqueueMascotState,
  initialMascotHold,
  MASCOT_HELD_STATES,
  MASCOT_HOLD_MS,
  type MascotHoldState,
} from './useHeldMascotState.js';

/** Phase MVC-Statut (lot 2.1) : le statut du run est détenu par ce seul
 *  modèle. Chat y pousse un cadre (`pushRunFrame`), les vues s'abonnent
 *  (miroirs passifs). Priorité de dérivation identique à l'ancien
 *  `rawMascotState` de Chat — voir `specs/mascot-states.md`. */

export type RunMascotState =
  | 'idle'
  | 'waking'
  | 'connecting'
  | 'working'
  | 'making_something'
  | 'waiting_for_subagents'
  | 'milestone_level_up'
  | 'listening'
  | 'paused'
  | 'error';

export interface RunFrameInput {
  messages: Message[];
  voiceActive: boolean;
  flash: '' | 'complete' | 'error';
  paused: boolean;
  running: boolean;
  reasoningLive: boolean;
}

/** Outils qui créent un livrable (fichier, archive, image, page, PDF…). */
const CREATE_TOOL_CALLS =
  /generate_file|generate_archive|generate_image|files_write|computer_files_write|create_space_page|edit_space_page|pdf_edit|pdf_ocr/;

/** Dérivation pure du statut brut.
 *  Priorité : voix > fin de tour (célébration/erreur) > pause > création >
 *  travail > connexion > repos. `waiting_for_subagents` est réservé au volet
 *  arrière-plan (aucun déclencheur pour l'instant) ; `waking` est utilisé au
 *  démarrage de l'app (App.tsx), pas dérivé d'un run. */
export function deriveRawRunStatus(input: RunFrameInput): RunMascotState {
  if (input.voiceActive) return 'listening';
  if (input.flash === 'complete') return 'milestone_level_up';
  if (input.flash === 'error') return 'error';
  if (input.paused) return 'paused';
  if (!input.running) return 'idle';
  const toolCalls = input.messages.flatMap((message) =>
    message.role === 'assistant' ? (message.toolCalls ?? []) : [],
  );
  const completed = new Set(
    input.messages.flatMap((message) =>
      message.role === 'tool' && message.toolCallId ? [message.toolCallId] : [],
    ),
  );
  const pendingCall = [...toolCalls]
    .reverse()
    .find((call) => !completed.has(call.id));
  const activeName = pendingCall?.function.name ?? '';
  if (CREATE_TOOL_CALLS.test(activeName)) return 'making_something';
  if (activeName) return 'working';
  // Texte généré après le dernier message utilisateur (sinon la réponse
  // précédente ferait passer en working dès le début du run suivant).
  const lastUserIndex = input.messages.findLastIndex(
    (message) => message.role === 'user',
  );
  const runAssistant = input.messages
    .slice(lastUserIndex + 1)
    .filter((message) => message.role === 'assistant')
    .at(-1);
  const streamingText =
    typeof runAssistant?.content === 'string' &&
    runAssistant.content.trim().length > 0;
  if (streamingText || input.reasoningLive) return 'working';
  return 'connecting';
}

let hold: MascotHoldState = initialMascotHold('idle');
let activity: ActivityEvent[] = [];
const listeners = new Set<() => void>();
let wakeTimer: ReturnType<typeof setTimeout> | undefined;

function notify(): void {
  for (const fn of listeners) fn();
}

/** Évite les notifications (et re-rendus) quand rien n'a bougé : le flux
 *  est re-dérivé à chaque cadre — le raisonnement en streaming grandit à
 *  `id` constant, d'où la comparaison de tous les champs scalaires. */
function sameActivity(a: ActivityEvent[], b: ActivityEvent[]): boolean {
  return (
    a.length === b.length &&
    a.every((event, index) => {
      const other = b[index];
      return (
        event.id === other.id &&
        event.kind === other.kind &&
        event.label === other.label &&
        event.detail === other.detail &&
        event.status === other.status &&
        (event.result ?? '') === (other.result ?? '') &&
        (event.error ?? '') === (other.error ?? '')
      );
    })
  );
}

function holdMs(): number {
  const reduced =
    typeof window !== 'undefined' &&
    !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return reduced ? 0 : MASCOT_HOLD_MS;
}

/** Pousse un cadre : dérive le statut brut + l'activité, avance le hold,
 *  arme le réveil, notifie. Seul point de dérivation (Chat + tests). */
export function pushRunFrame(input: RunFrameInput): void {
  const raw = deriveRawRunStatus(input);
  const now = Date.now();
  const minMs = holdMs();
  if (wakeTimer !== undefined) {
    clearTimeout(wakeTimer);
    wakeTimer = undefined;
  }
  const prevHold = hold;
  hold = drainMascotHold(enqueueMascotState(hold, raw, now), now, minMs);
  const nextActivity = deriveActivity(input.messages);
  if (hold !== prevHold || !sameActivity(activity, nextActivity)) {
    activity = nextActivity;
    notify();
  }
  const readyAt =
    hold.queue.length === 0
      ? null
      : MASCOT_HELD_STATES.has(hold.shown)
        ? hold.enteredAt + minMs
        : now;
  if (readyAt !== null) {
    const wait = Math.max(0, readyAt - now);
    wakeTimer = setTimeout(() => {
      wakeTimer = undefined;
      const at = Date.now();
      const next = drainMascotHold(hold, at, holdMs());
      if (next !== hold) {
        hold = next;
        notify();
      }
    }, wait);
  }
}

/** Statut affiché (après hold). */
export function getRunMascotState(): RunMascotState {
  return hold.shown as RunMascotState;
}

export function subscribeRunStatus(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

/** Miroir React du statut (re-rendu à chaque notification du modèle). */
export function useRunMascotState(): RunMascotState {
  return useSyncExternalStore(
    subscribeRunStatus,
    getRunMascotState,
    getRunMascotState,
  );
}

/** Dernier flux d'activité dérivé (rail, persistance). */
export function getRunActivity(): ActivityEvent[] {
  return activity;
}

export function subscribeRunActivity(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

/** Miroir React du flux d'activité. */
export function useRunActivity(): ActivityEvent[] {
  return useSyncExternalStore(
    subscribeRunActivity,
    getRunActivity,
    getRunActivity,
  );
}

/** Réservé aux tests : réinitialise le modèle entre deux cas. */
export function resetRunStatusModelForTests(): void {
  if (wakeTimer !== undefined) {
    clearTimeout(wakeTimer);
    wakeTimer = undefined;
  }
  hold = initialMascotHold('idle');
  activity = [];
  listeners.clear();
}
