import type { Message, ToolCall } from '@ag-ui/core';
import { isScheduledTaskMessage } from './scheduled-message.js';

/**
 * Derives a human-readable activity feed from the AG-UI message stream.
 * Every assistant tool call (command, website, file, search, MCP tool) and
 * every reasoning block becomes one {@link ActivityEvent}. Purely client-side:
 * the tool calls and their results are already present in `agent.messages`.
 */

export type ActivityKind =
  | 'command'
  | 'typing'
  | 'web'
  | 'file'
  | 'search'
  | 'tool'
  | 'reasoning'
  | 'task';

export type ActivityStatus = 'running' | 'ok' | 'error' | 'stopped';

export interface ActivityEvent {
  id: string;
  kind: ActivityKind;
  label: string;
  detail: string;
  status: ActivityStatus;
  result?: string;
  error?: string;
}

const RESULT_LIMIT = 800;

/** Limites de la vue détaillée (tap sur une ligne). Les secrets ne
 *  s'affichent JAMAIS (même tronqués). Arguments courts bornés par valeur ;
 *  code écrit et résultat gardés presque entiers : c'est l'interface qui
 *  replie (20 lignes + « Afficher plus »), pas la donnée qui est coupée. */
const DETAILS_KEYS_MAX = 12;
const DETAILS_VALUE_LIMIT = 800;
const DETAILS_CODE_LIMIT = 100_000;
const DETAILS_RESULT_LIMIT = 100_000;
/** Au-delà, pas de JSON.parse pour l'affichage (contenu laissé brut). */
const DETAILS_PARSE_LIMIT = 500_000;

/** Code écrit par l'agent, affiché coloré dans la vue dépliée. */
export interface ToolCallCode {
  /** Langage highlight.js déduit de l'extension ('' = texte). */
  language: string;
  /** Nom du fichier visé (chemin ou nom généré). */
  path: string;
  text: string;
}

/** Détail d'un appel pour la vue dépliée : jamais de secrets. */
export interface ToolCallDetails {
  args: string;
  result: string;
  /** Code écrit (files_write, files_edit, generate_file). */
  code?: ToolCallCode;
  /** Sortie de commande : la fin compte, on montre les dernières lignes. */
  tail?: boolean;
}

/** Outils dont la sortie se lit par la fin (shell, git). */
const TAIL_TOOLS = new Set(['computer_exec', 'computer_git']);

/** Outil → clé d'argument portant le code écrit, et clé du nom de fichier. */
const CODE_ARGS: Record<string, { code: string; path: string }> = {
  computer_files_write: { code: 'content', path: 'path' },
  computer_files_edit: { code: 'newText', path: 'path' },
  generate_file: { code: 'content', path: 'filename' },
};

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  sh: 'bash',
  bash: 'bash',
  json: 'json',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  html: 'html',
  xml: 'xml',
  css: 'css',
  sql: 'sql',
};

/** Langage highlight.js d'un nom de fichier ('' = texte brut). */
export function languageForPath(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';
  return LANGUAGE_BY_EXT[ext] ?? '';
}

/**
 * Arguments + résultat formatés pour la vue dépliée d'une étape.
 * `params` : objet déjà parsé ; `resultText` : contenu brut du message
 * d'outil (JSON ou texte) ; `toolName` : sépare le code écrit des
 * arguments et choisit le sens de lecture (fin pour un shell).
 * `null` quand il n'y a rien à montrer.
 */
