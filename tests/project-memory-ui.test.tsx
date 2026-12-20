import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  Dot,
  Memory,
  ProjectMemory,
  ProjectMemorySettings,
  Settings,
  Space,
} from '../src/shared/types';
import { ProjectMemoryPanel } from '../src/client/ProjectMemoryPanel';
import { MemoryModule } from '../src/client/MemoryModule';
import { MemoryProvenance } from '../src/client/MemoryProvenance';
import { DotAccessPermissions } from '../src/client/WorkspaceDialog';
import type { MemorySettingsPanelProps } from '../src/client/MemorySettingsPanel';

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

const accountMemory: Memory = {
  id: 'm1',
  userId: 'owner',
  text: 'Je préfère les réponses courtes.',
  createdAt: Date.UTC(2026, 11, 20, 12),
  source: 'extracted',
  origin: 'chat',
  threadId: 'thread-abcdef12',
  messageId: 'msg-98765432',
};

const projectSettings: ProjectMemorySettings = {
  enabled: true,
  autoExtract: true,
  injectEnabled: true,
};

const projectMemory: ProjectMemory = {
  id: 'pm1',
  userId: 'owner',
  scopeType: 'space',
  scopeId: 'space-1',
  text: 'L’Espace Atelier utilise SQLite.',
  createdAt: Date.UTC(2026, 11, 20, 13),
  source: 'extracted',
  origin: 'chat',
  threadId: 'thread-proj-1234',
  messageId: 'msg-proj-5678',
};

