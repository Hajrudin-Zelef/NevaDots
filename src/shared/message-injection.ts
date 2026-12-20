/**
 * Contrat partagé des marqueurs injectés dans les messages utilisateur.
 *
 * Le client construit les blocs de contexte de page et de pièces jointes ;
 * le serveur les retire avant d'analyser le texte réellement rédigé
 * (`asksToRemember` dans `memory-capture.ts`). Toute nouvelle catégorie de
 * pièce jointe doit être déclarée ici pour rester filtrée côté serveur.
 */

/** Catégories de pièces jointes (contrat client↔serveur). */
export const ATTACHMENT_CATEGORIES = [
  'text',
  'code',
  'image',
  'pdf',
  'other',
] as const;

export type AttachmentCategory = (typeof ATTACHMENT_CATEGORIES)[number];

/**
 * Début d'en-tête injecté pour chaque catégorie par
 * `buildMessageWithAttachments`. L'exhaustivité est imposée par le type
 * `Record<AttachmentCategory, string>` ; la garde mémoire filtre tous les
 * préfixes uniques déclarés ici.
 */
export const ATTACHMENT_BLOCK_PREFIX: Readonly<
  Record<AttachmentCategory, string>
> = {
  text: '[Fichier : ',
  code: '[Fichier : ',
  image: '[Image jointe : ',
  pdf: '[PDF joint : ',
  other: '[Fichier joint : ',
};

/** Préfixes uniques des blocs de pièces jointes injectés. */
export const INJECTED_ATTACHMENT_PREFIXES: readonly string[] = [
  ...new Set(Object.values(ATTACHMENT_BLOCK_PREFIX)),
];

/** Constantes du préfixe de contexte de page : `From [titre](/#/spaces/…)`. */
export const PAGE_CONTEXT_ORIGIN = 'From [';
export const PAGE_CONTEXT_SPACE_PATH = '/#/spaces/';
export const PAGE_CONTEXT_PAGES_PATH = '/pages/';
export const PAGE_CONTEXT_SUFFIX = '):\n\n';

/** Construit le préfixe de contexte de page avec un titre assaini. */
export function formatPageContextPrefix(
  title: string,
  spaceId: string,
  pageId: string,
): string {
  const safeTitle = title.replace(/[[\]\\\r\n]/g, '');
  return `${PAGE_CONTEXT_ORIGIN}${safeTitle}](${PAGE_CONTEXT_SPACE_PATH}${spaceId}${PAGE_CONTEXT_PAGES_PATH}${pageId}${PAGE_CONTEXT_SUFFIX}`;
}
