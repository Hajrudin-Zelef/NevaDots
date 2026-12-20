import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const api = vi.hoisted(() => vi.fn());
const runAgent = vi.hoisted(() => vi.fn());
const addMessage = vi.hoisted(() => vi.fn());
const setMessages = vi.hoisted(() => vi.fn());
const mockMessages = vi.hoisted(() => [] as unknown[]);

vi.mock('../src/client/api', () => ({
  ApiError: class extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
  api,
  isAuthed: () => false,
  login: async () => {},
  logout: async () => {},
}));

vi.mock('@copilotkit/react-core/v2', () => ({
  CopilotChatToolCallsView: () => null,
  useRenderTool: () => null,
  useHumanInTheLoop: () => {},
  useAgent: () => ({
    agent: {
      messages: mockMessages,
      addMessage,
      setMessages,
      subscribe: () => ({ unsubscribe: () => {} }),
    },
    isReady: true,
  }),
  useCopilotKit: () => ({
    copilotkit: {
      subscribe: () => ({ unsubscribe: () => {} }),
      connectAgent: async () => ({ unsubscribe: () => {} }),
      runAgent,
      stopAgent: vi.fn(),
    },
  }),
}));

vi.mock('../src/client/useVoice', () => ({
  useVoice: () => ({
    status: 'idle',
    error: null,
    start: vi.fn(),
    end: vi.fn(),
  }),
}));

vi.mock('thinking-orbs', () => ({
  ThinkingOrb: (props: Record<string, unknown>) =>
    createElement('canvas', {
      'data-state': props.state,
      'data-size': props.size,
      'aria-label': props['aria-label'],
    }),
}));

// Stockages et navigateur minimal pour les modules importés par Chat.
{
  const makeStore = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    };
  };
  vi.stubGlobal('sessionStorage', makeStore());
  vi.stubGlobal('localStorage', makeStore());
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 0));
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) =>
    clearTimeout(id),
  );
  vi.stubGlobal(
    'Image',
    class {
      set src(_value: string) {}
    },
  );
}
{
  const listeners = new Map<string, Set<() => void>>();
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: () => void) => {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event: Event) => {
      listeners.get(event.type)?.forEach((fn) => fn());
      return true;
    },
    setTimeout: (...args: [() => void, number]) => setTimeout(...args),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (...args: [() => void, number]) => setInterval(...args),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  });
}
vi.stubGlobal(
  'fetch',
  vi.fn(async () => {
    throw new Error('fetch non mocké en test');
  }),
);

import type { Message } from '@ag-ui/core';
import { useFollowUps } from '../src/client/useFollowUps';
import { FollowUps } from '../src/client/FollowUps';
import { ChatTranscript } from '../src/client/ChatTranscript';
import { Chat } from '../src/client/Chat';
import { Composer } from '../src/client/Composer';

const SUGGESTIONS = [
  'Combien de GPU faut-il ?',
  'Quelle quantisation choisir ?',
  'Comment déployer Kimi K3 ?',
];
const USER = { id: 'u1', role: 'user', content: 'Question sur Kimi K3' };
const ASSISTANT = { id: 'a1', role: 'assistant', content: 'Réponse détaillée' };

const roots: ReactTestRenderer[] = [];
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop()!;
    await act(async () => {
      root.unmount();
    });
  }
  vi.clearAllMocks();
  vi.useRealTimers();
  mockMessages.length = 0;
  runAgent.mockResolvedValue({ newMessages: [] });
  (
    globalThis as unknown as { localStorage: { clear: () => void } }
  ).localStorage.clear();
});

// ---------------------------------------------------------------------------
// Hook useFollowUps
// ---------------------------------------------------------------------------

let latestHook: ReturnType<typeof useFollowUps> | null = null;

