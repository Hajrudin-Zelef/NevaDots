import { observeCaught } from './observability.js';
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { defineTool } from '@copilotkit/runtime/v2';
import { z } from 'zod';
import { attachmentDir, readMeta } from './attachment-routes.js';
import { pushPendingScreenshot } from './computer-screenshots.js';

/**
 * read_pdf (plan OffLineFork/nevadots-read-pdf-plan.md) : rend les PDFs
 * joints lisibles par le Dot via pdfcraft-cli. On-demand pur : rien n'est
 * extrait à l'upload ; le modèle choisit pages et mode.
 */

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Plafonds : le texte complet d'un PDF ne doit jamais inonder le prompt. */
const TEXT_PAGE_CAP = 10;
const IMAGE_PAGE_CAP = 3;
const TEXT_BUDGET = 12_000;
const CLI_TIMEOUT_MS = 15_000;
/** Un rendu de page au-delà de ce poids n'est pas transmis (cap mémoire). */
const PNG_SIZE_CAP = 8 * 1024 * 1024;

/** Ancien emplacement codé en dur : gardé en dernier recours pour ne pas
 * casser une installation existante qui ne définit pas PDFCRAFT_CLI_PATH. */
const LEGACY_PDFCRAFT_CLI = '/home/sam/.local/bin/pdfcraft-cli';

/** PDFCRAFT_CLI_PATH > PATH > ~/.local/bin > ancien chemin. Si rien n'existe,
 * renvoie ~/.local/bin/pdfcraft-cli : existsSync() échoue et les outils PDF
 * sont simplement masqués (aucun chemin propre à une machine). */
export function pdfcraftCliPath(): string {
  const configured = process.env.PDFCRAFT_CLI_PATH?.trim();
  if (configured) return configured;
  const home = join(homedir(), '.local', 'bin', 'pdfcraft-cli');
  const candidates = [
    ...(process.env.PATH ?? '')
      .split(delimiter)
      .filter((dir) => dir.startsWith('/'))
      .map((dir) => join(dir, 'pdfcraft-cli')),
    home,
    LEGACY_PDFCRAFT_CLI,
  ];
  return candidates.find((path) => existsSync(path)) ?? home;
}

function runCli(args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      pdfcraftCliPath(),
      args,
      { timeout: CLI_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, signal },
      (err, stdout, stderr) => {
        if (err) {
          // Le détail (stderr : chemins internes, argv) reste dans les logs,
          // jamais dans le résultat d'outil renvoyé au modèle.
          if (stderr?.trim())
            console.warn(
              `[read_pdf] cli failed: ${stderr.trim().slice(0, 300)}`,
            );
          reject(new Error('Extraction PDF impossible (outil en échec).'));
        } else resolve(stdout);
      },
    );
  });
}

/** "1", "1-5", "2,4" → [1..5] ; null si invalide ou > cap.
 * Le cap est vérifié AVANT toute expansion : une plage géante ou un spec
 * saturé est refusé instantanément (pas de boucle bloquante). */
export function parsePageSpec(spec: string, cap: number): number[] | null {
  const parts = spec.split(',');
  // Autant de parties que de pages autorisées : borne le travail total.
  if (parts.length > cap) return null;
  const out = new Set<number>();
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const start = Number(m[1]);
    const end = m[2] === undefined ? start : Number(m[2]);
    if (start < 1 || end < start) return null;
    const span = end - start + 1;
    if (span > cap) return null;
    for (let n = start; n <= end; n++) out.add(n);
    if (out.size > cap) return null;
  }
  return out.size ? [...out].sort((a, b) => a - b) : null;
}

/** Résout un PDF joint : UUID strict, dossier sous data/attachments, catégorie pdf. */
export async function resolvePdf(attachmentId: string): Promise<string> {
  if (!UUID_RE.test(attachmentId))
    throw new Error('Identifiant de pièce jointe invalide.');
  const meta = await readMeta(attachmentId);
  if (!meta) throw new Error('Pièce jointe introuvable.');
  if (meta.category !== 'pdf')
    throw new Error(`« ${meta.name} » n'est pas un PDF.`);
  const path = join(attachmentDir(attachmentId), 'file');
  if (!existsSync(path)) throw new Error('Fichier PDF absent du stockage.');
  return path;
}

export interface ReadPdfInput {
  attachmentId: string;
  pages?: string;
  mode?: 'text' | 'images';
}

