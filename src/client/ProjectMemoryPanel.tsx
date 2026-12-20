import { useEffect, useRef, useState } from 'react';
import type {
  ProjectMemory,
  ProjectMemoryScopeType,
  ProjectMemorySettings,
} from '../shared/types';
import { MemoryProvenance } from './MemoryProvenance';

export type ProjectMemorySettingKey =
  'enabled' | 'autoExtract' | 'injectEnabled';
export type ProjectMemorySettingPatch = Partial<ProjectMemorySettings>;

const SETTING_KEYS: ProjectMemorySettingKey[] = [
  'enabled',
  'autoExtract',
  'injectEnabled',
];

export interface ProjectMemoryPanelProps {
  scopeType: ProjectMemoryScopeType;
  scopeLabel: string;
  settings: ProjectMemorySettings;
  memories: ProjectMemory[];
  /** Capacité serveur (MEMORY_EXTRACTION_ENABLED), en lecture seule. */
  memoryExtractionAvailable: boolean;
  onPatchSettings: (
    patch: ProjectMemorySettingPatch,
  ) => Promise<ProjectMemorySettings>;
  onSyncSettings: () => Promise<ProjectMemorySettings | null>;
  onAddMemory: () => void;
  onEditMemory: (memory: ProjectMemory) => void;
  onDeleteMemory: (memory: ProjectMemory) => Promise<void>;
  onForgetAll: () => Promise<void>;
}

/**
 * Volet de configuration de la mémoire de projet (Lot 11), pour un Espace
 * ou un Dot. Stockage et permissions propres, séparés de la mémoire du
 * compte ; le serveur reste autoritaire et les réglages sont enregistrés
 * par patch d'un seul champ avec resynchronisation après échec.
 */
