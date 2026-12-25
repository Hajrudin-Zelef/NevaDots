import sharp from 'sharp';
import type { ScreencastTier } from '../shared/browser-stream.js';

/**
 * Redimensionne et recompresse une trame JPEG du screencast selon le palier
 * courant. Appelé uniquement sur les trames réellement envoyées au client
 * (pas sur celles déjà jetées par le cadenceur). Le palier d'origine
 * (`maxWidth === null`) est renvoyé tel quel, sans réencodage.
 */
export async function encodeScreencastJpeg(
  jpeg: Buffer,
  tier: ScreencastTier,
): Promise<Buffer> {
  if (tier.maxWidth === null) return jpeg;
  return sharp(jpeg)
    .resize({ width: tier.maxWidth, withoutEnlargement: true })
    .jpeg({
      quality: tier.quality,
      chromaSubsampling: '4:2:0',
      mozjpeg: true,
    })
    .toBuffer();
}