function HookProbe({
  threadId,
  messages,
  running,
}: {
  threadId: string;
  messages: Message[];
  running: boolean;
}) {
  const result = useFollowUps({ threadId, messages, running });
  latestHook = result;
  return createElement('output', null, result.suggestions.join('|'));
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mountHook(
  props: Parameters<typeof HookProbe>[0],
): Promise<ReactTestRenderer> {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(HookProbe, props));
  });
  roots.push(root);
  await flushMicrotasks();
  return root;
}

async function updateHook(
  root: ReactTestRenderer,
  props: Parameters<typeof HookProbe>[0],
) {
  await act(async () => {
    root.update(createElement(HookProbe, props));
  });
  await flushMicrotasks();
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flushMicrotasks();
}

const followupCalls = () =>
  api.mock.calls.filter(([path]) => String(path).includes('/followups?'));

describe('useFollowUps', () => {
  it('rechargement : un seul appel immédiat, suggestions affichées, aucun polling', async () => {
    vi.useFakeTimers();
    api.mockResolvedValue({ suggestions: SUGGESTIONS, enabled: true });
    const root = await mountHook({
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: false,
    });
    expect(followupCalls()).toHaveLength(1);
    expect(followupCalls()[0][0]).toBe('/conversations/t1/followups?after=a1');
    expect(latestHook!.suggestions).toEqual(SUGGESTIONS);
    await advance(30_000);
    expect(followupCalls()).toHaveLength(1);
    void root;
  });

  it('fin de tour : interroge toutes les 1,5 s et affiche dès que les suggestions arrivent', async () => {
    vi.useFakeTimers();
    let calls = 0;
    api.mockImplementation(async () => {
      calls += 1;
      if (calls < 3) return { suggestions: [], enabled: true };
      return { suggestions: SUGGESTIONS, enabled: true };
    });
    const root = await mountHook({
      threadId: 't1',
      messages: [USER as Message],
      running: true,
    });
    expect(followupCalls()).toHaveLength(0);
    await updateHook(root, {
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: false,
    });
    expect(followupCalls()).toHaveLength(1);
    expect(latestHook!.suggestions).toEqual([]);
    await advance(1_500);
    expect(followupCalls()).toHaveLength(2);
    expect(latestHook!.suggestions).toEqual([]);
    await advance(1_500);
    expect(followupCalls()).toHaveLength(3);
    expect(latestHook!.suggestions).toEqual(SUGGESTIONS);
    // Plus aucun appel une fois les suggestions obtenues.
    await advance(30_000);
    expect(followupCalls()).toHaveLength(3);
  });

  it('arrête le polling après 14 tentatives', async () => {
    vi.useFakeTimers();
    api.mockResolvedValue({ suggestions: [], enabled: true });
    const root = await mountHook({
      threadId: 't1',
      messages: [USER as Message],
      running: true,
    });
    await updateHook(root, {
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: false,
    });
    expect(followupCalls()).toHaveLength(1);
    for (let i = 0; i < 20; i += 1) await advance(1_500);
    expect(followupCalls()).toHaveLength(14);
    expect(latestHook!.suggestions).toEqual([]);
  });

  it('enabled:false : un seul appel, aucun affichage, aucun polling supplémentaire', async () => {
    vi.useFakeTimers();
    api.mockResolvedValue({ suggestions: SUGGESTIONS, enabled: false });
    const root = await mountHook({
      threadId: 't1',
      messages: [USER as Message],
      running: true,
    });
    await updateHook(root, {
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: false,
    });
    expect(followupCalls()).toHaveLength(1);
    expect(latestHook!.suggestions).toEqual([]);
    await advance(30_000);
    expect(followupCalls()).toHaveLength(1);
    expect(latestHook!.suggestions).toEqual([]);
  });

  it('vide les suggestions dès que running repasse à true', async () => {
    vi.useFakeTimers();
    api.mockResolvedValue({ suggestions: SUGGESTIONS, enabled: true });
    const root = await mountHook({
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: false,
    });
    expect(latestHook!.suggestions).toEqual(SUGGESTIONS);
    await updateHook(root, {
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: true,
    });
    expect(latestHook!.suggestions).toEqual([]);
    // Aucune nouvelle requête pendant le tour.
    const before = followupCalls().length;
    await advance(30_000);
    expect(followupCalls()).toHaveLength(before);
  });

  it('changement de fil : vide les suggestions, annule l’ancien polling et interroge le nouveau fil une fois', async () => {
    vi.useFakeTimers();
    api.mockImplementation(async (path: string) => {
      if (path.includes('/conversations/t1/'))
        return { suggestions: [], enabled: true };
      return { suggestions: SUGGESTIONS, enabled: true };
    });
    const root = await mountHook({
      threadId: 't1',
      messages: [USER as Message],
      running: true,
    });
    await updateHook(root, {
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: false,
    });
    expect(followupCalls()).toHaveLength(1);
    await advance(1_500);
    expect(followupCalls()).toHaveLength(2);
    await updateHook(root, {
      threadId: 't2',
      messages: [
        { id: 'u2', role: 'user', content: 'Autre fil' } as Message,
        { id: 'a2', role: 'assistant', content: 'Autre réponse' } as Message,
      ],
      running: false,
    });
    expect(followupCalls().at(-1)![0]).toBe(
      '/conversations/t2/followups?after=a2',
    );
    expect(latestHook!.suggestions).toEqual(SUGGESTIONS);
    const total = followupCalls().length;
    await advance(30_000);
    expect(followupCalls()).toHaveLength(total);
  });

  it('démontage : le polling est annulé', async () => {
    vi.useFakeTimers();
    api.mockResolvedValue({ suggestions: [], enabled: true });
    const root = await mountHook({
      threadId: 't1',
      messages: [USER as Message],
      running: true,
    });
    await updateHook(root, {
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: false,
    });
    expect(followupCalls()).toHaveLength(1);
    await act(async () => {
      root.unmount();
    });
    roots.pop();
    await advance(30_000);
    expect(followupCalls()).toHaveLength(1);
  });

  it('erreurs réseau ignorées : aucune exception, aucun toast, aucune suggestion', async () => {
    vi.useFakeTimers();
    api.mockRejectedValue(new Error('réseau coupé'));
    const root = await mountHook({
      threadId: 't1',
      messages: [USER as Message],
      running: true,
    });
    await updateHook(root, {
      threadId: 't1',
      messages: [USER as Message, ASSISTANT as Message],
      running: false,
    });
    expect(latestHook!.suggestions).toEqual([]);
    await advance(30_000);
    expect(latestHook!.suggestions).toEqual([]);
    expect(followupCalls()).toHaveLength(14);
  });
});

