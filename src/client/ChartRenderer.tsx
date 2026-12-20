import {
  VISUAL_TONES,
  type ChartVisual,
  type VisualTone,
} from '../shared/visuals';

const CHART_W = 600;
const CHART_H = 300;
const PAD_L = 48;
const PAD_R = 24;
const PAD_T = 24;
const PAD_B = 48;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;

function toneFor(index: number, explicit?: VisualTone): VisualTone {
  return explicit ?? VISUAL_TONES[(index + 1) % VISUAL_TONES.length];
}

function sliceTone(index: number, count: number, explicit?: VisualTone) {
  if (count === 1 && explicit) return explicit;
  return VISUAL_TONES[(index + 1) % VISUAL_TONES.length];
}

function formatValue(value: number): string {
  return Number.isFinite(value) ? String(value) : '0';
}

function accessibleTable(
  labels: string[],
  series: Array<{ name: string; values: number[] }>,
) {
  return (
    <table className="sr-only">
      <caption>Données du graphique</caption>
      <thead>
        <tr>
          <th scope="col">Libellé</th>
          {series.map((item) => (
            <th key={item.name} scope="col">
              {item.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {labels.map((label, index) => (
          <tr key={`${index}-${label}`}>
            <th scope="row">{label}</th>
            {series.map((item) => (
              <td key={item.name}>{formatValue(item.values[index] ?? 0)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Legend({
  items,
}: {
  items: Array<{ label: string; tone: VisualTone }>;
}) {
  return (
    <ul className="visual-legend">
      {items.map((item, index) => (
        <li key={`${index}-${item.label}`}>
          <span
            className={`visual-legend-swatch tone-${item.tone}`}
            aria-hidden="true"
          />
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** Graphique SVG contrôlé : bar/line/donut/pie, tons en allowlist uniquement. */
export function ChartRenderer({ visual }: { visual: ChartVisual }) {
  if (visual.chartType === 'bar' || visual.chartType === 'line') {
    return (
      <CartesianChart
        visual={visual}
        chartType={visual.chartType === 'bar' ? 'bar' : 'line'}
      />
    );
  }
  return (
    <CircularChart
      visual={visual}
      chartType={visual.chartType === 'donut' ? 'donut' : 'pie'}
    />
  );
}

function CartesianChart({
  visual,
  chartType,
}: {
  visual: ChartVisual;
  chartType: 'bar' | 'line';
}) {
  const labels = visual.labels;
  const series = visual.series;
  const allValues = series.flatMap((item) => item.values);
  const min = Math.min(0, ...allValues);
  const max = Math.max(0, ...allValues);
  const range = max - min || 1;
  const yFor = (value: number) => PAD_T + ((max - value) / range) * PLOT_H;
  const count = labels.length;
  const groupWidth = PLOT_W / count;
  const xForPoint = (index: number) =>
    count === 1 ? PAD_L + PLOT_W / 2 : PAD_L + (index / (count - 1)) * PLOT_W;
  const barWidth =
    series.length > 0 ? Math.max(1, (groupWidth - 10) / series.length) : 1;
  const zeroY = yFor(0);
  const title = visual.title ?? 'Graphique';
  const ariaLabel = `Graphique en ${chartType === 'bar' ? 'barres' : 'lignes'} : ${title}`;
  return (
    <figure
      className={`visual-block visual-chart visual-chart-${chartType}`}
      aria-label={title}
    >
      {visual.title && (
        <figcaption className="visual-title">{visual.title}</figcaption>
      )}
      <div className="visual-svg-wrap">
        <svg
          role="img"
          aria-label={ariaLabel}
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          preserveAspectRatio="xMidYMid meet"
        >
          <title>{ariaLabel}</title>
          <line
            className="visual-axis"
            x1={PAD_L}
            y1={zeroY}
            x2={CHART_W - PAD_R}
            y2={zeroY}
          />
          {chartType === 'bar'
            ? labels.map((label, labelIndex) => (
                <g key={`${labelIndex}-${label}`}>
                  {series.map((item, seriesIndex) => {
                    const tone = toneFor(seriesIndex, item.tone);
                    const value = item.values[labelIndex] ?? 0;
                    const y = yFor(value);
                    const barY = Math.min(y, zeroY);
                    const barH = Math.abs(y - zeroY);
                    const x =
                      PAD_L +
                      labelIndex * groupWidth +
                      5 +
                      seriesIndex * barWidth;
                    return (
                      <rect
                        key={`${seriesIndex}-${labelIndex}`}
                        className={`visual-bar tone-${tone}`}
                        x={x}
                        y={barY}
                        width={Math.max(1, barWidth - 2)}
                        height={barH}
                        rx={2}
                      />
                    );
                  })}
                  <text
                    className="visual-axis-label"
                    x={PAD_L + (labelIndex + 0.5) * groupWidth}
                    y={CHART_H - 14}
                    textAnchor="middle"
                  >
                    {label.length > 14 ? `${label.slice(0, 13)}…` : label}
                  </text>
                </g>
              ))
            : series.map((item, seriesIndex) => {
                const tone = toneFor(seriesIndex, item.tone);
                const points = item.values
                  .map(
                    (value, pointIndex) =>
                      `${xForPoint(pointIndex)},${yFor(value)}`,
                  )
                  .join(' ');
                return (
                  <g key={`${seriesIndex}-${item.name}`}>
                    {item.values.length > 1 && (
                      <polyline
                        className={`visual-line tone-${tone}`}
                        points={points}
                        fill="none"
                      />
                    )}
                    {item.values.map((value, pointIndex) => (
                      <circle
                        key={`${seriesIndex}-${pointIndex}`}
                        className={`visual-point tone-${tone}`}
                        cx={xForPoint(pointIndex)}
                        cy={yFor(value)}
                        r={3.5}
                      />
                    ))}
                  </g>
                );
              })}
          {chartType === 'line' &&
            labels.map((label, index) => (
              <text
                key={`${index}-${label}`}
                className="visual-axis-label"
                x={xForPoint(index)}
                y={CHART_H - 14}
                textAnchor="middle"
              >
                {label.length > 14 ? `${label.slice(0, 13)}…` : label}
              </text>
            ))}
        </svg>
      </div>
      <Legend
        items={series.map((item, index) => ({
          label: item.name,
          tone: toneFor(index, item.tone),
        }))}
      />
      {accessibleTable(
        labels,
        series.map((item) => ({ name: item.name, values: item.values })),
      )}
    </figure>
  );
}

function CircularChart({
  visual,
  chartType,
}: {
  visual: ChartVisual;
  chartType: 'donut' | 'pie';
}) {
  const series = visual.series[0];
  const labels = visual.labels;
  const values = series?.values ?? [];
  const total = values.reduce((sum, value) => sum + value, 0);
  const title = visual.title ?? 'Graphique';
  const ariaLabel = `Graphique circulaire (${chartType === 'donut' ? 'anneau' : 'camembert'}) : ${title}`;
  const size = 220;
  const center = size / 2;
  const radius = chartType === 'donut' ? 72 : 82;
  const innerStroke = 24;
  const circumference = 2 * Math.PI * radius;
  return (
    <figure
      className={`visual-block visual-chart visual-chart-${chartType}`}
      aria-label={title}
    >
      {visual.title && (
        <figcaption className="visual-title">{visual.title}</figcaption>
      )}
      {total <= 0 ? (
        <p className="muted visual-empty">Aucune donnée à afficher.</p>
      ) : (
        <>
          <div className="visual-svg-wrap">
            <svg
              role="img"
              aria-label={ariaLabel}
              viewBox={`0 0 ${size} ${size}`}
              preserveAspectRatio="xMidYMid meet"
            >
              <title>{ariaLabel}</title>
              {labels.map((label, index) => {
                const value = values[index] ?? 0;
                if (value <= 0) return null;
                const fraction = value / total;
                const tone = sliceTone(index, labels.length, series?.tone);
                if (chartType === 'donut') {
                  const offset = values
                    .slice(0, index)
                    .reduce(
                      (sum, item) => sum + (item / total) * circumference,
                      0,
                    );
                  const dash = fraction * circumference;
                  return (
                    <circle
                      key={`${index}-${label}`}
                      className={`visual-slice tone-${tone}`}
                      cx={center}
                      cy={center}
                      r={radius}
                      fill="none"
                      strokeWidth={innerStroke}
                      strokeDasharray={`${dash} ${Math.max(0, circumference - dash)}`}
                      strokeDashoffset={-offset}
                      transform={`rotate(-90 ${center} ${center})`}
                    />
                  );
                }
                const startAngle =
                  -Math.PI / 2 +
                  values
                    .slice(0, index)
                    .reduce((sum, item) => sum + item / total, 0) *
                    Math.PI *
                    2;
                const endAngle = startAngle + fraction * Math.PI * 2;
                if (fraction >= 0.999999) {
                  return (
                    <circle
                      key={`${index}-${label}`}
                      className={`visual-slice tone-${tone}`}
                      cx={center}
                      cy={center}
                      r={radius}
                    />
                  );
                }
                const x1 = center + radius * Math.cos(startAngle);
                const y1 = center + radius * Math.sin(startAngle);
                const x2 = center + radius * Math.cos(endAngle);
                const y2 = center + radius * Math.sin(endAngle);
                const largeArc = fraction > 0.5 ? 1 : 0;
                const d = `M ${center} ${center} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
                return (
                  <path
                    key={`${index}-${label}`}
                    className={`visual-slice tone-${tone}`}
                    d={d}
                  />
                );
              })}
            </svg>
          </div>
          <Legend
            items={labels.map((label, index) => ({
              label: `${label} — ${formatValue(values[index] ?? 0)}`,
              tone: sliceTone(index, labels.length, series?.tone),
            }))}
          />
          {accessibleTable(
            labels,
            series ? [{ name: series.name, values }] : [],
          )}
        </>
      )}
    </figure>
  );
}
