import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TaskActions } from '../src/client/TaskActions';
import { TaskRow } from '../src/client/TaskPresentation';
import type { Settings, Task } from '../src/shared/types';
const settings: Settings = {
  name: 'Dot',
  paused: false,
  researchAllowed: true,
  memoryAllowed: true,
  memoryAutoExtract: true,
  memoryInjectionEnabled: true,
  replyStyle: 'standard',
  replyLanguage: 'fr',
  ttsMode: 'browser',
  ttsVoice: '',
  ttsRate: 1,
  ttsPauseSentenceMs: 300,
  ttsPauseParagraphMs: 600,
  ttsProvider: null,
  ttsModel: null,
};
const task: Task = {
  id: 'one',
  userId: 'owner',
  prompt: 'A recurring task',
  status: 'completed',
  intervalSeconds: 3600,
  nextRunAt: Date.now() + 3600000,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  error: null,
  lease: null,
  leaseUntil: null,
};
it('offers pause for a completed task waiting on its next scheduled run', () => {
  const html = renderToStaticMarkup(
    <TaskActions
      task={task}
      settings={settings}
      busy={false}
      onAction={() => {}}
      onSchedule={() => {}}
    />,
  );
  expect(html).toContain('Suspendre la planification');
  expect(html).toContain('Modifier la planification');
});
it('offers resume for a paused task without claiming to be running', () => {
  const html = renderToStaticMarkup(
    <TaskActions
      task={{ ...task, status: 'paused' }}
      settings={settings}
      busy={false}
      onAction={() => {}}
      onSchedule={() => {}}
    />,
  );
  expect(html).toContain('Reprendre la tâche');
  expect(html).not.toContain('Suspendre la planification');
});
it('labels an interrupted task for owner review before retry', () => {
  const html = renderToStaticMarkup(
    <TaskActions
      task={{ ...task, status: 'interrupted' }}
      settings={settings}
      busy={false}
      onAction={() => {}}
      onSchedule={() => {}}
    />,
  );
  expect(html).toContain('Relancer après vérification');
  expect(html).not.toContain('Mettre en pause');
});
it('offers resume-schedule (no immediate run) for a failed recurring task', () => {
  const html = renderToStaticMarkup(
    <TaskActions
      task={{ ...task, status: 'failed', lastStatus: 'failed' }}
      settings={settings}
      busy={false}
      onAction={() => {}}
      onSchedule={() => {}}
    />,
  );
  expect(html).toContain('Reprendre la planification');
  expect(html).toContain('Relancer la tâche');
});
it('shows the next run in the task list (Dots-V4)', () => {
  const nextRunAt = Date.now() + 3600000;
  const html = renderToStaticMarkup(
    <TaskRow task={{ ...task, nextRunAt }} onClick={() => {}} />,
  );
  expect(html).toContain('Prochaine');
  expect(html).toContain(String(new Date(nextRunAt).getFullYear()));
});