// ---------------------------------------------------------------------------
// Composant FollowUps et placement dans ChatTranscript
// ---------------------------------------------------------------------------

describe('FollowUps', () => {
  it('rend trois boutons natifs dans un groupe intitulé « Questions de suivi »', () => {
    const html = renderToStaticMarkup(
      createElement(FollowUps, {
        suggestions: SUGGESTIONS,
        running: false,
        onPick: () => {},
      }),
    );
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Questions de suivi"');
    expect(html.match(/<button type="button"/g)).toHaveLength(3);
    for (const suggestion of SUGGESTIONS) expect(html).toContain(suggestion);
  });

  it('ne rend rien pendant un tour ou sans suggestion', () => {
    expect(
      renderToStaticMarkup(
        createElement(FollowUps, {
          suggestions: SUGGESTIONS,
          running: true,
          onPick: () => {},
        }),
      ),
    ).toBe('');
    expect(
      renderToStaticMarkup(
        createElement(FollowUps, {
          suggestions: [],
          running: false,
          onPick: () => {},
        }),
      ),
    ).toBe('');
  });

  it('clic : transmet le texte exact de la question', async () => {
    const onPick = vi.fn();
    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(
        createElement(FollowUps, {
          suggestions: SUGGESTIONS,
          running: false,
          onPick,
        }),
      );
    });
    roots.push(root);
    const buttons = root.root.findAllByType('button');
    expect(buttons).toHaveLength(3);
    await act(async () => {
      buttons[1].props.onClick();
    });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(SUGGESTIONS[1]);
  });

  it('ChatTranscript place le groupe sous les actions de la dernière réponse', () => {
    const html = renderToStaticMarkup(
      createElement(ChatTranscript, {
        messages: [USER as Message, ASSISTANT as Message],
        calls: [],
        followUps: SUGGESTIONS,
        onFollowUp: () => {},
        running: false,
      }),
    );
    expect(html).toContain('Questions de suivi');
    expect(html.indexOf('message-actions')).toBeGreaterThan(-1);
    expect(html.indexOf('message-actions')).toBeLessThan(
      html.indexOf('Questions de suivi'),
    );
  });

  it('ChatTranscript masque les questions pendant un tour', () => {
    const html = renderToStaticMarkup(
      createElement(ChatTranscript, {
        messages: [USER as Message, ASSISTANT as Message],
        calls: [],
        followUps: SUGGESTIONS,
        onFollowUp: () => {},
        running: true,
      }),
    );
    expect(html).not.toContain('Questions de suivi');
  });
});

