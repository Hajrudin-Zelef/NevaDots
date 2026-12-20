import { useEffect, useRef, useState } from 'react';
import type {
  Dot,
  ProjectMemory,
  ProjectMemoryScopeType,
  ProjectMemorySettings,
  Space,
} from '../shared/types';
import {
  MemorySettingsPanel,
  type MemorySettingsPanelProps,
} from './MemorySettingsPanel';
import {
  ProjectMemoryPanel,
  type ProjectMemorySettingPatch,
} from './ProjectMemoryPanel';

export interface ProjectMemoryLoad {
  settings: ProjectMemorySettings;
  memories: ProjectMemory[];
}

export interface MemoryModuleProps {
  account: MemorySettingsPanelProps;
  spaces: Space[];
  dots: Dot[];
  /** Incrémenté par App après une mutation externe (dialog) pour recharger. */
  reloadToken?: number;
  onLoadProjectMemory: (
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
  ) => Promise<ProjectMemoryLoad>;
  onPatchProjectSettings: (
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
    patch: ProjectMemorySettingPatch,
  ) => Promise<ProjectMemorySettings>;
  onAddProjectMemory: (
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
  ) => void;
  onEditProjectMemory: (
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
    memory: ProjectMemory,
  ) => void;
  onDeleteProjectMemory: (
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
    memory: ProjectMemory,
  ) => Promise<void>;
  onForgetProjectMemory: (
    scopeType: ProjectMemoryScopeType,
    scopeId: string,
  ) => Promise<void>;
}

type ScopeTab = 'account' | ProjectMemoryScopeType;

/**
 * Module Mémoire : sélecteur Compte (panneau Lot 10 inchangé) /
 * Projet — Espace / Projet — Dot. La mémoire de projet est chargée par
 * scope via l'API dédiée ; aucune donnée n'est mélangée avec le compte.
 */
