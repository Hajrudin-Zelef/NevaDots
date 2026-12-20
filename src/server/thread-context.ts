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

/**
 * Repli historique : les 3 derniers messages utilisateur + le premier message
 * substantiel (ancre de sujet), borné à 1200 caractères. Sans le message
 * assistant (ses saluts/réponses diluent la requête).
 */
function messageRagQuery(messages: RunAgentInput['messages']): string {
  const userTexts: string[] = [];
  let anchor = '';
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text = messageText(message).trim();
    if (!text) continue;
    if (!anchor && text.split(/\s+/).length >= 4) anchor = text;
    userTexts.push(text);
  }
  const recent = userTexts.slice(-3);
  const parts =
    anchor && !recent.includes(anchor) ? [anchor, ...recent] : recent;
  return parts.join(' ').slice(0, FALLBACK_MAX_CHARS);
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
  const messagesQuery = messageRagQuery(messages);
  const notesPart = usefulNotes(notes, NOTES_BUDGET_CHARS);
  let fallback = messagesQuery;
  if (notesPart) {
    const messagesBudget = Math.max(
      0,
      FALLBACK_MAX_CHARS - notesPart.length - 1,
    );
    const head = messagesQuery.slice(0, messagesBudget).trimEnd();
    fallback = head ? `${head} ${notesPart}` : notesPart;
  }
  const primary = userText.trim() || fallback;
  return { primary, fallback };
}

/** Indice court (ancre + puces récentes des notes) pour le préchauffage. */
export function topicHint(
  messages: RunAgentInput['messages'],
  notes: string,
): string {
  let anchor = '';
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text = messageText(message).trim();
    if (!text) continue;
    if (text.split(/\s+/).length >= 4) {
      anchor = text;
      break;
    }
    if (!anchor) anchor = text;
  }
  const notesHint = usefulNotes(notes, TOPIC_HINT_NOTES_CHARS);
  const separator = anchor && notesHint ? 1 : 0;
  const anchorBudget = Math.max(
    0,
    TOPIC_HINT_MAX_CHARS - notesHint.length - separator,
  );
  const anchorPart = anchor.slice(0, anchorBudget).trim();
  return [anchorPart, notesHint]
    .filter(Boolean)
    .join(' ')
    .slice(0, TOPIC_HINT_MAX_CHARS)
    .trim();
}
