import { expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { Message } from '@ag-ui/core';
import {
  deriveRawRunStatus,
  getRunActivity,
  getRunMascotState,
  pushRunFrame,
  resetRunStatusModelForTests,
  subscribeRunStatus,
  type RunFrameInput,
} from '../src/client/run-status-model';

function msg(partial: Record<string, unknown>): Message {
  return {
    id: `m-${Math.random().toString(36).slice(2)}`,
    role: 'assistant',
    content: '',
    ...partial,
  } as unknown as Message;
}

function toolCall(name: string, id = 'call-1') {
  return {
    id,
    type: 'function',
    function: { name, arguments: '{}' },
  };
}

function frame(overrides?: Partial<RunFrameInput>): RunFrameInput {
  return {
    messages: [],
    voiceActive: false,
    flash: '',
    paused: false,
    running: false,
    reasoningLive: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetRunStatusModelForTests();
});

afterEach(() => {
  vi.useRealTimers();
  resetRunStatusModelForTests();
});

it('repos sans run : idle', () => {
  expect(deriveRawRunStatus(frame())).toBe('idle');
});

it('priorité voix > fin de tour > pause', () => {
  expect(
    deriveRawRunStatus(
      frame({
        running: true,
        voiceActive: true,
        flash: 'complete',
        paused: true,
      }),
    ),
  ).toBe('listening');
  expect(deriveRawRunStatus(frame({ flash: 'complete' }))).toBe(
    'milestone_level_up',
  );
  expect(deriveRawRunStatus(frame({ flash: 'error' }))).toBe('error');
  expect(deriveRawRunStatus(frame({ paused: true }))).toBe('paused');
});

it('connecte, travaille, puis célèbre la réussite', () => {
  expect(deriveRawRunStatus(frame({ running: true }))).toBe('connecting');
  expect(
    deriveRawRunStatus(frame({ running: true, reasoningLive: true })),
  ).toBe('working');
  expect(
    deriveRawRunStatus(
      frame({
        running: true,
        messages: [msg({ toolCalls: [toolCall('search_web')] })],
      }),
    ),
  ).toBe('working');
  expect(
    deriveRawRunStatus(
      frame({
        running: true,
        messages: [msg({ toolCalls: [toolCall('computer_exec')] })],
      }),
    ),
  ).toBe('working');
  // Le clip d'attente d'arrière-plan est réservé : aucun run ne l'émet ici.
  const statuses = [
    deriveRawRunStatus(frame({ running: true })),
    deriveRawRunStatus(frame({ running: true, reasoningLive: true })),
    deriveRawRunStatus(frame({ flash: 'complete' })),
  ];
  expect(statuses).not.toContain('waiting_for_subagents');
});

it('making_something pour les outils de création, working sinon', () => {
  for (const name of [
    'generate_file',
    'generate_archive',
    'generate_image',
    'computer_files_write',
    'create_space_page',
    'edit_space_page',
    'pdf_edit',
  ]) {
    expect(
      deriveRawRunStatus(
        frame({
          running: true,
          messages: [msg({ toolCalls: [toolCall(name)] })],
        }),
      ),
      name,
    ).toBe('making_something');
  }
  // Une fois le résultat d'outil reçu, ce n'est plus « en cours ».
  const done = [
    msg({ toolCalls: [toolCall('generate_file', 'call-file')] }),
    {
      id: 'tool-file',
      role: 'tool',
      toolCallId: 'call-file',
      content: JSON.stringify({ id: 'f1' }),
    } as unknown as Message,
  ];
  expect(deriveRawRunStatus(frame({ running: true, messages: done }))).toBe(
    'connecting',
  );
});

it('working couvre le texte généré, borné au run courant', () => {
  const previous = msg({ content: 'ancienne réponse' });
  const user = msg({ role: 'user', content: 'suite ?' });
  // Run sans texte courant : pas de working hérité de la réponse précédente.
  expect(
    deriveRawRunStatus(frame({ running: true, messages: [previous, user] })),
  ).toBe('connecting');
  // Texte en streaming après le dernier user : working.
  expect(
    deriveRawRunStatus(
      frame({
        running: true,
        messages: [previous, user, msg({ content: 'voici…' })],
      }),
    ),
  ).toBe('working');
});

it('hold 800 ms : connecting reste visible avant working', () => {
  pushRunFrame(frame({ running: true }));
  expect(getRunMascotState()).toBe('connecting');
  pushRunFrame(
    frame({ running: true, messages: [msg({ content: 'texte…' })] }),
  );
  expect(getRunMascotState()).toBe('connecting');
  vi.advanceTimersByTime(800);
  expect(getRunMascotState()).toBe('working');
});

it('pas de notification quand rien ne change (anti-boucle de rendu)', () => {
  let calls = 0;
  const stop = subscribeRunStatus(() => {
    calls += 1;
  });
  const input = frame({ running: true });
  pushRunFrame(input);
  pushRunFrame(input);
  pushRunFrame(frame({ running: true }));
  expect(calls).toBe(1);
  stop();
});

it('pushRunFrame dérive aussi le flux d’activité en un seul point', () => {
  const messages = [
    msg({ toolCalls: [toolCall('computer_exec')] }),
    {
      id: 'tool-1',
      role: 'tool',
      toolCallId: 'call-1',
      content: JSON.stringify({ stdout: 'ok\n', exitCode: 0 }),
    } as unknown as Message,
  ];
  pushRunFrame(frame({ running: true, messages }));
  const activity = getRunActivity();
  expect(activity).toHaveLength(1);
  expect(activity[0]).toMatchObject({ kind: 'command', status: 'ok' });
});
