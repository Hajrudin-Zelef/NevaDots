import type { ActivityKind } from '../shared/activity';
import type { AgentStep } from './useAgentSteps';

/**
 * Rendu des appels d'outils (façon OpenCode) : un nom court, une icône et
 * un aperçu d'argument par ligne. Module pur — aucun React, aucun DOM —
 * pour que les libellés et les troncatures soient testables seuls.
 */

/** Famille d'affichage (détermine l'icône et le libellé). */
export type ToolIconKind =
  | 'edit'
  | 'shell'
  | 'read'
  | 'list'
  | 'search'
  | 'web'
  | 'pdf'
  | 'image'
  | 'type'
  | 'file'
  | 'other';

/** Libellés affichés (interface en français ; le code reste en anglais). */
export const TOOL_LABELS: Record<ToolIconKind, string> = {
  edit: 'Édition',
  shell: 'Shell',
  read: 'Lecture',
  list: 'Liste',
  search: 'Recherche',
  web: 'Page web',
  pdf: 'PDF',
  image: 'Image',
  type: 'Frappe',
  file: 'Fichier',
  other: 'Outil',
};

/**
 * Nom d'outil → famille d'affichage. Les noms viennent du serveur
 * (`computer_*`, pages, web, PDF…) ; ce qui n'est pas listé retombe sur
 * `ActivityKind`, puis sur le nom brut de l'outil.
 */
const TOOL_KINDS: Record<string, ToolIconKind> = {
  computer_files_write: 'edit',
  computer_files_read: 'read',
  computer_files_list: 'list',
  computer_files_delete: 'edit',
  computer_exec: 'shell',
  computer_type: 'type',
  computer_snapshot: 'image',
  create_space_page: 'edit',
  edit_space_page: 'edit',
  read_space_page: 'read',
  list_space_pages: 'list',
  search_web: 'search',
  web_search: 'search',
  search_corpus: 'search',
  calculate: 'other',
  web_fetch: 'web',
  read_public_page: 'web',
  read_pdf: 'pdf',
  pdf_edit: 'pdf',
  pdf_ocr: 'pdf',
  generate_file: 'file',
  generate_archive: 'file',
  generate_image: 'image',
  external_service_call: 'web',
  search_skills: 'search',
  load_tools: 'other',
  load_skill: 'other',
  read_skill_file: 'file',
  session_brain_note: 'other',
  session_brain_read: 'other',
  session_brain_write: 'other',
  recall: 'other',
  read_omitted_content: 'other',
  recall_search: 'search',
  review_space_page: 'other',
  grep_page: 'search',
  read_page_slice: 'read',
  computer_files_send: 'file',
  computer_preview_file: 'file',
  computer_files_search: 'search',
  computer_git: 'other',
};

/** Famille de repli quand seul `ActivityKind` est connu (historique ancien). */
const KIND_FALLBACK: Record<ActivityKind, ToolIconKind> = {
  command: 'shell',
  typing: 'type',
  web: 'web',
  file: 'read',
  search: 'search',
  tool: 'other',
  reasoning: 'other',
  task: 'other',
};

/** Famille d'affichage d'une étape (nom d'outil prioritaire). */
export function iconKindForStep(step: AgentStep): ToolIconKind {
  const byName = step.toolName ? TOOL_KINDS[step.toolName] : undefined;
  if (byName) return byName;
  // Une écriture de fichier sans nom connu reste une édition, pas une lecture.
  if (step.kind === 'file' && step.verb === 'Modifié') return 'edit';
  if (step.kind) return KIND_FALLBACK[step.kind] ?? 'other';
  return 'other';
}

/**
 * Nom d'outil → libellé français précis. Vérifié avant la famille : un appel
 * Gmail affiche « Service externe » (pas « Page web » ni le nom brut), avec
 * l'icône de sa famille et l'aperçu d'arguments (`gmail GET /…`).
 */
const TOOL_NAMES: Record<string, string> = {
  external_service_call: 'Service externe',
  load_tools: 'Chargement d’outils',
  search_skills: 'Recherche de skills',
  load_skill: 'Chargement d’un skill',
  read_skill_file: 'Lecture d’un skill',
  session_brain_note: 'Note de session',
  session_brain_read: 'Lecture des notes',
  session_brain_write: 'Écriture d’une note',
  recall: 'Recherche dans la mémoire',
  read_omitted_content: 'Recherche dans la mémoire',
  recall_search: 'Recherche dans la mémoire',
  calculate: 'Calcul',
  list_space_pages: 'Liste des pages',
  review_space_page: 'Relecture de page',
  grep_page: 'Recherche dans la page',
  read_page_slice: 'Lecture d’un extrait',
  read_pdf: 'Lecture PDF',
  pdf_edit: 'Modification PDF',
  pdf_ocr: 'OCR PDF',
  generate_file: 'Génération de fichier',
  generate_archive: 'Archive de fichiers',
  generate_image: 'Génération d’image',
  computer_files_send: 'Envoi de fichier',
  computer_preview_file: 'Aperçu fichier',
  computer_files_delete: 'Suppression de fichier',
  computer_files_search: 'Recherche fichiers',
  computer_git: 'Git',
  request_connection_action: 'Action de connexion',
};

/** Libellé de la ligne : nom précis, puis famille, puis nom brut. */
export function labelForStep(step: AgentStep): string {
  if (step.toolName) {
    const named = TOOL_NAMES[step.toolName];
    if (named) return named;
  }
  const kind = iconKindForStep(step);
  if (kind === 'other') return step.toolName ?? step.label;
  return TOOL_LABELS[kind];
}

/** `+N −M` d'une édition (compteurs seuls, jamais le contenu). */
export function diffForStep(step: AgentStep): string | undefined {
  if (step.addedLines === undefined) return undefined;
  return step.removedLines === undefined
    ? `+${step.addedLines}`
    : `+${step.addedLines} −${step.removedLines}`;
}

/**
 * Aperçu d'argument sur une ligne : le résumé typé de `summarizeToolCall`
 * (chemin, commande, requête — déjà tronqué), sans le diff qui est rendu
 * à part. `undefined` quand il n'y a rien à montrer.
 */
export function previewForStep(step: AgentStep): string | undefined {
  const subtitle = step.subtitle?.trim();
  if (!subtitle) return undefined;
  const diff = diffForStep(step);
  if (!diff) return subtitle;
  // Le résumé d'édition est « chemin · +N −M » : on retire le diff.
  const withoutDiff = subtitle
    .replace(new RegExp(`\\s*·\\s*${escapeRegExp(diff)}$`), '')
    .trim();
  return withoutDiff || undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** En-tête replié/déplié : « 23 outils utilisés », « 1 outil utilisé ». */
export function usedToolsLabel(count: number): string {
  const total = Math.max(0, Math.trunc(count));
  return total === 1 ? '1 outil utilisé' : `${total} outils utilisés`;
}

/**
 * Pastille live : « 1 Shell » quand les appels en cours partagent la même
 * famille, « 2 outils » sinon. `null` quand plus rien ne tourne.
 */
export function runningPillLabel(steps: AgentStep[]): string | null {
  const running = steps.filter((step) => step.status === 'running');
  if (!running.length) return null;
  const kinds = new Set(running.map((step) => iconKindForStep(step)));
  const [onlyKind] = [...kinds];
  if (kinds.size === 1 && onlyKind !== 'other')
    return `${running.length} ${TOOL_LABELS[onlyKind]}`;
  return `${running.length} outil${running.length > 1 ? 's' : ''}`;
}
