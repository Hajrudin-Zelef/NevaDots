import { z } from 'zod';

/** Langage de la clôture Markdown qui porte un visuel LEO. */
export const VISUAL_FENCE_LANGUAGE = 'leo-visual';
/** Limites dures du protocole (anti-gonflement et anti-abus). */
export const VISUAL_MAX_NODES = 30;
export const VISUAL_MAX_CONNECTIONS = 60;
export const VISUAL_MAX_FLOW_STEPS = 30;
export const VISUAL_MAX_CARDS = 12;
export const VISUAL_MAX_ROWS = 50;
export const VISUAL_MAX_COLUMNS = 8;
export const VISUAL_MAX_LABEL_CHARS = 160;
export const VISUAL_MAX_CHART_POINTS = 30;
export const VISUAL_MAX_SERIES = 4;

/** Types de visuels acceptés (protocole partagé et prompt LEO). */
export const VISUAL_COMPONENTS = [
  'cards',
  'diagram',
  'flow',
  'chart',
  'table',
] as const;
/** Types de graphiques acceptés. */
export const VISUAL_CHART_TYPES = ['bar', 'line', 'donut', 'pie'] as const;

/** Tons autorisés (aucune couleur libre issue du modèle). */
export const VISUAL_TONES = [
  'neutral',
  'info',
  'success',
  'warning',
  'danger',
] as const;
export type VisualTone = (typeof VISUAL_TONES)[number];

/** Statuts autorisés d'une étape de flux. */
export const VISUAL_STEP_STATUSES = [
  'pending',
  'active',
  'done',
  'error',
] as const;
/** Types autorisés d'un nœud de diagramme. */
export const VISUAL_NODE_KINDS = [
  'default',
  'service',
  'data',
  'actor',
  'decision',
] as const;

const UNSAFE_TEXT_PATTERNS: readonly RegExp[] = [
  /<\s*\/?\s*[a-zA-Z!/][^<>]*>/,
  /<!--/,
  /\bon[a-z]+\s*=/i,
  /\b(?:javascript|vbscript|data)\s*:/i,
];

/** Filtre fail-closed : aucun markup HTML/SVG, script ou protocole actif. */
export function isSafeVisualText(value: string): boolean {
  if (typeof value !== 'string') return false;
  // zod exécute le refine même quand .max() a échoué : borner ici.
  if (value.length > 600) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 && code !== 9 && code !== 10) return false;
  }
  return !UNSAFE_TEXT_PATTERNS.some((pattern) => pattern.test(value));
}

const safeText = (max = VISUAL_MAX_LABEL_CHARS) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(isSafeVisualText, 'Texte de visuel non sûr.');

const safeCell = z
  .string()
  .trim()
  .max(VISUAL_MAX_LABEL_CHARS)
  .refine(isSafeVisualText, 'Texte de visuel non sûr.');

const nodeId = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{1,40}$/, 'Identifiant de nœud invalide.');

const toneSchema = z.enum(VISUAL_TONES);

const cardSchema = z
  .object({
    title: safeText(),
    body: safeText(600).optional(),
    tone: toneSchema.optional(),
  })
  .strict();

const cardsVisualSchema = z
  .object({
    type: z.literal('visual'),
    component: z.literal('cards'),
    title: safeText().optional(),
    cards: z.array(cardSchema).min(1).max(VISUAL_MAX_CARDS),
  })
  .strict();

const nodeSchema = z
  .object({
    id: nodeId,
    label: safeText(),
    description: safeText(600).optional(),
    kind: z.enum(VISUAL_NODE_KINDS).optional(),
  })
  .strict();

const diagramVisualSchema = z
  .object({
    type: z.literal('visual'),
    component: z.literal('diagram'),
    title: safeText().optional(),
    nodes: z.array(nodeSchema).min(1).max(VISUAL_MAX_NODES),
    connections: z
      .array(z.tuple([nodeId, nodeId]))
      .max(VISUAL_MAX_CONNECTIONS)
      .default([]),
  })
  .strict();

const flowStepSchema = z
  .object({
    label: safeText(),
    description: safeText(600).optional(),
    status: z.enum(VISUAL_STEP_STATUSES).optional(),
  })
  .strict();

const flowVisualSchema = z
  .object({
    type: z.literal('visual'),
    component: z.literal('flow'),
    title: safeText().optional(),
    steps: z.array(flowStepSchema).min(1).max(VISUAL_MAX_FLOW_STEPS),
  })
  .strict();

