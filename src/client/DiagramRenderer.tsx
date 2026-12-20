import type { DiagramVisual } from '../shared/visuals';

const NODE_W = 150;
const NODE_H = 56;
const GAP_X = 34;
const GAP_Y = 42;
const PAD = 24;
const MAX_COLS = 4;

interface Position {
  x: number;
  y: number;
  cx: number;
  cy: number;
}

/** Diagramme SVG contrôlé : positions calculées, aucune chaîne SVG du modèle. */
export function DiagramRenderer({ visual }: { visual: DiagramVisual }) {
  const count = visual.nodes.length;
  const cols = Math.min(MAX_COLS, Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / cols);
  const width = cols * NODE_W + (cols - 1) * GAP_X + PAD * 2;
  const height = rows * NODE_H + (rows - 1) * GAP_Y + PAD * 2;
  const positions = new Map<string, Position>();
  visual.nodes.forEach((node, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = PAD + col * (NODE_W + GAP_X);
    const y = PAD + row * (NODE_H + GAP_Y);
    positions.set(node.id, { x, y, cx: x + NODE_W / 2, cy: y + NODE_H / 2 });
  });
  const labels = new Map(visual.nodes.map((node) => [node.id, node.label]));
  const title = visual.title ?? 'Diagramme';
  return (
    <figure className="visual-block visual-diagram" aria-label={title}>
      {visual.title && (
        <figcaption className="visual-title">{visual.title}</figcaption>
      )}
      <div className="visual-svg-wrap">
        <svg
          role="img"
          aria-label={title}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="xMidYMid meet"
        >
          <title>{title}</title>
          {visual.connections.map(([from, to], index) => {
            const start = positions.get(from);
            const end = positions.get(to);
            if (!start || !end) return null;
            return (
              <line
                key={`${from}-${to}-${index}`}
                className="visual-edge"
                x1={start.cx}
                y1={start.cy}
                x2={end.cx}
                y2={end.cy}
              />
            );
          })}
          {visual.nodes.map((node) => {
            const pos = positions.get(node.id);
            if (!pos) return null;
            return (
              <g key={node.id}>
                <rect
                  className={`visual-node kind-${node.kind ?? 'default'}`}
                  x={pos.x}
                  y={pos.y}
                  width={NODE_W}
                  height={NODE_H}
                  rx={10}
                />
                <text
                  className="visual-node-label"
                  x={pos.cx}
                  y={pos.y + NODE_H / 2 + 4}
                  textAnchor="middle"
                >
                  {node.label}
                </text>
                {node.description && <title>{node.description}</title>}
              </g>
            );
          })}
        </svg>
      </div>
      <ul className="sr-only" aria-label="Description du diagramme">
        {visual.nodes.map((node) => (
          <li key={node.id}>
            {node.label}
            {node.description ? ` — ${node.description}` : ''}
          </li>
        ))}
        {visual.connections.map(([from, to], index) => (
          <li key={`edge-${index}`}>
            {labels.get(from) ?? from} vers {labels.get(to) ?? to}
          </li>
        ))}
      </ul>
    </figure>
  );
}