export function formatToolCallDetails(
  params: Record<string, unknown>,
  resultText?: string,
  toolName?: string,
  /** Résultat déjà parsé par `describeToolOutcome` : évite un 2e parse. */
  parsed?: Record<string, unknown>,
): ToolCallDetails | null {
  const codeArgs = toolName ? CODE_ARGS[toolName] : undefined;
  const lines: string[] = [];
  let code: ToolCallCode | undefined;
  for (const [key, value] of Object.entries(params ?? {})) {
    if (lines.length >= DETAILS_KEYS_MAX) break;
    // Secrets : jamais affichés. Contenus libres : affichés tronqués
    // (c'est le but de la vue dépliée).
    if (!key || UNSAFE_ARG_KEY.test(key)) continue;
    if (codeArgs && key === codeArgs.code && typeof value === 'string') {
      const rawPath = params[codeArgs.path];
      const path = typeof rawPath === 'string' ? rawPath : '';
      code = {
        language: languageForPath(path),
        path,
        text:
          value.length > DETAILS_CODE_LIMIT
            ? `${value.slice(0, DETAILS_CODE_LIMIT)}\n… (${value.length} car., tronqué)`
            : value,
      };
      continue;
    }
    lines.push(renderDetailValue(key, value));
  }
  const args = lines.join('\n');
  const tail = !!toolName && TAIL_TOOLS.has(toolName);
  const result = truncateResult(readableResult(resultText, parsed), tail);
  if (!args && !result && !code) return null;
  return {
    args,
    result,
    ...(code ? { code } : {}),
    ...(tail ? { tail } : {}),
  };
}

function renderDetailValue(key: string, value: unknown): string {
  const short = (s: string) =>
    s.length > DETAILS_VALUE_LIMIT
      ? `${s.slice(0, DETAILS_VALUE_LIMIT)}… (${s.length} car.)`
      : s;
  if (typeof value === 'string') return `${key}: ${short(value)}`;
  if (typeof value === 'number' || typeof value === 'boolean')
    return `${key}: ${String(value)}`;
  if (value === null || value === undefined) return `${key}: —`;
  if (Array.isArray(value)) {
    const items = value
      .slice(0, 8)
      .map((v) =>
        typeof v === 'string' ? short(v) : JSON.stringify(v)?.slice(0, 120),
      );
    return `${key}: [${items.filter(Boolean).join(', ')}]${value.length > 8 ? ` (+${value.length - 8})` : ''}`;
  }
  try {
    return `${key}: ${short(JSON.stringify(value))}`;
  } catch {
    return `${key}: (illisible)`;
  }
}

/**
 * Résultat lisible : un objet `{stdout, stderr, exitCode}` devient la
 * sortie du terminal, `{content|text}` son texte ; le reste reste brut.
 * Un seul parse, uniquement pour un objet JSON de taille raisonnable.
 */
function readableResult(
  resultText: string | undefined,
  parsed?: Record<string, unknown>,
): string {
  const text = resultText?.trim() ?? '';
  if (!text.startsWith('{')) return text;
  let record = parsed;
  if (!record) {
    if (text.length > DETAILS_PARSE_LIMIT) return text;
    try {
      const data: unknown = JSON.parse(text);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return text;
      record = data as Record<string, unknown>;
    } catch {
      return text;
    }
  }
  const str = (key: string) =>
    typeof record[key] === 'string' ? (record[key] as string) : '';
  if ('stdout' in record || 'stderr' in record) {
    const parts = [str('stdout').trimEnd()];
    if (str('stderr').trim())
      parts.push(`[stderr]\n${str('stderr').trimEnd()}`);
    if (typeof record.exitCode === 'number')
      parts.push(`[code retour ${record.exitCode}]`);
    return parts.filter(Boolean).join('\n');
  }
  for (const key of ['content', 'text']) {
    const value = str(key);
    if (value.trim()) return value;
  }
  return text;
}

function truncateResult(text: string, tail: boolean): string {
  if (!text) return '';
  if (text.length <= DETAILS_RESULT_LIMIT) return text;
  // Shell : la fin compte (erreurs, code retour) ; ailleurs, le début.
  return tail
    ? `… (${text.length - DETAILS_RESULT_LIMIT} car. masqués au début)\n${text.slice(-DETAILS_RESULT_LIMIT)}`
    : `${text.slice(0, DETAILS_RESULT_LIMIT)}… (tronqué)`;
}
const SUMMARY_QUERY_LIMIT = 60;
const SUMMARY_COMMAND_LIMIT = 80;
const SUMMARY_PATH_LIMIT = 120;

