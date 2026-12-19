import type { Message } from '@ag-ui/core';
import type { Attachment, AttachmentCategory } from './attachments';

/**
 * Fichiers produits par l'agent dans un tour (generate_file, envoi depuis
 * l'ordinateur, PDF, archive) : lus dans le RÉSULTAT des outils, pas dans
 * le texte du modèle. La carte fichier ne dépend donc plus d'un lien que
 * le modèle doit recopier à l'identique. Module pur, testable seul.
 */
export const FILE_PRODUCING_TOOLS = new Set([
  'generate_file',
  'generate_archive',
  'computer_files_send',
  'pdf_edit',
  'pdf_ocr',
]);

/** Identifiant de pièce jointe (UUID serveur) : rien d'autre n'est rendu. */
const ATTACHMENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Au-delà, ce n'est pas un résultat de fichier : pas de parse. */
const RESULT_PARSE_LIMIT = 20_000;

export interface ProducedFile {
  id: string;
  name: string;
  size: number;
}

const CATEGORY_BY_EXT: Record<string, AttachmentCategory> = {
  txt: 'text',
  md: 'text',
  csv: 'text',
  log: 'text',
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  ts: 'code',
  tsx: 'code',
  js: 'code',
  jsx: 'code',
  mjs: 'code',
  py: 'code',
  sh: 'code',
  json: 'code',
  yml: 'code',
  yaml: 'code',
  html: 'code',
  css: 'code',
  sql: 'code',
  xml: 'code',
};

const MIME_BY_CATEGORY: Record<AttachmentCategory, string> = {
  text: 'text/plain',
  code: 'text/plain',
  image: 'image/*',
  pdf: 'application/pdf',
  other: 'application/octet-stream',
};

/** Catégorie d'affichage d'un nom de fichier (icône, aperçu). */
export function categoryForName(name: string): AttachmentCategory {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  return CATEGORY_BY_EXT[ext] ?? 'other';
}

/** Pièce jointe prête (aperçu/téléchargement) pour un fichier produit. */
export function producedFileAsAttachment(file: ProducedFile): Attachment {
  const category = categoryForName(file.name);
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    mime: MIME_BY_CATEGORY[category],
    category,
    status: 'ready',
  };
}

function parseProducedFile(content: unknown): ProducedFile | null {
  if (typeof content !== 'string') return null;
  const text = content.trim();
  if (!text.startsWith('{') || text.length > RESULT_PARSE_LIMIT) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { id, name, size } = data as Record<string, unknown>;
  if (typeof id !== 'string' || !ATTACHMENT_ID.test(id)) return null;
  if (typeof name !== 'string' || !name.trim()) return null;
  return {
    id,
    name: name.slice(0, 200),
    size: typeof size === 'number' && Number.isFinite(size) ? size : 0,
  };
}

/**
 * Fichiers produits, par message assistant (une passe sur le transcript).
 * Un message sans fichier produit n'a pas d'entrée.
 */
export function producedFilesByMessage(
  messages: readonly Message[],
): Map<string, ProducedFile[]> {
  const results = new Map<string, unknown>();
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    const toolCallId = (message as Message & { toolCallId?: unknown })
      .toolCallId;
    if (typeof toolCallId === 'string')
      results.set(toolCallId, message.content);
  }
  const byMessage = new Map<string, ProducedFile[]>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.toolCalls?.length) continue;
    const files: ProducedFile[] = [];
    for (const call of message.toolCalls) {
      if (!FILE_PRODUCING_TOOLS.has(call.function.name)) continue;
      const file = parseProducedFile(results.get(call.id));
      if (file && !files.some((known) => known.id === file.id))
        files.push(file);
    }
    if (files.length) byMessage.set(message.id, files);
  }
  return byMessage;
}