export function MemoryModule({
  account,
  spaces,
  dots,
  reloadToken = 0,
  onLoadProjectMemory,
  onPatchProjectSettings,
  onAddProjectMemory,
  onEditProjectMemory,
  onDeleteProjectMemory,
  onForgetProjectMemory,
}: MemoryModuleProps) {
  const [scope, setScope] = useState<ScopeTab>('account');
  const [spaceId, setSpaceId] = useState(spaces[0]?.id ?? '');
  const [dotId, setDotId] = useState(dots[0]?.id ?? '');
  const [data, setData] = useState<ProjectMemoryLoad | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const loadRef = useRef(onLoadProjectMemory);
  loadRef.current = onLoadProjectMemory;

  useEffect(() => {
    if (!spaces.some((space) => space.id === spaceId))
      setSpaceId(spaces[0]?.id ?? '');
  }, [spaces, spaceId]);

  useEffect(() => {
    if (!dots.some((dot) => dot.id === dotId)) setDotId(dots[0]?.id ?? '');
  }, [dots, dotId]);

  useEffect(() => {
    if (scope === 'account') {
      setData(null);
      setError('');
      setLoading(false);
      return;
    }
    const scopeId = scope === 'space' ? spaceId : dotId;
    if (!scopeId) {
      setData(null);
      setError('');
      setLoading(false);
      return;
    }
    let active = true;
    setData(null);
    setError('');
    setLoading(true);
    loadRef
      .current(scope, scopeId)
      .then((loaded) => {
        if (!active) return;
        setData(loaded);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setData(null);
        setLoading(false);
        setError(
          cause instanceof Error
            ? cause.message
            : 'Chargement de la mémoire de projet impossible.',
        );
      });
    return () => {
      active = false;
    };
  }, [scope, spaceId, dotId, reloadToken]);

  const activeScopeType = scope === 'account' ? null : scope;
  const activeScopeId =
    scope === 'space' ? spaceId : scope === 'dot' ? dotId : '';
  const selectedSpace = spaces.find((space) => space.id === spaceId);
  const selectedDot = dots.find((dot) => dot.id === dotId);
  const scopeLabel =
    activeScopeType === 'space'
      ? (selectedSpace?.name ?? '')
      : activeScopeType === 'dot'
        ? (selectedDot?.name ?? '')
        : '';

  const reload = async (): Promise<ProjectMemoryLoad | null> => {
    if (!activeScopeType || !activeScopeId) return null;
    try {
      const loaded = await onLoadProjectMemory(activeScopeType, activeScopeId);
      setData(loaded);
      setError('');
      return loaded;
    } catch {
      return null;
    }
  };

  return (
    <div className="memory-module">
      <div
        className="memory-scope-tabs"
        role="tablist"
        aria-label="Périmètre de mémoire"
      >
        <button
          type="button"
          role="tab"
          aria-label="Compte"
          aria-selected={scope === 'account'}
          className={`memory-scope-tab ${scope === 'account' ? 'active' : ''}`}
          onClick={() => setScope('account')}
        >
          Compte
        </button>
        <button
          type="button"
          role="tab"
          aria-label="Projet — Espace"
          aria-selected={scope === 'space'}
          className={`memory-scope-tab ${scope === 'space' ? 'active' : ''}`}
          onClick={() => setScope('space')}
        >
          Projet — Espace
        </button>
        <button
          type="button"
          role="tab"
          aria-label="Projet — Dot"
          aria-selected={scope === 'dot'}
          className={`memory-scope-tab ${scope === 'dot' ? 'active' : ''}`}
          onClick={() => setScope('dot')}
        >
          Projet — Dot
        </button>
      </div>

      {scope === 'account' && <MemorySettingsPanel {...account} />}

      {scope === 'space' && (
        <div className="memory-scope-picker">
          {spaces.length > 0 ? (
            <label className="memory-scope-select">
              <span>Espace du projet</span>
              <select
                aria-label="Espace du projet"
                value={spaceId}
                onChange={(event) => setSpaceId(event.target.value)}
              >
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">Aucun Espace disponible.</p>
          )}
        </div>
      )}

      {scope === 'dot' && (
        <div className="memory-scope-picker">
          {dots.length > 0 ? (
            <label className="memory-scope-select">
              <span>Dot du projet</span>
              <select
                aria-label="Dot du projet"
                value={dotId}
                onChange={(event) => setDotId(event.target.value)}
              >
                {dots.map((dot) => (
                  <option key={dot.id} value={dot.id}>
                    {dot.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">Aucun Dot disponible.</p>
          )}
        </div>
      )}

      {scope !== 'account' && activeScopeId && (
        <>
          {loading && (
            <p className="muted" role="status">
              Chargement de la mémoire de projet…
            </p>
          )}
          {error && (
            <p className="chat-error" role="alert">
              {error}
            </p>
          )}
          {data && activeScopeType && !loading && (
            <ProjectMemoryPanel
              key={`${activeScopeType}:${activeScopeId}`}
              scopeType={activeScopeType}
              scopeLabel={scopeLabel || activeScopeId}
              settings={data.settings}
              memories={data.memories}
              memoryExtractionAvailable={
                account.memoryExtractionAvailable === true
              }
              onPatchSettings={async (patch) => {
                const updated = await onPatchProjectSettings(
                  activeScopeType,
                  activeScopeId,
                  patch,
                );
                setData((previous) =>
                  previous ? { ...previous, settings: updated } : previous,
                );
                return updated;
              }}
              onSyncSettings={async () => {
                const loaded = await reload();
                return loaded?.settings ?? null;
              }}
              onAddMemory={() =>
                onAddProjectMemory(activeScopeType, activeScopeId)
              }
              onEditMemory={(memory) =>
                onEditProjectMemory(activeScopeType, activeScopeId, memory)
              }
              onDeleteMemory={async (memory) => {
                await onDeleteProjectMemory(
                  activeScopeType,
                  activeScopeId,
                  memory,
                );
                await reload();
              }}
              onForgetAll={async () => {
                await onForgetProjectMemory(activeScopeType, activeScopeId);
                await reload();
              }}
            />
          )}
          {!data &&
            !loading &&
            !error &&
            scopeIdMissing(scope, spaceId, dotId) && (
              <p className="muted">
                Sélectionnez un périmètre pour gérer sa mémoire de projet.
              </p>
            )}
        </>
      )}
    </div>
  );
}

function scopeIdMissing(
  scope: ScopeTab,
  spaceId: string,
  dotId: string,
): boolean {
  return scope === 'space' ? !spaceId : scope === 'dot' ? !dotId : false;
}