const spaceA: Space = {
  id: 'space-1',
  name: 'Atelier',
  description: '',
  createdAt: 1,
};
const spaceB: Space = {
  id: 'space-2',
  name: 'Recherche',
  description: '',
  createdAt: 2,
};
const dotA: Dot = {
  id: 'dot-1',
  userId: 'owner',
  spaceId: spaceA.id,
  spaceIds: [spaceA.id],
  name: 'LEO',
  instructions: 'Aide-moi.',
  researchAllowed: true,
  memoryAllowed: true,
  projectMemoryAllowed: true,
  createdAt: 1,
};
const dotB: Dot = {
  ...dotA,
  id: 'dot-2',
  name: 'Muse',
  spaceId: spaceB.id,
  spaceIds: [spaceB.id],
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function panelProps(
  overrides: Partial<Parameters<typeof ProjectMemoryPanel>[0]> = {},
): Parameters<typeof ProjectMemoryPanel>[0] {
  return {
    scopeType: 'space',
    scopeLabel: 'Atelier',
    settings: projectSettings,
    memories: [projectMemory],
    memoryExtractionAvailable: true,
    onPatchSettings: vi.fn(async (patch) => ({
      ...projectSettings,
      ...patch,
    })),
    onSyncSettings: vi.fn(async () => projectSettings),
    onAddMemory: vi.fn(),
    onEditMemory: vi.fn(),
    onDeleteMemory: vi.fn(async () => {}),
    onForgetAll: vi.fn(async () => {}),
    ...overrides,
  };
}

async function mount(element: React.ReactElement) {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(element);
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

function accountProps(): MemorySettingsPanelProps {
  return {
    settings: baseSettings,
    memories: [accountMemory],
    memoryExtractionAvailable: true,
    onPatchSettings: vi.fn(async (patch) => ({ ...baseSettings, ...patch })),
    onSyncSettings: vi.fn(async () => baseSettings),
    onAddMemory: vi.fn(),
    onEditMemory: vi.fn(),
    onDeleteMemory: vi.fn(async () => {}),
    onForgetAll: vi.fn(async () => {}),
  };
}

describe('ProjectMemoryPanel', () => {
  it('présente les cinq sections, le scope, les règles de séparation et la provenance', () => {
    const html = renderToStaticMarkup(
      createElement(ProjectMemoryPanel, panelProps()),
    );
    expect(html).toContain('Fonctionnement général');
    expect(html).toContain('Apprentissage automatique');
    expect(html).toContain('Utilisation de la mémoire');
    expect(html).toContain('Gestion des souvenirs');
    expect(html).toContain('Transparence');
    expect(html).toContain('Atelier');
    expect(html).toContain('Espace');
    expect(html).toContain('distincte de la mémoire du compte');
    expect(html).toContain('explicitement actif');
    expect(html).toContain('Aucun transfert automatique');
    expect(html).toContain('Retiens que');
    expect(html).toContain('project_memory_note');
    expect(html).toContain('suppositions');
    expect(html).toContain('secrets');
    expect(html).toContain('L’Espace Atelier utilise SQLite.');
    expect(html).toContain('Extraction de tour');
    expect(html).toContain('Espace Atelier');
    expect(html).toContain('Modifier le souvenir de projet');
    expect(html).toContain('Supprimer le souvenir de projet');
    expect(html).toContain('Tout oublier');
  });

  it('distingue désactivée par l’utilisateur et indisponible côté serveur', () => {
    const userOff = renderToStaticMarkup(
      createElement(
        ProjectMemoryPanel,
        panelProps({ settings: { ...projectSettings, autoExtract: false } }),
      ),
    );
    expect(userOff).toContain('Désactivée par vous');
    expect(userOff).not.toContain('Indisponible');

    const unavailable = renderToStaticMarkup(
      createElement(
        ProjectMemoryPanel,
        panelProps({ memoryExtractionAvailable: false }),
      ),
    );
    expect(unavailable).toContain('Indisponible');
    expect(unavailable).toContain('serveur');
    expect(unavailable).not.toContain('Désactivée par vous');
    expect(unavailable).toMatch(
      /aria-label="Extraction automatique"[^>]*disabled/,
    );
  });

  it('désactive les interrupteurs enfants et l’ajout quand le maître est coupé, mais laisse gérer les faits', async () => {
    const p = panelProps({
      settings: { ...projectSettings, enabled: false },
    });
    const root = await mount(createElement(ProjectMemoryPanel, p));
    expect(checkbox(root, 'Mémoire de projet activée').props.checked).toBe(
      false,
    );
    expect(checkbox(root, 'Extraction automatique').props.disabled).toBe(true);
    expect(
      checkbox(root, 'Utiliser la mémoire de projet dans les conversations')
        .props.disabled,
    ).toBe(true);
    expect(
      root.root.findByProps({ 'aria-label': 'Ajouter un souvenir de projet' })
        .props.disabled,
    ).toBe(true);
    expect(
      root.root.findByProps({ 'aria-label': 'Modifier le souvenir de projet' })
        .props.disabled,
    ).toBeFalsy();
    expect(
      root.root.findByProps({ 'aria-label': 'Supprimer le souvenir de projet' })
        .props.disabled,
    ).toBeFalsy();
    expect(
      root.root.findByProps({ 'aria-label': 'Tout oublier' }).props.disabled,
    ).toBeFalsy();
    expect(text(root)).toContain('L’Espace Atelier utilise SQLite.');
  });

  it('gère un interrupteur avec attente, confirmation et sans appel redondant', async () => {
    const pending = deferred<ProjectMemorySettings>();
    const onPatchSettings = vi.fn(() => pending.promise);
    const p = panelProps({ onPatchSettings });
    const root = await mount(createElement(ProjectMemoryPanel, p));
    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
    });
    expect(onPatchSettings).toHaveBeenCalledTimes(1);
    expect(onPatchSettings).toHaveBeenCalledWith({ autoExtract: false });
    expect(checkbox(root, 'Extraction automatique').props.disabled).toBe(true);
    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
    });
    expect(onPatchSettings).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ ...projectSettings, autoExtract: false });
    });
    expect(checkbox(root, 'Extraction automatique').props.checked).toBe(false);
    expect(checkbox(root, 'Extraction automatique').props.disabled).toBe(false);
    expect(text(root)).toContain('Réglage enregistré');
    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
    });
    expect(onPatchSettings).toHaveBeenCalledTimes(1);
  });

  it('gère les modifications concurrentes sans écraser ni rollback incorrect', async () => {
    const first = deferred<ProjectMemorySettings>();
    const second = deferred<ProjectMemorySettings>();
    const onPatchSettings = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onSyncSettings = vi.fn(async () => projectSettings);
    const root = await mount(
      createElement(
        ProjectMemoryPanel,
        panelProps({ onPatchSettings, onSyncSettings }),
      ),
    );
    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
      checkbox(
        root,
        'Utiliser la mémoire de projet dans les conversations',
      ).props.onChange({ target: { checked: false } });
    });
    expect(onPatchSettings).toHaveBeenNthCalledWith(1, {
      autoExtract: false,
    });
    expect(onPatchSettings).toHaveBeenNthCalledWith(2, {
      injectEnabled: false,
    });
    await act(async () => {
      second.resolve({
        ...projectSettings,
        autoExtract: true,
        injectEnabled: false,
      });
    });
    await act(async () => {
      first.resolve({
        ...projectSettings,
        autoExtract: false,
        injectEnabled: true,
      });
    });
    expect(checkbox(root, 'Extraction automatique').props.checked).toBe(false);
    expect(
      checkbox(root, 'Utiliser la mémoire de projet dans les conversations')
        .props.checked,
    ).toBe(false);
  });

  it('un échec resynchronise le serveur sans annuler un champ réussi', async () => {
    const failed = deferred<ProjectMemorySettings>();
    const ok = deferred<ProjectMemorySettings>();
    const onPatchSettings = vi
      .fn()
      .mockImplementationOnce(() => failed.promise)
      .mockImplementationOnce(() => ok.promise);
    const onSyncSettings = vi.fn(async () => ({
      ...projectSettings,
      autoExtract: true,
      injectEnabled: false,
    }));
    const root = await mount(
      createElement(
        ProjectMemoryPanel,
        panelProps({ onPatchSettings, onSyncSettings }),
      ),
    );
    await act(async () => {
      checkbox(root, 'Extraction automatique').props.onChange({
        target: { checked: false },
      });
      checkbox(
        root,
        'Utiliser la mémoire de projet dans les conversations',
      ).props.onChange({ target: { checked: false } });
    });
    await act(async () => {
      ok.resolve({ ...projectSettings, injectEnabled: false });
    });
    await act(async () => {
      failed.reject(new Error('Conflit serveur projet.'));
    });
    await vi.waitFor(() => expect(onSyncSettings).toHaveBeenCalledTimes(1));
    expect(text(root)).toContain('Conflit serveur projet.');
    expect(checkbox(root, 'Extraction automatique').props.checked).toBe(true);
    expect(
      checkbox(root, 'Utiliser la mémoire de projet dans les conversations')
        .props.checked,
    ).toBe(false);
  });

  it('gère modification, suppression, ajout et « Tout oublier » confirmé', async () => {
    const p = panelProps();
    const root = await mount(createElement(ProjectMemoryPanel, p));
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Modifier le souvenir de projet' })
        .props.onClick();
    });
    expect(p.onEditMemory).toHaveBeenCalledWith(projectMemory);
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Supprimer le souvenir de projet' })
        .props.onClick();
    });
    await vi.waitFor(() =>
      expect(p.onDeleteMemory).toHaveBeenCalledWith(projectMemory),
    );
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Ajouter un souvenir de projet' })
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

  it('affiche une erreur de suppression sans masquer les faits', async () => {
    const p = panelProps({
      onDeleteMemory: vi.fn(async () => {
        throw new Error('Suppression projet impossible.');
      }),
    });
    const root = await mount(createElement(ProjectMemoryPanel, p));
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Supprimer le souvenir de projet' })
        .props.onClick();
    });
    await vi.waitFor(() =>
      expect(text(root)).toContain('Suppression projet impossible.'),
    );
    expect(text(root)).toContain('L’Espace Atelier utilise SQLite.');
  });
});

