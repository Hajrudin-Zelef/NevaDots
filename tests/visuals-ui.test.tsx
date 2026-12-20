import { Component, createElement, type ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CardsVisual,
  ChartVisual,
  DiagramVisual,
  FlowVisual,
  TableVisual,
} from '../src/shared/visuals';
import {
  VisualErrorBoundary,
  VisualRenderer,
} from '../src/client/VisualRenderer';
import { VisualCard } from '../src/client/VisualCard';
import { DiagramRenderer } from '../src/client/DiagramRenderer';
import { FlowRenderer } from '../src/client/FlowRenderer';
import { ChartRenderer } from '../src/client/ChartRenderer';
import { TableRenderer } from '../src/client/TableRenderer';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const roots: ReactTestRenderer[] = [];
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop()!;
    await act(async () => {
      root.unmount();
    });
  }
  vi.restoreAllMocks();
});

async function render(element: ReactElement) {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(element);
  });
  roots.push(root);
  return root;
}

function count(root: ReactTestRenderer, type: string): number {
  return root.root.findAll((node) => node.type === type).length;
}

function textOf(root: ReactTestRenderer): string {
  const walk = (node: unknown): string => {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number')
      return String(node);
    if (Array.isArray(node)) return node.map(walk).join(' ');
    if (typeof node === 'object') {
      const value = node as {
        children?: unknown;
        props?: Record<string, unknown>;
      };
      return [
        walk(value.children),
        typeof value.props?.title === 'string' ? value.props.title : '',
        typeof value.props?.['aria-label'] === 'string'
          ? value.props['aria-label']
          : '',
      ].join(' ');
    }
    return '';
  };
  const json = root.toJSON();
  return Array.isArray(json)
    ? json.map(walk).join(' ')
    : json
      ? walk(json)
      : '';
}

function assertSafeTree(root: ReactTestRenderer) {
  expect(
    root.root.findAll(
      (node) => node.props?.dangerouslySetInnerHTML !== undefined,
    ),
  ).toHaveLength(0);
  expect(count(root, 'script')).toBe(0);
  expect(count(root, 'img')).toBe(0);
  expect(count(root, 'iframe')).toBe(0);
  expect(count(root, 'a')).toBe(0);
  expect(count(root, 'foreignObject')).toBe(0);
  const serialized = JSON.stringify(root.toJSON());
  expect(serialized).not.toContain('NaN');
  expect(serialized).not.toContain('Infinity');
}

const cardsVisual: CardsVisual = {
  type: 'visual',
  component: 'cards',
  title: 'Points clés',
  cards: [
    {
      title: 'Architecture',
      body: 'Serveur Hono et SQLite.',
      tone: 'info',
    },
    { title: 'Tests', body: '1522 tests verts.' },
  ],
};

const diagramVisual: DiagramVisual = {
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
    {
      id: 'db',
      label: 'SQLite',
      description: 'Stockage local',
      kind: 'data',
    },
  ],
  connections: [
    ['client', 'api'],
    ['api', 'db'],
  ],
};

const flowVisual: FlowVisual = {
  type: 'visual',
  component: 'flow',
  title: 'Parcours',
  steps: [
    { label: 'Connexion', description: 'Compte + session', status: 'done' },
    { label: 'Question', description: 'Message utilisateur' },
    { label: 'Réponse', status: 'active' },
  ],
};

const tableVisual: TableVisual = {
  type: 'visual',
  component: 'table',
  title: 'Options',
  columns: ['Option', 'Coût'],
  rows: [
    ['SQLite', '0'],
    ['Postgres', '€'],
  ],
};

