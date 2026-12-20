import type { CardsVisual } from '../shared/visuals';

/** Cartes de synthèse — texte React échappé, aucun HTML du modèle. */
export function VisualCard({ visual }: { visual: CardsVisual }) {
  return (
    <section
      className="visual-block visual-cards"
      aria-label={visual.title ?? 'Cartes'}
    >
      {visual.title && <h4 className="visual-title">{visual.title}</h4>}
      <ul className="visual-card-grid">
        {visual.cards.map((card, index) => (
          <li
            key={`${index}-${card.title}`}
            className={`visual-card tone-${card.tone ?? 'neutral'}`}
          >
            <strong className="visual-card-title">{card.title}</strong>
            {card.body && <p className="visual-card-body">{card.body}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
