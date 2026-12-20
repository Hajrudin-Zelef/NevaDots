import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { CornerUpLeft, FileText, PhoneOff } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AssistantMessage, Message } from '@ag-ui/core';
import type { CallReceipt } from '../shared/types';
import type { ReasoningRunStats } from '../server/reasoning.js';
import {
  fileExtension,
  formatChars,
  parseUserMessageWithAttachments,
} from './attachments';
import { markdownComponents } from './markdown-components';
import {
  splitPendingVisualFence,
  splitStableBlocks,
} from './streaming-markdown';
import { MessageActions, type SpeechTtsSettings } from './MessageActions';
import { StepCard } from './StepCard';
import { ProducedFiles } from './ProducedFiles';
import { FollowUps } from './FollowUps';
import { producedFilesByMessage } from './produced-files';
import type { AgentStep } from './useAgentSteps';
import {
  activeStep,
  pickThinkingWord,
  thinkingFamilyForStep,
  THINKING_WORDS,
  type ThinkingFamily,
} from './thinking-words';
import {
  isUserTextFoldable,
  parseLineHeightPx,
  userTextFoldMaxHeightPx,
} from './user-message-fold';
import { voiceReceiptMessagePrefix } from '../shared/voice-receipt';
import { isScheduledTaskMessage } from '../shared/scheduled-message';

// These markers only control rendering; they do not confer trust or permissions.
export function isInternalVoiceReceipt(message: Message): boolean {
  const metadata = message.metadata;
  return (
    message.role === 'user' &&
    (message.id.startsWith(voiceReceiptMessagePrefix) ||
      (!!metadata &&
        typeof metadata === 'object' &&
        'opendotsSource' in metadata &&
        metadata.opendotsSource === 'voice_receipt'))
  );
}

// Time-based follower: the revealed cursor trails arrivals by ~150 ms so bursts
// flow instead of stuttering.
const SMOOTH_TAU_MS = 150;
const MIN_CHARS_PER_FRAME = 0.4;
// Markdown progressif : au plus une mise à jour du rendu toutes les 60 ms
// (≈ 16/s). Les blocs terminés sont mémoïsés ; seul le dernier est re-parsé.
const STREAM_RENDER_MS = 60;
const noopFollowUp = () => {};

/**
 * Markdown for a settled message, memoized so a streaming token elsewhere does
 * not re-parse the whole transcript's Markdown on every frame.
 */
const StaticMarkdown = memo(function StaticMarkdown({
  content,
}: {
  content: string;
}) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
      {content}
    </ReactMarkdown>
  );
});

/**
 * Renders an assistant message. While `streaming`, the text is revealed
 * through a time-based follower and rendered as Markdown as it arrives
 * (titres, listes, code dans sa carte), like the big chat apps: finished
 * blocks are parsed once and memoized, only the block being written is
 * re-parsed, at most every 60 ms. No jump when the turn ends.
 */
