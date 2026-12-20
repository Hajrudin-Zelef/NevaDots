import { useEffect, useState, type KeyboardEvent } from 'react';
import { api } from './api';
import type { ModelsResponse } from '../shared/models';
import type { Dot } from '../shared/types';
import {
  AUX_REASONING_EFFORTS,
  isAuxReasoningEffort,
  type AuxModelServerView,
  type AuxReasoningEffort,
  type DotAuxModel,
} from '../shared/aux-model';

type Mode = 'server' | 'off' | 'custom';

const EFFORT_LABELS: Record<AuxReasoningEffort, string> = {
  none: 'Aucune réflexion',
  minimal: 'Minimale',
  low: 'Basse',
  medium: 'Moyenne',
  high: 'Haute',
};

// Vit dans le formulaire du Dot : Entrée ne doit pas le soumettre.
const stayInSection = (event: KeyboardEvent) => {
  if (event.key === 'Enter') event.preventDefault();
};

function serverLabel(view: AuxModelServerView | null): string {
  if (!view) return 'Réglage du serveur';
  if (!view.model) return 'Réglage du serveur (désactivé)';
  return `Réglage du serveur (${view.model}${view.provider ? ` · ${view.provider}` : ''})`;
}

/**
 * Appels annexes du Dot (résumés des notes de session et de compaction).
 * Enregistre aussitôt via `save` (PUT `/dots/:id/aux-model`), hors du
 * formulaire principal du Dot.
 */
export function AuxModelSection({
  dot,
  save,
}: {
  dot: Dot;
  save: (dotId: string, value: DotAuxModel) => Promise<boolean>;
}) {
  const initial = dot.auxModel ?? null;
  const [mode, setMode] = useState<Mode>(
    initial === null ? 'server' : initial === 'off' ? 'off' : 'custom',
  );
  const [provider, setProvider] = useState(
    initial && initial !== 'off' ? initial.provider : '',
  );
  const [model, setModel] = useState(
    initial && initial !== 'off' ? initial.model : '',
  );
  const [effort, setEffort] = useState<AuxReasoningEffort | ''>(
    initial && initial !== 'off' ? (initial.reasoningEffort ?? '') : '',
  );
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [server, setServer] = useState<AuxModelServerView | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'' | 'saved' | 'failed'>('');

  useEffect(() => {
    let active = true;
    void api<ModelsResponse>('/models')
      .then((value) => active && setModels(value))
      .catch(() => {});
    void api<AuxModelServerView>('/aux-model')
      .then((value) => active && setServer(value))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Seuls les fournisseurs avec une clé peuvent servir les appels annexes.
  const providers = (models?.providers ?? []).filter((item) => item.configured);
  const current = providers.find((item) => item.id === provider);
  // Première ouverture en mode dédié : présélectionne le premier choix.
  useEffect(() => {
    if (mode !== 'custom' || !providers.length) return;
    if (!current) {
      setProvider(providers[0].id);
      setModel(providers[0].models[0] ?? '');
    }
  }, [mode, providers.length, current?.id]);

  const value: DotAuxModel | undefined =
    mode === 'server'
      ? null
      : mode === 'off'
        ? 'off'
        : provider && model
          ? {
              provider,
              model,
              reasoningEffort: effort === '' ? null : effort,
            }
          : undefined;

  const submit = async () => {
    if (value === undefined || busy) return;
    setBusy(true);
    setStatus('');
    try {
      setStatus((await save(dot.id, value)) ? 'saved' : 'failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="space-access-fields" onKeyDown={stayInSection}>
      <legend>Appels annexes</legend>
      <p className="muted">
        Résumés des notes de session, compaction, questions de suivi et
        extraction de mémoire. Par défaut, ils utilisent le modèle de la
        conversation.
      </p>
      <label className="field-label" htmlFor="aux-mode">
        Modèle des appels annexes
      </label>
      <select
        id="aux-mode"
        value={mode}
        onChange={(event) => {
          setMode(event.target.value as Mode);
          setStatus('');
        }}
      >
        <option value="server">{serverLabel(server)}</option>
        <option value="off">
          Désactivé pour ce Dot (modèle de la conversation)
        </option>
        <option value="custom" disabled={!providers.length}>
          Modèle dédié
        </option>
      </select>
      {mode === 'custom' && (
        <>
          <label className="field-label" htmlFor="aux-provider">
            Fournisseur
          </label>
          <select
            id="aux-provider"
            value={provider}
            onChange={(event) => {
              const next = providers.find(
                (item) => item.id === event.target.value,
              );
              setProvider(event.target.value);
              setModel(next?.models[0] ?? '');
              setStatus('');
            }}
          >
            {providers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <label className="field-label" htmlFor="aux-model">
            Modèle
          </label>
          <select
            id="aux-model"
            value={model}
            onChange={(event) => {
              setModel(event.target.value);
              setStatus('');
            }}
          >
            {(current?.models ?? []).map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
          <label className="field-label" htmlFor="aux-effort">
            Réflexion
          </label>
          <select
            id="aux-effort"
            value={effort}
            onChange={(event) => {
              const next = event.target.value;
              setEffort(isAuxReasoningEffort(next) ? next : '');
              setStatus('');
            }}
          >
            <option value="">Par défaut du modèle (non envoyé)</option>
            {AUX_REASONING_EFFORTS.map((id) => (
              <option key={id} value={id}>
                {EFFORT_LABELS[id]}
              </option>
            ))}
          </select>
          <p className="muted" role="note">
            <strong>Attention :</strong> activer un modèle dédié envoie des
            extraits de vos conversations, y compris les sorties d’outils
            (commandes, fichiers, résultats de recherche), les questions de
            suivi proposées et les faits extraits pour la mémoire, au
            fournisseur choisi. Évitez-le sur un Dot qui manipule des secrets ou
            des données clients. Si ce modèle refuse l’appel, le modèle de la
            conversation prend le relais.
          </p>
        </>
      )}
      {mode === 'server' && server?.model ? (
        <p className="muted" role="note">
          <strong>Attention :</strong> le réglage du serveur envoie déjà des
          extraits de vos conversations, y compris les sorties d’outils, les
          questions de suivi et les faits extraits pour la mémoire, à{' '}
          {server.model}. Choisissez « Désactivé pour ce Dot » pour les garder
          sur le modèle de la conversation.
        </p>
      ) : mode !== 'custom' ? (
        <p className="muted" role="note">
          Un modèle dédié enverrait des extraits de vos conversations, y compris
          les sorties d’outils, les questions de suivi et les faits extraits
          pour la mémoire, au fournisseur choisi. Rien n’est envoyé ailleurs
          tant que « Modèle dédié » n’est pas choisi.
        </p>
      ) : null}
      <button
        type="button"
        className="text-button"
        data-aux-save
        disabled={busy || value === undefined}
        onClick={() => void submit()}
      >
        {busy ? 'Enregistrement…' : 'Enregistrer'}
      </button>
      {status === 'saved' && (
        <p className="muted" role="status">
          Enregistré.
        </p>
      )}
      {status === 'failed' && (
        <p className="chat-error" role="alert">
          Enregistrement impossible.
        </p>
      )}
    </fieldset>
  );
}
