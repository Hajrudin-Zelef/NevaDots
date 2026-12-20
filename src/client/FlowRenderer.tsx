import type { FlowVisual } from '../shared/visuals';

/** Flux ordonné : liste numérotée sémantique, lisible au clavier/mobile. */
export function FlowRenderer({ visual }: { visual: FlowVisual }) {
  return (
    <section
      className="visual-block visual-flow"
      aria-label={visual.title ?? 'Flux'}
    >
      {visual.title && <h4 className="visual-title">{visual.title}</h4>}
      <ol className="visual-flow-list">
        {visual.steps.map((step, index) => (
          <li
            key={`${index}-${step.label}`}
            className={`visual-flow-step status-${step.status ?? 'pending'}`}
          >
            <span className="visual-flow-index" aria-hidden="true">
              {index + 1}
            </span>
            <div className="visual-flow-body">
              <strong className="visual-flow-label">{step.label}</strong>
              {step.description && (
                <p className="visual-flow-description">{step.description}</p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
