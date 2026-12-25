import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

vi.mock('../src/client/Mascot', () => ({
  Mascot: () => null,
  AVATARS: ['sam', 'aline', 'leo', 'mint', 'orange', 'purple'],
}));
vi.mock('../src/client/ComputerTerminal', () => ({
  LiveTerminalStrip: () => null,
}));
vi.mock('../src/client/ThinkingOrb', () => ({ ThinkingOrb: () => null }));
vi.mock('../src/client/api', () => ({ api: vi.fn() }));

import { ActivityPanel } from '../src/client/ActivityPanel';

describe('ActivityPanel — fermeture sur PC', () => {
  it('expose le bouton X en haut et déclenche onClose', async () => {
    const onClose = vi.fn();
    const dot = {
      id: 'dot-1',
      name: 'LEO',
      avatar: 'leo',
      model: null,
      reasoningEffort: null,
    } as never;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        createElement(ActivityPanel, {
          open: true,
          onClose,
          dot,
          dots: [dot],
          conversations: [],
          currentThreadId: 'thread-1',
          liveEvents: [],
          running: false,
          paused: false,
          tasks: [],
          settings: {} as never,
          terminalActivity: {} as never,
          onOpenConversation: vi.fn(),
          onOpenSettings: vi.fn(),
          onOpenTasks: vi.fn(),
        }),
      );
    });
    const close = renderer.root.findByProps({ className: 'muse-close' });
    expect(close.props['aria-label']).toBe('Fermer le panneau d’activité');
    expect(close.props.title).toBe('Fermer le panneau d’activité');
    await act(async () => {
      close.props.onClick();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      renderer.unmount();
    });
  });
});