export function StreamingMarkdown({
  content,
  streaming,
}: {
  content: string;
  streaming: boolean;
}) {
  const targetLenRef = useRef(content.length);
  const shownRef = useRef(content.length);
  const [shown, setShown] = useState(content.length);
  targetLenRef.current = content.length;

  useEffect(() => {
    if (!streaming) {
      shownRef.current = targetLenRef.current;
      setShown(targetLenRef.current);
      return;
    }
    let frame = 0;
    let last = performance.now();
    let lastRender = 0;
    const loop = (now: number) => {
      const dt = Math.min(50, now - last);
      last = now;
      const target = targetLenRef.current;
      if (target < shownRef.current) shownRef.current = target;
      const remaining = target - shownRef.current;
      if (remaining > 0)
        shownRef.current = Math.min(
          target,
          shownRef.current +
            Math.max(MIN_CHARS_PER_FRAME, (remaining * dt) / SMOOTH_TAU_MS),
        );
      if (now - lastRender >= STREAM_RENDER_MS) {
        lastRender = now;
        const next = Math.floor(shownRef.current);
        setShown((prev) => (prev === next ? prev : next));
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [streaming]);

  const visible = streaming
    ? content.slice(0, Math.min(shown, content.length))
    : content;
  const blocks = useMemo(() => splitStableBlocks(visible), [visible]);
  const tail = useMemo(
    () => splitPendingVisualFence(blocks.tail),
    [blocks.tail],
  );

  if (!streaming) return <StaticMarkdown content={content} />;
  return (
    <div className="stream-md">
      {blocks.stable.map((block, index) => (
        <StaticMarkdown key={index} content={block} />
      ))}
      {tail.before && (
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={markdownComponents}
        >
          {tail.before}
        </ReactMarkdown>
      )}
      {tail.pending && (
        <div
          className="visual-stream-placeholder"
          role="status"
          aria-live="polite"
        >
          Préparation du visuel…
        </div>
      )}
    </div>
  );
}

/**
 * Texte utilisateur repliable (lot 3) : passé 12 lignes rendues, on
 * n'en montre que 8 + « Voir plus / Voir moins ». La mesure est faite
 * sur le rendu (hauteur / hauteur de ligne) après montage ; sans DOM
 * (rendu serveur, tests) il n'y a pas de mesure, donc pas de repli.
 * Le texte court garde le même rendu qu'avant, à un `<div>` près.
 */
function FoldableUserText({ content }: { content: string }) {
  const textRef = useRef<HTMLDivElement>(null);
  const [foldable, setFoldable] = useState(false);
  const [lineHeight, setLineHeight] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const element = textRef.current;
    if (
      !element ||
      typeof window === 'undefined' ||
      typeof window.getComputedStyle !== 'function'
    )
      return;
    const style = window.getComputedStyle(element);
    const fontSize = Number.parseFloat(style.fontSize);
    const parsed = parseLineHeightPx(
      style.lineHeight,
      Number.isFinite(fontSize) ? fontSize : 14,
    );
    if (parsed === null) return;
    setLineHeight(parsed);
    setFoldable(isUserTextFoldable(element.scrollHeight, parsed));
  }, [content]);
  return (
    <>
      <div
        ref={textRef}
        className={`user-text${foldable && !expanded ? ' folded' : ''}`}
        style={
          foldable && !expanded && lineHeight !== null
            ? { maxHeight: `${userTextFoldMaxHeightPx(lineHeight)}px` }
            : undefined
        }
      >
        <StaticMarkdown content={content} />
      </div>
      {foldable && (
        <button
          type="button"
          className="user-text-fold-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Voir moins' : 'Voir plus'}
        </button>
      )}
    </>
  );
}

/**
 * Bulle utilisateur : les blocs de contenu de pièces jointes injectés
 * ([Fichier : nom — N car.]) sont repliés en puces dépliables ; le modèle
 * garde le texte intégral, l'utilisateur ne voit que le brouillon + chips.
 * Le texte (sans les pièces jointes) se replie passé 12 lignes.
 */
export function UserMessageContent({ content }: { content: string }) {
  const parts = useMemo(
    () => parseUserMessageWithAttachments(content),
    [content],
  );
  if (!parts.attachments.length) return <FoldableUserText content={content} />;
  return (
    <>
      {parts.text && <FoldableUserText content={parts.text} />}
      {parts.attachments.map((attachment, index) => {
        const ext = fileExtension(attachment.name);
        return (
          <details key={index} className="chat-attachment-chip">
            <summary>
              <FileText size={13} />
              <span>{attachment.name}</span>
              {ext && <span className="file-ext">{ext}</span>}
              <span className="muted">
                · {formatChars(attachment.chars)}
                {attachment.truncated ? ' · tronqué' : ''}
              </span>
            </summary>
            <pre>{attachment.body}</pre>
          </details>
        );
      })}
    </>
  );
}

/** Délai entre deux mots du spinner (lisible sans être agité). */
const THINKING_WORD_MS = 2400;

/**
 * Spinner de réflexion : un mot de la famille de la tâche en cours, changé
 * toutes les 2,4 s. Premier rendu déterministe (1er mot de la famille) pour
 * le rendu serveur et les tests ; le tirage aléatoire commence ensuite.
 * Le mot est décoratif pour les lecteurs d'écran (libellé fixe à côté),
 * sinon chaque rotation serait annoncée.
 */
export function ThinkingWords({
  family,
  label,
}: {
  family: ThinkingFamily;
  label: string;
}) {
  const [word, setWord] = useState<string>(THINKING_WORDS[family][0]);
  useEffect(() => {
    setWord((previous) => pickThinkingWord(family, previous));
    const timer = window.setInterval(
      () => setWord((previous) => pickThinkingWord(family, previous)),
      THINKING_WORD_MS,
    );
    return () => window.clearInterval(timer);
  }, [family]);
  return (
    <>
      <span className="sr-only">{label}</span>
      <span key={word} className="turn-status-word" aria-hidden="true">
        {word}
      </span>
    </>
  );
}

function Receipt({ call }: { call: CallReceipt }) {
  return (
    <div className="call-receipt">
      <PhoneOff size={13} />
      <span>
        {call.status === 'failed'
          ? 'Appel échoué'
          : call.endedAt
            ? `${Math.round((call.endedAt - call.startedAt) / 1000)} s · Appel terminé`
            : 'Appel en cours'}
      </span>
      {call.error && <small>{call.error}</small>}
    </div>
  );
}
/**
 * Transcript mémoïsé (lot 3) : une frappe dans le composer, le minuteur du
 * tour ou un état sans rapport ne le recalcule plus ; seuls des messages,
 * étapes ou réglages qui changent le font.
 */
export const ChatTranscript = memo(function ChatTranscript({
  messages,
  calls,
  renderTools,
  reasoningForMessage,
  onOpenReasoning,
  streaming = false,
  running = false,
  onRetry,
  threadId,
  dotId,
  model,
  tts,
  onQuote,
  liveSteps,
  responseStats,
  agentName,
  interruptedIds,
  statusLabel,
  statusKind,
  scrollRef,
  followUps,
  onFollowUp,
}: {
  messages: Message[];
  calls: CallReceipt[];
  renderTools?: (message: AssistantMessage) => ReactNode;
  reasoningForMessage?: (message: Message) => string | undefined;
  onOpenReasoning?: (reasoningId: string) => void;
  streaming?: boolean;
  /** Tour en cours (désactive « Régénérer »). */
  running?: boolean;
  /** Régénère la dernière réponse (tronque au dernier message user). */
  onRetry?: () => void;
  /** Contexte joint aux votes (volet Feedback). */
  threadId?: string;
  dotId?: string;
  model?: string;
  /** Réglages voix pour la lecture (Réglages globaux). */
  tts?: SpeechTtsSettings;
  /** Cite la sélection (« Répondre ») comme contexte du prochain message. */
  onQuote?: (text: string) => void;
  /** Étapes du tour en cours (carte live, ancrée à son tour). */
  liveSteps?: AgentStep[];
  /** Métriques `/reasoning-stats` par message assistant (pied de réponse). */
  responseStats?: Record<string, ReasoningRunStats>;
  /** Nom de l'agent (Dot) auteur des réponses (pied de réponse). */
  agentName?: string;
  /** Messages assistants dont le tour a été arrêté par l'utilisateur. */
  interruptedIds?: ReadonlySet<string>;
  /** Libellé de la ligne de statut sous le tour en cours (null = pas de tour). */
  statusLabel?: string | null;
  /** Nature du statut : `generating` affiche un spinner (texte en cours). */
  statusKind?:
    'working' | 'generating' | 'approval' | 'answer' | 'shell' | null;
  /** Élément réellement défilant (c'est CETTE div, pas le wrapper de
   *  `Chat.tsx`) : l'auto-scroll et la détection de remontée doivent la
   *  viser, sinon `scrollTop` s'écrit sur un conteneur qui ne défile pas. */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  /** Questions de suivi du dernier message assistant (tâche 7). */
  followUps?: string[];
  onFollowUp?: (text: string) => void;
}) {
  const ids = new Set(messages.map((message) => message.id));
  // Fichiers envoyés par l'agent, lus dans les résultats d'outils (pas
  // dans le texte du modèle) : carte rendue sous le message du tour.
  const producedFiles = useMemo(
    () => producedFilesByMessage(messages),
    [messages],
  );
  const lastAssistantId = [...messages]
    .reverse()
    .find((message) => message.role === 'assistant')?.id;
  // Les questions de suivi sont stockées sous le dernier message assistant
  // à contenu texte non vide (même ancre que le hook `useFollowUps`).
  const lastTextAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (
        message.role === 'assistant' &&
        typeof message.content === 'string' &&
        message.content.trim()
      )
        return message.id;
    }
    return undefined;
  }, [messages]);
  // Ancrage du live (lot 3, à préserver au lot 4) : le bloc live
  // (StepCard / « … is thinking ») vit DANS le tour qu'il concerne —
  // jamais flottant après le transcript. Ancre = le dernier message
  // assistant du tour en cours (après le dernier message user) ; s'il
  // n'existe pas encore (tour démarré, pas de texte ni d'outil), ancre =
  // le dernier message user, et le bloc se rend après sa bulle.
  let liveAnchorId: string | undefined;
  {
    let lastUserIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        lastUserIndex = i;
        break;
      }
    }
    for (let i = messages.length - 1; i > lastUserIndex; i--) {
      if (messages[i].role === 'assistant') {
        liveAnchorId = messages[i].id;
        break;
      }
    }
    liveAnchorId ??=
      lastUserIndex >= 0 ? messages[lastUserIndex].id : undefined;
  }
  // Un seul signal « ça travaille » : la ligne de statut en bas du tour
  // (spinner à mots). Le bloc live ne porte que les appels d'outils.
  const liveBlock =
    running && liveAnchorId && liveSteps?.length ? (
      <StepCard steps={liveSteps} live dotId={dotId} />
    ) : null;
  // Travail sans attente utilisateur : mots tirés selon l'outil en cours.
  const wordsFamily: ThinkingFamily | null =
    statusKind === 'working'
      ? thinkingFamilyForStep(activeStep(liveSteps))
      : statusKind === 'shell'
        ? 'shell'
        : null;
  const [quote, setQuote] = useState<{
    x: number;
    y: number;
    below: boolean;
    text: string;
    from: 'assistant' | 'user';
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!quote) return;
    const hide = (event: PointerEvent) => {
      if (!toolbarRef.current?.contains(event.target as Node | null))
        setQuote(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setQuote(null);
    };
    const scroll = () => setQuote(null);
    // Désélection (clic qui effondre la sélection, Ctrl+A relâché, etc.) :
    // sans ça le volet « Répondre » reste affiché après désélection (F2).
    const deselect = () => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed) setQuote(null);
    };
    document.addEventListener('pointerdown', hide);
    document.addEventListener('keydown', key);
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('selectionchange', deselect);
    return () => {
      document.removeEventListener('pointerdown', hide);
      document.removeEventListener('keydown', key);
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('selectionchange', deselect);
    };
  }, [quote]);
  const onSelect = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setQuote(null);
      return;
    }
    const text = selection.toString().trim();
    if (text.length < 3 || text.length > 2000) {
      setQuote(null);
      return;
    }
    const anchor = selection.anchorNode;
    const element =
      anchor instanceof Element ? anchor : (anchor?.parentElement ?? undefined);
    // Toute bulle (assistant comme user) : citer son propre message pour
    // préciser sert autant que citer la réponse.
    const bubble = element?.closest?.('.chat-bubble');
    if (!bubble) {
      setQuote(null);
      return;
    }
    const from = bubble.classList.contains('user') ? 'user' : 'assistant';
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    const below = rect.top < 80;
    setQuote({
      x: Math.min(
        Math.max(rect.left + rect.width / 2, 120),
        window.innerWidth - 120,
      ),
      y: below ? rect.bottom : Math.max(rect.top, 8),
      below,
      text,
      from,
    });
  };
  return (
    <div className="chat-transcript" ref={scrollRef} onMouseUp={onSelect}>
      {quote && (
        <div
          ref={toolbarRef}
          className="quote-toolbar"
          role="toolbar"
          aria-label="Citer la sélection"
          style={{
            left: quote.x,
            top: quote.y,
            transform: quote.below
              ? 'translate(-50%, 8px)'
              : 'translate(-50%, -100%)',
          }}
        >
          <button
            type="button"
            className="quote-reply"
            title={
              quote.from === 'user'
                ? 'Reprendre ce passage dans ton message'
                : 'Citer ce passage dans ta réponse'
            }
            onClick={() => {
              onQuote?.(quote.text);
              window.getSelection()?.removeAllRanges();
              setQuote(null);
            }}
          >
            <CornerUpLeft size={13} />
            Répondre
          </button>
        </div>
      )}
      {calls
        .filter(
          (call) => !call.anchorMessageId || !ids.has(call.anchorMessageId),
        )
        .map((call) => (
          <Receipt key={call.id} call={call} />
        ))}
      {messages.map((message) => (
        <Fragment key={message.id}>
          {/* Outils AVANT le texte assistant (lot 3) : le tour se lit
              prompt user → outils → texte → pied, et le bloc live occupe
              la même place que la carte enregistrée après le tour — pas
              de saut de place entre live et terminé. */}
          {message.role === 'assistant' &&
            message.id === liveAnchorId &&
            liveBlock}
          {message.role === 'assistant' && renderTools?.(message)}
          {typeof message.content === 'string' && message.content.trim() && (
            <div
              className={`chat-bubble ${message.role}${isScheduledTaskMessage(message) ? ' scheduled' : ''}`}
            >
              {message.role === 'assistant' &&
                reasoningForMessage &&
                onOpenReasoning &&
                (() => {
                  const reasoningId = reasoningForMessage(message);
                  return reasoningId ? (
                    <button
                      type="button"
                      className="reasoning-link"
                      onClick={() => onOpenReasoning(reasoningId)}
                    >
                      Raisonnement
                    </button>
                  ) : null;
                })()}
              {isScheduledTaskMessage(message) && (
                <span className="scheduled-message-label">Planifié</span>
              )}
              {message.role === 'user' ? (
                <UserMessageContent content={String(message.content)} />
              ) : message.role === 'assistant' &&
                streaming &&
                message.id === lastAssistantId ? (
                <StreamingMarkdown
                  content={String(message.content)}
                  streaming
                />
              ) : (
                <StaticMarkdown content={String(message.content)} />
              )}
              {message.role === 'assistant' &&
                typeof message.content === 'string' && (
                  <MessageActions
                    messageId={message.id}
                    text={message.content}
                    isLast={message.id === lastAssistantId}
                    running={running}
                    onRetry={() => onRetry?.()}
                    threadId={threadId}
                    dotId={dotId}
                    model={model}
                    tts={tts}
                    stats={responseStats?.[message.id]}
                    agentName={agentName}
                    interrupted={interruptedIds?.has(message.id) ?? false}
                  />
                )}
              {message.role === 'assistant' &&
                message.id === lastTextAssistantId && (
                  <FollowUps
                    suggestions={followUps}
                    running={running}
                    onPick={onFollowUp ?? noopFollowUp}
                  />
                )}
            </div>
          )}
          {message.role === 'assistant' && producedFiles.has(message.id) && (
            <ProducedFiles files={producedFiles.get(message.id) ?? []} />
          )}
          {/* Pas encore de message assistant dans ce tour : le bloc live
              se rend après la bulle user qui a démarré le tour. */}
          {message.role === 'user' && message.id === liveAnchorId && liveBlock}
          {calls
            .filter((call) => call.anchorMessageId === message.id)
            .map((call) => (
              <Receipt key={call.id} call={call} />
            ))}
        </Fragment>
      ))}
      {statusLabel && (
        <div
          className={`turn-status${statusKind === 'generating' ? ' generating' : ''}`}
          role="status"
        >
          <span className="turn-status-dot" aria-hidden="true" />
          {wordsFamily ? (
            <ThinkingWords family={wordsFamily} label={statusLabel} />
          ) : (
            statusLabel
          )}
        </div>
      )}
    </div>
  );
});
