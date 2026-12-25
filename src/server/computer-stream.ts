import { observeCaught } from './observability.js';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import {
  encodeScreencastFrame,
  initialTierLevel,
  normalizeScreencastProfile,
  screencastPolicy,
  screencastTiers,
  type ConnectionHints,
  type ScreencastProfile,
} from '../shared/browser-stream.js';
import type { ComputerService } from './computer-service.js';
import { encodeScreencastJpeg } from './computer-stream-compress.js';
import {
  FramePacer,
  TierController,
  parseFrameAck,
  parseUpstreamFrame,
  type ParsedUpstreamFrame,
} from './computer-stream-frames.js';

/**
 * Proxies the browser's same-origin WebSocket to a Dot's computer `/stream`
 * endpoint (OpenBot's CDP screencast). The browser cannot set upgrade headers,
 * so it fetches a short-lived single-use ticket over the authenticated API
 * and presents it once in the WS query — the owner token never lands in a
 * URL, proxy log, or browser history. The per-Dot computer credential is
 * attached only on the loopback hop to the container (headers and query, as
 * the OpenBot endpoint requires both); nothing but the proxied frames
 * crosses the browser boundary.
 */

const STREAM_PATH = /^\/api\/dots\/([^/]+)\/computer\/stream$/;

export type StreamUpgradeStatus =
  'ok' | 'bad-path' | 'bad-origin' | 'bad-ticket';

export interface StreamUpgradeHeaders {
  origin?: string | null;
  fetchSite?: string | null;
}

