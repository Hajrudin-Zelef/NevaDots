import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MemoryProvenance,
  memorySourceLabel,
} from '../src/client/MemoryProvenance';

const base = {
  id: 'm1',
  userId: 'u1',
  text: 'Je préfère les réponses courtes.',
  createdAt: Date.UTC(2026, 11, 20, 12),
};

describe('MemoryProvenance', () => {
  it('nomme les types de provenance', () => {
    expect(memorySourceLabel('manual')).toBe('Saisie manuelle');
    expect(memorySourceLabel('explicit')).toBe('Déclaration utilisateur');
    expect(memorySourceLabel('extracted')).toBe('Extraction de tour');
    expect(memorySourceLabel(undefined)).toBe('Saisie manuelle');
  });

  it('affiche type, date, fil et message pour un fait extrait', () => {
    const html = renderToStaticMarkup(
      <MemoryProvenance
        memory={{
          ...base,
          source: 'extracted',
          origin: 'chat',
          threadId: 'thread-abcdef12',
          messageId: 'msg-98765432',
        }}
      />,
    );
    expect(html).toContain('Extraction de tour');
    expect(html).toMatch(/\d{2}\/\d{2}\/\d{4}/);
    expect(html).toContain('fil thread-a');
    expect(html).toContain('message msg-9876');
  });

  it('affiche une déclaration utilisateur et la saisie manuelle sans fil', () => {
    const explicit = renderToStaticMarkup(
      <MemoryProvenance
        memory={{
          ...base,
          source: 'explicit',
          origin: 'chat',
          threadId: 'thread-1',
          messageId: 'message-1',
        }}
      />,
    );
    expect(explicit).toContain('Déclaration utilisateur');
    expect(explicit).toContain('fil thread-1');
    const manual = renderToStaticMarkup(
      <MemoryProvenance
        memory={{ ...base, source: 'manual', origin: 'settings' }}
      />,
    );
    expect(manual).toContain('Saisie manuelle');
    expect(manual).not.toContain('fil ');
  });
});