describe('T12.2 — VisualCard et TableRenderer', () => {
  it('VisualCard rend le titre, les cartes, les tons et une liste accessible', async () => {
    const root = await render(
      createElement(VisualCard, { visual: cardsVisual }),
    );
    const text = textOf(root);
    expect(text).toContain('Points clés');
    expect(text).toContain('Architecture');
    expect(text).toContain('Serveur Hono et SQLite.');
    expect(text).toContain('Tests');
    expect(count(root, 'li')).toBe(2);
    const items = root.root.findAll((node) => node.type === 'li');
    expect(items[0].props.className).toContain('tone-info');
    expect(items[1].props.className).toContain('tone-neutral');
    assertSafeTree(root);
  });

  it('TableRenderer rend une table sémantique, des en-têtes et des cellules', async () => {
    const root = await render(
      createElement(TableRenderer, { visual: tableVisual }),
    );
    const text = textOf(root);
    expect(text).toContain('Options');
    expect(text).toContain('SQLite');
    expect(text).toContain('Postgres');
    expect(count(root, 'table')).toBe(1);
    expect(count(root, 'th')).toBe(2);
    expect(count(root, 'td')).toBe(4);
    const headers = root.root.findAll((node) => node.type === 'th');
    expect(headers.every((node) => node.props.scope === 'col')).toBe(true);
    assertSafeTree(root);
  });

  it('TableRenderer gère un tableau sans lignes', async () => {
    const root = await render(
      createElement(TableRenderer, {
        visual: { ...tableVisual, rows: [] },
      }),
    );
    expect(textOf(root)).toContain('Aucune ligne');
    expect(count(root, 'th')).toBe(2);
    expect(count(root, 'td')).toBe(0);
  });
});

describe('T12.2 — DiagramRenderer SVG contrôlé', () => {
  it('rend un SVG avec nœuds, connexions, classes de kind et équivalent texte accessible', async () => {
    const root = await render(
      createElement(DiagramRenderer, { visual: diagramVisual }),
    );
    const text = textOf(root);
    expect(text).toContain('Flux de données');
    expect(text).toContain('Client React');
    expect(text).toContain('API Hono');
    expect(text).toContain('SQLite');
    expect(count(root, 'svg')).toBe(1);
    expect(count(root, 'line')).toBe(2);
    const rects = root.root.findAll(
      (node) => node.type === 'rect' && node.props.className,
    );
    expect(rects).toHaveLength(3);
    expect(
      rects.some((node) => String(node.props.className).includes('kind-actor')),
    ).toBe(true);
    expect(
      rects.some((node) =>
        String(node.props.className).includes('kind-service'),
      ),
    ).toBe(true);
    expect(
      rects.some((node) => String(node.props.className).includes('kind-data')),
    ).toBe(true);
    const svg = root.root.findAll((node) => node.type === 'svg')[0];
    expect(svg.props.role).toBe('img');
    expect(String(svg.props['aria-label'])).toContain('Flux de données');
    expect(text).toContain('Client React');
    expect(text).toContain('API Hono');
    const hidden = root.root.findAll(
      (node) =>
        node.type === 'ul' && String(node.props.className).includes('sr-only'),
    );
    expect(hidden.length).toBe(1);
    assertSafeTree(root);
  });

  it('gère 30 nœuds sans dépasser les limites ni casser la géométrie', async () => {
    const large: DiagramVisual = {
      type: 'visual',
      component: 'diagram',
      title: 'Grand graphe',
      nodes: Array.from({ length: 30 }, (_, index) => ({
        id: `n${index}`,
        label: `Nœud ${index}`,
      })),
      connections: Array.from({ length: 29 }, (_, index) => [
        `n${index}`,
        `n${index + 1}`,
      ]),
    };
    const root = await render(
      createElement(DiagramRenderer, { visual: large }),
    );
    expect(count(root, 'svg')).toBe(1);
    expect(
      root.root.findAll((node) => node.type === 'rect' && node.props.className),
    ).toHaveLength(30);
    expect(count(root, 'line')).toBe(29);
    assertSafeTree(root);
  });
});

