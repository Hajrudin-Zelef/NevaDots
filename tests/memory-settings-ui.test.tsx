import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Memory, Settings } from '../src/shared/types';
import { MemorySettingsPanel } from '../src/client/MemorySettingsPanel';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const baseSettings: Settings = {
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

const memory: Memory = {
  id: 'm1',
  userId: 'owner',
  text: 'Je préfère les réponses courtes.',
  createdAt: Date.UTC(2026, 11, 20, 12),
  source: 'extracted',
  origin: 'chat',
  threadId: 'thread-abcdef12',
  messageId: 'msg-98765432',
};

const roots: ReactTestRenderer[] = [];
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop()!;
    await act(async () => {
      root.unmount();
    });
  }
  vi.restoreAllMocks();
});

function props(
  overrides: Partial<Parameters<typeof MemorySettingsPanel>[0]> = {},
) {
  return {
    settings: baseSettings,
    memories: [memory],
    memoryExtractionAvailable: true,
    onPatchSettings: vi.fn(async (patch) => ({ ...baseSettings, ...patch })),
    onSyncSettings: vi.fn(async () => baseSettings),
    onAddMemory: vi.fn(),
    onEditMemory: vi.fn(),
    onDeleteMemory: vi.fn(async () => {}),
    onForgetAll: vi.fn(async () => {}),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function mount(p: Parameters<typeof MemorySettingsPanel>[0]) {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(MemorySettingsPanel, p));
  });
  roots.push(root);
  return root;
}

function checkbox(root: ReactTestRenderer, label: string) {
  return root.root.findByProps({ 'aria-label': label });
}

function text(root: ReactTestRenderer): string {
  return JSON.stringify(root.toJSON());
}

