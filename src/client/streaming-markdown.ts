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

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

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
