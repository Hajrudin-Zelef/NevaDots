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
  expect(html).toContain('Pause schedule');
  expect(html).toContain('Edit schedule');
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
  expect(html).toContain('Resume task');
  expect(html).not.toContain('Pause schedule');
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
  expect(html).toContain('Retry after review');
  expect(html).not.toContain('Pause task');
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
  expect(html).toContain('Resume schedule');
  expect(html).toContain('Retry task');
});
it('shows the next run in the task list (Dots-V4)', () => {
  const nextRunAt = Date.now() + 3600000;
  const html = renderToStaticMarkup(
    <TaskRow task={{ ...task, nextRunAt }} onClick={() => {}} />,
  );
  expect(html).toContain('Next');
  expect(html).toContain(String(new Date(nextRunAt).getFullYear()));
});
