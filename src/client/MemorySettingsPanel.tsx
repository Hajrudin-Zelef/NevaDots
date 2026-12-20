import { useEffect, useRef, useState } from 'react';
import type { Memory, Settings } from '../shared/types';
import { MemoryProvenance } from './MemoryProvenance';

export type MemorySettingKey =
  'memoryAllowed' | 'memoryAutoExtract' | 'memoryInjectionEnabled';
export type MemorySettingPatch = Partial<Pick<Settings, MemorySettingKey>>;

const SETTING_KEYS: MemorySettingKey[] = [
  'memoryAllowed',
  'memoryAutoExtract',
  'memoryInjectionEnabled',
];

export interface MemorySettingsPanelProps {
  settings: Settings;
  memories: Memory[];
  /** Capacité serveur (MEMORY_EXTRACTION_ENABLED), en lecture seule. */
  memoryExtractionAvailable: boolean;
  /** Applique un patch partiel d'un seul champ ; renvoie les réglages serveur. */
  onPatchSettings: (patch: MemorySettingPatch) => Promise<Settings>;
  /** Resynchronise depuis le serveur après un échec (jamais de rollback aveugle). */
  onSyncSettings: () => Promise<Settings | null>;
  onAddMemory: () => void;
  onEditMemory: (memory: Memory) => void;
  onDeleteMemory: (memory: Memory) => Promise<void>;
  onForgetAll: () => Promise<void>;
}

/**
 * Volet centralisé de configuration de la mémoire partagée du compte.
 * Les permissions réelles restent appliquées côté serveur ; ce panneau
 * n'enregistre que des patchs d'un champ à la fois et ne remplace jamais
 * les autres champs par une réponse potentiellement périmée.
 */
