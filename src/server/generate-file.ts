import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { defineTool } from '@copilotkit/runtime/v2';
import { z } from 'zod';
import {
  ATTACHMENTS_DIR,
  categorizeAttachment,
  type AttachmentMeta,
} from './attachment-routes.js';

/** Taille max d'un fichier généré : le modèle produit du texte. */
const MAX_GENERATED_SIZE = 5 * 1024 * 1024; // 5 Mo

/** MIME par extension pour un fichier existant renvoyé au chat. */
const MIME_BY_EXT: Record<string, string> = {
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  ts: 'text/typescript; charset=utf-8',
  py: 'text/x-python; charset=utf-8',
  sh: 'text/x-sh; charset=utf-8',
  yaml: 'text/yaml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  xml: 'text/xml; charset=utf-8',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
};

/** MIME d'un nom de fichier (extension), repli octet-stream. */
export function mimeForFilename(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

/**
 * Nom de fichier assaini : basename uniquement (pas de chemin, pas de
 * traversal), caractères sûrs, longueur bornée.
 */
export function sanitizeGeneratedFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() || 'fichier.txt';
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
  return clean || 'fichier.txt';
}

/**
 * Sauvegarde un fichier généré par l'agent dans le circuit des pièces
 * jointes (data/attachments/<uuid>/) : réutilise le download, la
 * prévisualisation et le nettoyage TTL existants.
 */
export async function saveGeneratedFile(
  filename: string,
  content: string,
): Promise<AttachmentMeta> {
  const name = sanitizeGeneratedFilename(filename);
  const buffer = Buffer.from(content, 'utf8');
  if (buffer.length > MAX_GENERATED_SIZE) {
    throw new Error(
      `Contenu trop volumineux (max 5 Mo) : ${(buffer.length / 1024 / 1024).toFixed(1)} Mo.`,
    );
  }
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const mime = MIME_BY_EXT[ext] ?? 'text/plain; charset=utf-8';
  const id = randomUUID();
  const dir = join(ATTACHMENTS_DIR, id);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(join(dir, 'file'), buffer);
  const meta: AttachmentMeta = {
    id,
    name,
    size: buffer.length,
    mime,
    category: categorizeAttachment(mime, name),
    createdAt: Date.now(),
    // Le fichier généré est rattaché au fil dès sa création : il ne doit
    // jamais être emporté par le sweep des orphelins (7 j).
    attachedAt: Date.now(),
  };
  await fs.writeFile(join(dir, 'meta.json'), JSON.stringify(meta));
  return meta;
}

/** Taille max d'un binaire produit par l'agent (PDF/DOCX…) : alignée sur l'upload. */
export const MAX_BINARY_SIZE = 50 * 1024 * 1024; // 50 Mo

/**
 * Sauvegarde un fichier binaire produit par l'agent (PDF édité/OCRé,
 * DOCX…) dans le circuit des pièces jointes, avec les mêmes garanties
 * que saveGeneratedFile (download, aperçu, jamais emporté par le sweep).
 */
export async function saveBinaryAttachment(
  filename: string,
  buffer: Buffer,
  mime: string,
): Promise<AttachmentMeta> {
  const name = sanitizeGeneratedFilename(filename);
  if (buffer.length > MAX_BINARY_SIZE) {
    throw new Error(
      `Fichier trop volumineux (max 50 Mo) : ${(buffer.length / 1024 / 1024).toFixed(1)} Mo.`,
    );
  }
  const id = randomUUID();
  const dir = join(ATTACHMENTS_DIR, id);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(join(dir, 'file'), buffer);
  const meta: AttachmentMeta = {
    id,
    name,
    size: buffer.length,
    mime,
    category: categorizeAttachment(mime, name),
    createdAt: Date.now(),
    attachedAt: Date.now(),
  };
  await fs.writeFile(join(dir, 'meta.json'), JSON.stringify(meta));
  return meta;
}
/** Outil agent : générer un fichier texte téléchargeable.
 * `claim` rattache le fichier au compte courant : sans lui, le lien de
 * téléchargement répond 404 (la pièce est sans propriétaire jusqu'au
 * prochain claim de boot — fuite inter-comptes potentielle). */
export function generateFileTool(claim?: (id: string) => void) {
  return [
    defineTool({
      name: 'generate_file',
      description:
        'Generate a NEW text file (document, code, CSV, Markdown, etc.) and make it downloadable. The file is saved server-side; use the returned downloadUrl to present a Markdown download link to the user. Copy it exactly as-is (it starts with /api/attachments/); do not shorten or rewrite it. Use this whenever the user asks for a file whose content you write. If the file ALREADY exists in the computer workspace, use computer_files_send instead of copying its content here.',
      parameters: z.object({
        filename: z
          .string()
          .min(1)
          .max(100)
          .describe(
            'File name with extension, e.g. "rapport.md", "script.py", "data.csv".',
          ),
        content: z
          .string()
          .min(1)
          .max(MAX_GENERATED_SIZE)
          .describe('Full UTF-8 text content of the file.'),
      }),
      execute: async ({
        filename,
        content,
      }: {
        filename: string;
        content: string;
      }) => {
        const meta = await saveGeneratedFile(filename, content);
        claim?.(meta.id);
        return {
          id: meta.id,
          name: meta.name,
          size: meta.size,
          downloadUrl: `/api/attachments/${meta.id}/content?download=1`,
        };
      },
    }),
  ];
}

/** Limites d'une archive générée : alignées sur generate_file (texte). */
const MAX_ARCHIVE_FILES = 200;
const MAX_ARCHIVE_PATH_BYTES = 255;

/**
 * Chemin relatif sûr dans une archive : pas d'absolu, pas de `..`, pas de
 * segment vide, pas de caractère de contrôle. Rend `null` si refusé.
 */
