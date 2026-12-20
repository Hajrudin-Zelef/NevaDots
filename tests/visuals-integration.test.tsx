import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ChatTranscript,
  StreamingMarkdown,
} from '../src/client/ChatTranscript';
import { splitPendingVisualFence } from '../src/client/streaming-markdown';
import type { Message } from '@ag-ui/core';

const visualCard = {
  type: 'visual',
  component: 'cards',
  title: 'Points clés',
  cards: [{ title: 'SQLite', body: 'Stockage local.' }],
};

function transcript(content: string) {
  return renderToStaticMarkup(
    <ChatTranscript
      messages={
        [{ id: 'm1', role: 'assistant', content }] as unknown as Message[]
      }
      calls={[]}
    />,
  );
}

describe('T12.3 — markdown-components : bloc leo-visual', () => {
  it('rend un bloc leo-visual fermé avec VisualRenderer, sans carte de code ni JSON brut', () => {
    const content = `\`\`\`leo-visual\n${JSON.stringify(visualCard)}\n\`\`\``;
    const html = transcript(content);
    expect(html).toContain('visual-cards');
    expect(html).toContain('Points clés');
    expect(html).toContain('SQLite');
    expect(html).not.toContain('code-card');
    expect(html).not.toContain('&quot;type&quot;');
    expect(html).not.toContain('language-leo-visual');
  });

  it('conserve le rendu ordinaire des blocs de code non-visuels', () => {
    const html = transcript('```ts\nconst x = 1;\n```');
    expect(html).toContain('code-card');
    expect(html).toContain('language-ts');
    expect(html).not.toContain('visual-block');
  });

  it('affiche un fallback lisible et échappé pour un visuel invalide', () => {
    const content =
      '```leo-visual\n{"type":"visual","component":"cards","cards":[{"title":"<img src=x onerror=alert(1)>"}]}\n```';
    const html = transcript(content);
    expect(html).toContain('visual-fallback');
    expect(html).toContain('Visuel invalide');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('visual-cards');
    expect(html).not.toContain('code-card');
  });

  it('affiche un fallback lisible pour un JSON illisible', () => {
    const html = transcript('```leo-visual\n{pas du json\n```');
    expect(html).toContain('visual-fallback');
    expect(html).toContain('Visuel invalide');
    expect(html).toContain('{pas du json');
  });
});

describe('T12.3 — streaming-markdown : fence leo-visual ouverte', () => {
  it('ne signale rien quand il n’y a pas de fence visuelle ouverte', () => {
    expect(splitPendingVisualFence('Texte ordinaire')).toEqual({
      before: 'Texte ordinaire',
      pending: false,
    });
    expect(splitPendingVisualFence('')).toEqual({
      before: '',
      pending: false,
    });
    const closed =
      'Intro\n```leo-visual\n{"type":"visual","component":"cards"}\n```\nAprès';
    expect(splitPendingVisualFence(closed)).toEqual({
      before: closed,
      pending: false,
    });
  });

  it('isole le texte avant une fence visuelle ouverte, y compris sans newline final', () => {
    expect(
      splitPendingVisualFence('Intro\n\n```leo-visual\n{"type":"visual",'),
    ).toEqual({ before: 'Intro', pending: true });
    expect(splitPendingVisualFence('```leo-visual')).toEqual({
      before: '',
      pending: true,
    });
    expect(
      splitPendingVisualFence('Texte\n~~~leo-visual\n{"type":"visual"'),
    ).toEqual({ before: 'Texte', pending: true });
  });

  it('ne touche pas les fences de code ordinaires ouvertes', () => {
    const text = 'Intro\n```ts\nconst a = 1;';
    expect(splitPendingVisualFence(text)).toEqual({
      before: text,
      pending: false,
    });
  });

  it('détecte une seconde fence visuelle ouverte après une fence fermée', () => {
    const text =
      '```leo-visual\n{"type":"visual","component":"cards","cards":[{"title":"A"}]}\n```\n\nEncore\n```leo-visual\n{"type":';
    expect(splitPendingVisualFence(text)).toEqual({
      before:
        '```leo-visual\n{"type":"visual","component":"cards","cards":[{"title":"A"}]}\n```\n\nEncore',
      pending: true,
    });
  });
});

describe('T12.3 — StreamingMarkdown : placeholder sûr et fallback', () => {
  it('affiche un placeholder accessible pour une fence visuelle ouverte, jamais le JSON partiel', () => {
    const html = renderToStaticMarkup(
      <StreamingMarkdown
        content={'Intro\n\n```leo-visual\n{"type":"visual","component":"cards"'}
        streaming
      />,
    );
    expect(html).toContain('visual-stream-placeholder');
    expect(html).toContain('Préparation du visuel');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('<p>Intro</p>');
    expect(html).not.toContain('&quot;type&quot;');
    expect(html).not.toContain('component');
    expect(html).not.toContain('visual-cards');
    expect(html).not.toContain('code-card');
  });

  it('rend un bloc visuel fermé pendant le streaming et ne laisse aucun placeholder', () => {
    const content = `Intro\n\n\`\`\`leo-visual\n${JSON.stringify(visualCard)}\n\`\`\``;
    const html = renderToStaticMarkup(
      <StreamingMarkdown content={content} streaming />,
    );
    expect(html).toContain('visual-cards');
    expect(html).toContain('Points clés');
    expect(html).toContain('Intro');
    expect(html).not.toContain('visual-stream-placeholder');
  });

  it('conserve le comportement d’une fence de code ordinaire ouverte', () => {
    const html = renderToStaticMarkup(
      <StreamingMarkdown content={'```ts\nconst a = 1;'} streaming />,
    );
    expect(html).toContain('code-card');
    expect(html).not.toContain('visual-stream-placeholder');
  });

  it('retombe sur un fallback texte lisible si le flux s’interrompt avant la fermeture', () => {
    const html = renderToStaticMarkup(
      <StreamingMarkdown
        content={
          '```leo-visual\n{"type":"visual","component":"cards","cards":[{"title":"Partiel"}]'
        }
        streaming={false}
      />,
    );
    expect(html).toContain('Partiel');
    expect(html).toContain('Visuel invalide');
    expect(html).not.toContain('visual-stream-placeholder');
    expect(html).not.toContain('<img');
  });
});
