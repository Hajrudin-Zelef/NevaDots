import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import {
  createFrameDecoder,
  createLatestOnlyQueue,
  reconnectDelay,
  type FrameInput,
} from './browser-frames';
import {
  readScreencastFrameHeader,
  screencastStreamPath,
  screenProfile,
} from '../shared/browser-stream';

const modifiers = (event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}) =>
  (event.altKey ? 1 : 0) |
  (event.ctrlKey ? 2 : 0) |
  (event.metaKey ? 4 : 0) |
  (event.shiftKey ? 8 : 0);

/**
 * Live, interactive view of a Dot's browser, streamed from the computer's CDP
 * screencast over a same-origin WebSocket. When `interactive`, mouse, wheel and
 * keyboard events are forwarded to the remote page.
 */
export function BrowserScreen({
  dotId,
  active,
  interactive,
}: {
  dotId: string;
  active: boolean;
  interactive: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const sizeRef = useRef({ width: 0, height: 0 });
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : !document.hidden,
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener?.('visibilitychange', onVisibility);
    return () =>
      document.removeEventListener?.('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    if (!active || !pageVisible) {
      setReady(false);
      return;
    }
    let closed = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout>;
    // Lot 3 : reconnexion à délai croissant (1 s → 15 s), remise à zéro dès
    // qu'une image s'affiche ; décodage hors fil principal, dernière image
    // seulement (les images en retard sont jetées, plus de saccades).
    let attempt = 0;
    const scheduleReconnect = () => {
      retry = setTimeout(connect, reconnectDelay(attempt));
      attempt += 1;
    };
    const decoder = createFrameDecoder();
    const ackFrame = (seq?: number) => {
      const socket = socketRef.current;
      if (!closed && socket?.readyState === WebSocket.OPEN)
        socket.send(
          JSON.stringify(
            seq === undefined
              ? { type: 'frame-ack' }
              : { type: 'frame-ack', seq },
          ),
        );
    };
    const frames = createLatestOnlyQueue<FrameInput>(async (payload) => {
      const seq =
        typeof payload === 'string'
          ? undefined
          : readScreencastFrameHeader(payload)?.seq;
      try {
        const frame = await decoder.decode(payload);
        if (!frame) return;
        const canvas = canvasRef.current;
        if (closed || !canvas) {
          frame.bitmap.close();
          return;
        }
        sizeRef.current = { width: frame.width, height: frame.height };
        if (canvas.width !== frame.width) canvas.width = frame.width;
        if (canvas.height !== frame.height) canvas.height = frame.height;
        canvas.getContext('2d')?.drawImage(frame.bitmap, 0, 0);
        frame.bitmap.close();
        attempt = 0;
        setReady(true);
      } finally {
        // Même illisible : le serveur ne reste pas bloqué en attente d'ack.
        ackFrame(seq);
      }
    });
    const connect = async () => {
      // Ticket à usage unique (30 s) via l'API authentifiée : le token
      // owner ne transite jamais par l'URL du WebSocket.
      let ticket: string;
      try {
        ({ ticket } = await api<{ ticket: string }>(
          `/dots/${encodeURIComponent(dotId)}/computer/stream-ticket`,
          'POST',
        ));
      } catch (cause) {
        if (closed) return;
        setError(
          cause instanceof Error
            ? `Flux indisponible : ${cause.message}`
            : 'Flux indisponible',
        );
        scheduleReconnect();
        return;
      }
      if (closed) return;
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      const nav =
        typeof navigator === 'undefined'
          ? undefined
          : (navigator as Navigator & {
              connection?: {
                saveData?: boolean;
                effectiveType?: string;
                downlink?: number;
                rtt?: number;
              };
            });
      const downlink =
        typeof nav?.connection?.downlink === 'number' &&
        Number.isFinite(nav.connection.downlink)
          ? nav.connection.downlink
          : undefined;
      const rtt =
        typeof nav?.connection?.rtt === 'number' &&
        Number.isFinite(nav.connection.rtt)
          ? nav.connection.rtt
          : undefined;
      const profile = screenProfile({
        saveData: nav?.connection?.saveData,
        effectiveType: nav?.connection?.effectiveType,
        viewportWidth:
          typeof window !== 'undefined' ? window.innerWidth : undefined,
        downlink,
      });
      socket = new WebSocket(
        `${scheme}://${location.host}${screencastStreamPath(dotId, ticket, profile, { downlink, rtt })}`,
      );
      socket.binaryType = 'arraybuffer';
      socketRef.current = socket;
      socket.onopen = () => setError('');
      socket.onmessage = (event) => {
        if (typeof event.data === 'string' || event.data instanceof ArrayBuffer)
          frames.push(event.data);
      };
      socket.onclose = (event) => {
        if (closed) return;
        setReady(false);
        // Code explicite (1006 = injoignable, 1011 = pont serveur→conteneur
        // cassé) au lieu d'un « Connexion… » muet : la cause reste lisible
        // pendant la reconnexion automatique.
        if (event.code !== 1000 && event.code !== 1005)
          setError(`Flux interrompu (code ${event.code})`);
        scheduleReconnect();
      };
      socket.onerror = () => {
        if (closed) return;
        setError('Flux indisponible');
        try {
          socket?.close();
        } catch {
          /* already closed */
        }
      };
    };
    void connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      frames.stop();
      decoder.dispose();
      try {
        socket?.close();
      } catch {
        /* already closed */
      }
      socketRef.current = null;
    };
  }, [dotId, active, pageVisible]);

  const send = (message: unknown) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify(message));
  };
  const point = (event: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current;
    const size = sizeRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round(((event.clientX - rect.left) / rect.width) * size.width),
      y: Math.round(((event.clientY - rect.top) / rect.height) * size.height),
    };
  };

  return (
    <div className="browser-screen">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        className={interactive ? 'interactive' : ''}
        aria-label="Vue du navigateur en direct"
        onPointerDown={(event) => {
          if (!interactive) return;
          event.currentTarget.focus();
          const { x, y } = point(event);
          send({
            type: 'mouse',
            event: 'pressed',
            x,
            y,
            button: 'left',
            clickCount: 1,
            modifiers: modifiers(event),
          });
        }}
        onPointerUp={(event) => {
          if (!interactive) return;
          const { x, y } = point(event);
          send({
            type: 'mouse',
            event: 'released',
            x,
            y,
            button: 'left',
            clickCount: 1,
            modifiers: modifiers(event),
          });
        }}
        onPointerMove={(event) => {
          if (!interactive) return;
          const { x, y } = point(event);
          send({
            type: 'mouse',
            event: 'moved',
            x,
            y,
            modifiers: modifiers(event),
          });
        }}
        onWheel={(event) => {
          if (!interactive) return;
          const { x, y } = point(event);
          send({
            type: 'wheel',
            x,
            y,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            modifiers: modifiers(event),
          });
        }}
        onKeyDown={(event) => {
          if (!interactive) return;
          event.preventDefault();
          send({
            type: 'key',
            event: 'down',
            key: event.key,
            code: event.code,
            text: event.key.length === 1 ? event.key : undefined,
            windowsVirtualKeyCode: event.keyCode || undefined,
            modifiers: modifiers(event),
          });
        }}
        onKeyUp={(event) => {
          if (!interactive) return;
          event.preventDefault();
          send({
            type: 'key',
            event: 'up',
            key: event.key,
            code: event.code,
            windowsVirtualKeyCode: event.keyCode || undefined,
            modifiers: modifiers(event),
          });
        }}
      />
      {!ready && (
        <div className="browser-screen-overlay">
          {error || 'Connexion au navigateur…'}
        </div>
      )}
      {ready && !interactive && (
        <div className="browser-screen-overlay subtle">
          Prenez le contrôle pour interagir
        </div>
      )}
    </div>
  );
}
