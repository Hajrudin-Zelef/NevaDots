import { CheckCheck, ChevronRight, MessageCircle } from 'lucide-react';
import { ThinkingOrb } from './ThinkingOrb';
import type { Task } from '../shared/types';
import { Mascot } from './Mascot';
export const relative = (value: number) => {
  const minutes = Math.floor((Date.now() - value) / 60000);
  return minutes < 1
    ? 'Just now'
    : minutes < 60
      ? `${minutes}m ago`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)}h ago`
        : new Date(value).toLocaleDateString();
};
/** Statuts de tâche affichés (le code garde les valeurs anglaises). */
const STATUS_LABELS: Record<Task['status'], string> = {
  queued: 'En file',
  running: 'En cours',
  paused: 'En pause',
  completed: 'Terminée',
  failed: 'Échouée',
  interrupted: 'Interrompue',
  cancelled: 'Annulée',
};
export const statusLabel = (task: Task) =>
  task.status === 'completed' && task.nextRunAt
    ? 'Planifiée'
    : STATUS_LABELS[task.status];
export function Status({ task }: { task: Task }) {
  return (
    <span className={`status ${task.status}`}>
      <span />
      {statusLabel(task)}
    </span>
  );
}

export function TaskRow({
  task,
  onClick,
}: {
  task: Task;
  onClick: () => void;
}) {
  return (
    <button className="task-row" onClick={onClick}>
      <span className="task-row-icon">
        {task.status === 'completed' ? (
          <CheckCheck size={19} />
        ) : task.status === 'running' ? (
          <ThinkingOrb kind="working" />
        ) : (
          <MessageCircle size={19} />
        )}
      </span>
      <div>
        <strong>{task.prompt}</strong>
        <span>
          {task.nextRunAt
            ? `Prochaine : ${new Date(task.nextRunAt).toLocaleString('fr-FR')} · `
            : ''}
          {task.cron
            ? `Cron ${task.cron} · `
            : task.intervalSeconds
              ? `Toutes les ${task.intervalSeconds < 3600 ? task.intervalSeconds / 60 + ' min' : task.intervalSeconds / 3600 + ' h'} · `
              : ''}
          {relative(task.updatedAt)}
        </span>
      </div>
      <Status task={task} />
      <ChevronRight size={16} />
    </button>
  );
}
export function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="large-empty">
      <Mascot />
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}
