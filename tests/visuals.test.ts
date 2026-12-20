import { describe, expect, it } from 'vitest';
import {
  parseVisual,
  parseVisualBlock,
  VISUAL_MAX_CARDS,
  VISUAL_MAX_CHART_POINTS,
  VISUAL_MAX_COLUMNS,
  VISUAL_MAX_CONNECTIONS,
  VISUAL_MAX_FLOW_STEPS,
  VISUAL_MAX_LABEL_CHARS,
  VISUAL_MAX_NODES,
  VISUAL_MAX_ROWS,
  VISUAL_MAX_SERIES,
} from '../src/shared/visuals';

function diagramWith(nodes: number, connections: number) {
  const nodeList = Array.from({ length: nodes }, (_, index) => ({
    id: `n${index}`,
    label: `Nœud ${index}`,
  }));
  const pairs: [string, string][] = [];
  for (let from = 0; from < nodes && pairs.length < connections; from += 1) {
    for (let to = 0; to < nodes && pairs.length < connections; to += 1) {
      if (from !== to) pairs.push([`n${from}`, `n${to}`]);
    }
  }
  return {
    type: 'visual',
    component: 'diagram',
    title: 'Architecture',
    nodes: nodeList,
    connections: pairs,
  };
}

function table(columns: number, rows: number) {
  return {
    type: 'visual',
    component: 'table',
    title: 'Comparatif',
    columns: Array.from({ length: columns }, (_, index) => `Colonne ${index}`),
    rows: Array.from({ length: rows }, (_, row) =>
      Array.from({ length: columns }, (_, col) => `cellule ${row}-${col}`),
    ),
  };
}

