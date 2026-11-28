import { useEffect, useId, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  FileText,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Keyboard,
  OctagonX,
  Pencil,
  Search,
  SquareTerminal,
  Wrench,
  X,
} from 'lucide-react';
import type { AgentStep, StepOpenTarget } from './useAgentSteps';
import {
  diffForStep,
  iconKindForStep,
  labelForStep,
  previewForStep,
  runningPillLabel,
  usedToolsLabel,
  type ToolIconKind,
} from './tool-display';
import { ThinkingOrb, orbKindForStepLabel } from './ThinkingOrb';
import { firstSentence } from '../shared/activity';
import { CopyButton } from './CopyButton';
import { api } from './api';

/** Icône par famille d'affichage (une seule table, pas de switch). */
const ICONS: Record<ToolIconKind, typeof Pencil> = {
  edit: Pencil,
  shell: SquareTerminal,
  read: FileText,
  list: FolderOpen,
  search: Search,
  web: Globe,
  pdf: FileText,
  image: ImageIcon,
  type: Keyboard,
  file: FileText,
  other: Wrench,
};

/**
 * Appels d'outils d'un tour (rendu façon OpenCode).
 *
 * En-tête : « N outils utilisés » + chevron, sans cadre ni fond, toute la
 * ligne cliquable. Déplié pendant l'exécution, replié à la fin — un clic
 * rouvre. Déplié : une ligne par appel (icône + nom d'outil + aperçu
 * d'argument sur une ligne), et, tant que des appels tournent, une
 * pastille collante en bas (« 1 Shell »).
 *
 * Avant : carte bordée, en-tête agrégé par verbe (« Exploré 3 fichiers ·
 * Exécuté 2 commandes ») et lectures fusionnées — le détail par appel
 * était perdu.
 */
