import { Clock3, Pause, Play, RotateCcw, Square } from 'lucide-react';
import type { Action, Settings, Task } from '../shared/types';
export function TaskActions({
  task,
  busy,
  settings,
  onAction,
  onSchedule,
}: {
  task: Task;
  busy: boolean;
  settings: Settings;
  onAction: (action: Action) => void;
  onSchedule: () => void;
}) {
  const active = task.status === 'running' || task.status === 'queued';
  const recurring = !!task.intervalSeconds || !!task.cron;
  return (
    <div className="task-controls">
      {active ? (
        <button disabled={busy} onClick={() => onAction('pause')}>
          <Pause size={14} />
          Mettre en pause
        </button>
      ) : (
        <button
          disabled={busy || settings.paused || !settings.researchAllowed}
          onClick={() => onAction('run')}
        >
          <Play size={14} />
          {task.status === 'interrupted'
            ? 'Relancer après vérification'
            : task.status === 'failed'
              ? 'Relancer la tâche'
              : task.status === 'paused'
                ? 'Reprendre la tâche'
                : 'Relancer'}
        </button>
      )}
      {/* Reprise au prochain créneau (sans exécution immédiate) : distinct
          de « run » qui relance tout de suite (voir store.action). */}
      {!active &&
        recurring &&
        (task.status === 'paused' ||
          task.status === 'failed' ||
          task.status === 'interrupted' ||
          task.status === 'cancelled') && (
          <button disabled={busy} onClick={() => onAction('resume')}>
            <RotateCcw size={14} />
            Reprendre la planification
          </button>
        )}
      {task.status === 'completed' && recurring && (
        <button disabled={busy} onClick={() => onAction('pause')}>
          <Pause size={14} />
          Suspendre la planification
        </button>
      )}
      <button onClick={onSchedule}>
        <Clock3 size={14} />
        {task.intervalSeconds || task.cron
          ? 'Modifier la planification'
          : 'Planifier'}
      </button>
      {task.status !== 'cancelled' && (
        <button
          disabled={busy}
          className="quiet-button"
          onClick={() => onAction('cancel')}
        >
          <Square size={12} />
          Annuler
        </button>
      )}
    </div>
  );
}
