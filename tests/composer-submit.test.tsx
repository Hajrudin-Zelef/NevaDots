import { expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createElement, type ReactNode } from 'react';
import { Composer } from '../src/client/Composer';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function renderComposer(
  submitLabel?: string,
  hideSource?: boolean,
  webSearch?: { on: boolean; onToggle: () => void; disabled?: boolean },
  reasoning?: {
    effort: string | null;
    onSet: () => void;
    levels?: string[] | null;
  },
  extras?: { agentChip?: ReactNode; quoteCard?: ReactNode },
  keyboard?: {
    text?: string;
    canSubmitOnEnter?: boolean;
    onHistoryPrev?: () => void;
    onHistoryNext?: () => void;
  },
) {
  const nothing: ReactNode = null;
  let renderer: ReactTestRenderer;
  act(() => {
    renderer = create(
      createElement(Composer, {
        text: keyboard?.text ?? 'Bonjour',
        onTextChange: () => {},
        placeholder: 'Écrire',
        inputAriaLabel: 'Composer',
        canSubmitOnEnter: keyboard?.canSubmitOnEnter ?? true,
        onSubmit: () => {},
        submitDisabled: false,
        submitTitle: 'Envoyer',
        submitAriaLabel: 'Envoyer',
        submitLabel,
        hideSource,
        webSearchOn: webSearch?.on,
        onToggleWebSearch: webSearch?.onToggle,
        webSearchDisabled: webSearch?.disabled,
        sourceOpen: false,
        onToggleSource: () => {},
        source: '',
        onSourceChange: () => {},
        menuOpen: false,
        onToggleMenu: () => {},
        menu: nothing,
        dotId: 'd1',
        modelValue: '',
        modelOptions: { default: null, providers: [] },
        defaultModelLabel: null,
        onModelSaved: () => Promise.resolve(),
        onModelError: () => {},
        reasoningEffort: reasoning?.effort ?? 'none',
        onSetReasoningEffort: reasoning?.onSet ?? (() => {}),
        reasoningLevels: reasoning?.levels,
        note: nothing,
        agentChip: extras?.agentChip,
        quoteCard: extras?.quoteCard,
        onHistoryPrev: keyboard?.onHistoryPrev,
        onHistoryNext: keyboard?.onHistoryNext,
      }),
    );
  });
  return renderer!;
}

it('bouton libellé quand submitLabel est fourni (écran d’accueil)', () => {
  const renderer = renderComposer('Démarrer');
  const labeled = renderer.root.findByProps({
    className: 'send-button send-labeled',
  });
  expect(labeled.type).toBe('button');
  // Le libellé vit dans un `<span>` : sur téléphone il est masqué (pastille
  // seule) sans retirer le texte du bouton ni son `aria-label`.
  const label = renderer.root.findByProps({ className: 'send-label' });
  expect(
    label.children.some(
      (child: unknown) =>
        typeof child === 'string' && child.includes('Démarrer'),
    ),
  ).toBe(true);
});

it('pastille flèche seule sans submitLabel (conversation en cours)', () => {
  const renderer = renderComposer(undefined);
  const buttons = renderer.root.findAllByType('button');
  const sends = buttons.filter(
    (b) =>
      typeof b.props.className === 'string' &&
      b.props.className.split(' ').includes('send-button'),
  );
  expect(sends).toHaveLength(1);
  expect(sends[0].props.className).not.toContain('send-labeled');
});

it('masque le globe sur le composer d’accueil (hideSource)', () => {
  const renderer = renderComposer('Démarrer', true);
  const labels = renderer.root
    .findAllByType('button')
    .map((b) => b.props['aria-label']);
  expect(labels).not.toContain('Ajouter une page web');
  expect(labels).not.toContain('Recherche web');
});

it('aucun bouton aide dans le composer', () => {
  for (const renderer of [
    renderComposer(undefined),
    renderComposer('Démarrer', true),
  ]) {
    const labels = renderer.root
      .findAllByType('button')
      .map((b) => b.props['aria-label']);
    expect(labels).not.toContain('Aide pour rédiger un prompt');
  }
});

it('affiche le globe par défaut (conversation en cours)', () => {
  const renderer = renderComposer(undefined);
  const labels = renderer.root
    .findAllByType('button')
    .map((b) => b.props['aria-label']);
  expect(labels).toContain('Ajouter une page web');
});

