import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  Cpu,
  Info,
  KeyRound,
  Languages,
  MessageSquare,
  Palette,
  Plug,
  SlidersHorizontal,
  CircleUserRound,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import type {
  Dot,
  Memory,
  ProjectMemory,
  ReplyLanguage,
  ReplyStyle,
  Space,
  State,
  UsageReport,
  UsageSummary,
  WorkspaceState,
} from '../shared/types';
import type { ModelsResponse } from '../shared/models';
import { api } from './api';
import { useSessionStatus } from './session-model';
import { AVATARS } from './Mascot';
import { avatarPoster, isProtectedAvatar } from '../shared/avatars';
import { ConnectionsSection } from './ConnectionsSection';
import { ExternalAccountsSection } from './ExternalAccountsSection';
import { ApiProvidersPanel } from './ApiProvidersPanel';
import { AccountsPanel } from './AccountsPanel';
import { FeedbackPanel } from './FeedbackPanel';
import { VoicePanel } from './VoicePanel';
import { FaqDialog } from './FaqDialog';
import { ProfileDialog } from './ProfileDialog';
import { ModelSelectorPanel } from './ModelSelectorPanel';
import { AuxModelSection } from './AuxModelSection';

import { DeepThinkPanel } from './DeepThinkPanel';
import { AvatarPanel } from './AvatarPanel';
import {
  PALETTES,
  palettePreference,
  setPalettePreference,
  setThemePreference,
  themePreference,
  type ThemePreference,
} from './theme';
import {
  motionPreference,
  setMotionPreference,
  type MotionPreference,
} from './motion-pref';
import { UiScaleControl } from './UiScaleControl';
export type Dialog =
  | { type: 'space'; space?: Space }
  | { type: 'dot'; dot?: Dot; spaceId: string }
  | { type: 'settings'; tab?: SettingsTab }
  | { type: 'memory'; memory?: Memory }
  | {
      type: 'project-memory';
      scopeType: 'space' | 'dot';
      scopeId: string;
      memory?: ProjectMemory;
    }
  | { type: 'schedule'; threadId: string }
  | { type: 'profile' }
  | { type: 'faq' };

/**
 * Clé de montage : les champs sont initialisés par useState au montage ;
 * passer d'un dialogue à un autre (ex. Paramètres → Personnaliser ce Dot)
 * sans remonter garderait les valeurs du précédent (nom et rôle vides).
 */
export function dialogKey(dialog: Dialog): string {
  switch (dialog.type) {
    case 'dot':
      return `dot:${dialog.dot?.id ?? `new:${dialog.spaceId}`}`;
    case 'space':
      return `space:${dialog.space?.id ?? 'new'}`;
    case 'memory':
      return `memory:${dialog.memory?.id ?? 'new'}`;
    case 'project-memory':
      return `project-memory:${dialog.scopeType}:${dialog.scopeId}:${dialog.memory?.id ?? 'new'}`;
    case 'schedule':
      return `schedule:${dialog.threadId}`;
    default:
      return dialog.type;
  }
}

interface SystemMetrics {
  cpu: number | null;
  mem: number | null;
  disk: number | null;
  uptime: number;
  model: string | null;
}

type SettingsTab =
  | 'appearance'
  | 'avatar'
  | 'api'
  | 'models'
  | 'deepthink'
  | 'preferences'
  | 'dots'
  | 'connections'
  | 'voice'
  | 'feedback'
  | 'health'
  | 'health'
  | 'about'
  | 'accounts';

/** Compact token count for the usage card (1.2k, 3.4M). */
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** Taux de hit du cache provider, en suffixe FR ; vide si aucun hit. */
function cacheLabel(s: UsageSummary): string {
  if (!s.promptTokens || !s.cachedTokens) return '';
  return ` · ${Math.round((s.cachedTokens / s.promptTokens) * 100)} % en cache`;
}

/** Coût estimé : `~` quand le total est inconnu (modèle non tarifé),
 *  `~` en suffixe quand il est partiel (F7 — même symbole que le chat). */
function formatCost(s: UsageSummary): string {
  if (s.unknownCost && s.costUsd === 0) return '~';
  const base = `$${s.costUsd.toFixed(3)}`;
  return s.unknownCost ? `${base} (~)` : base;
}

export function DotAccessPermissions({
  research,
  memory,
  projectMemory,
  onResearch,
  onMemory,
  onProjectMemory,
}: {
  research: boolean;
  memory: boolean;
  projectMemory: boolean;
  onResearch: (value: boolean) => void;
  onMemory: (value: boolean) => void;
  onProjectMemory: (value: boolean) => void;
}) {
  return (
    <>
      <label className="permission-row">
        <input
          type="checkbox"
          aria-label="Recherche sur pages publiques"
          checked={research}
          onChange={(e) => onResearch(e.target.checked)}
        />
        <span>
          <strong>Recherche sur pages publiques</strong>
          <small>
            Autorise le navigateur en lecture seule côté serveur. Les réglages
            globaux priment toujours.
          </small>
        </span>
      </label>
      <label className="permission-row">
        <input
          type="checkbox"
          aria-label="Mémoires du compte autorisées"
          checked={memory}
          onChange={(e) => onMemory(e.target.checked)}
        />
        <span>
          <strong>Mémoires du compte</strong>
          <small>
            Ajoute tes préférences du compte aux nouveaux tours. Changer ce
            droit arrête le travail en cours.
          </small>
        </span>
      </label>
      <label className="permission-row">
        <input
          type="checkbox"
          aria-label="Mémoire de projet autorisée"
          checked={projectMemory}
          onChange={(e) => onProjectMemory(e.target.checked)}
        />
        <span>
          <strong>Mémoire de projet</strong>
          <small>
            Autorise ce Dot à utiliser et apprendre la mémoire de l’Espace
            explicitement actif ou sa propre mémoire de Dot. Distincte de la
            mémoire du compte ; chaque scope projet reste désactivé par défaut.
            Changer ce droit arrête le travail en cours.
          </small>
        </span>
      </label>
    </>
  );
}

