import type { RunAgentInput } from '@ag-ui/core';

const FALLBACK_MAX_CHARS = 1200;
const NOTES_BUDGET_CHARS = 400;
const TOPIC_HINT_MAX_CHARS = 300;
const TOPIC_HINT_NOTES_CHARS = 220;

/** Texte d'un message AG-UI : chaîne ou parties texte. */
export function messageText(
  message: RunAgentInput['messages'][number],
): string {
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content))
    return message.content
      .map((part) =>
        typeof part === 'string'
          ? part
          : typeof (part as { text?: unknown })?.text === 'string'
            ? (part as { text: string }).text
            : '',
      )
      .join(' ');
  return '';
}

/** Texte du dernier message utilisateur non vide. */
export function lastUserText(messages: RunAgentInput['messages']): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    const text = messageText(message);
    if (text) return text;
  }
  return '';
}

/** Motifs d'une question courte qui s'appuie sur le tour précédent. */
const FOLLOW_UP_RE =
  /\b(?:ça|cela|ceci|ce modèle|ces modèles|cette version|celui|celle|ceux|celles|combien|pareil|plus récent|plus récente|encore|autre|autres|le prix|la date|lequel|laquelle|lesquels|lesquelles)\b|^\s*(?:et|mais|donc|alors|pour|sur|dans|avec|sans)\b/i;

export function isContextualFollowUp(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.length > 240) return false;
  return FOLLOW_UP_RE.test(trimmed);
}

/**
 * Textes utilisateur précédant la question courante (2 max), pour résoudre
 * uniquement les références courantes (« et le prix ? », « combien ? »).
 */
function previousUserMessages(
  messages: RunAgentInput['messages'],
  currentText: string,
): string[] {
  const texts: string[] = [];
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text = messageText(message).trim();
    if (text) texts.push(text);
  }
  const current = currentText.trim();
  if (current && texts.length && texts[texts.length - 1] === current)
    texts.pop();
  return texts.slice(-2);
}

/**
 * Dernières puces utiles des notes, sans en-tête ni marqueur de troncature,
 * bornées à `budget` caractères (les plus récentes d'abord dans le budget,
 * rendues dans leur ordre d'origine).
 */
function usefulNotes(notes: string, budget: number): string {
  if (!notes || budget <= 0) return '';
  const candidates = notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 && !line.startsWith('#') && !line.includes('[tronqué'),
    )
    .map((line) => line.replace(/^[-*]\s+/, '').trim())
    .filter(Boolean);
  const selected: string[] = [];
  let used = 0;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const line = candidates[index];
    const separator = selected.length ? 1 : 0;
    if (line.length + separator > budget - used) {
      const remaining = budget - used - separator;
      if (selected.length === 0 && remaining > 0)
        selected.unshift(line.slice(0, remaining).trim());
      break;
    }
    selected.unshift(line);
    used += separator + line.length;
  }
  return selected.join(' ').trim();
}

/**
 * Requêtes de pré-recherche RAG d'un tour :
 * - `primary` : question courante (comportement existant) ;
 * - `fallback` : sujet du fil (messages) + notes de session, avec un budget
 *   réservé aux notes pour qu'elles ne soient pas évincées sur un fil long.
 */
export function ragQueriesForTurn(
  messages: RunAgentInput['messages'],
  userText: string,
  notes: string,
): { primary: string; fallback: string } {
  const current = userText.trim();
  const contextual = isContextualFollowUp(current);
  const notesPart = usefulNotes(notes, NOTES_BUDGET_CHARS);
  let fallback = current;
  if (contextual) {
    const previous = previousUserMessages(messages, current);
    const budget = Math.max(
      0,
      FALLBACK_MAX_CHARS - (notesPart ? notesPart.length + 1 : 0),
    );
    const prevBudget = Math.max(0, budget - current.length - (current ? 1 : 0));
    const previousPart = previous.join(' ').slice(0, prevBudget).trim();
    const context = [previousPart, current].filter(Boolean).join(' ');
    const head = context.slice(0, budget).trimEnd();
    fallback = head && notesPart ? `${head} ${notesPart}` : head || notesPart;
  }
  const primary = current || fallback;
  return { primary, fallback };
}

/** Indice court (ancre + puces récentes des notes) pour le préchauffage. */
export function topicHint(
  messages: RunAgentInput['messages'],
  notes: string,
): string {
  let latest = '';
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text = messageText(message).trim();
    if (text) latest = text;
  }
  const notesHint = usefulNotes(notes, TOPIC_HINT_NOTES_CHARS);
  const separator = latest && notesHint ? 1 : 0;
  const anchorBudget = Math.max(
    0,
    TOPIC_HINT_MAX_CHARS - notesHint.length - separator,
  );
  const anchorPart = latest.slice(0, anchorBudget).trim();
  return [anchorPart, notesHint].filter(Boolean).join(' ').trim();
}