describe('MemoryModule — sélecteur Compte / Projet Espace / Projet Dot', () => {
  function moduleProps(
    overrides: Partial<Parameters<typeof MemoryModule>[0]> = {},
  ): Parameters<typeof MemoryModule>[0] {
    return {
      account: accountProps(),
      spaces: [spaceA, spaceB],
      dots: [dotA, dotB],
      reloadToken: 0,
      onLoadProjectMemory: vi.fn(async (scopeType, scopeId) => ({
        settings: projectSettings,
        memories: [
          {
            ...projectMemory,
            id: `${scopeType}-${scopeId}`,
            scopeType,
            scopeId,
            text: `Fait de ${scopeType} ${scopeId}.`,
          },
        ],
      })),
      onPatchProjectSettings: vi.fn(async (_type, _id, patch) => ({
        ...projectSettings,
        ...patch,
      })),
      onAddProjectMemory: vi.fn(),
      onEditProjectMemory: vi.fn(),
      onDeleteProjectMemory: vi.fn(async () => {}),
      onForgetProjectMemory: vi.fn(async () => {}),
      ...overrides,
    };
  }

  it('affiche le panneau compte par défaut (Lot 10 inchangé) puis charge les scopes projet', async () => {
    const p = moduleProps();
    const root = await mount(createElement(MemoryModule, p));
    expect(
      root.root.findByProps({ 'aria-label': 'Mémoire activée' }),
    ).toBeTruthy();
    expect(
      root.root.findAllByProps({ 'aria-label': 'Mémoire de projet activée' }),
    ).toHaveLength(0);
    expect(p.onLoadProjectMemory).not.toHaveBeenCalled();

    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Projet — Espace' })
        .props.onClick();
    });
    await vi.waitFor(() =>
      expect(p.onLoadProjectMemory).toHaveBeenCalledWith('space', spaceA.id),
    );
    expect(
      root.root.findByProps({ 'aria-label': 'Mémoire de projet activée' }),
    ).toBeTruthy();
    expect(text(root)).toContain('Atelier');
    expect(text(root)).toContain('Fait de space space-1.');

    // Changer d'Espace recharge le bon scope.
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Espace du projet' })
        .props.onChange({ target: { value: spaceB.id } });
    });
    await vi.waitFor(() =>
      expect(p.onLoadProjectMemory).toHaveBeenCalledWith('space', spaceB.id),
    );
    expect(text(root)).toContain('Recherche');
    expect(text(root)).toContain('Fait de space space-2.');

    // Passer au scope Dot charge le Dot sélectionné.
    await act(async () => {
      root.root.findByProps({ 'aria-label': 'Projet — Dot' }).props.onClick();
    });
    await vi.waitFor(() =>
      expect(p.onLoadProjectMemory).toHaveBeenCalledWith('dot', dotA.id),
    );
    expect(text(root)).toContain('LEO');
    expect(text(root)).toContain('Fait de dot dot-1.');
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Dot du projet' })
        .props.onChange({ target: { value: dotB.id } });
    });
    await vi.waitFor(() =>
      expect(p.onLoadProjectMemory).toHaveBeenCalledWith('dot', dotB.id),
    );
    expect(text(root)).toContain('Muse');

    // Retour au compte : panneau Lot 10 toujours intact.
    await act(async () => {
      root.root.findByProps({ 'aria-label': 'Compte' }).props.onClick();
    });
    expect(
      root.root.findByProps({ 'aria-label': 'Mémoire activée' }),
    ).toBeTruthy();
    expect(text(root)).toContain('Je préfère les réponses courtes.');
  });

  it('propage les actions projet avec le scope courant et resynchronise après échec', async () => {
    const p = moduleProps();
    const root = await mount(createElement(MemoryModule, p));
    await act(async () => {
      root.root.findByProps({ 'aria-label': 'Projet — Dot' }).props.onClick();
    });
    await vi.waitFor(() =>
      expect(p.onLoadProjectMemory).toHaveBeenCalledWith('dot', dotA.id),
    );
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Ajouter un souvenir de projet' })
        .props.onClick();
    });
    expect(p.onAddProjectMemory).toHaveBeenCalledWith('dot', dotA.id);
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Modifier le souvenir de projet' })
        .props.onClick();
    });
    expect(p.onEditProjectMemory).toHaveBeenCalledWith(
      'dot',
      dotA.id,
      expect.objectContaining({ id: `dot-${dotA.id}` }),
    );
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Supprimer le souvenir de projet' })
        .props.onClick();
    });
    await vi.waitFor(() =>
      expect(p.onDeleteProjectMemory).toHaveBeenCalledWith(
        'dot',
        dotA.id,
        expect.objectContaining({ id: `dot-${dotA.id}` }),
      ),
    );
    // L'échec d'un patch déclenche une relecture serveur du scope courant.
    vi.mocked(p.onPatchProjectSettings).mockRejectedValueOnce(
      new Error('Conflit projet.'),
    );
    await act(async () => {
      root.root
        .findByProps({ 'aria-label': 'Extraction automatique' })
        .props.onChange({ target: { checked: false } });
    });
    await vi.waitFor(() =>
      expect(p.onPatchProjectSettings).toHaveBeenCalledTimes(1),
    );
    await vi.waitFor(() =>
      expect(
        vi.mocked(p.onLoadProjectMemory).mock.calls.length,
      ).toBeGreaterThanOrEqual(2),
    );
    const loadCount = vi.mocked(p.onLoadProjectMemory).mock.calls.length;
    expect(loadCount).toBeGreaterThanOrEqual(2);
    expect(
      vi
        .mocked(p.onLoadProjectMemory)
        .mock.calls.every(([, id]) => id === dotA.id),
    ).toBe(true);
    expect(text(root)).toContain('Conflit projet.');
  });
});

