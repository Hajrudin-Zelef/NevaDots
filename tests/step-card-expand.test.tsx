import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const fetchMock = vi.hoisted(() =>
  vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/computer/actions')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        input?: { path?: string };
      };
      return {
        ok: true,
        json: async () => ({
          text: `# Contenu de ${body.input?.path ?? '?'}`,
        }),
      };
    }
    throw new Error(`fetch non mocké en test : ${url}`);
  }),
);
vi.stubGlobal('fetch', fetchMock);

afterEach(() => {
  vi.restoreAllMocks();
});

import { StepCard } from '../src/client/StepCard';
import type { AgentStep } from '../src/client/useAgentSteps';

function toolStep(): AgentStep {
  return {
    id: 'call-1',
    label: 'Service externe',
    status: 'done',
    toolName: 'external_service_call',
    toolCallId: 'call-1',
    kind: 'tool',
    subtitle: 'gmail GET /users/me/messages',
    details: {
      args: 'service: gmail\nmethod: GET\npath: /users/me/messages',
      result: '{"messages": []}',
    },
  };
}

function fileStep(): AgentStep {
  return {
    id: 'call-2',
    label: 'Lecture',
    status: 'done',
    toolName: 'computer_files_read',
    toolCallId: 'call-2',
    kind: 'file',
    subtitle: 'notes.md',
    details: { args: 'path: notes.md', result: '' },
    openTarget: { kind: 'computer-file', path: 'notes.md' },
  };
}

it('déplie une ligne au clic : arguments puis résultat', () => {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      createElement(StepCard, { steps: [toolStep()], live: false }),
    );
  });
  const root = renderer!.root;
  // La carte est repliée : on l'ouvre d'abord.
  act(() => {
    (
      root.findByProps({ className: 'tool-run-header' }).props
        .onClick as () => void
    )();
  });
  // Ligne repliée : pas de bloc Arguments.
  expect(root.findAllByProps({ children: 'Arguments' })).toHaveLength(0);
  const line = root.findByProps({ className: 'tool-run-line' });
  act(() => {
    (line.props.onClick as () => void)();
  });
  expect(root.findAllByProps({ children: 'Arguments' })).toHaveLength(1);
  expect(root.findAllByProps({ children: 'Résultat' })).toHaveLength(1);
  // Re-clic : replie.
  act(() => {
    (
      root.findByProps({ className: 'tool-run-line' }).props
        .onClick as () => void
    )();
  });
  expect(root.findAllByProps({ children: 'Arguments' })).toHaveLength(0);
});

it('bouton Ouvrir : lit le fichier et l’affiche en modale', async () => {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      createElement(StepCard, {
        steps: [fileStep()],
        live: false,
        dotId: 'dot-1',
      }),
    );
  });
  const root = renderer!.root;
  act(() => {
    (
      root.findByProps({ className: 'tool-run-header' }).props
        .onClick as () => void
    )();
  });
  act(() => {
    (
      root.findByProps({ className: 'tool-run-line' }).props
        .onClick as () => void
    )();
  });
  const openButton = root.findAllByType('button').find((button) =>
    (Array.isArray(button.props.children) ? button.props.children : [])
      .filter((child: unknown) => typeof child === 'string')
      .join('')
      .includes('Ouvrir'),
  );
  expect(openButton).toBeDefined();
  await act(async () => {
    await (openButton!.props.onClick as () => Promise<void>)();
  });
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining('/dots/dot-1/computer/actions'),
    expect.objectContaining({ method: 'POST' }),
  );
  const dialog = root.findByProps({ role: 'dialog' });
  expect(dialog).toBeDefined();
});
