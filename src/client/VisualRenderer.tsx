import { Component, type ReactNode } from 'react';
import { parseVisual, parseVisualBlock, type Visual } from '../shared/visuals';
import { VisualCard } from './VisualCard';
import { DiagramRenderer } from './DiagramRenderer';
import { FlowRenderer } from './FlowRenderer';
import { ChartRenderer } from './ChartRenderer';
import { TableRenderer } from './TableRenderer';

/** Frontière d'erreur locale : un visuel défaillant ne casse jamais la bulle. */
export class VisualErrorBoundary extends Component<
  { fallback: ReactNode; children?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function fallbackCode(code?: string, visual?: unknown): string {
  if (typeof code === 'string') return code;
  try {
    return JSON.stringify(visual ?? null) ?? '';
  } catch {
    return '';
  }
}

function VisualFallback({ error, code }: { error: string; code: string }) {
  return (
    <section
      className="visual-block visual-fallback"
      role="note"
      aria-label="Visuel invalide"
    >
      <p className="visual-fallback-note">Visuel invalide — {error}</p>
      {code && (
        <pre className="visual-fallback-code">
          <code>{code}</code>
        </pre>
      )}
    </section>
  );
}

function renderVisual(visual: Visual) {
  switch (visual.component) {
    case 'cards':
      return <VisualCard visual={visual} />;
    case 'diagram':
      return <DiagramRenderer visual={visual} />;
    case 'flow':
      return <FlowRenderer visual={visual} />;
    case 'chart':
      return <ChartRenderer visual={visual} />;
    case 'table':
      return <TableRenderer visual={visual} />;
  }
}

/**
 * Point d'entrée d'un bloc `leo-visual` : valide le JSON/schéma, route vers
 * le renderer contrôlé et retombe sur un texte sûr si invalide ou en erreur.
 * Aucun HTML/SVG fourni par le modèle n'est exécuté.
 */
export function VisualRenderer({
  code,
  visual,
}: {
  code?: string;
  visual?: unknown;
}) {
  const raw = fallbackCode(code, visual);
  const parsed =
    typeof code === 'string' ? parseVisualBlock(code) : parseVisual(visual);
  if (!parsed.ok) {
    return <VisualFallback error={parsed.error} code={raw} />;
  }
  return (
    <VisualErrorBoundary
      fallback={<VisualFallback error="rendu impossible." code={raw} />}
    >
      {renderVisual(parsed.visual)}
    </VisualErrorBoundary>
  );
}