describe('provenance et permission Dot', () => {
  it('affiche le scope projet dans MemoryProvenance', () => {
    const spaceHtml = renderToStaticMarkup(
      createElement(MemoryProvenance, {
        memory: projectMemory,
        scopeLabel: 'Atelier',
      }),
    );
    expect(spaceHtml).toContain('Espace Atelier');
    expect(spaceHtml).toContain('Extraction de tour');
    expect(spaceHtml).toContain('fil thread-p');
    expect(spaceHtml).toContain('message msg-proj');
    const dotHtml = renderToStaticMarkup(
      createElement(MemoryProvenance, {
        memory: { ...projectMemory, scopeType: 'dot', scopeId: 'dot-1' },
        scopeLabel: 'LEO',
      }),
    );
    expect(dotHtml).toContain('Dot LEO');
  });

  it('la fiche Dot expose un interrupteur Mémoire de projet distinct de Mémoires du compte', async () => {
    const noop = () => {};
    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(
        createElement(DotAccessPermissions, {
          research: true,
          memory: true,
          projectMemory: false,
          onResearch: noop,
          onMemory: noop,
          onProjectMemory: noop,
        }),
      );
    });
    roots.push(root);
    expect(text(root)).toContain('Mémoires du compte');
    expect(text(root)).toContain('Mémoire de projet');
    expect(
      root.root.findByProps({ 'aria-label': 'Mémoire de projet autorisée' })
        .props.checked,
    ).toBe(false);
    expect(
      root.root.findByProps({ 'aria-label': 'Mémoires du compte autorisées' })
        .props.checked,
    ).toBe(true);

    let received: boolean | undefined;
    let root2!: ReactTestRenderer;
    await act(async () => {
      root2 = create(
        createElement(DotAccessPermissions, {
          research: false,
          memory: false,
          projectMemory: true,
          onResearch: noop,
          onMemory: noop,
          onProjectMemory: (value: boolean) => {
            received = value;
          },
        }),
      );
    });
    roots.push(root2);
    expect(
      root2.root.findByProps({ 'aria-label': 'Mémoire de projet autorisée' })
        .props.checked,
    ).toBe(true);
    await act(async () => {
      root2.root
        .findByProps({ 'aria-label': 'Mémoire de projet autorisée' })
        .props.onChange({ target: { checked: false } });
    });
    expect(received).toBe(false);
  });
});
