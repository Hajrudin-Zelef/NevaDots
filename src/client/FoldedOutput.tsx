import { useState } from 'react';
import { CodeBlock } from './CodeBlock';
import { CopyButton } from './CopyButton';

/** Lignes visibles avant « Afficher plus » (sortie d'outil, code écrit). */
export const FOLD_LINES = 20;

/**
 * Découpe un texte pour l'affichage replié : les `FOLD_LINES` premières
 * lignes, ou les dernières si `tail` (sortie de commande : la fin compte).
 * `hidden` = nombre de lignes masquées (0 = rien à replier).
 */
export function foldText(
  text: string,
  tail = false,
  max = FOLD_LINES,
): { shown: string; hidden: number } {
  const lines = text.split('\n');
  if (lines.length <= max) return { shown: text, hidden: 0 };
  const kept = tail ? lines.slice(-max) : lines.slice(0, max);
  return { shown: kept.join('\n'), hidden: lines.length - max };
}

function FoldToggle({
  hidden,
  expanded,
  onToggle,
}: {
  hidden: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="tool-run-more"
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded
        ? 'Afficher moins'
        : `Afficher plus (${hidden} ligne${hidden > 1 ? 's' : ''})`}
    </button>
  );
}

/**
 * Bloc texte replié (résultat d'outil) : titre + copier (toujours le
 * texte complet), 20 lignes visibles, « Afficher plus / moins ».
 */
export function FoldedOutput({
  title,
  text,
  tail = false,
}: {
  title: string;
  text: string;
  tail?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { shown, hidden } = foldText(text, tail);
  return (
    <div className="tool-run-block">
      <div className="tool-run-block-title">
        <span>
          <span>{title}</span>
          {tail && hidden > 0 && !expanded && (
            <span className="muted"> · dernières lignes</span>
          )}
        </span>
        <CopyButton text={text} />
      </div>
      {tail && hidden > 0 && (
        <FoldToggle
          hidden={hidden}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
        />
      )}
      <pre className="tool-run-code">{expanded ? text : shown}</pre>
      {!tail && hidden > 0 && (
        <FoldToggle
          hidden={hidden}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
        />
      )}
    </div>
  );
}

/** Code écrit par l'agent : coloré, replié à 20 lignes, copie/téléchargement complets. */
export function FoldedCode({
  language,
  path,
  text,
}: {
  language: string;
  path: string;
  text: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const { shown, hidden } = foldText(text);
  const name = path.split(/[\\/]/).pop() || undefined;
  return (
    <div className="tool-run-block">
      <CodeBlock
        language={language}
        code={expanded ? text : shown}
        fullCode={text}
        filename={name}
        title={path || undefined}
      />
      {hidden > 0 && (
        <FoldToggle
          hidden={hidden}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
        />
      )}
    </div>
  );
}
