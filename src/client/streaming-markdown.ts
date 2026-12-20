import { VISUAL_FENCE_LANGUAGE } from '../shared/visuals';

/**
 * Découpe d'un Markdown en cours d'écriture : blocs terminés (stables, rendus
 * une fois et mémoïsés) + dernier bloc (re-parsé à chaque mise à jour).
 * Un bloc se termine sur une ligne vide HORS bloc de code ; une clôture
 * ``` / ~~~ ouverte garde tout ce qui suit dans le même bloc, pour que le
 * code s'affiche dans sa carte pendant qu'il s'écrit. Module pur.
 */
export interface MarkdownBlocks {
  stable: string[];
  tail: string;
}

export interface PendingVisualSplit {
  /** Texte Markdown précédant une éventuelle fence visuelle ouverte. */
  before: string;
  /** Vrai si le dernier bloc contient une fence `leo-visual` non fermée. */
  pending: boolean;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export function splitStableBlocks(text: string): MarkdownBlocks {
  const lines = text.split('\n');
  const stable: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const marker = FENCE.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length)
        fence = null;
    }
    if (fence === null && line.trim() === '' && current.length) {
      stable.push(current.join('\n'));
      current = [];
      continue;
    }
    if (line.trim() !== '' || current.length || fence !== null)
      current.push(line);
  }
  return { stable, tail: current.join('\n') };
}

/**
 * Isole une fence `leo-visual` encore ouverte dans le dernier bloc de
 * streaming : le texte qui précède reste rendu normalement, tandis que le
 * JSON partiel est remplacé par un placeholder (jamais parsé ni affiché).
 * Les fences ordinaires (code non visuel) ne sont pas touchées.
 */
export function splitPendingVisualFence(text: string): PendingVisualSplit {
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  let fence: {
    char: string;
    length: number;
    visual: boolean;
    lineIndex: number;
  } | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const match = OPEN_FENCE.exec(lines[index]);
    if (!match) continue;
    const marker = match[1];
    if (fence === null) {
      const language =
        (match[2] ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      fence = {
        char: marker[0],
        length: marker.length,
        visual: language === VISUAL_FENCE_LANGUAGE,
        lineIndex: index,
      };
    } else if (marker[0] === fence.char && marker.length >= fence.length) {
      fence = null;
    }
  }
  if (!fence || !fence.visual) return { before: text, pending: false };
  const before = lines.slice(0, fence.lineIndex).join('\n').replace(/\s+$/, '');
  return { before, pending: true };
}