/** Caractère de contrôle (0–31, 127) : interdit dans un chemin d'archive. */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function sanitizeArchivePath(raw: string): string | null {
  if (raw.startsWith('/') || raw.startsWith('\\') || /^[a-z]:/i.test(raw))
    return null;
  const parts = raw.replace(/\\/g, '/').split('/');
  for (const part of parts)
    if (!part || part === '.' || part === '..' || hasControlChar(part))
      return null;
  const path = parts.join('/');
  return Buffer.byteLength(path, 'utf8') <= MAX_ARCHIVE_PATH_BYTES
    ? path
    : null;
}

/** Écrit `value` en ASCII dans `header` (champ de `length` octets). */
function writeField(
  header: Buffer,
  offset: number,
  length: number,
  value: string,
): void {
  header.write(value.slice(0, length), offset, length, 'utf8');
}

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

/** En-tête ustar (512 octets) d'un fichier ordinaire. */
function tarHeader(path: string, size: number, mtime: number): Buffer {
  const header = Buffer.alloc(512);
  let name = path;
  let prefix = '';
  if (Buffer.byteLength(path, 'utf8') > 100) {
    // ustar : le chemin se coupe sur un « / » en prefix (155) + name (100).
    const cut = path.lastIndexOf('/', path.length - 1);
    const candidate = cut > 0 ? path.slice(cut + 1) : path;
    if (
      cut <= 0 ||
      Buffer.byteLength(candidate, 'utf8') > 100 ||
      Buffer.byteLength(path.slice(0, cut), 'utf8') > 155
    )
      throw new Error(`Chemin trop long pour l'archive : ${path}`);
    name = candidate;
    prefix = path.slice(0, cut);
  }
  writeField(header, 0, 100, name);
  writeField(header, 100, 8, '0000644\0');
  writeField(header, 108, 8, '0000000\0');
  writeField(header, 116, 8, '0000000\0');
  writeField(header, 124, 12, octal(size, 12));
  writeField(header, 136, 12, octal(Math.floor(mtime / 1000), 12));
  header.fill(0x20, 148, 156); // somme de contrôle calculée avec des espaces
  writeField(header, 156, 1, '0');
  writeField(header, 257, 6, 'ustar\0');
  writeField(header, 263, 2, '00');
  writeField(header, 345, 155, prefix);
  let sum = 0;
  for (const byte of header) sum += byte;
  writeField(header, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);
  return header;
}

/**
 * Archive .tar.gz (ustar) de fichiers texte, en mémoire. Chemins validés
 * par `sanitizeArchivePath`, doublons refusés, taille totale bornée.
 */
export function buildTarGz(
  files: { path: string; content: string }[],
  mtime = Date.now(),
): Buffer {
  if (!files.length) throw new Error('Archive vide : aucun fichier.');
  if (files.length > MAX_ARCHIVE_FILES)
    throw new Error(`Trop de fichiers (max ${MAX_ARCHIVE_FILES}).`);
  const chunks: Buffer[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    const path = sanitizeArchivePath(file.path);
    if (!path) throw new Error(`Chemin refusé dans l'archive : ${file.path}`);
    if (seen.has(path)) throw new Error(`Fichier en double : ${path}`);
    seen.add(path);
    const data = Buffer.from(file.content, 'utf8');
    total += data.length;
    if (total > MAX_GENERATED_SIZE)
      throw new Error('Contenu trop volumineux (max 5 Mo au total).');
    chunks.push(tarHeader(path, data.length, mtime), data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024)); // fin d'archive : deux blocs nuls
  return gzipSync(Buffer.concat(chunks));
}

/** Nom d'archive : assaini, extension .tar.gz garantie. */
export function archiveFilename(raw: string): string {
  const clean = sanitizeGeneratedFilename(raw || 'fichiers')
    .replace(/\.(tar\.gz|tgz|tar|gz)$/i, '')
    .slice(0, 90);
  return `${clean || 'fichiers'}.tar.gz`;
}

/** Outil agent : plusieurs fichiers texte → une archive .tar.gz téléchargeable. */
export function generateArchiveTool(claim?: (id: string) => void) {
  return [
    defineTool({
      name: 'generate_archive',
      description:
        'Bundle SEVERAL text files you write (code, configs, docs) into one downloadable .tar.gz. Use it whenever you deliver 2+ files; paths are relative (e.g. "src/app.ts"), extracted with `tar xzf name.tar.gz`. The chat shows the file card automatically from the result: just name the archive and the extraction command, never paste the content again. Files already in the computer workspace: tar them with computer_exec, then computer_files_send.',
      parameters: z.object({
        name: z
          .string()
          .min(1)
          .max(100)
          .describe('Archive name, e.g. "fix-v1.tar.gz".'),
        files: z
          .array(
            z.object({
              path: z
                .string()
                .min(1)
                .max(MAX_ARCHIVE_PATH_BYTES)
                .describe('Relative path inside the archive.'),
              content: z.string().describe('Full UTF-8 content of the file.'),
            }),
          )
          .min(1)
          .max(MAX_ARCHIVE_FILES),
      }),
      execute: async ({
        name,
        files,
      }: {
        name: string;
        files: { path: string; content: string }[];
      }) => {
        const buffer = buildTarGz(files);
        const meta = await saveBinaryAttachment(
          archiveFilename(name),
          buffer,
          'application/gzip',
        );
        claim?.(meta.id);
        return {
          id: meta.id,
          name: meta.name,
          size: meta.size,
          files: files.length,
          downloadUrl: `/api/attachments/${meta.id}/content?download=1`,
        };
      },
    }),
  ];
}
