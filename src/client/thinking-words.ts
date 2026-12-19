import type { AgentStep } from './useAgentSteps';
import { iconKindForStep } from './tool-display';

/**
 * Petits mots du spinner de réflexion : 50 au total, répartis par famille
 * de tâche. La famille vient de l'outil en cours (ou de la réflexion pure
 * quand aucun outil ne tourne) ; un mot est tiré au hasard, jamais deux
 * fois de suite le même. Module pur (aucun React) pour être testable seul.
 */
export type ThinkingFamily =
  'think' | 'search' | 'shell' | 'code' | 'files' | 'browser';

export const THINKING_WORDS: Record<ThinkingFamily, readonly string[]> = {
  think: [
    'Réflexion…',
    'Analyse…',
    'Je pèse les options…',
    'Je relis la demande…',
    'Je structure…',
    'Je recoupe…',
    'Je creuse…',
    'Je fais le tri…',
    'Je vérifie la logique…',
    'Presque prêt…',
  ],
  search: [
    'Recherche…',
    'Je fouille le web…',
    'Je compare les sources…',
    'Je lis les résultats…',
    'Je recoupe les infos…',
    'Je cherche plus précis…',
    'Je filtre le bruit…',
    'Je garde le pertinent…',
  ],
  shell: [
    'Exécution…',
    'Commande en cours…',
    'Je lance le terminal…',
    'Je lis la sortie…',
    'Je surveille le processus…',
    'Je vérifie le code retour…',
    'Le shell travaille…',
    'Encore un instant…',
  ],
  code: [
    'J’écris le code…',
    'Je prépare le correctif…',
    'J’édite le fichier…',
    'Je soigne le diff…',
    'Je teste mentalement…',
    'Je relis le code…',
    'J’ajuste les détails…',
    'Je range proprement…',
  ],
  files: [
    'Lecture…',
    'J’ouvre le fichier…',
    'Je parcours le dossier…',
    'Je cherche la bonne ligne…',
    'J’examine le contenu…',
    'Je repère l’essentiel…',
    'Je lis le PDF…',
    'Je prends des notes…',
  ],
  browser: [
    'Navigation…',
    'J’ouvre la page…',
    'Je clique…',
    'Je fais défiler…',
    'Je lis la page…',
    'Je remplis le champ…',
    'J’attends le chargement…',
    'Je regarde l’écran…',
  ],
};

const BROWSER_TOOL =
  /^computer_(navigate|click|type|key|scroll|snapshot|screenshot|read|human_)/;

/** Famille du spinner pour l'étape en cours (`undefined` = réflexion pure). */
export function thinkingFamilyForStep(
  step: AgentStep | undefined,
): ThinkingFamily {
  if (!step) return 'think';
  if (step.toolName && BROWSER_TOOL.test(step.toolName)) return 'browser';
  switch (iconKindForStep(step)) {
    case 'shell':
      return 'shell';
    case 'edit':
    case 'file':
      return 'code';
    case 'read':
    case 'list':
    case 'pdf':
      return 'files';
    case 'search':
    case 'web':
      return 'search';
    case 'image':
    case 'type':
      return 'browser';
    default:
      return 'think';
  }
}

/** Étape qui décide de la famille : celle qui tourne, sinon aucune. */
export function activeStep(
  steps: readonly AgentStep[] | undefined,
): AgentStep | undefined {
  return steps?.findLast((step) => step.status === 'running');
}

/** Tire un mot de la famille, différent de `previous` quand c'est possible. */
export function pickThinkingWord(
  family: ThinkingFamily,
  previous?: string,
  random: () => number = Math.random,
): string {
  const words = THINKING_WORDS[family];
  const pool =
    words.length > 1 ? words.filter((word) => word !== previous) : words;
  return pool[Math.floor(random() * pool.length) % pool.length];
}