export function StepCard({
  steps,
  live,
  dotId,
}: {
  steps: AgentStep[];
  live: boolean;
  /** Requis pour « Ouvrir » un fichier du workspace (panneau computer). */
  dotId?: string;
}) {
  const [open, setOpen] = useState(live);
  const listId = useId();
  useEffect(() => {
    setOpen(live);
  }, [live]);

  const pill = runningPillLabel(steps);
  const running = steps.find((step) => step.status === 'running');

  return (
    <div className={`tool-run${live ? ' live' : ''}`}>
      <button
        type="button"
        className="tool-run-header"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={listId}
        title={open ? 'Replier les appels' : 'Déplier les appels'}
      >
        <span className="tool-run-title">{usedToolsLabel(steps.length)}</span>
        <ChevronRight
          size={14}
          className={`tool-run-chevron${open ? ' open' : ''}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <ul className="tool-run-list" id={listId}>
          {steps.map((step) => (
            <ToolRunRow key={step.id} step={step} dotId={dotId} />
          ))}
          {pill && (
            <li className="tool-run-pill" aria-live="polite">
              <ThinkingOrb
                kind={running ? orbKindForStepLabel(running.label) : 'working'}
                size={20}
              />
              <span>{pill}</span>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function ToolRunRow({ step, dotId }: { step: AgentStep; dotId?: string }) {
  const kind = iconKindForStep(step);
  const Icon = ICONS[kind];
  const label = labelForStep(step);
  const preview = previewForStep(step);
  const diff = diffForStep(step);
  // Dépliable quand il y a quelque chose à montrer (détail typé, erreur).
  const [open, setOpen] = useState(false);
  const expandable = !!(step.details || step.error);
  const [viewer, setViewer] = useState<
    | null
    | { title: string; status: 'loading' }
    | { title: string; status: 'ok'; contents: string }
    | { title: string; status: 'error'; error: string }
  >(null);

  const openTarget = async (target: StepOpenTarget) => {
    const title =
      target.kind === 'computer-file'
        ? target.path
        : `Page ${target.id.slice(0, 8)}`;
    setViewer({ title, status: 'loading' });
    try {
      if (target.kind === 'computer-file') {
        if (!dotId) throw new Error('Aucun ordinateur associé.');
        const res = await api<{ text?: unknown; content?: unknown }>(
          `/dots/${encodeURIComponent(dotId)}/computer/actions`,
          'POST',
          { action: 'files_read', input: { path: target.path, limit: 500 } },
        );
        const text =
          typeof res.text === 'string'
            ? res.text
            : typeof res.content === 'string'
              ? res.content
              : JSON.stringify(res).slice(0, 8000);
        setViewer({ title, status: 'ok', contents: text.slice(0, 20000) });
      } else {
        const page = await api<{ title?: unknown; content?: unknown }>(
          `/spaces/${encodeURIComponent(target.spaceId)}/pages/${encodeURIComponent(target.id)}`,
        );
        const text =
          typeof page.content === 'string' && page.content
            ? page.content
            : JSON.stringify(page).slice(0, 8000);
        setViewer({ title, status: 'ok', contents: text.slice(0, 20000) });
      }
    } catch (cause) {
      setViewer({
        title,
        status: 'error',
        error: cause instanceof Error ? cause.message : 'Ouverture impossible.',
      });
    }
  };

  const canOpen =
    !!step.openTarget && (step.openTarget.kind !== 'computer-file' || !!dotId);
  const rowClass =
    step.status === 'error'
      ? 'tool-run-row error'
      : step.status === 'stopped'
        ? 'tool-run-row stopped'
        : `tool-run-row ${step.status}`;

  return (
    <li className={rowClass}>
      <button
        type="button"
        className="tool-run-line"
        onClick={() => expandable && setOpen((value) => !value)}
        aria-expanded={expandable ? open : undefined}
        title={expandable ? (open ? 'Replier' : 'Voir le détail') : undefined}
        style={{ cursor: expandable ? 'pointer' : 'default' }}
      >
        <span className="tool-run-icon" aria-hidden="true">
          {step.status === 'error' ? (
            <OctagonX size={17} />
          ) : step.status === 'stopped' ? (
            <AlertTriangle size={17} />
          ) : (
            <Icon size={18} />
          )}
        </span>
        <span className="tool-run-name">{label}</span>
        {step.status === 'stopped' ? (
          <span className="tool-run-preview">
            Interrompu{preview ? ` · ${preview}` : ''}
          </span>
        ) : step.status === 'error' ? (
          <span className="tool-run-preview">
            {firstSentence(step.error ?? '') || preview}
          </span>
        ) : (
          <>
            {preview && <span className="tool-run-preview">{preview}</span>}
            {diff && <span className="tool-run-diff">{diff}</span>}
          </>
        )}
        {expandable && (
          <ChevronRight
            size={14}
            className={`tool-run-chevron${open ? ' open' : ''}`}
            aria-hidden="true"
          />
        )}
      </button>
      {open && expandable && (
        <div className="tool-run-detail">
          {step.details?.args && (
            <div className="tool-run-block">
              <div className="tool-run-block-title">
                <span>Arguments</span>
                <CopyButton text={step.details.args} />
              </div>
              <pre className="tool-run-code">{step.details.args}</pre>
            </div>
          )}
          {step.status === 'error' && step.error ? (
            <div className="tool-run-block">
              <div className="tool-run-block-title">
                <span>Erreur</span>
                <CopyButton text={step.error} />
              </div>
              <pre className="tool-run-code">{step.error}</pre>
            </div>
          ) : (
            step.details?.result && (
              <div className="tool-run-block">
                <div className="tool-run-block-title">
                  <span>Résultat</span>
                  <CopyButton text={step.details.result} />
                </div>
                <pre className="tool-run-code">{step.details.result}</pre>
              </div>
            )
          )}
          {step.openTarget && (
            <div className="tool-run-actions">
              <button
                type="button"
                disabled={!canOpen}
                title={
                  canOpen
                    ? 'Ouvrir le fichier'
                    : 'Aucun ordinateur associé à ce Dot'
                }
                onClick={() => {
                  if (step.openTarget) void openTarget(step.openTarget);
                }}
              >
                <FolderOpen size={14} />
                Ouvrir
              </button>
            </div>
          )}
        </div>
      )}
      {viewer && (
        <div
          className="tool-run-modal-backdrop"
          onClick={() => setViewer(null)}
        >
          <div
            className="tool-run-modal"
            role="dialog"
            aria-label={viewer.title}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="tool-run-modal-head">
              <strong className="tool-run-modal-title">{viewer.title}</strong>
              <div className="tool-run-modal-tools">
                {viewer.status === 'ok' && (
                  <CopyButton text={viewer.contents} />
                )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Fermer"
                  onClick={() => setViewer(null)}
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            {viewer.status === 'loading' ? (
              <p className="muted">Chargement…</p>
            ) : viewer.status === 'error' ? (
              <p className="chat-error">{viewer.error}</p>
            ) : (
              <pre className="tool-run-code tool-run-file">
                {viewer.contents}
              </pre>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