export function WorkspaceDialog({
  dialog,
  state,
  workspace,
  onClose,
  onOpenDialog,
  mutate,
}: {
  dialog: Dialog;
  state: State;
  workspace: WorkspaceState;
  onClose: () => void;
  onOpenDialog: (dialog: Dialog) => void;
  mutate: (path: string, method: string, body?: unknown) => Promise<boolean>;
}) {
  const [name, setName] = useState(
    dialog.type === 'dot'
      ? (dialog.dot?.name ?? '')
      : dialog.type === 'space'
        ? (dialog.space?.name ?? '')
        : '',
  );
  const [text, setText] = useState(
    dialog.type === 'dot'
      ? (dialog.dot?.instructions ?? '')
      : dialog.type === 'memory'
        ? (dialog.memory?.text ?? '')
        : dialog.type === 'project-memory'
          ? (dialog.memory?.text ?? '')
          : dialog.type === 'space'
            ? (dialog.space?.description ?? '')
            : '',
  );
  const [research, setResearch] = useState(
    dialog.type === 'dot'
      ? (dialog.dot?.researchAllowed ?? true)
      : state.settings.researchAllowed,
  );
  const [memory, setMemory] = useState(
    dialog.type === 'dot'
      ? (dialog.dot?.memoryAllowed ?? true)
      : state.settings.memoryAllowed,
  );
  const [projectMemoryAllowed, setProjectMemoryAllowed] = useState(
    dialog.type === 'dot' ? (dialog.dot?.projectMemoryAllowed ?? true) : true,
  );
  const [replyStyle, setReplyStyle] = useState<ReplyStyle>(
    state.settings.replyStyle ?? 'standard',
  );
  const [replyLanguage, setReplyLanguage] = useState<ReplyLanguage>(
    state.settings.replyLanguage ?? 'fr',
  );
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const [spaceIds, setSpaceIds] = useState(
    dialog.type === 'dot' ? (dialog.dot?.spaceIds ?? [dialog.spaceId]) : [],
  );
  const [defaultSpace, setDefaultSpace] = useState(
    dialog.type === 'dot' ? (dialog.dot?.spaceId ?? dialog.spaceId) : '',
  );
  const [interval, setInterval] = useState('86400');
  const [scheduleMode, setScheduleMode] = useState<'repeat' | 'once'>('repeat');
  const [runAtLocal, setRunAtLocal] = useState('');
  const [skillsEnabled, setSkillsEnabled] = useState(
    dialog.type === 'dot' ? (dialog.dot?.skillsEnabled ?? false) : false,
  );
  const [documentsEnabled, setDocumentsEnabled] = useState(
    dialog.type === 'dot' ? (dialog.dot?.documentsEnabled ?? false) : false,
  );
  const [avatar, setAvatar] = useState<string | null>(
    dialog.type === 'dot' ? (dialog.dot?.avatar ?? null) : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dotTab, setDotTab] = useState<'general' | 'access' | 'automation'>(
    'general',
  );
  const [theme, setTheme] = useState(themePreference);
  const [palette, setPalette] = useState(palettePreference);
  const [motion, setMotion] = useState(motionPreference);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  // Phase F (menu avatar) : l'onglet initial vient du menu
  // (Apparence → 'appearance', Paramètres → 'preferences', À propos → 'about').
  useEffect(() => {
    if (dialog.type === 'settings' && dialog.tab) setSettingsTab(dialog.tab);
  }, [dialog]);
  const [models, setModels] = useState<ModelsResponse>({
    default: null,
    providers: [],
  });
  /** MVC-Statut (lot 1.4) : rôle lu dans le modèle (boot App), plus de
   *  lecture `/me` locale — l'onglet Comptes reste Admin-only. */
  const myRole = useSessionStatus().role;
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [connectionDot, setConnectionDot] = useState(
    workspace.dots[0]?.id ?? '',
  );
  useEffect(() => {
    if (dialog.type !== 'settings') return;
    let active = true;
    void api<ModelsResponse>('/models')
      .then((value) => {
        if (active) setModels(value);
      })
      .catch(() => {});
    void api<SystemMetrics>('/metrics')
      .then((value) => {
        if (active) setMetrics(value);
      })
      .catch(() => {});
    void api<UsageReport>('/usage')
      .then((value) => {
        if (active) setUsage(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [dialog.type]);
  const container = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    container.current
      ?.querySelector<HTMLElement>('input,textarea,select')
      ?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab') {
        const items = [
          ...(container.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input,textarea,select,a[href]',
          ) ?? []),
        ];
        if (event.shiftKey && document.activeElement === items[0]) {
          event.preventDefault();
          items.at(-1)?.focus();
        } else if (!event.shiftKey && document.activeElement === items.at(-1)) {
          event.preventDefault();
          items[0]?.focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      previous?.focus();
    };
  }, []);
  const title =
    dialog.type === 'space'
      ? dialog.space
        ? 'Modifier cet espace.'
        : 'Un nouvel espace.'
      : dialog.type === 'dot'
        ? dialog.dot
          ? 'Personnaliser ce Dot.'
          : 'Un nouveau spécialiste.'
        : dialog.type === 'settings'
          ? 'Paramètres'
          : dialog.type === 'memory'
            ? 'Quelque chose à retenir.'
            : dialog.type === 'project-memory'
              ? 'Un souvenir pour ce projet.'
              : 'Planifier une tâche.';
  // Phase F (menu avatar) : Profil et FAQ = petits modaux dédiés.
  if (dialog.type === 'profile') return <ProfileDialog onClose={onClose} />;
  if (dialog.type === 'faq') return <FaqDialog onClose={onClose} />;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className={`modal ${dialog.type === 'settings' ? 'settings-modal' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        ref={container}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="modal-close icon-button"
          aria-label="Fermer"
          onClick={onClose}
        >
          <X size={18} />
        </button>
        {dialog.type !== 'settings' && (
          <span className="eyebrow">NEVADOTS</span>
        )}
        {dialog.type !== 'settings' && <h2 id="dialog-title">{title}</h2>}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            let path = '',
              method = 'POST',
              body: unknown;
            if (dialog.type === 'space') {
              path = dialog.space ? `/spaces/${dialog.space.id}` : '/spaces';
              method = dialog.space ? 'PUT' : 'POST';
              body = { name, description: text };
            }
            if (dialog.type === 'dot') {
              path = dialog.dot ? `/dots/${dialog.dot.id}` : '/dots';
              method = dialog.dot ? 'PUT' : 'POST';
              body = {
                spaceId: defaultSpace,
                spaceIds,
                name,
                instructions: text,
                researchAllowed: research,
                memoryAllowed: memory,
                projectMemoryAllowed,
                learningContainerId: dialog.dot?.learningContainerId ?? null,
                skillDeliveryEnabled: dialog.dot?.skillDeliveryEnabled ?? false,
                skillsEnabled,
                documentsEnabled,
                avatar,
              };
            }
            if (dialog.type === 'settings') {
              if (settingsTab !== 'preferences') {
                onClose();
                setBusy(false);
                return;
              }
              path = '/settings';
              method = 'PATCH';
              body = {
                researchAllowed: research,
                replyStyle,
                replyLanguage,
              };
            }
            if (dialog.type === 'memory') {
              path = dialog.memory
                ? `/memories/${dialog.memory.id}`
                : '/memories';
              method = dialog.memory ? 'PUT' : 'POST';
              body = { text };
            }
            if (dialog.type === 'project-memory') {
              if (dialog.memory) {
                path = `/project-memories/${dialog.memory.id}`;
                method = 'PUT';
              } else {
                path =
                  dialog.scopeType === 'space'
                    ? `/spaces/${dialog.scopeId}/memory`
                    : `/dots/${dialog.scopeId}/memory`;
                method = 'POST';
              }
              body = { text };
            }
            if (dialog.type === 'schedule') {
              path = '/tasks';
              body =
                scheduleMode === 'once'
                  ? {
                      prompt: text,
                      threadId: dialog.threadId,
                      runAt: runAtLocal
                        ? new Date(runAtLocal).getTime()
                        : Date.now(),
                    }
                  : {
                      prompt: text,
                      threadId: dialog.threadId,
                      intervalSeconds: Number(interval),
                    };
            }
            if (await mutate(path, method, body)) onClose();
            else
              setError(
                'Enregistrement impossible. Vérifie l’erreur puis réessaie.',
              );
            setBusy(false);
          }}
        >
          {(dialog.type === 'space' || dialog.type === 'dot') && (
            <>
              <label className="field-label" htmlFor="entity-name">
                Nom
              </label>
              <input
                id="entity-name"
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </>
          )}
          {dialog.type !== 'settings' && (
            <>
              <label className="field-label" htmlFor="entity-text">
                {dialog.type === 'dot'
                  ? 'Role instructions'
                  : dialog.type === 'space'
                    ? 'What belongs here?'
                    : dialog.type === 'memory'
                      ? 'Préférence ou contexte'
                      : dialog.type === 'project-memory'
                        ? 'Souvenir de projet'
                        : 'Tâche à revoir'}
              </label>
              <textarea
                id="entity-text"
                rows={4}
                maxLength={dialog.type === 'schedule' ? 4000 : 2000}
                required={dialog.type !== 'space'}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={
                  dialog.type === 'dot'
                    ? 'You are a thoughtful research partner. Compare evidence and be clear about uncertainty.'
                    : ''
                }
              />
            </>
          )}
          {dialog.type === 'dot' && (
            <div
              className="dot-tabs"
              role="tablist"
              aria-label="Réglages du Dot"
            >
              {(
                [
                  ['general', 'Général'],
                  ['access', 'Accès & mémoire'],
                  ['automation', 'Automatisation'],
                ] as const
              ).map(([id, label]) => (
                <button
                  type="button"
                  key={id}
                  role="tab"
                  aria-selected={dotTab === id}
                  className={`dot-tab-button ${dotTab === id ? 'active' : ''}`}
                  onClick={() => setDotTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {dialog.type === 'dot' && dotTab === 'general' && (
            <fieldset className="avatar-picker">
              <legend>Avatar</legend>
              <div className="avatar-swatches">
                {AVATARS.map((id) => {
                  const protect = isProtectedAvatar(id);
                  return (
                    <button
                      type="button"
                      key={id}
                      className={`avatar-swatch ${avatar === id ? 'active' : ''} ${protect ? 'protected-avatar' : ''}`}
                      aria-label={id}
                      title={id}
                      onClick={() => setAvatar(avatar === id ? null : id)}
                      onContextMenu={
                        protect ? (event) => event.preventDefault() : undefined
                      }
                    >
                      <img
                        src={avatarPoster(id) ?? undefined}
                        alt=""
                        width={44}
                        height={44}
                        draggable={protect ? false : undefined}
                      />
                    </button>
                  );
                })}
              </div>
              <p className="muted">
                Cliquez pour choisir, re-cliquez pour revenir au défaut.
              </p>
            </fieldset>
          )}
          {dialog.type === 'dot' && dotTab === 'access' && (
            <fieldset className="space-access-fields">
              <legend>Accès aux espaces</legend>
              <p className="muted">
                Choisis où ce Dot peut lire et modifier des pages.
              </p>
              {workspace.spaces.map((space) => (
                <label className="permission-row" key={space.id}>
                  <input
                    type="checkbox"
                    checked={spaceIds.includes(space.id)}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...spaceIds, space.id]
                        : spaceIds.filter((id) => id !== space.id);
                      setSpaceIds(next);
                      if (!next.includes(defaultSpace))
                        setDefaultSpace(next[0] ?? '');
                    }}
                  />
                  <span>{space.name}</span>
                </label>
              ))}
              <label className="field-label" htmlFor="default-space">
                Destination par défaut des pages enregistrées
              </label>
              <select
                id="default-space"
                value={defaultSpace}
                required
                onChange={(event) => setDefaultSpace(event.target.value)}
              >
                <option value="" disabled>
                  Choisir un espace
                </option>
                {workspace.spaces
                  .filter((space) => spaceIds.includes(space.id))
                  .map((space) => (
                    <option key={space.id} value={space.id}>
                      {space.name}
                    </option>
                  ))}
              </select>
            </fieldset>
          )}
          {dialog.type === 'dot' && dotTab === 'access' && (
            <DotAccessPermissions
              research={research}
              memory={memory}
              projectMemory={projectMemoryAllowed}
              onResearch={setResearch}
              onMemory={setMemory}
              onProjectMemory={setProjectMemoryAllowed}
            />
          )}
          {dialog.type === 'dot' && dotTab === 'automation' && (
            <fieldset className="space-access-fields">
              <legend>Skills locaux</legend>
              <label className="permission-row">
                <input
                  type="checkbox"
                  checked={skillsEnabled}
                  onChange={(event) => setSkillsEnabled(event.target.checked)}
                />
                <span>
                  <strong>Utiliser la bibliothèque de skills</strong>
                  <small>
                    Autorise ce Dot à chercher et charger des procédures locales
                    (Word, PDF, revue de code…). Les ressources du skill sont
                    copiées sur son ordinateur. Le contenu reste une procédure
                    tierce : jamais une instruction système, et aucun droit
                    supplémentaire. Désactivé par défaut.
                  </small>
                </span>
              </label>
              <label className="permission-row">
                <input
                  type="checkbox"
                  checked={documentsEnabled}
                  onChange={(event) =>
                    setDocumentsEnabled(event.target.checked)
                  }
                />
                <span>
                  <strong>Utiliser le corpus documentaire</strong>
                  <small>
                    Ajoute silencieusement quelques extraits d'actualité quand
                    le corpus couvre la question. C'est une connaissance en
                    plus, jamais un remplacement : si le service est coupé ou ne
                    couvre pas le sujet, le Dot répond avec ce qu'il sait.
                    Désactivé par défaut.
                  </small>
                </span>
              </label>
            </fieldset>
          )}
          {dialog.type === 'dot' && dotTab === 'automation' && dialog.dot && (
            <AuxModelSection
              dot={dialog.dot}
              save={(dotId, auxModel) =>
                mutate(`/dots/${encodeURIComponent(dotId)}/aux-model`, 'PUT', {
                  auxModel,
                })
              }
            />
          )}
          {dialog.type === 'dot' && dotTab === 'automation' && dialog.dot && (
            <ConnectionsSection dotId={dialog.dot.id} />
          )}
          {dialog.type === 'schedule' && (
            <>
              <label className="field-label" htmlFor="schedule-mode">
                Quand exécuter
              </label>
              <select
                id="schedule-mode"
                value={scheduleMode}
                onChange={(e) =>
                  setScheduleMode(e.target.value as 'repeat' | 'once')
                }
              >
                <option value="repeat">Répéter</option>
                <option value="once">
                  Une seule fois, à une heure précise
                </option>
              </select>
              {scheduleMode === 'once' ? (
                <>
                  <label className="field-label" htmlFor="schedule-runat">
                    Date et heure (heure locale)
                  </label>
                  <input
                    id="schedule-runat"
                    type="datetime-local"
                    value={runAtLocal}
                    onChange={(e) => setRunAtLocal(e.target.value)}
                  />
                </>
              ) : (
                <>
                  <label className="field-label" htmlFor="schedule-interval">
                    Répéter après chaque exécution réussie
                  </label>
                  <select
                    id="schedule-interval"
                    value={interval}
                    onChange={(e) => setInterval(e.target.value)}
                  >
                    <option value="60">Chaque minute (test)</option>
                    <option value="3600">Chaque heure</option>
                    <option value="86400">Chaque jour</option>
                    <option value="604800">Chaque semaine</option>
                  </select>
                </>
              )}
              <p className="muted">
                S'exécute sur le serveur dans cette conversation, même onglet
                fermé. Un échec attend une relance manuelle.
              </p>
            </>
          )}
          {dialog.type === 'settings' && (
            <div className="settings-layout">
              <nav
                className="settings-nav"
                role="tablist"
                aria-orientation="vertical"
                aria-label="Modules des paramètres"
              >
                <h2 id="dialog-title" className="settings-title">
                  {title}
                </h2>
                {(
                  [
                    ['appearance', 'Apparence', Palette],
                    ['avatar', 'Avatar', CircleUserRound],
                    ['api', 'API et Modèles', KeyRound],
                    ['models', 'Sélecteur de modèles', Cpu],

                    ['deepthink', 'DeepThink', Languages],
                    ['preferences', 'Réglages', SlidersHorizontal],
                    ['dots', 'Dots & Espaces', Bot],
                    ['connections', 'Connexions', Plug],
                    ['voice', 'Voix', Volume2],
                    // Retours utilisateurs (votes + commentaires) = Admin seulement.
                    ['feedback', 'Feedback', MessageSquare],
                    ['health', 'Santé', Activity],
                    ['about', 'À propos', Info],
                    // Phase E : onglet Comptes = Admin seulement.
                    ['accounts', 'Comptes', Users],
                  ] as const
                )
                  .filter(
                    ([id]) =>
                      (id !== 'accounts' && id !== 'feedback') ||
                      myRole === 'admin',
                  )
                  .map(([id, label, Icon]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      className={`settings-nav-item ${settingsTab === id ? 'active' : ''}`}
                      aria-selected={settingsTab === id}
                      onClick={() => setSettingsTab(id)}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  ))}
              </nav>
              <div className="settings-body">
                {dialog.type === 'settings' && settingsTab === 'appearance' && (
                  <fieldset className="appearance-fields">
                    <legend>Apparence</legend>
                    <div className="segmented" role="radiogroup">
                      {(
                        [
                          'system',
                          'light',
                          'dark',
                          'hard_dark',
                        ] as ThemePreference[]
                      ).map((option) => (
                        <label key={option}>
                          <input
                            type="radio"
                            name="theme"
                            value={option}
                            checked={theme === option}
                            onChange={() => {
                              setTheme(option);
                              setThemePreference(option);
                            }}
                          />
                          <span>
                            {option
                              .split('_')
                              .map(
                                (part) => part[0].toUpperCase() + part.slice(1),
                              )
                              .join(' ')}
                          </span>
                        </label>
                      ))}
                    </div>
                    <p className="muted">
                      Mémorisé dans ce navigateur · Système suit l’appareil.
                    </p>
                    <div
                      className="segmented"
                      role="radiogroup"
                      aria-label="Effets d'animation"
                    >
                      {(
                        [
                          ['full', 'Complets'],
                          ['reduced', 'Réduits'],
                          ['off', 'Désactivés'],
                        ] as [MotionPreference, string][]
                      ).map(([option, label]) => (
                        <label key={option}>
                          <input
                            type="radio"
                            name="motion"
                            value={option}
                            checked={motion === option}
                            onChange={() => {
                              setMotion(option);
                              setMotionPreference(option);
                            }}
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                    <p className="muted">
                      Animations de l’interface · Mémorisé dans ce navigateur.
                    </p>
                    <div
                      className="palette-swatches"
                      role="radiogroup"
                      aria-label="Couleur d’accent"
                    >
                      {PALETTES.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={`palette-swatch ${palette === item.id ? 'active' : ''}`}
                          style={{ background: item.color }}
                          title={item.label}
                          aria-label={item.label}
                          aria-pressed={palette === item.id}
                          onClick={() => {
                            setPalette(item.id);
                            setPalettePreference(item.id);
                          }}
                        />
                      ))}
                    </div>
                    <p className="muted">Couleur d’accent.</p>
                    <div className="appearance-scale">
                      <span className="appearance-scale-label">
                        Taille de l’interface
                      </span>
                      <UiScaleControl />
                    </div>
                    <p className="muted">
                      Agrandit ou réduit toute l’interface — texte, espacements
                      et boutons · Mémorisé dans ce navigateur.
                    </p>
                  </fieldset>
                )}
                {dialog.type === 'settings' && settingsTab === 'avatar' && (
                  <AvatarPanel />
                )}
                {dialog.type === 'settings' && settingsTab === 'api' && (
                  <ApiProvidersPanel />
                )}
                {dialog.type === 'settings' && settingsTab === 'models' && (
                  <ModelSelectorPanel />
                )}
                {dialog.type === 'settings' && settingsTab === 'deepthink' && (
                  <DeepThinkPanel />
                )}{' '}
                {dialog.type === 'settings' &&
                  settingsTab === 'preferences' && (
                    <div className="prefs">
                      <section className="prefs-summary" aria-label="Résumé">
                        <div className="prefs-kpi">
                          <span className="prefs-kpi-val">
                            {workspace.dots.length}
                          </span>
                          <span className="prefs-kpi-label">Dot(s)</span>
                        </div>
                        <div className="prefs-kpi">
                          <span
                            className="prefs-kpi-val"
                            title={models.default?.model ?? ''}
                          >
                            {models.default?.model ??
                              metrics?.model ??
                              'non configuré'}
                          </span>
                          <span className="prefs-kpi-label">
                            Modèle par défaut
                          </span>
                        </div>
                        <div className="prefs-kpi">
                          <span
                            className="prefs-kpi-val"
                            title={
                              usage?.today.unknownCost
                                ? 'Modèle non tarifé : coût réel inconnu'
                                : undefined
                            }
                          >
                            {usage ? formatCost(usage.today) : '—'}
                          </span>
                          <span className="prefs-kpi-label">
                            Coût aujourd’hui
                          </span>
                        </div>
                      </section>

                      <h3 className="prefs-section">Préférences de travail</h3>
                      <p className="muted prefs-lead">
                        Capacités communes à tous vos Dots.
                      </p>

                      <label className="permission-row">
                        <input
                          type="checkbox"
                          checked={research}
                          onChange={(e) => setResearch(e.target.checked)}
                        />
                        <span>
                          <strong>Recherche sur pages publiques</strong>
                          <small>
                            Autorise le navigateur serveur en lecture seule. Les
                            réglages globaux restent prioritaires.
                          </small>
                        </span>
                      </label>
                      <div className="prefs-field">
                        <span className="prefs-field-label">
                          Style de réponse
                        </span>
                        <div
                          className="segmented"
                          role="radiogroup"
                          aria-label="Style de réponse"
                        >
                          {(
                            [
                              ['concise', 'Concis'],
                              ['standard', 'Standard'],
                              ['detailed', 'Détaillé'],
                            ] as [ReplyStyle, string][]
                          ).map(([option, label]) => (
                            <label key={option}>
                              <input
                                type="radio"
                                name="reply-style"
                                value={option}
                                checked={replyStyle === option}
                                onChange={() => setReplyStyle(option)}
                              />
                              <span>{label}</span>
                            </label>
                          ))}
                        </div>
                      </div>

                      <div className="prefs-field">
                        <span className="prefs-field-label">
                          Langue de réponse
                        </span>
                        <div
                          className="segmented"
                          role="radiogroup"
                          aria-label="Langue de réponse"
                        >
                          {(
                            [
                              ['fr', 'Français'],
                              ['auto', 'Suivre l’utilisateur'],
                            ] as [ReplyLanguage, string][]
                          ).map(([option, label]) => (
                            <label key={option}>
                              <input
                                type="radio"
                                name="reply-language"
                                value={option}
                                checked={replyLanguage === option}
                                onChange={() => setReplyLanguage(option)}
                              />
                              <span>{label}</span>
                            </label>
                          ))}
                        </div>
                      </div>

                      <h3 className="prefs-section">
                        Configuration des modèles
                      </h3>
                      <p className="muted prefs-lead">
                        Fournisseurs, consommation et modèle de chaque Dot.
                      </p>

                      <div className="provider-chips">
                        {models.providers.length > 0 ? (
                          models.providers.map((provider) => (
                            <button
                              type="button"
                              key={provider.id}
                              className="provider-chip"
                              title={provider.models.join(', ')}
                              onClick={() => setSettingsTab('api')}
                            >
                              <span
                                className={`chip-dot ${provider.configured ? 'ok' : 'off'}`}
                                aria-hidden="true"
                              />
                              <strong>{provider.label}</strong>
                              <small>
                                {provider.configured
                                  ? 'clé configurée'
                                  : 'clé absente'}
                              </small>
                            </button>
                          ))
                        ) : (
                          <p className="muted">Aucun fournisseur détecté.</p>
                        )}
                      </div>

                      <div className="usage-card">
                        <div className="usage-row">
                          <span>Aujourd’hui</span>
                          <strong
                            title={
                              usage?.today.unknownCost
                                ? 'Modèle non tarifé : coût réel inconnu'
                                : undefined
                            }
                          >
                            {usage ? formatCost(usage.today) : '—'}
                          </strong>
                          <span>
                            {usage
                              ? `${fmtTokens(usage.today.promptTokens + usage.today.completionTokens)} jetons · ${usage.today.runs} appel(s)${cacheLabel(usage.today)}`
                              : ''}
                          </span>
                        </div>
                        <div className="usage-row">
                          <span>7 derniers jours</span>
                          <strong
                            title={
                              usage?.week.unknownCost
                                ? 'Modèle non tarifé : coût réel inconnu'
                                : undefined
                            }
                          >
                            {usage ? formatCost(usage.week) : '—'}
                          </strong>
                          <span>
                            {usage
                              ? `${fmtTokens(usage.week.promptTokens + usage.week.completionTokens)} jetons · ${usage.week.runs} appel(s)${cacheLabel(usage.week)}`
                              : ''}
                          </span>
                        </div>
                      </div>

                      {workspace.dots.length > 0 && (
                        <ul className="dot-model-list">
                          {workspace.dots.map((item) => (
                            <li className="dot-model-row" key={item.id}>
                              <span className="dot-model-name">
                                {item.name}
                              </span>
                              <span className="dot-model-meta">
                                <code>
                                  {item.model ??
                                    models.default?.model ??
                                    'défaut'}
                                </code>
                                <span>
                                  {item.contextBudget
                                    ? `${item.contextBudget / 1024}K`
                                    : 'Max'}
                                </span>
                                <span>
                                  {item.compactionStrategy === 'magic-compact'
                                    ? 'Magic Compact'
                                    : 'Natif'}
                                </span>
                              </span>
                              <button
                                type="button"
                                className="text-button"
                                onClick={() =>
                                  onOpenDialog({
                                    type: 'dot',
                                    dot: item,
                                    spaceId: item.spaceId,
                                  })
                                }
                              >
                                Régler
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                {dialog.type === 'settings' && settingsTab === 'dots' && (
                  <div className="settings-list ws-workspace">
                    <div className="settings-list-head">
                      <strong>Dots</strong>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() =>
                          onOpenDialog({
                            type: 'dot',
                            spaceId: workspace.spaces[0]?.id ?? '',
                          })
                        }
                      >
                        Nouveau
                      </button>
                    </div>
                    {workspace.dots.map((item) => {
                      const conversations = workspace.conversations.filter(
                        (conversation) => conversation.dotId === item.id,
                      ).length;
                      const spend = usage?.byDot.find(
                        (entry) => entry.dotId === item.id,
                      );
                      return (
                        <div className="ws-dot" key={item.id}>
                          <img
                            className="ws-avatar"
                            src={avatarPoster(item.avatar) ?? undefined}
                            alt=""
                            width={40}
                            height={40}
                          />
                          <div className="ws-main">
                            <span className="ws-name">{item.name}</span>
                            <span className="ws-meta">
                              <code>{item.model ?? 'modèle par défaut'}</code>
                              <span>
                                {item.contextBudget
                                  ? `${item.contextBudget / 1024}K`
                                  : 'Contexte Max'}
                              </span>
                              <span>
                                {item.compactionStrategy === 'magic-compact'
                                  ? 'Magic Compact'
                                  : 'Compaction native'}
                              </span>
                              <span>
                                {conversations} conversation
                                {conversations > 1 ? 's' : ''}
                              </span>
                              {spend && spend.runs > 0 && (
                                <span
                                  title={
                                    spend.unknownCost
                                      ? 'Coût partiel : modèle non tarifé (coût réel inconnu)'
                                      : 'Coût estimé sur 7 jours'
                                  }
                                >
                                  {formatCost(spend)} / 7 j
                                  {spend.cachedTokens > 0 && (
                                    <em className="muted">
                                      {' '}
                                      ·{' '}
                                      {Math.round(
                                        (spend.cachedTokens /
                                          Math.max(spend.promptTokens, 1)) *
                                          100,
                                      )}
                                      % cache
                                    </em>
                                  )}
                                </span>
                              )}
                            </span>
                            <span className="ws-badges">
                              <span
                                className={`ws-badge ${item.researchAllowed ? 'on' : 'off'}`}
                              >
                                Recherche
                              </span>
                              <span
                                className={`ws-badge ${item.memoryAllowed ? 'on' : 'off'}`}
                              >
                                Mémoires
                              </span>
                            </span>
                          </div>
                          <div className="ws-actions">
                            <button
                              type="button"
                              className="text-button"
                              onClick={() =>
                                onOpenDialog({
                                  type: 'dot',
                                  dot: item,
                                  spaceId: item.spaceId,
                                })
                              }
                            >
                              Modifier
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                setError('');
                                try {
                                  await api(
                                    `/dots/${encodeURIComponent(item.id)}/duplicate`,
                                    'POST',
                                  );
                                } catch {
                                  setError('Duplication impossible.');
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              Dupliquer
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    <div className="settings-list-head">
                      <strong>Espaces</strong>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => onOpenDialog({ type: 'space' })}
                      >
                        Nouveau
                      </button>
                    </div>
                    {workspace.spaces.map((item) => {
                      const dots = workspace.dots.filter((dot) =>
                        dot.spaceIds?.includes(item.id),
                      ).length;
                      const pages = item.pageCount ?? 0;
                      return (
                        <div className="ws-space" key={item.id}>
                          <div className="ws-main">
                            <span className="ws-name">{item.name}</span>
                            <span className="ws-meta">
                              <span>
                                {pages} page{pages > 1 ? 's' : ''}
                              </span>
                              <span>
                                {dots} Dot{dots > 1 ? 's' : ''}
                              </span>
                              {item.description && (
                                <span className="ws-desc">
                                  {item.description}
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="ws-actions">
                            <button
                              type="button"
                              className="text-button"
                              onClick={() =>
                                onOpenDialog({ type: 'space', space: item })
                              }
                            >
                              Modifier
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {dialog.type === 'settings' &&
                  settingsTab === 'connections' && (
                    <div className="settings-connections">
                      <ExternalAccountsSection />
                      {workspace.dots.length > 1 && (
                        <>
                          <label
                            className="field-label"
                            htmlFor="connection-dot"
                          >
                            Dot
                          </label>
                          <select
                            id="connection-dot"
                            value={connectionDot}
                            onChange={(e) => setConnectionDot(e.target.value)}
                          >
                            {workspace.dots.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                        </>
                      )}
                      {connectionDot ? (
                        <ConnectionsSection dotId={connectionDot} />
                      ) : (
                        <p className="muted">
                          Créez un Dot pour gérer des services MCP.
                        </p>
                      )}
                    </div>
                  )}
                {dialog.type === 'settings' && settingsTab === 'health' && (
                  <div className="config-note">
                    <strong>État du service</strong>
                    <ul className="settings-flags">
                      <li>Transcriptions : locales (auto-hébergées)</li>
                      <li>
                        Modèle :{' '}
                        {workspace.setup.model ? 'configuré' : 'absent'}
                      </li>
                      <li>
                        Navigateur :{' '}
                        {workspace.setup.browser ? 'actif' : 'inactif'}
                      </li>
                      <li>
                        Voix :{' '}
                        {workspace.setup.voice ? 'configurée' : 'à configurer'}
                      </li>
                      <li>
                        Slack : {workspace.setup.slack.replaceAll('_', ' ')}
                      </li>
                    </ul>
                    {metrics && (
                      <p>
                        Hôte · CPU {Math.round(metrics.cpu ?? 0)}% · RAM{' '}
                        {Math.round(metrics.mem ?? 0)}% · Disque{' '}
                        {Math.round(metrics.disk ?? 0)}% · en service depuis{' '}
                        {Math.floor(metrics.uptime / 3600)} h
                      </p>
                    )}
                    <p>
                      {workspace.setup.missing.length ? (
                        <>
                          À ajouter dans <code>.env</code> puis redémarrer :{' '}
                          {workspace.setup.missing.map((name, index) => (
                            <span key={name}>
                              {index > 0 && ', '}
                              <code>{name}</code>
                            </span>
                          ))}
                        </>
                      ) : (
                        'Configuration présente.'
                      )}
                    </p>
                  </div>
                )}
                {dialog.type === 'settings' && settingsTab === 'about' && (
                  <div className="config-note">
                    <img
                      className="about-logo"
                      src="/logo.webp"
                      alt="Logo NevaDots"
                      width={88}
                      height={88}
                    />
                    <strong>NevaDots v0.1.0</strong>
                    <p>
                      Assistant personnel auto-hébergé (Dots, Spaces, Computers,
                      Intelligence). Fork d’OpenDots (CopilotKit), interface
                      inspirée de Cetas Lite.
                    </p>
                    <p>
                      Données stockées localement dans le conteneur. Thème,
                      palettes et préférences restent dans ce navigateur.
                    </p>
                    <a
                      href="https://github.com/CopilotKit/OpenDots"
                      target="_blank"
                      rel="noreferrer"
                    >
                      OpenDots (projet amont) ↗
                    </a>
                  </div>
                )}
                {dialog.type === 'settings' &&
                  settingsTab === 'accounts' &&
                  myRole === 'admin' && <AccountsPanel />}
                {dialog.type === 'settings' &&
                  settingsTab === 'feedback' &&
                  myRole === 'admin' && <FeedbackPanel />}
                {dialog.type === 'settings' && settingsTab === 'voice' && (
                  <VoicePanel
                    settings={state.settings}
                    onSaved={() => void mutate('/state', 'GET')}
                  />
                )}
              </div>
            </div>
          )}
          {dialog.type === 'memory' && (
            <p className="muted">
              Les mémoires sont partagées entre vos Dots autorisés. Un fait
              explicitement demandé (« retiens que… »), saisi ici ou extrait
              d'un tour (0–2 maximum, jamais de supposition ni de secret) est
              conservé avec sa provenance et sa date. L’extraction utilise les
              appels annexes : n’y mets jamais de secret. Les réglages de la
              mémoire se gèrent dans le volet « Mémoire ».
            </p>
          )}
          {dialog.type === 'project-memory' && (
            <p className="muted">
              Ce souvenir appartient uniquement à ce périmètre projet (Espace ou
              Dot), séparé de la mémoire du compte et des autres Espaces/Dots.
              Il est conservé avec sa provenance et sa date ; n’y mets jamais de
              secret. Le périmètre doit être activé dans le volet « Mémoire »
              pour l’ajout manuel.
            </p>
          )}
          {error && (
            <p className="chat-error" role="alert">
              {error}
            </p>
          )}
          {dialog.type === 'settings' ? (
            settingsTab === 'preferences' && (
              <button className="primary full settings-save" disabled={busy}>
                {busy ? 'Saving…' : 'Enregistrer'}
              </button>
            )
          ) : (
            <button className="primary full" disabled={busy}>
              {busy ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          )}
        </form>
      </section>
    </div>
  );
}
