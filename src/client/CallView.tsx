import { useEffect, useState } from 'react';
import {
  ChevronDown,
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  VolumeX,
  Maximize2,
} from 'lucide-react';
import { Mascot } from './Mascot';
import { ThinkingOrb, type ThinkingKind } from './ThinkingOrb';
import type { Dot } from '../shared/types';
import type { useVoice } from './useVoice';

export function CallView({
  dot,
  voice,
}: {
  dot: Dot;
  voice: ReturnType<typeof useVoice>;
}) {
  const [minimized, setMinimized] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (voice.status !== 'active') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [voice.status]);
  if (voice.status === 'idle') return null;
  const seconds = voice.startedAt
    ? Math.max(0, Math.floor((now - voice.startedAt) / 1000))
    : 0;
  const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const orbKind: ThinkingKind | null =
    voice.reconnecting || voice.status === 'connecting'
      ? 'connecting'
      : voice.status === 'ending' || voice.muted
        ? null
        : voice.phase === 'speaking'
          ? 'writing'
          : voice.phase === 'thinking'
            ? 'thinking'
            : 'listening';
  const mascotState =
    voice.reconnecting || voice.status === 'connecting'
      ? 'connecting'
      : voice.status === 'ending' ||
          voice.phase === 'speaking' ||
          voice.phase === 'thinking'
        ? 'working'
        : 'listening';
  const label = voice.reconnecting
    ? `Reconnexion… (${voice.reconnectAttempt}/5)`
    : voice.status === 'connecting'
      ? 'Connexion…'
      : voice.status === 'ending'
        ? 'Enregistrement de l’appel…'
        : voice.muted
          ? 'Micro coupé'
          : voice.phase === 'speaking'
            ? `${dot.name} parle`
            : voice.phase === 'thinking'
              ? 'Je m’en occupe…'
              : 'À l’écoute';
  return (
    <section
      className={`call-view ${minimized ? 'minimized' : ''}`}
      aria-label={`Appel vocal avec ${dot.name}`}
    >
      <div className="call-heading">
        <span>
          <span className="call-live-dot" /> Voice call
        </span>
        <button
          className="call-minimize"
          aria-label={minimized ? 'Agrandir l’appel' : 'Réduire l’appel'}
          onClick={() => setMinimized(!minimized)}
        >
          {minimized ? <Maximize2 size={18} /> : <ChevronDown size={20} />}
        </button>
      </div>
      <div className={`call-persona ${voice.phase}`}>
        <Mascot
          identity={dot.id}
          name={dot.name}
          avatar={dot.avatar}
          state={mascotState}
        />
        <h2>{dot.name}</h2>
        <span className="call-timer" aria-label="Durée de l’appel">
          {duration}
        </span>
        <p role="status">
          {orbKind && <ThinkingOrb kind={orbKind} />} {label}
        </p>
      </div>
      {!minimized && (
        <div className="call-caption" aria-live="polite">
          {voice.exchanges.map((exchange, index) => (
            <p
              key={index}
              className={
                exchange.who === 'you' ? 'call-user-caption' : undefined
              }
            >
              <small>{exchange.who === 'you' ? 'You' : dot.name}</small>
              {exchange.text}
            </p>
          ))}
          <p>
            <small>{dot.name}</small>
            {voice.caption || 'Parle naturellement, ton Dot t’écoute.'}
          </p>
        </div>
      )}
      {voice.error && (
        <p className="call-warning" role="alert">
          {voice.error}
        </p>
      )}
      {voice.unsentReceipt && (
        <p className="call-warning" role="alert">
          Reçu d’appel non enregistré (réseau).{' '}
          <button type="button" onClick={() => void voice.retryReceipt()}>
            Renvoyer le reçu
          </button>
        </p>
      )}
      <div className="call-controls">
        <button
          aria-label={
            voice.speakerMuted
              ? 'Activer le son de l’appel'
              : 'Couper le son de l’appel'
          }
          aria-pressed={voice.speakerMuted}
          onClick={voice.toggleSpeaker}
          disabled={voice.status !== 'active'}
        >
          <span>{voice.speakerMuted ? <VolumeX /> : <Volume2 />}</span>
          <small>Speaker</small>
        </button>
        <button
          className="call-end"
          aria-label="Terminer l’appel vocal"
          onClick={() => void voice.end()}
          disabled={voice.status === 'ending'}
        >
          <span>
            <PhoneOff />
          </span>
          <small>Raccrocher</small>
        </button>
        <button
          aria-label={voice.muted ? 'Réactiver le micro' : 'Couper le micro'}
          aria-pressed={voice.muted}
          onClick={voice.toggleMute}
          disabled={voice.status !== 'active'}
        >
          <span>{voice.muted ? <MicOff /> : <Mic />}</span>
          <small>{voice.muted ? 'Réactiver' : 'Couper'}</small>
        </button>
      </div>
      {!minimized && (
        <p className="call-footer">
          Texte et voix partagent cette conversation
        </p>
      )}
    </section>
  );
}