export async function readPdfAttachment(
  dotId: string,
  input: ReadPdfInput,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const { attachmentId, pages = '1', mode = 'text' } = input;
  const pdfPath = await resolvePdf(attachmentId);
  const selection = parsePageSpec(
    pages,
    mode === 'images' ? IMAGE_PAGE_CAP : TEXT_PAGE_CAP,
  );
  if (!selection)
    throw new Error(
      `Sélection de pages invalide (${pages}) — max ${
        mode === 'images' ? IMAGE_PAGE_CAP : TEXT_PAGE_CAP
      } pages, format "1", "1-5" ou "2,4".`,
    );
  if (mode === 'images') {
    let sent = 0;
    const skipped: number[] = [];
    for (const page of selection) {
      const out = join(tmpdir(), `nevadots-pdf-${crypto.randomUUID()}.png`);
      try {
        await runCli(
          [
            'render',
            pdfPath,
            '--page',
            String(page),
            '--dpi',
            '110',
            '--out',
            out,
          ],
          signal,
        );
        // Stat avant lecture : on ne charge pas un rendu au-delà du cap.
        const info = await fs.stat(out).catch(() => null);
        if (!info || info.size === 0 || info.size > PNG_SIZE_CAP) {
          skipped.push(page);
          continue;
        }
        const png = await fs.readFile(out);
        pushPendingScreenshot(dotId, png.toString('base64'));
        sent++;
      } finally {
        await fs
          .rm(out, { force: true })
          .catch((error) =>
            observeCaught('pdf-tools', 'promise_cleanup', error),
          );
      }
    }
    return {
      pagesTransmises: sent,
      ...(skipped.length
        ? {
            pagesIgnorees: skipped,
            note: `Rendus trop volumineux ignorés (max ${
              PNG_SIZE_CAP / (1024 * 1024)
            } Mo/planche) : pages ${skipped.join(', ')}.`,
          }
        : { note: 'images à la vue du modèle au prochain tour' }),
    };
  }
  const chunks: string[] = [];
  let used = 0;
  let truncated = false;
  for (const page of selection) {
    const text = (
      await runCli(['text', pdfPath, '--page', String(page)], signal)
    ).replace(/\s+$/, '');
    if (used + text.length > TEXT_BUDGET) {
      chunks.push(text.slice(0, Math.max(0, TEXT_BUDGET - used)));
      truncated = true;
      break;
    }
    chunks.push(text);
    used += text.length;
  }
  const body = chunks.join('\n\n');
  return {
    pages: selection,
    text: truncated
      ? `${body}\n…[tronqué à ${TEXT_BUDGET} caractères — demander les pages suivantes si besoin]`
      : body,
  };
}

/** Refuse une pièce jointe qui n'appartient pas au compte du Dot : sans ce
 *  contrôle, un Dot pouvait lire le PDF d'un autre compte par son id. Même
 *  message que « introuvable » (pas d'oracle d'existence). */
export function assertOwnedAttachment(
  attachmentId: string,
  owns?: (attachmentId: string) => boolean,
): void {
  if (owns && !owns(attachmentId)) throw new Error('Pièce jointe introuvable.');
}

export function pdfTools(
  dotId: string,
  signal?: AbortSignal,
  owns?: (attachmentId: string) => boolean,
) {
  if (!existsSync(pdfcraftCliPath())) return [];
  return [
    defineTool({
      name: 'read_pdf',
      description:
        'Read a PDF attachment referenced in the conversation ("[PDF joint … — id: …]"). mode "text" extracts reading-order text for the requested pages; mode "images" renders those pages and transmits them to you as pictures (use for scans, diagrams, layout questions). Pages: "1", "1-5" or "2,4" — max 10 pages (text) / 3 pages (images).',
      parameters: z.object({
        attachmentId: z
          .string()
          .regex(UUID_RE)
          .describe('The attachment id from the [PDF joint …] marker.'),
        pages: z
          .string()
          .max(64)
          .optional()
          .describe('Page selection, e.g. "2" or "1-5" or "3,7". Default "1".'),
        mode: z
          .enum(['text', 'images'])
          .optional()
          .describe('text (default) or images (visual reading).'),
      }),
      execute: async (input: ReadPdfInput) => {
        assertOwnedAttachment(input.attachmentId, owns);
        return readPdfAttachment(dotId, input, signal);
      },
    }),
  ];
}