export function MemorySettingsPanel({
  settings,
  memories,
  memoryExtractionAvailable,
  onPatchSettings,
  onSyncSettings,
  onAddMemory,
  onEditMemory,
  onDeleteMemory,
  onForgetAll,
}: MemorySettingsPanelProps) {
  const [local, setLocal] = useState<Settings>(settings);
  const [pending, setPending] = useState<ReadonlySet<MemorySettingKey>>(
    () => new Set(),
  );
  const pendingRef = useRef<Set<MemorySettingKey>>(new Set());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [busyMemoryId, setBusyMemoryId] = useState<string | null>(null);
  const [forgetArmed, setForgetArmed] = useState(false);
  const [forgetBusy, setForgetBusy] = useState(false);

  // Synchronise les champs non en cours d'enregistrement depuis le parent
  // (polling, autre onglet) sans écraser un champ en vol.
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

  const patchSetting = async (key: MemorySettingKey, value: boolean) => {
    if (pendingRef.current.has(key)) return;
    if (local[key] === value) return;
    pendingRef.current.add(key);
    setPending(new Set(pendingRef.current));
    setError('');
    setFeedback('');
    setLocal((previous) => ({ ...previous, [key]: value }));
    try {
      const updated = await onPatchSettings({ [key]: value });
      // N'applique que le champ concerné : une réponse concurrente plus
      // ancienne ne doit pas écraser un autre champ déjà modifié.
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

  const deleteMemory = async (memory: Memory) => {
    setBusyMemoryId(memory.id);
    setError('');
    setFeedback('');
    try {
      await onDeleteMemory(memory);
      setFeedback('Souvenir supprimé.');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Suppression du souvenir impossible.',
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
      setFeedback('Tous les souvenirs ont été supprimés.');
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

  const masterOff = !local.memoryAllowed;
  const serverExtractionUnavailable = !memoryExtractionAvailable;
  const masterStatus = local.memoryAllowed ? 'Activée' : 'Désactivée';
  const autoStatus = serverExtractionUnavailable
    ? 'Indisponible (serveur)'
    : !local.memoryAutoExtract
      ? 'Désactivée par vous'
      : masterOff
        ? 'En pause — mémoire désactivée'
        : 'Active';
  const injectionStatus = masterOff
    ? 'En pause — mémoire désactivée'
    : local.memoryInjectionEnabled
      ? 'Active'
      : 'Désactivée par vous';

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
        aria-labelledby="memory-general-title"
      >
        <div className="memory-section-head">
          <h2 id="memory-general-title">Fonctionnement général</h2>
          <span
            className={`memory-status-badge ${local.memoryAllowed ? 'on' : 'off'}`}
          >
            {masterStatus}
          </span>
        </div>
        <p className="muted">
          Autorise LEO à apprendre et à utiliser les souvenirs du compte. Quand
          vous la désactivez, LEO n’apprend plus de nouveaux faits et n’utilise
          plus les souvenirs dans les conversations. Vos souvenirs existants
          restent conservés : vous pouvez toujours les consulter, les modifier
          ou les supprimer. L’ajout de nouveaux souvenirs est suspendu.
        </p>
        <label className="memory-switch-row">
          <input
            type="checkbox"
            role="switch"
            aria-label="Mémoire activée"
            checked={local.memoryAllowed}
            disabled={pending.has('memoryAllowed')}
            onChange={(event) =>
              void patchSetting('memoryAllowed', event.target.checked)
            }
          />
          <span>
            <strong>Mémoire activée</strong>
            <small>
              Interrupteur principal de la mémoire du compte. Désactivé,
              l’apprentissage, la capture explicite et l’injection sont
              suspendus ; les souvenirs restent gérables ci-dessous.
            </small>
          </span>
        </label>
      </section>

      <section
        className="memory-section"
        aria-labelledby="memory-learning-title"
      >
        <div className="memory-section-head">
          <h2 id="memory-learning-title">Apprentissage automatique</h2>
          <span
            className={`memory-status-badge ${
              serverExtractionUnavailable
                ? 'unavailable'
                : !local.memoryAutoExtract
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
          par échange. Les informations incertaines, les suppositions et les
          secrets ne sont jamais mémorisés.
        </p>
        <p className="memory-note">
          La mémorisation explicitement demandée (« Retiens que… ») reste
          distincte : elle fonctionne dès que la mémoire du compte et le Dot
          sont autorisés, même si l’extraction automatique est désactivée.
        </p>
        <p className="memory-note">
          L’extraction automatique utilise les appels annexes : un appel modèle
          supplémentaire peut être effectué après un tour éligible.
        </p>
        {serverExtractionUnavailable && (
          <p className="memory-note memory-note-warning">
            L’extraction automatique est indisponible car elle est désactivée
            par la configuration du serveur (administrateur). Le réglage du
            compte est conservé mais ne peut pas être activé ici.
          </p>
        )}
        <label className="memory-switch-row">
          <input
            type="checkbox"
            role="switch"
            aria-label="Extraction automatique"
            checked={local.memoryAutoExtract}
            disabled={
              serverExtractionUnavailable ||
              masterOff ||
              pending.has('memoryAutoExtract')
            }
            onChange={(event) =>
              void patchSetting('memoryAutoExtract', event.target.checked)
            }
          />
          <span>
            <strong>Extraction automatique</strong>
            <small>
              {serverExtractionUnavailable
                ? 'Indisponible sur ce serveur : configuration administrateur.'
                : local.memoryAutoExtract
                  ? 'Active : LEO peut retenir jusqu’à 2 faits utiles par échange.'
                  : 'Désactivée par vous : aucun fait n’est extrait automatiquement.'}
            </small>
          </span>
        </label>
      </section>

      <section className="memory-section" aria-labelledby="memory-use-title">
        <div className="memory-section-head">
          <h2 id="memory-use-title">Utilisation de la mémoire</h2>
          <span
            className={`memory-status-badge ${
              masterOff ? 'paused' : local.memoryInjectionEnabled ? 'on' : 'off'
            }`}
          >
            {injectionStatus}
          </span>
        </div>
        <p className="muted">
          Conserver un souvenir ne signifie pas l’utiliser : les souvenirs
          restent dans votre liste même si l’injection est désactivée, et
          redeviennent utilisables dès que vous la réactivez, sans
          réapprentissage.
        </p>
        <p className="muted">
          Cette option autorise LEO à réutiliser les faits mémorisés dans le
          contexte des nouvelles conversations. Elle respecte aussi la
          permission « Mémoires » de chaque Dot : un Dot non autorisé n’utilise
          pas les souvenirs du compte.
        </p>
        <label className="memory-switch-row">
          <input
            type="checkbox"
            role="switch"
            aria-label="Utiliser les souvenirs dans les conversations"
            checked={local.memoryInjectionEnabled}
            disabled={masterOff || pending.has('memoryInjectionEnabled')}
            onChange={(event) =>
              void patchSetting('memoryInjectionEnabled', event.target.checked)
            }
          />
          <span>
            <strong>Utiliser les souvenirs dans les conversations</strong>
            <small>
              Désactiver cette option n’efface aucun souvenir : elle coupe
              seulement leur injection dans les nouveaux tours.
            </small>
          </span>
        </label>
      </section>

      <section className="memory-section" aria-labelledby="memory-manage-title">
        <div className="memory-section-head">
          <h2 id="memory-manage-title">Gestion des souvenirs</h2>
          <button
            type="button"
            className="primary"
            aria-label="Ajouter un souvenir"
            disabled={masterOff || forgetBusy}
            onClick={onAddMemory}
          >
            Ajouter un souvenir
          </button>
        </div>
        <p className="muted">
          {memories.length} souvenir{memories.length > 1 ? 's' : ''} enregistré
          {memories.length > 1 ? 's' : ''}. Chaque fait indique sa provenance et
          sa date ; vous pouvez le modifier ou le supprimer individuellement.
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
                  <MemoryProvenance memory={item} />
                </div>
                <button
                  type="button"
                  className="text-button"
                  aria-label="Modifier le souvenir"
                  disabled={busyMemoryId === item.id || forgetBusy}
                  onClick={() => onEditMemory(item)}
                >
                  Modifier
                </button>
                <button
                  type="button"
                  className="text-button danger"
                  aria-label="Supprimer le souvenir"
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
            Aucun souvenir enregistré. LEO peut en apprendre automatiquement
            lorsque l’extraction est active, ou vous pouvez en ajouter
            manuellement.
          </p>
        )}
      </section>

      <section
        className="memory-section"
        aria-labelledby="memory-transparency-title"
      >
        <div className="memory-section-head">
          <h2 id="memory-transparency-title">Transparence</h2>
        </div>
        <ul className="memory-transparency-list">
          <li>
            <strong>Ce que LEO peut mémoriser :</strong> identité, préférences
            durables, projets actifs, décisions, personnes et liens utiles.
          </li>
          <li>
            <strong>Ce que LEO ne mémorise pas :</strong> secrets, mots de
            passe, clés d’API, numéros de carte, suppositions, informations
            incertaines, salutations et demandes transitoires.
          </li>
          <li>
            <strong>Appels annexes :</strong> l’extraction automatique passe par
            les appels annexes (modèle configuré par Dot ou modèle du tour par
            défaut). Un appel modèle supplémentaire est fait après un tour
            éligible.
          </li>
          <li>
            <strong>Confidentialité :</strong> les souvenirs sont isolés par
            compte et aucun contenu de mémoire n’est écrit dans les journaux.
          </li>
        </ul>
      </section>
    </div>
  );
}