it('globe = interrupteur websearch quand le handler est fourni', () => {
  const onToggle = vi.fn();
  const renderer = renderComposer(undefined, false, {
    on: true,
    onToggle,
  });
  const globe = renderer.root.findByProps({ 'aria-label': 'Recherche web' });
  expect(globe.props['aria-pressed']).toBe(true);
  expect(String(globe.props.title)).toContain('activée');
  act(() => {
    globe.props.onClick();
  });
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it('globe reste une source quand aucun handler websearch (comportement historique)', () => {
  const renderer = renderComposer(undefined);
  const globe = renderer.root.findByProps({
    'aria-label': 'Ajouter une page web',
  });
  expect(globe).toBeTruthy();
});

it('réflexion : un seul select, « Aucune » désactive et « Auto » réactive (lot 2)', () => {
  const onSet = vi.fn();
  const renderer = renderComposer(undefined, false, undefined, {
    effort: 'high',
    onSet,
    levels: ['low', 'high'],
  });
  // Plus de bouton cerveau séparé : un seul contrôle.
  expect(
    renderer.root.findAll(
      (node) =>
        node.type === 'button' &&
        String(node.props['aria-label'] ?? '').startsWith('Réflexion :'),
    ),
  ).toEqual([]);
  const select = renderer.root.findByProps({
    'aria-label': 'Variante de raisonnement',
  });
  act(() => {
    select.props.onChange({ target: { value: 'none' } });
  });
  expect(onSet).toHaveBeenCalledWith('none');
  act(() => {
    select.props.onChange({ target: { value: 'auto' } });
  });
  expect(onSet).toHaveBeenLastCalledWith(null);
});

it('option non native grisée avec motif au survol', () => {
  const renderer = renderComposer(undefined, false, undefined, {
    effort: null,
    onSet: () => {},
    levels: ['low'],
  });
  const options = renderer.root.findAllByType('option');
  const max = options.find((o) => o.props.value === 'max')!;
  expect(max.props.disabled).toBe(true);
  expect(String(max.props.title)).toContain('non supporté nativement');
  const low = options.find((o) => o.props.value === 'low')!;
  expect(low.props.disabled).toBeFalsy();
});

it('chip modèle en chargement : inerte au lieu de non rendue (providers vides)', () => {
  const renderer = renderComposer(undefined);
  const loading = renderer.root.findByProps({
    'aria-label': 'Modèles en cours de chargement',
  });
  expect(loading.type).toBe('span');
  expect(loading.props.role).toBe('status');
  // Inerte : pas un bouton, pas cliquable.
  expect(renderer.root.findAllByType('button')).not.toContainEqual(loading);
});

it('chip agent rendue avant la chip modèle quand fournie', () => {
  const renderer = renderComposer(undefined, false, undefined, undefined, {
    agentChip: createElement(
      'button',
      {
        type: 'button',
        className: 'agent-chip',
        'aria-label': 'Agent actif : Leo',
      },
      'Leo',
    ),
  });
  const chip = renderer.root.findByProps({ 'aria-label': 'Agent actif : Leo' });
  expect(chip.type).toBe('button');
  expect(chip.children).toContain('Leo');
});

it('carte de citation rendue au-dessus du textarea quand fournie', () => {
  const renderer = renderComposer(undefined, false, undefined, undefined, {
    quoteCard: createElement(
      'div',
      { className: 'quote-card' },
      createElement('blockquote', null, 'texte cité'),
    ),
  });
  const card = renderer.root.findByProps({ className: 'quote-card' });
  expect(card.findByType('blockquote').children).toContain('texte cité');
});

function composerKeyEvent(init: {
  key?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  value?: string;
  selectionStart?: number;
}) {
  const preventDefault = vi.fn();
  const requestSubmit = vi.fn();
  return {
    preventDefault,
    requestSubmit,
    event: {
      key: init.key ?? 'Enter',
      shiftKey: init.shiftKey ?? false,
      ctrlKey: init.ctrlKey ?? false,
      metaKey: init.metaKey ?? false,
      altKey: false,
      nativeEvent: { isComposing: false, keyCode: 13 },
      preventDefault,
      currentTarget: {
        value: init.value ?? 'Bonjour',
        selectionStart: init.selectionStart ?? 0,
        form: { requestSubmit },
      },
    },
  };
}

it('bureau : Entrée envoie, Maj+Entrée laisse le saut de ligne natif', () => {
  const renderer = renderComposer();
  const textarea = renderer.root.findByType('textarea');
  const send = composerKeyEvent({ key: 'Enter' });
  act(() => {
    textarea.props.onKeyDown(send.event);
  });
  expect(send.preventDefault).toHaveBeenCalledTimes(1);
  expect(send.requestSubmit).toHaveBeenCalledTimes(1);
  const newline = composerKeyEvent({ key: 'Enter', shiftKey: true });
  act(() => {
    textarea.props.onKeyDown(newline.event);
  });
  expect(newline.preventDefault).not.toHaveBeenCalled();
  expect(newline.requestSubmit).not.toHaveBeenCalled();
});

it('mobile tactile : Entrée reste un saut de ligne, Ctrl+Entrée envoie', () => {
  vi.stubGlobal('window', {
    matchMedia: () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
  try {
    const renderer = renderComposer();
    const textarea = renderer.root.findByType('textarea');
    const enter = composerKeyEvent({ key: 'Enter' });
    act(() => {
      textarea.props.onKeyDown(enter.event);
    });
    expect(enter.preventDefault).not.toHaveBeenCalled();
    expect(enter.requestSubmit).not.toHaveBeenCalled();
    const ctrl = composerKeyEvent({ key: 'Enter', ctrlKey: true });
    act(() => {
      textarea.props.onKeyDown(ctrl.event);
    });
    expect(ctrl.preventDefault).toHaveBeenCalledTimes(1);
    expect(ctrl.requestSubmit).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('flèches ↑/↓ : naviguent dans l’historique en bord de texte seulement', () => {
  const onHistoryPrev = vi.fn();
  const onHistoryNext = vi.fn();
  const value = 'ligne 1\nligne 2';
  const renderer = renderComposer(
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    { text: value, onHistoryPrev, onHistoryNext },
  );
  const textarea = renderer.root.findByType('textarea');
  const up = composerKeyEvent({
    key: 'ArrowUp',
    value,
    selectionStart: 0,
  });
  act(() => {
    textarea.props.onKeyDown(up.event);
  });
  expect(up.preventDefault).toHaveBeenCalledTimes(1);
  expect(onHistoryPrev).toHaveBeenCalledTimes(1);
  const down = composerKeyEvent({
    key: 'ArrowDown',
    value,
    selectionStart: value.length,
  });
  act(() => {
    textarea.props.onKeyDown(down.event);
  });
  expect(down.preventDefault).toHaveBeenCalledTimes(1);
  expect(onHistoryNext).toHaveBeenCalledTimes(1);
  const middle = composerKeyEvent({
    key: 'ArrowUp',
    value,
    selectionStart: 10,
  });
  act(() => {
    textarea.props.onKeyDown(middle.event);
  });
  expect(onHistoryPrev).toHaveBeenCalledTimes(1);
});
