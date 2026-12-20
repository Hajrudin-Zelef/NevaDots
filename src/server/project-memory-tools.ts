import { defineTool } from '@copilotkit/runtime/v2';
import { z } from 'zod';
import type { Store } from './store.js';
import type { WorkspaceStore } from './workspace.js';
import { containsSecret } from './memory-capture.js';

export interface ProjectMemoryNoteDeps {
  workspace: WorkspaceStore;
  store: Store;
  dotId: string;
  threadId: string;
  /** Espace explicitement actif dans la conversation (jamais dot.spaceIds). */
  activeSpaceId: () => string | undefined;
  messageId: () => string | null;
  /** Le message courant de l'utilisateur demande-t-il l'enregistrement ? */
  userAskedToRemember?: () => boolean;
  check: () => void;
}

/**
 * Outil de capture explicite de la mémoire de projet (Lot 11).
 * Écrit uniquement dans le scope projet autorisé et activé ; ne touche
 * jamais à la mémoire du compte. Toutes les permissions sont revérifiées
 * côté serveur à chaque appel.
 */
export function projectMemoryNoteTool(deps: ProjectMemoryNoteDeps) {
  return defineTool({
    name: 'project_memory_note',
    description:
      'Save a durable project fact for the active Space (scope "space", only when a Space is explicitly active in this conversation) or for this Dot (scope "dot"), when the user explicitly asks to remember it for the project. Never use for account-wide preferences; secrets are refused; requires the project memory scope to be enabled.',
    parameters: z
      .object({
        scope: z.enum(['space', 'dot']),
        text: z.string().trim().min(8).max(500),
      })
      .strict(),
    execute: async ({ scope, text }) => {
      deps.check();
      // Fail-closed : seul le message de l'utilisateur autorise l'écriture,
      // jamais un texte lu (page, fichier, résultat d'outil).
      if (!deps.userAskedToRemember?.())
        throw new Error(
          "Enregistrement refusé : le message de l'utilisateur ne demande pas de mémoriser ce fait.",
        );
      const { workspace, store } = deps;
      const currentDot = workspace.dot(deps.dotId);
      if (!currentDot) throw new Error('Dot introuvable.');
      if (currentDot.projectMemoryAllowed === false)
        throw new Error('La mémoire de projet est désactivée pour ce Dot.');
      const cleanText = text.trim();
      if (cleanText.length < 8 || cleanText.length > 500)
        throw new Error(
          'Le fait de projet doit contenir entre 8 et 500 caractères.',
        );
      let scopeId: string;
      if (scope === 'space') {
        scopeId = deps.activeSpaceId() ?? '';
        if (!scopeId)
          throw new Error('Aucun Espace actif dans cette conversation.');
        if (!workspace.space(scopeId)) throw new Error('Espace introuvable.');
        if (!workspace.canAccessSpace(currentDot.id, scopeId))
          throw new Error('Accès à cet Espace révoqué ou non accordé.');
      } else {
        scopeId = currentDot.id;
        if (!workspace.dot(scopeId)) throw new Error('Dot introuvable.');
      }
      const pm = store.projectMemory;
      const settings = pm.settings(scope, scopeId);
      if (!settings.enabled)
        throw new Error(
          'La mémoire de projet est désactivée pour ce périmètre.',
        );
      if (containsSecret(cleanText))
        throw new Error('Un secret ne peut pas être mémorisé.');
      const messageId = deps.messageId();
      if (!messageId)
        throw new Error('Provenance manquante pour le fait de projet.');
      const saved = pm.learnMemory({
        scopeType: scope,
        scopeId,
        text: cleanText,
        threadId: deps.threadId,
        messageId,
        source: 'explicit',
      });
      if (!saved)
        throw new Error('Enregistrement du fait de projet impossible.');
      return { ok: true, scope, scopeId, memory: saved };
    },
  });
}
