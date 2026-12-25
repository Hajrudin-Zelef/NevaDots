import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { encodeScreencastJpeg } from '../src/server/computer-stream-compress';
import { screencastTiers } from '../src/shared/browser-stream';

describe('compression des trames navigateur', () => {
  it('redimensionne et compresse selon le palier sans changer le ratio', async () => {
    const width = 1280;
    const height = 800;
    const raw = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        raw[i] = (x * 7 + y * 3) & 0xff;
        raw[i + 1] = (x * 3 + y * 5) & 0xff;
        raw[i + 2] = (x * 13 + y * 11) & 0xff;
      }
    }
    const source = await sharp(raw, {
      raw: { width, height, channels: 3 },
    })
      .jpeg({ quality: 70 })
      .toBuffer();
    const tier = screencastTiers('mobile')[1];
    const out = await encodeScreencastJpeg(source, tier);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(640);
    expect(meta.height).toBe(400);
    expect(out.byteLength).toBeLessThan(source.byteLength);
  });

  it('laisse passer la trame d’origine pour le palier desktop maximal', async () => {
    const source = await sharp({
      create: {
        width: 1280,
        height: 800,
        channels: 3,
        background: '#336699',
      },
    })
      .jpeg()
      .toBuffer();
    const passthrough = screencastTiers('standard').at(-1)!;
    const out = await encodeScreencastJpeg(source, passthrough);
    expect(out).toBe(source);
  });
});
