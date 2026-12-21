import { observeCaught } from './observability.js';
/**
 * Économie de tokens sans perte (lot tokens, 2026-12-19).
 *
 * Les fournisseurs (DeepSeek, OpenRouter, llama.cpp…) ne réutilisent leur
 * cache que si le DÉBUT de la requête est identique, octet pour octet. Tout
 * ce qui change d'un tour à l'autre doit donc vivre APRÈS l'historique.
 */

interface MessageLike {
  role: string;
  content?: unknown;
}

/**
 * Colle le contexte propre au tour en tête du dernier message utilisateur
 * (copie : l'entrée n'est jamais modifiée). `injected: false` quand aucun
 * message utilisateur n'existe : l'appelant garde alors l'ancien placement.
 */
export function prependTurnContext<T extends MessageLike>(
  messages: T[],
  text: string,
): { messages: T[]; injected: boolean } {
  if (!text) return { messages, injected: true };
  let idx = -1;
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i].role === 'user') {
      idx = i;
      break;
    }
  if (idx === -1) return { messages, injected: false };
  const message = messages[idx];
  const content = Array.isArray(message.content)
    ? [{ type: 'text', text }, ...(message.content as unknown[])]
    : `${text}\n\n${typeof message.content === 'string' ? message.content : ''}`;
  const next = [...messages];
  next[idx] = { ...message, content };
  return { messages: next, injected: true };
}

/**
 * OpenRouter : `x-session-id` fixe la conversation sur le même fournisseur
 * (cache chaud). En-tête plutôt que champ du corps : un repli vers un autre
 * fournisseur (bascule de modèle) ne reçoit pas de champ inconnu.
 */
export function withCacheSession(
  url: string,
  init: RequestInit | undefined,
  sessionId: string,
): RequestInit | undefined {
  if (!sessionId) return init;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch (error) {
    observeCaught('prompt-cache', 'withCacheSession', error);
    return init;
  }
  if (host !== 'openrouter.ai' && !host.endsWith('.openrouter.ai')) return init;
  const headers = new Headers(init?.headers ?? undefined);
  headers.set('x-session-id', sessionId.slice(0, 256));
  return { ...init, headers };
}

/** Part du budget gardée au début ; le reste va à la fin (erreurs, résumé). */
const HEAD_SHARE = 0.3;

/**
 * Borne un texte à `max` caractères en gardant le début ET la fin : une
 * erreur de build ou de test est presque toujours à la fin de la sortie.
 */
export function clipHeadTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const marker = (omitted: number) =>
    `\n…[tronqué]… (${omitted} caractères omis)\n`;
  // Marqueur borné à sa taille maximale pour garantir length <= max.
  const room = Math.max(0, max - marker(text.length).length);
  const head = Math.floor(room * HEAD_SHARE);
  const tail = room - head;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}${marker(omitted)}${tail ? text.slice(-tail) : ''}`;
}
