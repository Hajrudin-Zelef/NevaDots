import type { ChatMiddleware } from '@tanstack/ai';
import { takePendingScreenshots } from './computer-screenshots.js';

/**
 * Captures gardées en image dans la boucle d'un tour (lot tokens). TanStack
 * conserve les messages renvoyés par `onConfig` pour les itérations
 * suivantes : sans borne, chaque capture repartait à chaque appel modèle.
 */
export const MAX_SCREENSHOTS_IN_CONTEXT = 2;
const PRUNED_NOTE =
  '[capture précédente retirée du contexte — refais computer_screenshot si tu as besoin de la revoir]';

interface ImagePart {
  type?: unknown;
  source?: { type?: unknown; mimeType?: unknown };
}

/** Message image seul injecté par ce middleware (jamais une pièce jointe, qui porte du texte). */
function isInjectedScreenshot(message: { role?: unknown; content?: unknown }) {
  if (message.role !== 'user' || !Array.isArray(message.content)) return false;
  const parts = message.content as ImagePart[];
  return (
    parts.length === 1 &&
    parts[0]?.type === 'image' &&
    parts[0].source?.type === 'data' &&
    parts[0].source.mimeType === 'image/png'
  );
}

/**
 * Phase 5a : injecte les screenshots computer comme images multimodales.
 * `onConfig` est appelé à chaque itération de la boucle agentique : les
 * screenshots mis en attente par `computer_screenshot` sont ajoutés comme
 * messages utilisateur avec parties image, juste avant l'appel modèle.
 * Les plus anciennes sont remplacées par une ligne de texte, uniquement
 * quand une nouvelle arrive (le préfixe reste stable entre deux captures).
 */
export function screenshotMiddleware(dotId: string): ChatMiddleware {
  return {
    name: 'nevadots-screenshot-injection',
    onConfig: (_ctx, config) => {
      const shots = takePendingScreenshots(dotId);
      if (!shots.length) return;
      const imageMessages = shots.map((base64) => ({
        role: 'user' as const,
        content: [
          {
            type: 'image' as const,
            source: {
              type: 'data' as const,
              value: base64,
              mimeType: 'image/png',
            },
          },
        ],
      }));
      const all = [...config.messages, ...imageMessages];
      let keep = MAX_SCREENSHOTS_IN_CONTEXT;
      for (let i = all.length - 1; i >= 0; i--) {
        if (!isInjectedScreenshot(all[i])) continue;
        if (keep > 0) {
          keep -= 1;
          continue;
        }
        all[i] = { role: 'user' as const, content: PRUNED_NOTE };
      }
      return { messages: all as typeof config.messages };
    },
  };
}