export function ProjectMemoryPanel({
  scopeType,
  scopeLabel,
  settings,
  memories,
  memoryExtractionAvailable,
  onPatchSettings,
  onSyncSettings,
  onAddMemory,
  onEditMemory,
  onDeleteMemory,
  onForgetAll,
}: ProjectMemoryPanelProps) {
  const [local, setLocal] = useState<ProjectMemorySettings>(settings);
  const [pending, setPending] = useState<ReadonlySet<ProjectMemorySettingKey>>(
    () => new Set(),
  );
  const pendingRef = useRef<Set<ProjectMemorySettingKey>>(new Set());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [busyMemoryId, setBusyMemoryId] = useState<string | null>(null);
  const [forgetArmed, setForgetArmed] = useState(false);
  const [forgetBusy, setForgetBusy] = useState(false);

  useEffect(() => {
    setLocal((previous) => {
      const next = { ...previous };
      let changed = false;
      for (const key of SETTING_KEYS) {
        if (!pendingRef.current.has(key) && previous[key] !== settings[key]) {
          next[key] = settings[key];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [settings]);

  const patchSetting = async (key: ProjectMemorySettingKey, value: boolean) => {
    if (pendingRef.current.has(key)) return;
    if (local[key] === value) return;
    pendingRef.current.add(key);
    setPending(new Set(pendingRef.current));
    setError('');
    setFeedback('');
    setLocal((previous) => ({ ...previous, [key]: value }));
    try {
      const updated = await onPatchSettings({ [key]: value });
      setLocal((previous) => ({ ...previous, [key]: updated[key] }));
      setFeedback('Réglage enregistré.');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Enregistrement du réglage impossible.',
      );
      const fresh = await onSyncSettings().catch(() => null);
      const fallback = fresh ?? settingsRef.current;
      setLocal((previous) => {
        const next = { ...previous };
        for (const field of SETTING_KEYS) {
          if (!pendingRef.current.has(field) || field === key)
            next[field] = fallback[field];
        }
        return next;
      });
    } finally {
      pendingRef.current.delete(key);
      setPending(new Set(pendingRef.current));
    }
  };

  const deleteMemory = async (memory: ProjectMemory) => {
    setBusyMemoryId(memory.id);
    setError('');
    setFeedback('');
    try {
      await onDeleteMemory(memory);
      setFeedback('Souvenir de projet supprimé.');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Suppression du souvenir de projet impossible.',
      );
    } finally {
      setBusyMemoryId(null);
    }
  };

  const forgetAll = async () => {
    if (!forgetArmed) {
      setForgetArmed(true);
      return;
    }
    setForgetBusy(true);
    setError('');
    setFeedback('');
    try {
      await onForgetAll();
      setForgetArmed(false);
      setFeedback('Tous les souvenirs de ce périmètre ont été supprimés.');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Suppression de tous les souvenirs impossible.',
      );
    } finally {
      setForgetBusy(false);
    }
  };

  const masterOff = !local.enabled;
  const serverExtractionUnavailable = !memoryExtractionAvailable;
  const masterStatus = local.enabled ? 'Activée' : 'Désactivée';
  const autoStatus = serverExtractionUnavailable
    ? 'Indisponible (serveur)'
    : !local.autoExtract
      ? 'Désactivée par vous'
      : masterOff
        ? 'En pause — mémoire de projet désactivée'
        : 'Active';
  const injectionStatus = masterOff
    ? 'En pause — mémoire de projet désactivée'
    : local.injectEnabled
      ? 'Active'
      : 'Désactivée par vous';
  const scopeName = scopeType === 'space' ? 'Espace' : 'Dot';

  return (
    <div className="memory-panel">
      {feedback && (
        <p className="memory-feedback" role="status">
          {feedback}
        </p>
      )}
      {error && (
        <p className="chat-error" role="alert">
          {error}
        </p>
      )}

      <section
        className="memory-section"
        aria-labelledby="project-memory-general-title"
      >
        <div className="memory-section-head">
          <h2 id="project-memory-general-title">Fonctionnement général</h2>
          <span
            className={`memory-status-badge ${local.enabled ? 'on' : 'off'}`}
          >
            {masterStatus}
          </span>
        </div>
        <p className="muted">
          Périmètre : {scopeType === 'space' ? 'Espace' : 'Dot'} « {scopeLabel}
          ». Mémoire de projet distincte de la mémoire du compte ;{' '}
          {scopeType === 'space'
            ? 'seuls les Dots autorisés sur cet Espace y accèdent, et uniquement quand cet Espace est explicitement actif dans la conversation.'
            : 'ce scope propre au Dot reste indépendant de la mémoire du compte et de la mémoire des Espaces.'}
        </p>
        <p className="muted">
          Aucun transfert automatique n’est effectué entre la mémoire du compte
          et cette mémoire de projet, ni entre les Espaces et les Dots. Chaque
          périmètre possède ses propres permissions et faits. Quand vous le
          désactivez, LEO n’apprend plus et n’utilise plus ces faits dans les
          conversations ; les souvenirs existants restent consultables,
          modifiables et supprimables ci-dessous. L’ajout manuel est suspendu.
        </p>
        <label className="memory-switch-row">
          <input
            type="checkbox"
            role="switch"
            aria-label="Mémoire de projet activée"
            checked={local.enabled}
            disabled={pending.has('enabled')}
            onChange={(event) =>
              void patchSetting('enabled', event.target.checked)
            }
          />
          <span>
            <strong>Mémoire de projet activée</strong>
            <small>
              Interrupteur principal de ce périmètre ({scopeName} {scopeLabel}).
              Désactivé, l’apprentissage, la capture explicite par l’outil et
              l’injection sont suspendus pour ce scope.
            </small>
          </span>
        </label>
      </section>

      <section
        className="memory-section"
        aria-labelledby="project-memory-learning-title"
      >
        <div className="memory-section-head">
          <h2 id="project-memory-learning-title">Apprentissage automatique</h2>
          <span
            className={`memory-status-badge ${
              serverExtractionUnavailable
                ? 'unavailable'
                : !local.autoExtract
                  ? 'off'
                  : masterOff
                    ? 'paused'
                    : 'on'
            }`}
          >
            {autoStatus}
          </span>
        </div>
        <p className="muted">
          Autorise LEO à enregistrer automatiquement jusqu’à 2 faits pertinents
          par échange, uniquement dans ce périmètre projet. Les informations
          incertaines, les suppositions et les secrets ne sont jamais mémorisés.
        </p>
        <p className="memory-note">
          « Retiens que… » reste exclusivement dans la mémoire du compte. Pour
          ce projet, l’outil dédié <code>project_memory_note</code> écrit
          uniquement dans le scope autorisé et activé, avec vérification des
          permissions côté serveur.
        </p>
        <p className="memory-note">
          L’extraction projet est totalement indépendante de l’extraction du
          compte : ses conditions, son stockage et ses journaux (
          <code>[memory-project]</code>, compteurs sans contenu) sont propres.
          Elle utilise les appels annexes : un appel modèle supplémentaire peut
          être effectué après un tour éligible.
        </p>
        {serverExtractionUnavailable && (
          <p className="memory-note memory-note-warning">
            L’extraction automatique est indisponible car elle est désactivée
            par la configuration du serveur (administrateur). Le réglage du
            périmètre est conservé mais ne peut pas être activé ici.
          </p>
        )}
        <label className="memory-switch-row">
          <input
            type="checkbox"
            role="switch"
            aria-label="Extraction automatique"
            checked={local.autoExtract}
            disabled={
              serverExtractionUnavailable ||
              masterOff ||
              pending.has('autoExtract')
            }
            onChange={(event) =>
              void patchSetting('autoExtract', event.target.checked)
            }
          />
          <span>
            <strong>Extraction automatique</strong>
            <small>
              {serverExtractionUnavailable
                ? 'Indisponible sur ce serveur : configuration administrateur.'
                : local.autoExtract
                  ? 'Active : LEO peut retenir jusqu’à 2 faits utiles par échange pour ce périmètre.'
                  : 'Désactivée par vous : aucun fait n’est extrait automatiquement pour ce périmètre.'}
            </small>
          </span>
        </label>
      </section>

      <section
        className="memory-section"
        aria-labelledby="project-memory-use-title"
      >
        <div className="memory-section-head">
          <h2 id="project-memory-use-title">Utilisation de la mémoire</h2>
          <span
            className={`memory-status-badge ${
              masterOff ? 'paused' : local.injectEnabled ? 'on' : 'off'
            }`}
          >
            {injectionStatus}
          </span>
        </div>
        <p className="muted">
          Conserver un fait ne signifie pas l’utiliser : les souvenirs de ce
          périmètre restent stockés même si l’injection est désactivée, et
          redeviennent utilisables dès sa réactivation, sans réapprentissage.
          {scopeType === 'space'
            ? ' Seul l’Espace explicitement actif dans la conversation est utilisé ; les autres Espaces autorisés du Dot ne sont jamais sélectionnés automatiquement.'
            : ' La mémoire propre au Dot reste indépendante de la mémoire des Espaces.'}
        </p>
        <p className="muted">
          L’injection respecte aussi la permission « Mémoire de projet » de
          chaque Dot. Les faits de projet sont injectés dans un bloc séparé de
          la mémoire du compte, avec leur provenance de scope.
        </p>
        <label className="memory-switch-row">
          <input
            type="checkbox"
            role="switch"
            aria-label="Utiliser la mémoire de projet dans les conversations"
            checked={local.injectEnabled}
            disabled={masterOff || pending.has('injectEnabled')}
            onChange={(event) =>
              void patchSetting('injectEnabled', event.target.checked)
            }
          />
          <span>
            <strong>
              Utiliser la mémoire de projet dans les conversations
            </strong>
            <small>
              Désactiver cette option n’efface aucun souvenir : elle coupe
              seulement leur injection dans les nouveaux tours.
            </small>
          </span>
        </label>
      </section>

      <section
        className="memory-section"
        aria-labelledby="project-memory-manage-title"
      >
        <div className="memory-section-head">
          <h2 id="project-memory-manage-title">Gestion des souvenirs</h2>
          <button
            type="button"
            className="primary"
            aria-label="Ajouter un souvenir de projet"
            disabled={masterOff || forgetBusy}
            onClick={onAddMemory}
          >
            Ajouter un souvenir
          </button>
        </div>
        <p className="muted">
          {memories.length} souvenir{memories.length > 1 ? 's' : ''} de projet
          enregistré{memories.length > 1 ? 's' : ''} pour ce périmètre. Chaque
          fait indique sa provenance et sa date ; vous pouvez le modifier ou le
          supprimer individuellement.
        </p>
        <div className="memory-manage-actions">
          <button
            type="button"
            className={`text-button${forgetArmed ? ' danger' : ''}`}
            aria-label="Tout oublier"
            disabled={!memories.length || forgetBusy}
            onClick={() => void forgetAll()}
          >
            {forgetArmed ? 'Confirmer la suppression ?' : 'Tout oublier'}
          </button>
        </div>
        {memories.length > 0 ? (
          <ul className="memory-settings-list">
            {memories.map((item) => (
              <li key={item.id}>
                <div className="memory-settings-body">
                  <p>{item.text}</p>
                  <MemoryProvenance memory={item} scopeLabel={scopeLabel} />
                </div>
                <button
                  type="button"
                  className="text-button"
                  aria-label="Modifier le souvenir de projet"
                  disabled={busyMemoryId === item.id || forgetBusy}
                  onClick={() => onEditMemory(item)}
                >
                  Modifier
                </button>
                <button
                  type="button"
                  className="text-button danger"
                  aria-label="Supprimer le souvenir de projet"
                  disabled={busyMemoryId === item.id || forgetBusy}
                  onClick={() => void deleteMemory(item)}
                >
                  Supprimer
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            Aucun souvenir de projet enregistré pour ce périmètre. LEO peut en
            apprendre lorsque l’extraction est active, ou vous pouvez en ajouter
            manuellement.
          </p>
        )}
      </section>

      <section
        className="memory-section"
        aria-labelledby="project-memory-transparency-title"
      >
        <div className="memory-section-head">
          <h2 id="project-memory-transparency-title">Transparence</h2>
        </div>
        <ul className="memory-transparency-list">
          <li>
            <strong>Ce que LEO peut mémoriser :</strong> décisions, conventions,
            architecture, contraintes et travail en cours propres à ce projet.
          </li>
          <li>
            <strong>Ce que LEO ne mémorise pas :</strong> secrets, mots de
            passe, clés d’API, numéros de carte, suppositions, informations
            incertaines, salutations et demandes transitoires.
          </li>
          <li>
            <strong>Séparation :</strong> stockage, réglages et permissions
            propres à ce scope ; aucun transfert automatique vers ou depuis la
            mémoire du compte.
          </li>
          <li>
            <strong>Appels annexes :</strong> l’extraction automatique passe par
            les appels annexes ; un appel modèle supplémentaire est fait après
            un tour éligible. Aucun contenu de mémoire n’est écrit dans les
            journaux.
          </li>
          <li>
            <strong>Confidentialité :</strong> les souvenirs sont isolés par
            compte et par scope ; les autres comptes et les autres Espaces ou
            Dots n’y ont pas accès.
          </li>
        </ul>
      </section>
    </div>
  );
}