describe('MemorySettingsPanel', () => {
  it('présente les cinq sections, les explications clés et les états', () => {
    const html = renderToStaticMarkup(
      createElement(MemorySettingsPanel, props()),
    );
    expect(html).toContain('Fonctionnement général');
    expect(html).toContain('Apprentissage automatique');
    expect(html).toContain('Utilisation de la mémoire');
    expect(html).toContain('Gestion des souvenirs');
    expect(html).toContain('Transparence');
    expect(html).toContain('Activée');
    expect(html).toContain('2 faits');
    expect(html).toContain('suppositions');
    expect(html).toContain('secrets');
    expect(html).toContain('Retiens que');
    expect(html).toContain('appels annexes');
    expect(html).toContain('Conserver un souvenir ne signifie pas l’utiliser');
    expect(html).toContain('Je préfère les réponses courtes.');
    expect(html).toContain('Extraction de tour');
    expect(html).toContain('Modifier le souvenir');
    expect(html).toContain('Supprimer le souvenir');
    expect(html).toContain('Tout oublier');
  });

  it('distingue désactivée par l’utilisateur et indisponible côté serveur', () => {
    const userOff = renderToStaticMarkup(
      createElement(
        MemorySettingsPanel,
        props({ settings: { ...baseSettings, memoryAutoExtract: false } }),
      ),
    );
    expect(userOff).toContain('Désactivée par vous');
    expect(userOff).not.toContain('Indisponible');

    const unavailable = renderToStaticMarkup(
      createElement(
        MemorySettingsPanel,
        props({ memoryExtractionAvailable: false }),
      ),
    );
    expect(unavailable).toContain('Indisponible');
    expect(unavailable).toContain('serveur');
    expect(unavailable).not.toContain('Désactivée par vous');
    expect(unavailable).toMatch(
      /aria-label="Extraction automatique"[^>]*disabled/,
    );
  });

  it('désactive les interrupteurs enfants quand le maître est coupé, mais laisse gérer les souvenirs', async () => {
    const p = props({ settings: { ...baseSettings, memoryAllowed: false } });
    const root = await mount(p);
    expect(checkbox(root, 'Mémoire activée').props.checked).toBe(false);
    expect(checkbox(root, 'Extraction automatique').props.disabled).toBe(true);
    expect(
      checkbox(root, 'Utiliser les souvenirs dans les conversations').props
        .disabled,
    ).toBe(true);
    expect(text(root)).toContain('Désactivée');
    expect(text(root)).toContain('Je préfère les réponses courtes.');
    const edit = root.root.findByProps({
      'aria-label': 'Modifier le souvenir',
    });
    const remove = root.root.findByProps({
      'aria-label': 'Supprimer le souvenir',
    });
    expect(edit.props.disabled).toBeFalsy();
    expect(remove.props.disabled).toBeFalsy();
    const forget = root.root.findByProps({
      'aria-label': 'Tout oublier',
    });
    expect(forget.props.disabled).toBeFalsy();
    expect(
      root.root.findByProps({ 'aria-label': 'Ajouter un souvenir' }).props
        .disabled,
    ).toBe(true);
  });

  it('enregistre un interrupteur avec état d’attente, confirmation et sans appel redondant', async () => {
    const pending = deferred<Settings>();
    const onPatchSettings = vi.fn(() => pending.promise);
    const p = props({ onPatchSettings });
    const root = await mount(p);
    const auto = checkbox(root, 'Extraction automatique');
    await act(async () => {
      auto.props.onChange({ target: { checked: false } });
    });
    expect(onPatchSettings).toHaveBeenCalledTimes(1);
    expect(onPatchSettings).toHaveBeenCalledWith({ memoryAutoExtract: false });
    expect(checkbox(root, 'Extraction automatique').props.disabled).toBe(true);
    // Un second clic sur le même champ pendant l'enregistrement est ignoré.
    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
    });
    expect(onPatchSettings).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ ...baseSettings, memoryAutoExtract: false });
    });
    expect(checkbox(root, 'Extraction automatique').props.checked).toBe(false);
    expect(checkbox(root, 'Extraction automatique').props.disabled).toBe(false);
    expect(text(root)).toContain('Réglage enregistré');
    // Valeur identique : aucun PATCH redondant.
    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
    });
    expect(onPatchSettings).toHaveBeenCalledTimes(1);
  });

  it('gère les modifications concurrentes sans écraser ni rollback incorrect', async () => {
    const first = deferred<Settings>();
    const second = deferred<Settings>();
    const onPatchSettings = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onSyncSettings = vi.fn(async () => baseSettings);
    const root = await mount(props({ onPatchSettings, onSyncSettings }));

    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
      checkbox(
        root,
        'Utiliser les souvenirs dans les conversations',
      ).props.onChange({ target: { checked: false } });
    });
    expect(onPatchSettings).toHaveBeenNthCalledWith(1, {
      memoryAutoExtract: false,
    });
    expect(onPatchSettings).toHaveBeenNthCalledWith(2, {
      memoryInjectionEnabled: false,
    });

    // Réponse 2 d'abord, puis réponse 1 contenant une valeur périmée pour le champ 2.
    await act(async () => {
      second.resolve({
        ...baseSettings,
        memoryAutoExtract: true,
        memoryInjectionEnabled: false,
      });
    });
    await act(async () => {
      first.resolve({
        ...baseSettings,
        memoryAutoExtract: false,
        memoryInjectionEnabled: true,
      });
    });
    expect(checkbox(root, 'Extraction automatique').props.checked).toBe(false);
    expect(
      checkbox(root, 'Utiliser les souvenirs dans les conversations').props
        .checked,
    ).toBe(false);
  });

  it('un échec resynchronise le serveur sans annuler un champ réussi', async () => {
    const failed = deferred<Settings>();
    const ok = deferred<Settings>();
    const onPatchSettings = vi
      .fn()
      .mockImplementationOnce(() => failed.promise)
      .mockImplementationOnce(() => ok.promise);
    const onSyncSettings = vi.fn(async () => ({
      ...baseSettings,
      memoryAutoExtract: true,
      memoryInjectionEnabled: false,
    }));
    const root = await mount(props({ onPatchSettings, onSyncSettings }));

    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
      checkbox(
        root,
        'Utiliser les souvenirs dans les conversations',
      ).props.onChange({ target: { checked: false } });
    });
    await act(async () => {
      ok.resolve({ ...baseSettings, memoryInjectionEnabled: false });
    });
    await act(async () => {
      failed.reject(new Error('Conflit serveur.'));
    });
    await vi.waitFor(() => expect(onSyncSettings).toHaveBeenCalledTimes(1));
    expect(text(root)).toContain('Conflit serveur.');
    expect(checkbox(root, 'Extraction automatique').props.checked).toBe(true);
    expect(
      checkbox(root, 'Utiliser les souvenirs dans les conversations').props
        .checked,
    ).toBe(false);
  });

  it('gère modification, suppression individuelle, ajout et « Tout oublier » confirmé', async () => {
    const p = props();
    const root = await mount(p);
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Modifier le souvenir' })
        .props.onClick();
    });
    expect(p.onEditMemory).toHaveBeenCalledWith(memory);
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Supprimer le souvenir' })
        .props.onClick();
    });
    await vi.waitFor(() =>
      expect(p.onDeleteMemory).toHaveBeenCalledWith(memory),
    );
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Ajouter un souvenir' })
        .props.onClick();
    });
    expect(p.onAddMemory).toHaveBeenCalledTimes(1);

    expect(p.onForgetAll).not.toHaveBeenCalled();
    await act(async () => {
      root.root.findByProps({ 'aria-label': 'Tout oublier' }).props.onClick();
    });
    expect(p.onForgetAll).not.toHaveBeenCalled();
    expect(text(root)).toContain('Confirmer');
    await act(async () => {
      root.root.findByProps({ 'aria-label': 'Tout oublier' }).props.onClick();
    });
    await vi.waitFor(() => expect(p.onForgetAll).toHaveBeenCalledTimes(1));
    expect(text(root)).not.toContain('Confirmer la suppression');
  });

  it('affiche une erreur de suppression sans masquer les souvenirs', async () => {
    const p = props({
      onDeleteMemory: vi.fn(async () => {
        throw new Error('Suppression impossible.');
      }),
    });
    const root = await mount(p);
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Supprimer le souvenir' })
        .props.onClick();
    });
    await vi.waitFor(() =>
      expect(text(root)).toContain('Suppression impossible.'),
    );
    expect(text(root)).toContain('Je préfère les réponses courtes.');
  });
});