describe('visuals — protocole partagé valide', () => {
  it('valide et normalise une carte et un groupe de cartes', () => {
    const result = parseVisual({
      type: 'visual',
      component: 'cards',
      title: '  Points clés  ',
      cards: [
        {
          title: '  Architecture  ',
          body: '  Un serveur Hono et SQLite.  ',
          tone: 'info',
        },
        { title: 'Tests', body: '1506 tests verts.' },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.visual.component).toBe('cards');
    if (result.visual.component !== 'cards') return;
    expect(result.visual.title).toBe('Points clés');
    expect(result.visual.cards).toHaveLength(2);
    expect(result.visual.cards[0]).toEqual({
      title: 'Architecture',
      body: 'Un serveur Hono et SQLite.',
      tone: 'info',
    });
    expect(result.visual.cards[1].tone).toBeUndefined();
  });

  it('valide un diagramme avec nœuds et connexions', () => {
    const result = parseVisual({
      type: 'visual',
      component: 'diagram',
      title: 'Flux de données',
      nodes: [
        {
          id: 'client',
          label: 'Client React',
          description: 'Interface web',
          kind: 'actor',
        },
        {
          id: 'api',
          label: 'API Hono',
          description: 'REST + SSE',
          kind: 'service',
        },
      ],
      connections: [['client', 'api']],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.visual.component).toBe('diagram');
    if (result.visual.component !== 'diagram') return;
    expect(result.visual.nodes).toHaveLength(2);
    expect(result.visual.connections).toEqual([['client', 'api']]);
  });

  it('valide un flux ordonné', () => {
    const result = parseVisual({
      type: 'visual',
      component: 'flow',
      title: 'Parcours',
      steps: [
        { label: 'Connexion', description: 'Compte + session', status: 'done' },
        { label: 'Question', description: 'Message utilisateur' },
        { label: 'Réponse', status: 'active' },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.visual.component).toBe('flow');
    if (result.visual.component !== 'flow') return;
    expect(result.visual.steps.map((step) => step.label)).toEqual([
      'Connexion',
      'Question',
      'Réponse',
    ]);
  });

  it('valide les graphiques bar/line/donut/pie', () => {
    for (const chartType of ['bar', 'line', 'donut', 'pie'] as const) {
      const result = parseVisual({
        type: 'visual',
        component: 'chart',
        title: 'Répartition',
        chartType,
        labels: ['Janvier', 'Février'],
        series:
          chartType === 'donut' || chartType === 'pie'
            ? [{ name: 'Part', values: [12, 8], tone: 'success' }]
            : [
                { name: 'Entrées', values: [12, 18] },
                { name: 'Sorties', values: [8, 10], tone: 'warning' },
              ],
      });
      expect(result.ok, chartType).toBe(true);
    }
  });

  it('valide un tableau borné aux colonnes et lignes', () => {
    const result = parseVisual({
      type: 'visual',
      component: 'table',
      title: 'Options',
      columns: ['Option', 'Coût'],
      rows: [
        ['SQLite', '0'],
        ['Postgres', '€'],
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.visual.component).toBe('table');
    if (result.visual.component !== 'table') return;
    expect(result.visual.columns).toEqual(['Option', 'Coût']);
    expect(result.visual.rows).toEqual([
      ['SQLite', '0'],
      ['Postgres', '€'],
    ]);
  });

  it('parse un bloc JSON brut ou clôturé leo-visual/json', () => {
    const payload = JSON.stringify({
      type: 'visual',
      component: 'cards',
      cards: [{ title: 'Un fait' }],
    });
    expect(parseVisualBlock(payload).ok).toBe(true);
    expect(parseVisualBlock('```leo-visual\n' + payload + '\n```').ok).toBe(
      true,
    );
    expect(parseVisualBlock('```json\n' + payload + '\n```').ok).toBe(true);
    expect(parseVisualBlock('   ' + payload + '   ').ok).toBe(true);
  });
});

describe('visuals — rejets et fallback sûr', () => {
  it('rejette JSON invalide, vide, type ou composant inconnu', () => {
    expect(parseVisualBlock('').ok).toBe(false);
    expect(parseVisualBlock('   ').ok).toBe(false);
    expect(parseVisualBlock('{invalide').ok).toBe(false);
    expect(parseVisualBlock('```leo-visual\n{pas du json}\n```').ok).toBe(
      false,
    );
    expect(parseVisual(null).ok).toBe(false);
    expect(parseVisual('texte').ok).toBe(false);
    expect(parseVisual({}).ok).toBe(false);
    expect(
      parseVisual({ type: 'image', component: 'cards', cards: [] }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'mermaid',
        code: 'graph TD; A-->B',
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'cards',
        cards: [{ title: 'OK' }],
        extra: 'interdit',
      }).ok,
    ).toBe(false);
  });

  it('rejette en temps borné un libellé géant piégé (ReDoS)', () => {
    const started = Date.now();
    const result = parseVisual({
      type: 'visual',
      component: 'cards',
      cards: [{ title: '<a'.repeat(40_000) }],
    });
    expect(result.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('accepte les retours à la ligne et refuse les valeurs extrêmes', () => {
    expect(
      parseVisual({
        type: 'visual',
        component: 'cards',
        cards: [{ title: 'Notes', body: 'Ligne 1\nLigne 2' }],
      }).ok,
    ).toBe(true);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        title: 'Extrêmes',
        chartType: 'bar',
        labels: ['A', 'B'],
        series: [{ name: 'S', values: [1e308, -1e308] }],
      }).ok,
    ).toBe(false);
  });

  it('retourne un message d’erreur lisible en fallback', () => {
    const invalid = parseVisualBlock('{"type":"visual"');
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(typeof invalid.error).toBe('string');
    expect(invalid.error.length).toBeGreaterThan(0);
    const unknown = parseVisual({
      type: 'visual',
      component: 'unknown',
    });
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.error).toMatch(/invalide|inconnu|composant/i);
  });

  it('rejette les champs HTML/JS/SVG/lien injection', () => {
    const payloads = [
      { title: '<script>alert(1)</script>' },
      { title: '<svg onload="alert(1)"></svg>' },
      { title: '<img src=x onerror=alert(1)>' },
      { title: '<a href="https://evil.example">clic</a>' },
      { title: 'javascript:alert(1)' },
      { title: 'data:text/html,<script>alert(1)</script>' },
      { title: 'texte onerror=alert(1)' },
    ];
    for (const extra of payloads) {
      expect(
        parseVisual({
          type: 'visual',
          component: 'cards',
          cards: [extra],
        }).ok,
        JSON.stringify(extra),
      ).toBe(false);
    }
    for (const field of [
      { html: '<b>x</b>' },
      { href: 'https://evil.example' },
      { onclick: 'alert(1)' },
      { svg: '<svg></svg>' },
    ]) {
      expect(
        parseVisual({
          type: 'visual',
          component: 'cards',
          cards: [{ title: 'Titre' }],
          ...field,
        }).ok,
      ).toBe(false);
      expect(
        parseVisual({
          type: 'visual',
          component: 'diagram',
          nodes: [{ id: 'a', label: 'A', ...field }],
          connections: [],
        }).ok,
      ).toBe(false);
    }
  });

  it('rejette HTML/JS dans les labels, cellules et titres de tous les composants', () => {
    const unsafe = '<script>alert(1)</script>';
    expect(
      parseVisual({
        type: 'visual',
        component: 'diagram',
        nodes: [{ id: 'a', label: unsafe }],
        connections: [],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'flow',
        steps: [{ label: 'Étape', description: '<svg onload=alert(1)>' }],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'bar',
        labels: ['<a href="javascript:alert(1)">x</a>'],
        series: [{ name: 'Série', values: [1] }],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'table',
        columns: ['Colonne'],
        rows: [['javascript:alert(1)']],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'cards',
        title: '<b>Titre</b>',
        cards: [{ title: 'OK' }],
      }).ok,
    ).toBe(false);
  });

  it('accepte les textes français ordinaires, accents, apostrophes et emojis', () => {
    const result = parseVisual({
      type: 'visual',
      component: 'cards',
      title: 'Bilan 2026 — c’est prêt ✅',
      cards: [
        {
          title: 'L’Espace « Atelier »',
          body: 'Un fait avec 12 éléments, des accents (éàçù) et un < signe isolé.',
        },
      ],
    });
    expect(result.ok).toBe(true);
  });
});

describe('visuals — limites dures et intégrité référentielle', () => {
  it('borne les cartes, étapes, séries et points de graphique', () => {
    expect(
      parseVisual({
        type: 'visual',
        component: 'cards',
        cards: Array.from({ length: VISUAL_MAX_CARDS }, (_, index) => ({
          title: `Carte ${index}`,
        })),
      }).ok,
    ).toBe(true);
    expect(
      parseVisual({
        type: 'visual',
        component: 'cards',
        cards: Array.from({ length: VISUAL_MAX_CARDS + 1 }, (_, index) => ({
          title: `Carte ${index}`,
        })),
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'flow',
        steps: Array.from({ length: VISUAL_MAX_FLOW_STEPS }, (_, index) => ({
          label: `Étape ${index}`,
        })),
      }).ok,
    ).toBe(true);
    expect(
      parseVisual({
        type: 'visual',
        component: 'flow',
        steps: Array.from(
          { length: VISUAL_MAX_FLOW_STEPS + 1 },
          (_, index) => ({ label: `Étape ${index}` }),
        ),
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'line',
        labels: Array.from(
          { length: VISUAL_MAX_CHART_POINTS },
          (_, index) => `L${index}`,
        ),
        series: [
          {
            name: 'Série',
            values: Array.from(
              { length: VISUAL_MAX_CHART_POINTS },
              (_, index) => index,
            ),
          },
        ],
      }).ok,
    ).toBe(true);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'line',
        labels: Array.from(
          { length: VISUAL_MAX_CHART_POINTS + 1 },
          (_, index) => `L${index}`,
        ),
        series: [
          {
            name: 'Série',
            values: Array.from(
              { length: VISUAL_MAX_CHART_POINTS + 1 },
              (_, index) => index,
            ),
          },
        ],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'bar',
        labels: ['A'],
        series: Array.from({ length: VISUAL_MAX_SERIES }, (_, index) => ({
          name: `S${index}`,
          values: [1],
        })),
      }).ok,
    ).toBe(true);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'bar',
        labels: ['A'],
        series: Array.from({ length: VISUAL_MAX_SERIES + 1 }, (_, index) => ({
          name: `S${index}`,
          values: [1],
        })),
      }).ok,
    ).toBe(false);
  });

  it('borne les diagrammes : nœuds, connexions et labels', () => {
    expect(parseVisual(diagramWith(VISUAL_MAX_NODES, 0)).ok).toBe(true);
    expect(parseVisual(diagramWith(VISUAL_MAX_NODES + 1, 0)).ok).toBe(false);
    expect(parseVisual(diagramWith(12, VISUAL_MAX_CONNECTIONS)).ok).toBe(true);
    expect(parseVisual(diagramWith(12, VISUAL_MAX_CONNECTIONS + 1)).ok).toBe(
      false,
    );
    expect(
      parseVisual({
        type: 'visual',
        component: 'diagram',
        nodes: [{ id: 'a', label: 'x'.repeat(VISUAL_MAX_LABEL_CHARS + 1) }],
        connections: [],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'flow',
        steps: [{ label: 'x'.repeat(VISUAL_MAX_LABEL_CHARS + 1) }],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'cards',
        cards: [{ title: 'x'.repeat(VISUAL_MAX_LABEL_CHARS + 1) }],
      }).ok,
    ).toBe(false);
  });

  it('rejette les identifiants invalides, doublons et connexions incohérentes', () => {
    const baseNodes = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ];
    expect(
      parseVisual({
        type: 'visual',
        component: 'diagram',
        nodes: [...baseNodes, { id: 'a', label: 'Doublon' }],
        connections: [],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'diagram',
        nodes: [{ id: 'a b', label: 'A' }],
        connections: [],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'diagram',
        nodes: [{ id: '<script>', label: 'A' }],
        connections: [],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'diagram',
        nodes: baseNodes,
        connections: [['a', 'inconnu']],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'diagram',
        nodes: baseNodes,
        connections: [['a', 'a']],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'diagram',
        nodes: baseNodes,
        connections: [
          ['a', 'b'],
          ['a', 'b'],
        ],
      }).ok,
    ).toBe(false);
  });

  it('borne les tableaux : colonnes, lignes, cellules et longueur cohérente', () => {
    expect(parseVisual(table(VISUAL_MAX_COLUMNS, 0)).ok).toBe(true);
    expect(parseVisual(table(VISUAL_MAX_COLUMNS + 1, 0)).ok).toBe(false);
    expect(parseVisual(table(2, VISUAL_MAX_ROWS)).ok).toBe(true);
    expect(parseVisual(table(2, VISUAL_MAX_ROWS + 1)).ok).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'table',
        columns: ['A', 'B'],
        rows: [['une seule cellule']],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'table',
        columns: ['A'],
        rows: [['x'.repeat(VISUAL_MAX_LABEL_CHARS + 1)]],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'table',
        columns: ['A'],
        rows: [],
      }).ok,
    ).toBe(true);
  });

  it('rejette les nombres non finis, longueurs incohérentes et couleurs hors allowlist', () => {
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'bar',
        labels: ['A', 'B'],
        series: [{ name: 'S', values: [1, Number.NaN] }],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'bar',
        labels: ['A', 'B'],
        series: [{ name: 'S', values: [1, Number.POSITIVE_INFINITY] }],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'bar',
        labels: ['A', 'B'],
        series: [{ name: 'S', values: [1] }],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'bar',
        labels: ['A', 'B'],
        series: [
          { name: 'S1', values: [1, 2] },
          { name: 'S2', values: [3, 4] },
        ],
      }).ok,
    ).toBe(true);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'pie',
        labels: ['A', 'B'],
        series: [
          { name: 'S1', values: [1, 2] },
          { name: 'S2', values: [3, 4] },
        ],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'donut',
        labels: ['A', 'B'],
        series: [{ name: 'S1', values: [1, -2] }],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'chart',
        chartType: 'bar',
        labels: ['A'],
        series: [{ name: 'S', values: [1], tone: '#ff0000' }],
      }).ok,
    ).toBe(false);
    expect(
      parseVisual({
        type: 'visual',
        component: 'cards',
        cards: [{ title: 'Carte', tone: 'rgb(0,0,0)' }],
      }).ok,
    ).toBe(false);
  });
});