describe('T12.2 — FlowRenderer', () => {
  it('rend une liste ordonnée d’étapes avec descriptions et statuts', async () => {
    const root = await render(
      createElement(FlowRenderer, { visual: flowVisual }),
    );
    const text = textOf(root);
    expect(text).toContain('Parcours');
    expect(text).toContain('Connexion');
    expect(text).toContain('Compte + session');
    expect(text).toContain('Réponse');
    expect(count(root, 'ol')).toBe(1);
    const items = root.root.findAll((node) => node.type === 'li');
    expect(items).toHaveLength(3);
    expect(String(items[0].props.className)).toContain('status-done');
    expect(String(items[1].props.className)).toContain('status-pending');
    expect(String(items[2].props.className)).toContain('status-active');
    assertSafeTree(root);
  });
});

describe('T12.2 — ChartRenderer SVG contrôlé', () => {
  const barVisual: ChartVisual = {
    type: 'visual',
    component: 'chart',
    title: 'Débit',
    chartType: 'bar',
    labels: ['Janvier', 'Février'],
    series: [
      { name: 'Entrées', values: [12, 18] },
      { name: 'Sorties', values: [8, 10], tone: 'warning' },
    ],
  };

  it('rend un graphique en barres avec légende, tons et tableau accessible', async () => {
    const root = await render(
      createElement(ChartRenderer, { visual: barVisual }),
    );
    const text = textOf(root);
    expect(text).toContain('Débit');
    expect(text).toContain('Entrées');
    expect(text).toContain('Sorties');
    expect(text).toContain('Janvier');
    expect(text).toContain('18');
    expect(count(root, 'svg')).toBe(1);
    expect(count(root, 'rect')).toBe(4);
    expect(count(root, 'table')).toBe(1);
    const legend = root.root.findAll(
      (node) =>
        node.type === 'ul' &&
        String(node.props.className).includes('visual-legend'),
    );
    expect(legend.length).toBe(1);
    expect(
      root.root
        .findAll((node) => node.type === 'rect')
        .some((node) => String(node.props.className).includes('tone-warning')),
    ).toBe(true);
    assertSafeTree(root);
  });

  it('rend un graphique en lignes avec points et gère un seul point', async () => {
    const line: ChartVisual = {
      type: 'visual',
      component: 'chart',
      title: 'Tendance',
      chartType: 'line',
      labels: ['Lun', 'Mar', 'Mer'],
      series: [{ name: 'Visites', values: [10, 15, 12], tone: 'success' }],
    };
    const root = await render(createElement(ChartRenderer, { visual: line }));
    expect(count(root, 'svg')).toBe(1);
    expect(count(root, 'polyline')).toBe(1);
    expect(count(root, 'circle')).toBe(3);
    assertSafeTree(root);

    const single = await render(
      createElement(ChartRenderer, {
        visual: {
          ...line,
          labels: ['Lun'],
          series: [{ name: 'Visites', values: [5] }],
        },
      }),
    );
    expect(count(single, 'circle')).toBe(1);
    assertSafeTree(single);
  });

  it('rend un graphique en donut et en camembert sans NaN ni division par zéro', async () => {
    const donut: ChartVisual = {
      type: 'visual',
      component: 'chart',
      title: 'Répartition',
      chartType: 'donut',
      labels: ['A', 'B'],
      series: [{ name: 'Parts', values: [3, 1], tone: 'info' }],
    };
    const root = await render(createElement(ChartRenderer, { visual: donut }));
    expect(count(root, 'svg')).toBe(1);
    expect(
      root.root.findAll((node) =>
        String(node.props.className ?? '').includes('visual-slice'),
      ).length,
    ).toBe(2);
    expect(count(root, 'table')).toBe(1);
    assertSafeTree(root);

    const pie: ChartVisual = { ...donut, chartType: 'pie' };
    const pieRoot = await render(createElement(ChartRenderer, { visual: pie }));
    expect(count(pieRoot, 'svg')).toBe(1);
    expect(
      pieRoot.root.findAll((node) =>
        String(node.props.className ?? '').includes('visual-slice'),
      ).length,
    ).toBe(2);
    assertSafeTree(pieRoot);

    const singlePie = await render(
      createElement(ChartRenderer, {
        visual: {
          ...pie,
          labels: ['Tout'],
          series: [{ name: 'Parts', values: [5] }],
        },
      }),
    );
    expect(count(singlePie, 'svg')).toBe(1);
    assertSafeTree(singlePie);

    const empty = await render(
      createElement(ChartRenderer, {
        visual: {
          ...donut,
          labels: ['A', 'B'],
          series: [{ name: 'Parts', values: [0, 0] }],
        },
      }),
    );
    expect(textOf(empty)).toContain('Aucune donnée');
    assertSafeTree(empty);
  });

  it('gère les valeurs négatives et nulles d’un graphique en barres', async () => {
    const root = await render(
      createElement(ChartRenderer, {
        visual: {
          ...barVisual,
          labels: ['A', 'B', 'C'],
          series: [{ name: 'Delta', values: [-5, 0, 10] }],
        },
      }),
    );
    expect(count(root, 'rect')).toBe(3);
    assertSafeTree(root);
  });
});