function truncate(value: string, limit = RESULT_LIMIT): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/** Supprime les séquences d'échappement ANSI (couleurs terminal). */
export function stripAnsiCodes(value: string): string {
  /* eslint-disable no-control-regex -- les séquences ANSI sont, par
     définition, des caractères de contrôle : c'est la cible du filtre. */
  return value
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '');
  /* eslint-enable no-control-regex */
}

/** Première phrase d'un texte (résumé d'erreur), « Échec » si vide. */
export function firstSentence(value: string): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Échec';
  const match = clean.match(/^.*?[.!?…](\s|$)/);
  const sentence = (match ? match[0] : clean).trim();
  return truncate(sentence, 200);
}

function countLines(value: string | undefined): number | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  return value.split('\n').length;
}

/** Verbe passé du résumé d'étape (« Exploré / Modifié / Exécuté / Utilisé »). */
export type ToolVerb = 'Exploré' | 'Modifié' | 'Exécuté' | 'Utilisé';

function verbForTool(name: string, kind: ActivityKind): ToolVerb {
  if (name === 'computer_exec' || name.endsWith('_exec')) return 'Exécuté';
  if (
    name === 'computer_files_write' ||
    name === 'create_space_page' ||
    name === 'edit_space_page' ||
    name === 'generate_file' ||
    /write|edit|create|update/.test(name)
  )
    return 'Modifié';
  if (
    kind === 'file' ||
    kind === 'search' ||
    kind === 'web' ||
    /read|list|grep|search|recall|fetch|snapshot/.test(name)
  )
    return 'Exploré';
  return 'Utilisé';
}

export interface ToolSummary {
  kind: ActivityKind;
  label: string;
  detail: string;
  verb: ToolVerb;
  /** Résumé typé sûr à afficher (chemin, requête tronquée, compteur). */
  subtitle: string;
  matchCount?: number;
  addedLines?: number;
  removedLines?: number;
  exitCode?: number;
}

function arrayCount(data: Record<string, unknown>): number | undefined {
  for (const key of ['matches', 'results', 'files', 'entries', 'pages']) {
    const value = data[key];
    if (Array.isArray(value)) return value.length;
  }
  return undefined;
}

/**
 * Résumé typé d'un appel d'outil pour la StepCard (lot 4). Ne reprend
 * jamais le contenu brut des arguments : chemins et requêtes tronqués,
 * contenus texte/fichiers réduits à des compteurs (lignes, caractères).
 */
