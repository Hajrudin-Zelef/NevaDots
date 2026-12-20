import type { Page } from '../server/pages';
import { formatPageContextPrefix } from '../shared/message-injection';
export type PageContext = Pick<Page, 'id' | 'spaceId' | 'title'>;
export function contextualMessage(
  text: string,
  context: PageContext | null | undefined,
) {
  if (context === undefined)
    throw new Error(
      'Le contexte de la conversation n’est pas chargé. Réessaie avant d’envoyer.',
    );
  return context
    ? `${formatPageContextPrefix(context.title, context.spaceId, context.id)}${text}`
    : text;
}