describe('T12.2 — VisualRenderer : routage, validation et fallback', () => {
  it('route chaque composant valide vers son renderer', async () => {
    const cases: Array<[unknown, string]> = [
      [cardsVisual, 'Points clés'],
      [diagramVisual, 'Flux de données'],
      [flowVisual, 'Parcours'],
      [
        {
          type: 'visual',
          component: 'chart',
          chartType: 'bar',
          labels: ['A'],
          series: [{ name: 'S', values: [1] }],
        },
        'S',
      ],
      [tableVisual, 'Options'],
    ];
    for (const [visual, expected] of cases) {
      const root = await render(
        createElement(VisualRenderer, { code: JSON.stringify(visual) }),
      );
      expect(textOf(root)).toContain(expected);
      assertSafeTree(root);
    }
  });

  it('affiche un fallback texte lisible pour JSON invalide, composant inconnu ou limites violées', async () => {
    for (const code of [
      '{invalide',
      '{"type":"visual","component":"inconnu"}',
      JSON.stringify({
        ...diagramVisual,
        nodes: [{ id: 'a', label: '<script>alert(1)</script>' }],
        connections: [],
      }),
    ]) {
      const root = await render(createElement(VisualRenderer, { code }));
      const text = textOf(root);
      expect(text).toContain('Visuel invalide');
      expect(text).toContain(code.slice(0, 12));
      assertSafeTree(root);
    }
  });

  it('n’exécute jamais le HTML/SVG/JS présent dans le code modèle', async () => {
    const code =
      '{"type":"visual","component":"cards","cards":[{"title":"<img src=x onerror=alert(1)>"}]}';
    const root = await render(createElement(VisualRenderer, { code }));
    expect(textOf(root)).toContain('Visuel invalide');
    expect(count(root, 'img')).toBe(0);
    expect(count(root, 'script')).toBe(0);
    assertSafeTree(root);
  });

  it('accepte un objet visual déjà validé et un bloc clôturé leo-visual', async () => {
    const direct = await render(
      createElement(VisualRenderer, { visual: cardsVisual }),
    );
    expect(textOf(direct)).toContain('Points clés');

    const fenced = await render(
      createElement(VisualRenderer, {
        code: '```leo-visual\n' + JSON.stringify(tableVisual) + '\n```',
      }),
    );
    expect(textOf(fenced)).toContain('Options');
    expect(count(fenced, 'table')).toBe(1);
  });

  it('capture une exception de rendu sans casser la bulle', async () => {
    class Boom extends Component {
      render(): ReactElement {
        throw new Error('boom visuel');
      }
    }
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = await render(
      createElement(
        VisualErrorBoundary,
        {
          fallback: createElement(
            'p',
            { className: 'visual-fallback-note' },
            'Visuel invalide — rendu impossible.',
          ),
        },
        createElement(Boom),
      ),
    );
    expect(textOf(root)).toContain('Visuel invalide');
    assertSafeTree(root);
  });
});
