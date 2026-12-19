import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { splitStableBlocks } from '../src/client/streaming-markdown';
import { StreamingMarkdown } from '../src/client/ChatTranscript';

describe('Markdown progressif (lot 2)', () => {
  it('sépare les blocs terminés du bloc en cours', () => {
    expect(splitStableBlocks('# Titre\n\nUn paragraphe\n\nEn cours')).toEqual({
      stable: ['# Titre', 'Un paragraphe'],
      tail: 'En cours',
    });
    expect(splitStableBlocks('')).toEqual({ stable: [], tail: '' });
  });

  it('garde un bloc de code ouvert entier, lignes vides comprises', () => {
    const text = 'Avant\n\n```ts\nconst a = 1;\n\nconst b = 2;';
    expect(splitStableBlocks(text)).toEqual({
      stable: ['Avant'],
      tail: '```ts\nconst a = 1;\n\nconst b = 2;',
    });
    const closed = `${text}\n\`\`\`\n\nAprès`;
    expect(splitStableBlocks(closed).stable).toHaveLength(2);
    expect(splitStableBlocks(closed).tail).toBe('Après');
  });

  it('rend le Markdown pendant le streaming, plus de texte brut', () => {
    const html = renderToStaticMarkup(
      <StreamingMarkdown content={'**Gras**\n\n- un\n- deux'} streaming />,
    );
    expect(html).toContain('stream-md');
    expect(html).toContain('<strong>Gras</strong>');
    expect(html).toContain('<li>un</li>');
    expect(html).not.toContain('**');
  });
});
