import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { attachComputerStream } from '../src/server/computer-stream.js';

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    ),
  );
}

async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition non atteinte');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('pont screencast (profil mobile, ack, binaire)', () => {
  it('convertit en binaire, attend l’ack et ne garde que la dernière trame', async () => {
    const upstream = createServer();
    const upstreamWss = new WebSocketServer({ noServer: true });
    let upstreamSocket: WebSocket | null = null;
    const upstreamOpened = new Promise<WebSocket>((resolve) => {
      upstream.on('upgrade', (request, socket, head) => {
        upstreamWss.handleUpgrade(request, socket, head, (ws) => {
          upstreamSocket = ws;
          resolve(ws);
        });
      });
    });
    const upstreamPort = await listen(upstream);

    const bridge = createServer();
    attachComputerStream(
      bridge,
      {
        consumeStreamTicket: () => ({ dotId: 'dot-1', userId: 'u1' }),
      } as never,
      undefined,
      () =>
        ({
          streamTarget: async () => ({
            url: `ws://127.0.0.1:${upstreamPort}`,
            token: 'secret-token',
          }),
        }) as never,
    );
    const bridgePort = await listen(bridge);
    const ws = new WebSocket(
      `ws://127.0.0.1:${bridgePort}/api/dots/dot-1/computer/stream?ticket=t&profile=mobile&ack=1&frames=binary`,
      { headers: { Origin: `http://127.0.0.1:${bridgePort}` } },
    );
    ws.binaryType = 'nodebuffer';
    const received: Buffer[] = [];
    ws.on('message', (data, binary) => {
      if (binary) received.push(Buffer.from(data as Buffer));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const up = await upstreamOpened;
      const sendFrame = (id: number) =>
        up.send(
          JSON.stringify({
            type: 'frame',
            data: Buffer.from([0xff, 0xd8, id]).toString('base64'),
            width: 640,
            height: 480,
          }),
        );
      sendFrame(1);
      await waitFor(() => received.length === 1);
      expect(received[0].readUInt32BE(0)).toBe(640);
      expect(received[0].readUInt32BE(4)).toBe(480);
      expect([...received[0].subarray(8)]).toEqual([0xff, 0xd8, 1]);
      // Deux trames arrivent pendant l'attente d'ack : une seule repartira,
      // la plus récente (la 2 est écrasée par la 3).
      sendFrame(2);
      sendFrame(3);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(received).toHaveLength(1);
      ws.send(JSON.stringify({ type: 'frame-ack' }));
      await waitFor(() => received.length === 2);
      expect([...received[1].subarray(8)]).toEqual([0xff, 0xd8, 3]);
      expect(upstreamSocket).not.toBeNull();
    } finally {
      ws.close();
      upstreamWss.close();
      upstream.close();
      bridge.close();
    }
  });
});