/** Hostnames loopback : l'Origin du navigateur même-hôte, tout port. */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Origine autorisée : exactement une origine configurée, ou une origine
 * loopback (http/https). Jamais dérivée des en-têtes de la requête (Host /
 * X-Forwarded-Proto sont contrôlés par le client : un Host forgé rendait
 * n'importe quelle Origin « autorisée »). L'auth réelle reste le ticket
 * à usage unique ; ce contrôle n'est que de la défense en profondeur.
 */
function isAllowedOrigin(origin: string, origins: string[]): boolean {
  if (origins.includes(origin)) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch (error) {
    observeCaught('computer-stream', 'isAllowedOrigin', error);
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return LOOPBACK_HOSTNAMES.has(parsed.hostname);
}

/**
 * Pure upgrade gate, unit-testable: path, then origin, then single-use
 * ticket. The ticket is consumed only after the origin checks pass, so a
 * rejected origin never burns a legitimate ticket.
 */
export function checkStreamUpgrade(
  pathname: string,
  ticket: string | null,
  headers: StreamUpgradeHeaders,
  origins: string[] | undefined,
  consumeTicket: (ticket: string) => { dotId: string; userId: string } | null,
): { status: StreamUpgradeStatus; dotId?: string; userId?: string } {
  const match = STREAM_PATH.exec(pathname);
  if (!match) return { status: 'bad-path' };
  const origin = headers.origin ?? null;
  if (origin && !isAllowedOrigin(origin, origins ?? []))
    return { status: 'bad-origin' };
  if (headers.fetchSite === 'cross-site') return { status: 'bad-origin' };
  if (!ticket) return { status: 'bad-ticket' };
  // Chemin non-UTF8 ou % malformé : 401, ticket non consommé.
  let pathDot: string;
  try {
    pathDot = decodeURIComponent(match[1]);
  } catch (error) {
    observeCaught('computer-stream', 'checkStreamUpgrade', error);
    return { status: 'bad-ticket' };
  }
  const bound = consumeTicket(ticket);
  // Le ticket lie le Dot à son propriétaire (comptes multi-utilisateurs) :
  // le pont résout ensuite un service porté par cet utilisateur, jamais
  // l'instance globale qui ne voit aucun Dot.
  if (!bound || !bound.userId || bound.dotId !== pathDot)
    return { status: 'bad-ticket' };
  return { status: 'ok', dotId: bound.dotId, userId: bound.userId };
}

interface UpgradeServer {
  on(
    event: 'upgrade',
    listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void,
  ): unknown;
}

export function attachComputerStream(
  server: UpgradeServer,
  computers: ComputerService,
  origins: string[] | undefined,
  resolveService: (userId: string) => ComputerService,
): void {
  const wss = new WebSocketServer({ noServer: true });
  server.on(
    'upgrade',
    (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      let url: URL;
      try {
        url = new URL(request.url ?? '', 'http://localhost');
      } catch (error) {
        observeCaught('computer-stream', 'attachComputerStream', error);
        socket.destroy();
        return;
      }
      const headers = request.headers;
      const checked = checkStreamUpgrade(
        url.pathname,
        url.searchParams.get('ticket'),
        {
          origin: headers.origin ?? null,
          fetchSite: (headers['sec-fetch-site'] as string | undefined) ?? null,
        },
        origins,
        (ticket) => computers.consumeStreamTicket(ticket),
      );
      if (checked.status !== 'ok' || !checked.dotId || !checked.userId) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const { dotId, userId } = checked;
      const profile = normalizeScreencastProfile(
        url.searchParams.get('profile'),
      );
      const framesParam = url.searchParams.get('frames');
      const frames: BridgeOptions['frames'] =
        framesParam === 'binary'
          ? url.searchParams.get('v') === '2'
            ? 'binary-v2'
            : 'binary'
          : 'text';
      const options: BridgeOptions = {
        profile,
        hints: {
          downlink: queryNumber(url.searchParams, 'downlink'),
          rtt: queryNumber(url.searchParams, 'rtt'),
        },
        requireAck: url.searchParams.get('ack') === '1',
        frames,
      };
      wss.handleUpgrade(request, socket, head, (client) => {
        bridge(client, dotId, resolveService(userId), options);
      });
    },
  );
}

function queryNumber(
  params: URLSearchParams,
  name: string,
): number | undefined {
  const raw = params.get(name);
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Plafonds du tampon pré-upstream : un client qui inonde avant l'ouverture upstream ne fait pas gonfler la mémoire sans limite. */
const PENDING_MAX_MESSAGES = 50;
const PENDING_MAX_BYTES = 1_048_576; // 1 Mio

function rawDataBytes(data: RawData): number {
  if (typeof data === 'string') return Buffer.byteLength(data);
  if (Array.isArray(data)) return data.reduce((n, b) => n + b.length, 0);
  return data.byteLength;
}

interface BridgeOptions {
  profile: ScreencastProfile;
  hints: Pick<ConnectionHints, 'downlink' | 'rtt'>;
  requireAck: boolean;
  frames: 'text' | 'binary' | 'binary-v2';
}

function bridge(
  client: WebSocket,
  dotId: string,
  computers: ComputerService,
  options: BridgeOptions,
) {
  let upstream: WebSocket | undefined;
  let upstreamOpen = false;
  let closed = false;
  const pending: { data: RawData; binary: boolean }[] = [];
  let pendingBytes = 0;
  const controller = new TierController({
    levels: screencastTiers(options.profile),
    initialLevel: initialTierLevel(options.profile, options.hints),
  });
  const pacer = new FramePacer<ParsedUpstreamFrame>(
    async (frame, meta) => {
      if (client.readyState !== WebSocket.OPEN) return;
      if (options.frames === 'text') {
        client.send(frame.raw, { binary: false });
        return;
      }
      let jpeg: Buffer = Buffer.from(frame.base64, 'base64');
      if (meta.tier.maxWidth !== null) {
        try {
          jpeg = await encodeScreencastJpeg(jpeg, meta.tier);
        } catch (error) {
          observeCaught('computer-stream', 'compressFrame', error);
        }
      }
      if (client.readyState !== WebSocket.OPEN) return;
      const payload = encodeScreencastFrame(
        frame.width,
        frame.height,
        jpeg,
        options.frames === 'binary-v2' ? meta.seq : undefined,
      );
      client.send(payload, { binary: true });
    },
    {
      controller,
      policy: screencastPolicy(options.profile),
      requireAck: options.requireAck,
      isOpen: () => client.readyState === WebSocket.OPEN,
      bufferedBytes: () => client.bufferedAmount,
    },
  );
  const shutdown = () => {
    if (closed) return;
    closed = true;
    pacer.stop();
    try {
      if (upstream && upstream.readyState < WebSocket.CLOSING) upstream.close();
    } catch (error) {
      observeCaught('computer-stream', 'shutdown', error);
      /* already closing */
    }
    try {
      if (client.readyState < WebSocket.CLOSING) client.close();
    } catch (error) {
      observeCaught('computer-stream', 'shutdown', error);
      /* already closing */
    }
  };

  // Attach the client listener before awaiting so early input is buffered.
  client.on('message', (data: RawData, binary: boolean) => {
    const ack = parseFrameAck(data, binary);
    if (ack) {
      pacer.ack(ack.seq);
      return;
    }
    if (upstream && upstreamOpen) upstream.send(data, { binary });
    else {
      pendingBytes += rawDataBytes(data);
      pending.push({ data, binary });
      if (
        pending.length > PENDING_MAX_MESSAGES ||
        pendingBytes > PENDING_MAX_BYTES
      ) {
        // Flood avant ouverture upstream : fermeture propre, message générique.
        try {
          client.close(1011, 'Computer stream failed.');
        } catch (error) {
          observeCaught('computer-stream', 'bridge', error);
          /* already closing */
        }
        shutdown();
      }
    }
  });
  client.on('close', shutdown);
  client.on('error', shutdown);

  void (async () => {
    try {
      const target = await computers.streamTarget(dotId);
      const url = `${target.url}/stream?bot=${encodeURIComponent(dotId)}&token=${encodeURIComponent(target.token)}`;
      const socket = new WebSocket(url, {
        headers: {
          Authorization: `Bearer ${target.token}`,
          'x-openbot-bot-id': dotId,
        },
      });
      upstream = socket;
      socket.on('open', () => {
        upstreamOpen = true;
        console.log(`[computer-stream] upstream ouvert dot=${dotId}`);
        for (const item of pending.splice(0))
          socket.send(item.data, {
            binary: item.binary,
          });
      });
      socket.on('message', (data: RawData, binary: boolean) => {
        const frame = parseUpstreamFrame(data, binary);
        if (frame) {
          pacer.push(frame);
          return;
        }
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary });
      });
      socket.on('close', (code: number, reason: Buffer) => {
        console.warn(
          `[computer-stream] upstream fermé dot=${dotId} code=${code} raison=${reason.toString().slice(0, 120)}`,
        );
        shutdown();
      });
      socket.on('error', (cause: unknown) => {
        console.warn(
          `[computer-stream] upstream erreur dot=${dotId} cause=${cause instanceof Error ? cause.message : String(cause).slice(0, 120)}`,
        );
        shutdown();
      });
    } catch (cause) {
      // Message générique : le détail interne (hôte/port/URL du conteneur)
      // ne part pas au client. Le log serveur garde la cause (sans secret :
      // ni token ni URL complète).
      console.warn(
        `[computer-stream] cible injoignable dot=${dotId} cause=${cause instanceof Error ? cause.message : String(cause).slice(0, 120)}`,
      );
      if (client.readyState === WebSocket.OPEN)
        client.close(1011, 'Computer stream failed.');
    }
  })();
}