// ---------------------------------------------------------------------------
// Intégration Chat : fin de tour, clic, tour en cours, rechargement
// ---------------------------------------------------------------------------

const dot = {
  id: 'dot-1',
  spaceId: 'space-1',
  name: 'Leo',
  instructions: 'Aide.',
  provider: null,
  model: null,
  reasoningEffort: null,
  avatar: 'classic',
  createdAt: 0,
} as never;
const thread = { id: 'thread-1', dotId: 'dot-1', title: 'T' } as never;

type FollowUpHandler = (path: string) => unknown | Promise<unknown>;

function mockApi(onFollowUp?: FollowUpHandler) {
  api.mockImplementation(async (path: string) => {
    if (path === '/models') return { default: null, providers: [] };
    if (path.endsWith('/page-context')) return null;
    if (path.includes('/followups?')) {
      return onFollowUp ? onFollowUp(path) : { suggestions: [], enabled: true };
    }
    return {};
  });
}

async function mountChat() {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      createElement(Chat, {
        thread,
        dot,
        onConsumed: () => {},
        voiceReady: false,
        calls: [],
        paused: false,
        onSaved: () => {},
        onSchedule: () => {},
        railOpen: false,
        onRailChange: () => {},
      }),
    );
    roots.push(root);
  });
  await act(async () => {});
  await flushMicrotasks();
  return root;
}

async function typeDraft(root: ReactTestRenderer, text: string) {
  const composer = root.root.findByType(Composer);
  await act(async () => {
    composer.props.onTextChange(text);
  });
  await act(async () => {});
}

function submitForm(root: ReactTestRenderer) {
  const form = root.root.findByType('form' as never) as unknown as {
    props: { onSubmit: (event: { preventDefault: () => void }) => void };
  };
  form.props.onSubmit({ preventDefault: () => {} });
}

function followUpGroup(root: ReactTestRenderer) {
  return root.root.findAllByProps({ 'aria-label': 'Questions de suivi' });
}