const chartSeriesSchema = z
  .object({
    name: safeText(),
    values: z
      .array(z.number().finite().min(-1e12).max(1e12))
      .min(1)
      .max(VISUAL_MAX_CHART_POINTS),
    tone: toneSchema.optional(),
  })
  .strict();

const chartVisualSchema = z
  .object({
    type: z.literal('visual'),
    component: z.literal('chart'),
    title: safeText().optional(),
    chartType: z.enum(VISUAL_CHART_TYPES),
    labels: z.array(safeText()).min(1).max(VISUAL_MAX_CHART_POINTS),
    series: z.array(chartSeriesSchema).min(1).max(VISUAL_MAX_SERIES),
  })
  .strict();

const tableVisualSchema = z
  .object({
    type: z.literal('visual'),
    component: z.literal('table'),
    title: safeText().optional(),
    columns: z.array(safeText()).min(1).max(VISUAL_MAX_COLUMNS),
    rows: z
      .array(z.array(safeCell).max(VISUAL_MAX_COLUMNS))
      .max(VISUAL_MAX_ROWS),
  })
  .strict();

export const visualSchema = z.discriminatedUnion('component', [
  cardsVisualSchema,
  diagramVisualSchema,
  flowVisualSchema,
  chartVisualSchema,
  tableVisualSchema,
]);

export type CardsVisual = z.infer<typeof cardsVisualSchema>;
export type DiagramVisual = z.infer<typeof diagramVisualSchema>;
export type FlowVisual = z.infer<typeof flowVisualSchema>;
export type ChartVisual = z.infer<typeof chartVisualSchema>;
export type TableVisual = z.infer<typeof tableVisualSchema>;
export type Visual =
  CardsVisual | DiagramVisual | FlowVisual | ChartVisual | TableVisual;
export type VisualComponent = Visual['component'];

export type VisualParseResult =
  { ok: true; visual: Visual } | { ok: false; error: string };

const INVALID = 'Visuel invalide : composant inconnu ou schéma incorrect.';

function semanticError(visual: Visual): string | null {
  if (visual.component === 'diagram') {
    const ids = new Set<string>();
    for (const node of visual.nodes) {
      if (ids.has(node.id)) return 'Identifiant de nœud en double.';
      ids.add(node.id);
    }
    const seenEdges = new Set<string>();
    for (const [from, to] of visual.connections) {
      if (!ids.has(from) || !ids.has(to))
        return 'Connexion vers un nœud inconnu.';
      if (from === to) return 'Auto-connexion interdite.';
      const edge = `${from}\u0000${to}`;
      if (seenEdges.has(edge)) return 'Connexion en double.';
      seenEdges.add(edge);
    }
  }
  if (visual.component === 'chart') {
    for (const series of visual.series) {
      if (series.values.length !== visual.labels.length)
        return 'Chaque série doit avoir une valeur par libellé.';
    }
    if (visual.chartType === 'donut' || visual.chartType === 'pie') {
      if (visual.series.length !== 1)
        return 'Un graphique circulaire n’accepte qu’une seule série.';
      if (visual.series[0].values.some((value) => value < 0))
        return 'Un graphique circulaire n’accepte pas de valeurs négatives.';
    }
  }
  if (visual.component === 'table') {
    for (const row of visual.rows) {
      if (row.length !== visual.columns.length)
        return 'Chaque ligne doit avoir le même nombre de cellules que les colonnes.';
    }
  }
  return null;
}

/** Valide un objet visuel déjà désérialisé (jamais de throw). */
export function parseVisual(input: unknown): VisualParseResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return { ok: false, error: INVALID };
  const parsed = visualSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: INVALID };
  const error = semanticError(parsed.data);
  if (error) return { ok: false, error };
  return { ok: true, visual: parsed.data };
}

/** Parse le contenu texte d'un bloc de code `leo-visual` (JSON brut ou clôturé). */
export function parseVisualBlock(
  raw: string | null | undefined,
): VisualParseResult {
  if (typeof raw !== 'string' || !raw.trim())
    return { ok: false, error: 'Bloc visuel vide.' };
  let text = raw.trim();
  if (text.startsWith('```')) {
    const fence = /^```(?:leo-visual|json)?\s*\n?([\s\S]*?)\n?```$/i.exec(text);
    if (!fence)
      return {
        ok: false,
        error: 'Bloc visuel invalide : clôture de code manquante.',
      };
    text = fence[1].trim();
  }
  if (!text) return { ok: false, error: 'Bloc visuel vide.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Bloc visuel invalide : JSON illisible.' };
  }
  return parseVisual(parsed);
}
