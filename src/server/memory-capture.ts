/**
 * Capture déterministe de la mémoire explicite.
 *
 * Aucun modèle, aucune inférence : on ne retient que ce que l'utilisateur dit
 * explicitement de retenir (« retiens que… », « remember that… »). Le texte est
 * stocké tel quel, avec sa provenance ; l'utilisateur peut l'éditer ou le
 * supprimer dans Réglages → Mémoire.
 */

import {
  INJECTED_ATTACHMENT_PREFIXES,
  PAGE_CONTEXT_ORIGIN,
  PAGE_CONTEXT_PAGES_PATH,
  PAGE_CONTEXT_SPACE_PATH,
  PAGE_CONTEXT_SUFFIX,
} from '../shared/message-injection.js';

/** Échappe un littéral pour l'injecter dans une `RegExp` construite. */
const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Plafond de mémoires par compte (aucune éviction silencieuse). */
export const MEMORY_LIMIT = 200;
/** Longueur maximale d'une mémoire (le prompt est déjà borné à 2000 car.). */
export const MEMORY_MAX_CHARS = 500;
/** Longueur minimale : en dessous, ce n'est pas un fait exploitable. */
export const MEMORY_MIN_CHARS = 8;

/**
 * Déclencheur en début de proposition ou après une ponctuation. Le groupe
 * optionnel absorbe « que / qu' / ça / that » pour ne garder que le fait.
 */
const TRIGGER =
  /(?:^|[\s,;:!?])(?:retiens|m[ée]morise|souviens[\s-]toi|rappelle[\s-]toi|note bien|garde en m[ée]moire|remember)(?:\s+(?:que|qu['’]|ça|ca|ceci|ce qui suit|that))?/i;

/**
 * Demande d'enregistrement pour le projet (« ajoute au projet… », « enregistre
 * dans la mémoire… »). Fenêtre bornée : pas de retour arrière coûteux.
 */
const PROJECT_TRIGGER =
  /\b(?:ajoute[rz]?|enregistre[rz]?|note[rz]?|garde[rz]?|sauvegarde[rz]?|add|save|store|keep)\b[^.?!\n]{0,60}?\b(?:projet|project|m[ée]moire|memory|espace|space)\b/i;

/**
 * Préfixe de contexte ajouté par le client quand la conversation est liée à
 * une page : `From [<titre page>](/#/spaces/<space>/pages/<page>):\n\n`.
 * Le titre vient de la page (donnée non fiable) : il ne doit jamais servir
 * de déclencheur de mémorisation. Les marqueurs viennent du contrat partagé
 * `src/shared/message-injection.ts`.
 */
const PAGE_CONTEXT_PREFIX = new RegExp(
  '^' +
    escapeRegExp(PAGE_CONTEXT_ORIGIN) +
    '[^\\]]*\\]\\(' +
    escapeRegExp(PAGE_CONTEXT_SPACE_PATH) +
    '[^/)]+' +
    escapeRegExp(PAGE_CONTEXT_PAGES_PATH) +
    '[^)]+' +
    escapeRegExp(PAGE_CONTEXT_SUFFIX),
);

/**
 * Début d'un bloc de pièce jointe injecté en fin de message par
 * `buildMessageWithAttachments` (texte/code, image, PDF ou autre). Le contenu
 * d'un fichier est une donnée non fiable : seuls les mots réellement rédigés
 * avant ces blocs peuvent autoriser une écriture mémoire. Les préfixes viennent
 * du contrat partagé : toute nouvelle catégorie déclarée est filtrée.
 */
const INJECTED_ATTACHMENT_BLOCK = new RegExp(
  `(?:^|\\n\\n)(?:${INJECTED_ATTACHMENT_PREFIXES.map(escapeRegExp).join('|')})`,
);

/** Texte réellement rédigé par l'utilisateur, sans contexte/pièces jointes. */
function userAuthoredText(raw: string): string {
  let text = raw.replace(PAGE_CONTEXT_PREFIX, '');
  const attachment = INJECTED_ATTACHMENT_BLOCK.exec(text);
  if (attachment) text = text.slice(0, attachment.index);
  return text.trim();
}

/**
 * Vrai si le message de l'utilisateur demande explicitement de retenir ou
 * d'enregistrer quelque chose. Sert de garde serveur aux outils d'écriture
 * mémoire : une page ou un fichier piégé ne peut pas déclencher l'écriture.
 */
export function asksToRemember(text: string): boolean {
  if (typeof text !== 'string' || !text.trim()) return false;
  const authored = userAuthoredText(text);
  if (!authored) return false;
  return TRIGGER.test(authored) || PROJECT_TRIGGER.test(authored);
}

/** Motifs de secrets : on refuse la capture plutôt que de stocker une clé. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}/i,
  /\b(?:gh[pousr]|ws|oc_sk)_[A-Za-z0-9_-]{6,}/i,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/i,
  /\bBearer\s+[A-Za-z0-9._-]{8,}/i,
  /-----BEGIN [A-Z ]+-----/,
  /\b(?:password|passwd|mot de passe|api[\s_-]?key|token|secret)\b\s*(?:[:=]|est|is)\s/i,
  /\b(?:\d[ -]?){12,18}\d\b/,
];

/** Filtre secret fail-closed partagé par la capture, l'extraction et l'API. */
export function containsSecret(text: string): boolean {
  if (typeof text !== 'string' || !text.trim()) return false;
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Extrait le fait à retenir, ou `null` si le message ne demande rien.
 * Une question (« … ? ») n'est jamais une demande de mémorisation.
 */
export function captureExplicitMemory(text: string): string | null {
  if (!text || text.trim().endsWith('?')) return null;
  const match = TRIGGER.exec(text);
  if (!match) return null;
  const cleaned = text
    .slice(match.index + match[0].length)
    .trim()
    .replace(/^[:：,;.\-–—]\s*/, '')
    .trim();
  if (cleaned.length < MEMORY_MIN_CHARS || cleaned.length > MEMORY_MAX_CHARS)
    return null;
  if (containsSecret(cleaned)) return null;
  return cleaned;
}

/**
 * Forme comparable d'une mémoire : casse, accents, ponctuation et espaces
 * neutralisés. Sert à la déduplication (« Je m'appelle Sam » ≡ « je m appelle
 * sam »).
 */
export function normalizeMemoryText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