describe('Chat — questions de suivi', () => {
  beforeEach(() => {
    runAgent.mockReset();
    addMessage.mockReset();
    setMessages.mockReset();
    mockMessages.length = 0;
    api.mockReset();
  });

  it('fin de tour : affiche les 3 suggestions sous le dernier message assistant', async () => {
    mockMessages.push(USER, ASSISTANT);
    let calls = 0;
    mockApi(() => {
      calls += 1;
      if (calls === 1) return { suggestions: [], enabled: true };
      return { suggestions: SUGGESTIONS, enabled: true };
    });
    let resolveRun!: (value: unknown) => void;
    runAgent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRun = resolve;
        }),
    );
    const root = await mountChat();
    expect(followupCalls()).toHaveLength(1);
    expect(followUpGroup(root)).toHaveLength(0);

    await typeDraft(root, 'Relance');
    await act(async () => {
      submitForm(root);
    });
    await flushMicrotasks();
    // Pendant le tour : rien.
    expect(followUpGroup(root)).toHaveLength(0);

    await act(async () => {
      resolveRun({ newMessages: [{ role: 'assistant', content: 'ok' }] });
    });
    await flushMicrotasks();

    const groups = followUpGroup(root);
    expect(groups).toHaveLength(1);
    expect(groups[0].findAllByType('button')).toHaveLength(3);
    expect(
      groups[0].findAllByType('button').map((button) => button.props.children),
    ).toEqual(SUGGESTIONS);
    expect(followupCalls().at(-1)![0]).toBe(
      '/conversations/thread-1/followups?after=a1',
    );
    const bubbles = root.root.findAll(
      (node) =>
        typeof node.props.className === 'string' &&
        node.props.className.includes('chat-bubble assistant'),
    );
    expect(bubbles).toHaveLength(1);
    expect(
      bubbles[0].findAllByProps({ 'aria-label': 'Questions de suivi' }),
    ).toHaveLength(1);
    const json = JSON.stringify(root.toJSON());
    expect(json.indexOf('message-actions')).toBeGreaterThan(-1);
    expect(json.indexOf('message-actions')).toBeLessThan(
      json.indexOf('Questions de suivi'),
    );
  });

  it('rechargement : un seul appel, suggestions affichées si présentes', async () => {
    mockMessages.push(USER, ASSISTANT);
    mockApi(() => ({ suggestions: SUGGESTIONS, enabled: true }));
    const root = await mountChat();
    expect(followupCalls()).toHaveLength(1);
    expect(followUpGroup(root)).toHaveLength(1);
    expect(
      followUpGroup(root)[0]
        .findAllByType('button')
        .map((button) => button.props.children),
    ).toEqual(SUGGESTIONS);
  });

  it('clic : envoie le texte exact de la suggestion et masque les questions', async () => {
    mockMessages.push(USER, ASSISTANT);
    mockApi((path) =>
      path.endsWith('after=a1')
        ? { suggestions: SUGGESTIONS, enabled: true }
        : { suggestions: [], enabled: true },
    );
    let resolveRun!: (value: unknown) => void;
    runAgent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRun = resolve;
        }),
    );
    const root = await mountChat();
    const buttons = followUpGroup(root)[0].findAllByType('button');
    await act(async () => {
      buttons[1].props.onClick();
    });
    await flushMicrotasks();
    expect(addMessage).toHaveBeenCalledTimes(1);
    expect(addMessage.mock.calls[0][0]).toMatchObject({
      role: 'user',
      content: SUGGESTIONS[1],
    });
    expect(runAgent).toHaveBeenCalledTimes(1);
    expect(followUpGroup(root)).toHaveLength(0);
    // Termine le tour proprement.
    mockMessages.push({
      id: 'a2',
      role: 'assistant',
      content: 'Nouvelle réponse',
    });
    await act(async () => {
      resolveRun({ newMessages: [{ role: 'assistant', content: 'ok' }] });
    });
    await flushMicrotasks();
  });

  it('pendant un tour (running) : aucune suggestion affichée', async () => {
    mockMessages.push(USER, ASSISTANT);
    mockApi(() => ({ suggestions: SUGGESTIONS, enabled: true }));
    let resolveRun!: (value: unknown) => void;
    runAgent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRun = resolve;
        }),
    );
    const root = await mountChat();
    expect(followUpGroup(root)).toHaveLength(1);
    await typeDraft(root, 'Deuxième question');
    await act(async () => {
      submitForm(root);
    });
    await flushMicrotasks();
    expect(followUpGroup(root)).toHaveLength(0);
    mockMessages.push({
      id: 'a2',
      role: 'assistant',
      content: 'Nouvelle réponse',
    });
    await act(async () => {
      resolveRun({ newMessages: [{ role: 'assistant', content: 'ok' }] });
    });
    await flushMicrotasks();
  });
});
