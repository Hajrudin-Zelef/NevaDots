import type { TableVisual } from '../shared/visuals';

/** Tableau accessible — cellules en texte React, jamais de HTML brut. */
export function TableRenderer({ visual }: { visual: TableVisual }) {
  return (
    <section
      className="visual-block visual-table-block"
      aria-label={visual.title ?? 'Tableau'}
    >
      {visual.title && <h4 className="visual-title">{visual.title}</h4>}
      <div className="visual-table-wrap">
        <table className="visual-table">
          <thead>
            <tr>
              {visual.columns.map((column, index) => (
                <th key={`${index}-${column}`} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visual.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {visual.rows.length === 0 && (
        <p className="muted visual-empty">Aucune ligne à afficher.</p>
      )}
    </section>
  );
}
