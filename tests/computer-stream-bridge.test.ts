import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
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
  it('compresse en binaire, attend l’ack séquencé et ne garde que la dernière trame', async () => {
    const source = await sharp({
      create: {
        width: 1280,
        height: 800,
        channels: 3,
        background: '#225588',
      },
    })
      .jpeg({ quality: 70 })
      .toBuffer();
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
      `ws://127.0.0.1:${bridgePort}/api/dots/dot-1/computer/stream?ticket=t&profile=mobile&ack=1&frames=binary&v=2&downlink=3&rtt=80`,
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
      const sendFrame = () =>
        up.send(
          JSON.stringify({
            type: 'frame',
            data: source.toString('base64'),
            width: 1280,
            height: 800,
          }),
        );
      sendFrame();
      await waitFor(() => received.length === 1);
      const first = received[0];
      expect(first.readUInt32BE(0)).toBe(1280);
      expect(first.readUInt32BE(4)).toBe(800);
      expect(first.readUInt32BE(8)).toBe(1);
      const meta = await sharp(first.subarray(12)).metadata();
      expect(meta.format).toBe('jpeg');
      expect(meta.width).toBe(640);
      expect(meta.height).toBe(400);
      // Deux trames arrivent pendant l'attente d'ack : une seule repartira,
      // la plus récente (la 2 est écrasée par la 3).
      sendFrame();
      sendFrame();
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(received).toHaveLength(1);
      // Un ack avec une mauvaise séquence est ignoré.
      ws.send(JSON.stringify({ type: 'frame-ack', seq: 99 }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(received).toHaveLength(1);
      ws.send(JSON.stringify({ type: 'frame-ack', seq: 1 }));
      await waitFor(() => received.length === 2);
      expect(received[1].readUInt32BE(8)).toBe(2);
      expect(upstreamSocket).not.toBeNull();
    } finally {
      ws.close();
      upstreamWss.close();
      upstream.close();
      bridge.close();
    }
  });
});
