import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, X, MessageCircle } from 'lucide-react';
import type { Conversation, WorkspaceState } from '../shared/types';
import type { Page } from '../server/pages';
import { Chat } from './Chat';
import { PageChatRequests } from './page-chat-requests';
import { api } from './api';
export function PageConversation({
  page,
  workspace,
  paused,
  beforeChat,
  onRefresh,
  onSchedule,
  onSettings,
  onCreateDot,
  onOpenChange,
}: {
  page: Page;
  workspace: WorkspaceState;
  paused: boolean;
  beforeChat: () => Promise<boolean>;
  onRefresh: () => void;
  onSchedule: (id: string) => void;
  onSettings: () => void;
  onCreateDot: () => void;
  onOpenChange: (value: boolean) => void;
}) {
  const dots = workspace.dots.filter((dot) =>
    dot.spaceIds.includes(page.spaceId),
  );
  const [dotId, setDotId] = useState('');
  const dot = dots.find((dot) => dot.id === dotId) ?? dots[0];
  const [thread, setThread] = useState<Conversation>();
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [rail, setRail] = useState(
    () => localStorage.getItem('nevadots-rail') !== 'closed',
  );
  const requests = useRef(new PageChatRequests());
  const scope = `${page.id}:${dot?.id ?? ''}`;
  requests.current.select(scope);
  useEffect(() => {
    setThread(undefined);
    setPending(undefined);
    setBusy(false);
    onOpenChange(false);
  }, [scope, onOpenChange]);
  useEffect(() => {
    const current = requests.current;
    return () => current.select('');
  }, []);
  const open = async () => {
    if (!dot || busy) return;
    setBusy(true);
    setError('');
    const prompt = draft.trim();
    await requests.current.run(
      scope,
      async () => {
        if (!(await beforeChat()))
          throw new Error(
            'Enregistre ou règle les modifications du document avant de discuter de la page.',
          );
        return api<Conversation>(
          `/spaces/${page.spaceId}/pages/${page.id}/conversation`,
          'POST',
          { dotId: dot.id },
        );
      },
      {
        success: (next) => {
          setThread(next);
          setPending(prompt || undefined);
          setDraft('');
          onOpenChange(true);
          onRefresh();
        },
        failure: (e) =>
          setError(
            e instanceof Error
              ? e.message
              : 'Impossible d’ouvrir la discussion de la page.',
          ),
        settled: () => setBusy(false),
      },
    );
  };
  if (thread && dot && thread.dotId === dot.id)
    return (
      <aside className="document-chat-panel" aria-label="Discussion de la page">
        <div className="document-chat-heading">
          <span>
            <MessageCircle size={16} /> Discussion de la page
          </span>
          <button
            className="document-icon"
            aria-label="Fermer la discussion de la page"
            onClick={() => {
              setThread(undefined);
              onOpenChange(false);
            }}
          >
            <X size={17} />
          </button>
        </div>
        <Chat
          key={thread.id}
          thread={thread}
          dot={dot}
          initialPrompt={pending}
          onConsumed={() => setPending(undefined)}
          voiceReady={workspace.setup.voice}
          calls={workspace.calls.filter((call) => call.threadId === thread.id)}
          paused={paused}
          onSaved={onRefresh}
          onSchedule={() => onSchedule(thread.id)}
          railOpen={rail}
          onRailChange={setRail}
        />
      </aside>
    );
  if (!dot)
    return (
      <div className="document-chat-setup">
        <span>Ajoute un spécialiste pour travailler dans cet espace.</span>
        <button onClick={onCreateDot}>Créer un spécialiste</button>
      </div>
    );
  if (workspace.setup.missing.length)
    return (
      <div className="document-chat-setup">
        <span>Connecte ton assistant pour discuter de cette page.</span>
        <button onClick={onSettings}>Configurer l’assistant</button>
      </div>
    );
  return (
    <div className="document-chat-dock">
      {error && <p role="alert">{error}</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void open();
        }}
      >
        <label className="sr-only" htmlFor="page-prompt">
          Poser une question sur cette page
        </label>
        <input
          id="page-prompt"
          placeholder="Une question sur cette page…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={paused || busy}
        />
        <div className="document-chat-dock-bottom">
          <label>
            <select
              aria-label="Spécialiste de la page"
              disabled={busy}
              value={dot.id}
              onChange={(e) => setDotId(e.target.value)}
            >
              {dots.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <ChevronDown size={12} />
          </label>
          <span>
            {paused ? 'Assistant en pause' : 'Utilise la version enregistrée'}
          </span>
          <button
            type="submit"
            aria-label="Envoyer à l’assistant de la page"
            disabled={busy || paused}
          >
            <ArrowUp size={18} />
          </button>
        </div>
      </form>
    </div>
  );
}