export function summarizeToolCall(
  name: string,
  params: Record<string, unknown>,
  result?: Record<string, unknown>,
): ToolSummary {
  const { kind, label, detail } = describeTool(name, params);
  const verb = verbForTool(name, kind);
  const path = argString(params, ['path', 'file', 'filename']);
  const query = argString(params, ['query', 'q', 'search']);
  const command = argString(params, ['command', 'cmd', 'script']);
  const url = argString(params, ['url', 'href']);
  const text = argString(params, ['text', 'content', 'input']);
  const newText =
    typeof params.newText === 'string'
      ? params.newText
      : typeof params.new_content === 'string'
        ? params.new_content
        : undefined;
  const oldText =
    typeof params.oldText === 'string'
      ? params.oldText
      : typeof params.old_text === 'string'
        ? params.old_text
        : undefined;
  const data = result ?? {};
  const exitCode =
    typeof data.exitCode === 'number' ? data.exitCode : undefined;
  const summary: ToolSummary = {
    kind,
    label,
    detail,
    verb,
    subtitle: '',
    matchCount: arrayCount(data),
    exitCode,
  };
  // Notes de session : jamais de contenu (donnée libre), libellé seul.
  // Placé avant le régime « Modifié » (write/note matcheraient /write/).
  if (
    name === 'session_brain_note' ||
    name === 'session_brain_write' ||
    name === 'session_brain_read'
  ) {
    summary.subtitle = '';
    return summary;
  }
  if (name === 'read_skill_file') {
    const id = argString(params, ['id']);
    summary.subtitle = [id ?? '', path ?? '']
      .map((part) => truncate(part, SUMMARY_PATH_LIMIT))
      .filter(Boolean)
      .join(' / ');
    return summary;
  }
  if (name === 'grep_page' || name === 'computer_files_search') {
    const pattern = argString(params, ['pattern', 'query']);
    summary.subtitle = pattern
      ? `« ${truncate(pattern, SUMMARY_QUERY_LIMIT)} »`
      : '';
    return summary;
  }
  if (verb === 'Modifié') {
    // +N −N : lignes ajoutées (nouveau contenu) / retirées (ancien contenu
    // ou compteur du résultat) — des compteurs, jamais le contenu.
    summary.addedLines =
      typeof data.addedLines === 'number'
        ? data.addedLines
        : typeof data.insertions === 'number'
          ? data.insertions
          : (countLines(newText) ?? countLines(text));
    summary.removedLines =
      typeof data.removedLines === 'number'
        ? data.removedLines
        : typeof data.deletions === 'number'
          ? data.deletions
          : countLines(oldText);
    const diff =
      summary.addedLines !== undefined
        ? `+${summary.addedLines}${summary.removedLines !== undefined ? ` −${summary.removedLines}` : ''}`
        : '';
    summary.subtitle = [path ? truncate(path, SUMMARY_PATH_LIMIT) : '', diff]
      .filter(Boolean)
      .join(' · ');
    return summary;
  }
  if (name === 'computer_exec' || kind === 'command') {
    summary.subtitle = command ? truncate(command, SUMMARY_COMMAND_LIMIT) : '';
    return summary;
  }
  if (name === 'computer_type' || kind === 'typing') {
    // Le texte frappé n'est jamais affiché : longueur seulement.
    summary.subtitle =
      typeof text === 'string' && text.length
        ? `Texte (${text.length} car.)`
        : '';
    return summary;
  }
  if (kind === 'search') {
    summary.subtitle = query
      ? `« ${truncate(query, SUMMARY_QUERY_LIMIT)} »`
      : '';
    return summary;
  }
  if (kind === 'web') {
    summary.subtitle = url ? truncate(url, SUMMARY_PATH_LIMIT) : '';
    return summary;
  }
  if (kind === 'file') {
    const totalLines =
      typeof data.totalLines === 'number' ? data.totalLines : undefined;
    summary.subtitle = [
      path ? truncate(path, SUMMARY_PATH_LIMIT) : '',
      totalLines !== undefined ? `${totalLines} lignes` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return summary;
  }
  summary.subtitle = detail ? truncate(detail, SUMMARY_COMMAND_LIMIT) : '';
  return summary;
}

export interface ToolOutcome extends ToolSummary {
  status: ActivityStatus;
  error: string;
  /** Résultat déjà parsé (réutilisé par la vue dépliée : un seul parse). */
  data: Record<string, unknown>;
}

/**
 * Statut + résumé d'un appel terminé, depuis son message `role:"tool"`.
 * Sans message de résultat l'appel est encore en cours (`running`) : c'est
 * l'appelant (transcript figé) qui le requalifie en `stopped` si besoin.
 */
export function describeToolOutcome(
  name: string,
  params: Record<string, unknown>,
  toolMessage?: (Message & { role: 'tool' }) | undefined,
): ToolOutcome {
  const data = toolMessage ? computerToolResult(toolMessage.content) : {};
  const summary = summarizeToolCall(name, params, data);
  const { status, error } = statusFromResult(data, toolMessage);
  return { ...summary, status, error, data };
}

export function computerToolResult(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { error: raw };
    }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? Object.fromEntries(Object.entries(raw))
    : {};
}

function argString(
  params: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/** Maps a tool name + arguments to a display kind, French label and detail. */
export function describeTool(
  name: string,
  params: Record<string, unknown>,
): { kind: ActivityKind; label: string; detail: string } {
  const action = name.replace(/^computer_/, '');
  const url = argString(params, ['url', 'href']);
  const path = argString(params, ['path', 'file', 'filename']);
  const query = argString(params, ['query', 'q', 'search']);
  const command = argString(params, ['command', 'cmd', 'script']);
  const text = argString(params, ['text', 'content', 'input']);

  if (name === 'computer_exec' || action === 'exec') {
    return {
      kind: 'command',
      label: 'Commande terminal',
      detail: command ?? '',
    };
  }
  if (name === 'computer_type' || action === 'type') {
    return { kind: 'typing', label: 'Frappe au clavier', detail: text ?? '' };
  }
  if (name === 'computer_files_write' || action === 'files_write') {
    return { kind: 'file', label: 'Écrit un fichier', detail: path ?? '' };
  }
  if (name === 'computer_files_read' || action === 'files_read') {
    return { kind: 'file', label: 'Lit un fichier', detail: path ?? '' };
  }
  if (name === 'computer_files_list' || action === 'files_list') {
    return { kind: 'file', label: 'Liste les fichiers', detail: path ?? '' };
  }
  if (name === 'create_space_page') {
    return { kind: 'file', label: 'Crée une page', detail: path ?? text ?? '' };
  }
  if (name === 'edit_space_page') {
    return { kind: 'file', label: 'Modifie une page', detail: path ?? '' };
  }
  if (name === 'read_space_page') {
    return { kind: 'file', label: 'Lit une page', detail: path ?? '' };
  }
  if (name === 'search_web' || name === 'web_search') {
    return { kind: 'search', label: 'Recherche web', detail: query ?? '' };
  }
  if (name === 'read_public_page' || name === 'web_fetch') {
    return { kind: 'web', label: 'Lit une page web', detail: url ?? '' };
  }
  if (action === 'navigate') {
    return { kind: 'web', label: 'Visite un site', detail: url ?? '' };
  }
  if (
    action === 'click' ||
    action === 'scroll' ||
    action === 'key' ||
    action === 'type'
  ) {
    return {
      kind: 'web',
      label: 'Agit dans la page',
      detail: url ?? text ?? '',
    };
  }
  if (action === 'read' || action === 'snapshot' || action === 'screenshot') {
    return { kind: 'web', label: 'Inspecte la page', detail: url ?? '' };
  }
  if (name === 'external_service_call') {
    // Champs blanchis uniquement : service/méthode/chemin. Jamais query/body
    // (données métier ou sensibles) ni les identifiants (injectés serveur).
    const service = argString(params, ['service']);
    const method = argString(params, ['method']);
    return {
      kind: 'tool',
      label: 'Service externe',
      detail: [service, method, path].filter(Boolean).join(' '),
    };
  }
  if (name === 'load_tools') {
    const groups = Array.isArray(params.groups)
      ? params.groups.filter((g): g is string => typeof g === 'string')
      : [];
    return {
      kind: 'tool',
      label: 'Chargement d’outils',
      detail: groups.join(', '),
    };
  }
  if (name === 'search_skills') {
    return {
      kind: 'search',
      label: 'Recherche de skills',
      detail: query ?? '',
    };
  }
  if (name === 'load_skill') {
    return {
      kind: 'tool',
      label: 'Chargement d’un skill',
      detail: argString(params, ['id']) ?? '',
    };
  }
  if (name === 'read_skill_file') {
    const file = argString(params, ['path']);
    const id = argString(params, ['id']);
    return {
      kind: 'file',
      label: 'Lit un fichier de skill',
      detail: [id, file].filter(Boolean).join(' / '),
    };
  }
  if (name === 'session_brain_note' || name === 'session_brain_write') {
    // Contenu de note jamais affiché (donnée libre potentiellement
    // sensible) : le libellé seul suffit.
    return { kind: 'tool', label: 'Note de session', detail: '' };
  }
  if (name === 'session_brain_read') {
    return { kind: 'tool', label: 'Lecture des notes', detail: '' };
  }
  if (name === 'recall' || name === 'read_omitted_content') {
    return {
      kind: 'tool',
      label: 'Recherche dans la mémoire',
      detail: argString(params, ['id']) ?? '',
    };
  }
  if (name === 'recall_search') {
    return {
      kind: 'search',
      label: 'Recherche dans la mémoire',
      detail: query ?? '',
    };
  }
  if (name === 'list_space_pages') {
    return {
      kind: 'file',
      label: 'Liste les pages',
      detail: argString(params, ['spaceId', 'space']) ?? '',
    };
  }
  if (name === 'review_space_page') {
    return { kind: 'tool', label: 'Relecture de page', detail: '' };
  }
  if (name === 'grep_page') {
    return {
      kind: 'search',
      label: 'Recherche dans la page',
      detail: argString(params, ['pattern', 'query']) ?? '',
    };
  }
  if (name === 'read_page_slice') {
    return {
      kind: 'file',
      label: 'Lit un extrait de page',
      detail: argString(params, ['pageId', 'id']) ?? '',
    };
  }
  if (
    name === 'read_pdf' ||
    name === 'pdf_ocr' ||
    name === 'generate_file' ||
    name === 'generate_image'
  ) {
    const file = argString(params, [
      'path',
      'file',
      'filename',
      'attachmentId',
    ]);
    return {
      kind: 'file',
      label:
        name === 'read_pdf'
          ? 'Lit un PDF'
          : name === 'pdf_ocr'
            ? 'OCR PDF'
            : name === 'generate_file'
              ? 'Génère un fichier'
              : 'Génère une image',
      detail: file ?? '',
    };
  }
  if (name === 'pdf_edit') {
    return {
      kind: 'file',
      label: 'Modifie un PDF',
      detail: argString(params, ['op', 'action']) ?? '',
    };
  }
  if (name === 'computer_files_send' || name === 'computer_preview_file') {
    return {
      kind: 'file',
      label:
        name === 'computer_files_send' ? 'Envoie un fichier' : 'Aperçu fichier',
      detail: path ?? '',
    };
  }
  if (name === 'computer_files_delete') {
    return { kind: 'file', label: 'Supprime un fichier', detail: path ?? '' };
  }
  if (name === 'computer_files_search') {
    return {
      kind: 'search',
      label: 'Recherche dans les fichiers',
      detail: argString(params, ['pattern', 'query']) ?? '',
    };
  }
  if (name === 'computer_git') {
    return {
      kind: 'tool',
      label: 'Git',
      detail: argString(params, ['op', 'command', 'action']) ?? '',
    };
  }
  return {
    kind: 'tool',
    label: `Outil · ${name}`,
    detail: safeArgSummary(params),
  };
}

/**
 * Filet générique : résumé sûr des arguments pour TOUT outil non listé
 * ci-dessus (outils MCP `conn__*`, futurs outils). Paires `clé=valeur`
 * tronquées sur scalaires sûrs uniquement : jamais les secrets (token,
 * secret, mot de passe, clés API…), jamais les contenus libres (body,
 * content, text, prompt…). Vide quand rien n'est montrable.
 */
const UNSAFE_ARG_KEY =
  /token|secret|passw|auth|credential|apikey|api[_-]?key|private|session|cookie|bearer|refresh|signature/i;
const FREEFORM_ARG_KEY = new Set([
  'body',
  'content',
  'text',
  'input',
  'data',
  'note',
  'message',
  'prompt',
  'description',
  'excerpt',
  'result',
  'stdout',
  'stderr',
  'notebook',
]);

export function safeArgSummary(params: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (parts.length >= 3) break;
    if (!key || UNSAFE_ARG_KEY.test(key)) continue;
    if (FREEFORM_ARG_KEY.has(key.toLowerCase())) continue;
    if (typeof value === 'string') {
      const clean = value.replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      parts.push(`${key.slice(0, 20)}=${truncate(clean, 40)}`);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${key.slice(0, 20)}=${String(value)}`);
    } else if (
      Array.isArray(value) &&
      value.every((v) => typeof v === 'string')
    ) {
      const joined = (value as string[]).slice(0, 3).join(', ');
      if (joined) parts.push(`${key.slice(0, 20)}=${truncate(joined, 40)}`);
    }
  }
  return parts.join(' ').trim();
}

function extractResult(
  kind: ActivityKind,
  data: Record<string, unknown>,
  content: string,
): string {
  if (kind === 'command') {
    if (typeof data.stdout === 'string' && data.stdout.trim())
      return truncate(data.stdout.trim());
    if (typeof data.stderr === 'string' && data.stderr.trim())
      return truncate(data.stderr.trim());
  }
  if (typeof data.content === 'string' && data.content.trim())
    return truncate(data.content.trim());
  if (typeof data.text === 'string' && data.text.trim())
    return truncate(data.text.trim());
  if (typeof data.excerpt === 'string' && data.excerpt.trim())
    return truncate(data.excerpt.trim());
  return content.trim() ? truncate(content.trim()) : '';
}

function statusFromResult(
  data: Record<string, unknown>,
  toolMessage: (Message & { role: 'tool' }) | undefined,
): { status: ActivityStatus; error: string } {
  if (!toolMessage) return { status: 'running', error: '' };
  const error =
    (toolMessage.error && String(toolMessage.error)) ||
    (typeof data.error === 'string' ? data.error : '');
  if (error) return { status: 'error', error };
  if (data.status === 'stopped' || data.reason === 'stop_requested')
    return { status: 'stopped', error: '' };
  const exitCode = data.exitCode;
  if (typeof exitCode === 'number' && exitCode !== 0)
    return { status: 'error', error: `Code de sortie ${exitCode}` };
  if (data.status === 'error')
    return {
      status: 'error',
      error: typeof data.message === 'string' ? data.message : 'Erreur',
    };
  return { status: 'ok', error: '' };
}

export function deriveActivity(messages: Message[]): ActivityEvent[] {
  const toolMessages = new Map<string, Message & { role: 'tool' }>();
  for (const message of messages) {
    if (message.role === 'tool') {
      toolMessages.set(
        message.toolCallId,
        message as Message & { role: 'tool' },
      );
    }
  }
  const events: ActivityEvent[] = [];
  for (const message of messages) {
    if (
      isScheduledTaskMessage(message) &&
      typeof message.content === 'string' &&
      message.content.trim()
    ) {
      events.push({
        id: message.id,
        kind: 'task',
        label: 'Tâche planifiée',
        detail: '',
        status: 'ok',
        result: truncate(message.content.trim()),
      });
      continue;
    }
    if (
      message.role === 'reasoning' &&
      typeof message.content === 'string' &&
      message.content.trim()
    ) {
      events.push({
        id: message.id,
        kind: 'reasoning',
        label: 'Raisonnement',
        detail: '',
        status: 'ok',
        result: truncate(message.content.trim()),
      });
      continue;
    }
    if (message.role !== 'assistant' || !message.toolCalls?.length) continue;
    for (const call of message.toolCalls as ToolCall[]) {
      const params = computerToolResult(call.function.arguments);
      const { kind, label, detail } = describeTool(call.function.name, params);
      const toolMessage = toolMessages.get(call.id);
      const data = toolMessage ? computerToolResult(toolMessage.content) : {};
      const { status, error } = statusFromResult(data, toolMessage);
      const result = toolMessage
        ? extractResult(kind, data, toolMessage.content)
        : '';
      events.push({ id: call.id, kind, label, detail, status, result, error });
    }
  }
  return events;
}

/** Short verb phrase used by the collapsed pill / bubbles. */
export function activityVerb(event: ActivityEvent): string {
  switch (event.kind) {
    case 'command':
      return `exécute : ${event.detail || 'une commande'}`;
    case 'web': {
      const host = event.detail.replace(/^https?:\/\//, '').split('/')[0];
      return `visite ${host || 'un site'}`;
    }
    case 'file':
      return `${event.label.toLowerCase()} ${event.detail || ''}`.trim();
    case 'search':
      return `recherche « ${event.detail || '…'} »`;
    case 'typing':
      return 'frappe du texte';
    case 'reasoning':
      return 'réfléchit';
    case 'task':
      return 'tâche planifiée terminée';
    default:
      return event.label;
  }
}
