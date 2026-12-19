import { describe, expect, it } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Message } from '@ag-ui/core';
import {
  activeStep,
  pickThinkingWord,
  thinkingFamilyForStep,
  THINKING_WORDS,
} from '../src/client/thinking-words';
import { foldText } from '../src/client/FoldedOutput';
import { producedFilesByMessage } from '../src/client/produced-files';
import { ChatTranscript } from '../src/client/ChatTranscript';
import {
  archiveFilename,
  buildTarGz,
  sanitizeArchivePath,
} from '../src/server/generate-file';
import type { AgentStep } from '../src/client/useAgentSteps';

const step = (partial: Partial<AgentStep> & { id: string }): AgentStep => ({
  label: 'Étape',
  status: 'running',
  ...partial,
});

describe('spinner à mots', () => {
  it('compte exactement 50 mots, tous distincts', () => {
    const all = Object.values(THINKING_WORDS).flat();
    expect(all).toHaveLength(50);
    expect(new Set(all).size).toBe(50);
  });

  it('choisit la famille selon l’outil en cours', () => {
    expect(thinkingFamilyForStep(undefined)).toBe('think');
    expect(
      thinkingFamilyForStep(step({ id: 'a', toolName: 'computer_exec' })),
    ).toBe('shell');
    expect(
      thinkingFamilyForStep(
        step({ id: 'b', toolName: 'computer_files_write' }),
      ),
    ).toBe('code');
    expect(
      thinkingFamilyForStep(step({ id: 'c', toolName: 'computer_files_read' })),
    ).toBe('files');
    expect(
      thinkingFamilyForStep(step({ id: 'd', toolName: 'search_web' })),
    ).toBe('search');
    expect(
      thinkingFamilyForStep(step({ id: 'e', toolName: 'computer_navigate' })),
    ).toBe('browser');
    expect(
      activeStep([
        step({ id: 'x', toolName: 'search_web', status: 'done' }),
        step({ id: 'y', toolName: 'computer_exec' }),
      ])?.id,
    ).toBe('y');
  });

  it('ne tire jamais deux fois de suite le même mot', () => {
    let previous: string | undefined;
    for (let i = 0; i < 200; i++) {
      const word = pickThinkingWord('shell', previous);
      expect(word).not.toBe(previous);
      expect(THINKING_WORDS.shell).toContain(word);
      previous = word;
    }
  });

  it('un seul signal : plus de « is thinking », la ligne porte les mots', () => {
    const html = renderToStaticMarkup(
      <ChatTranscript
        messages={[{ id: 'q', role: 'user', content: 'Question' }]}
        calls={[]}
        running
        statusLabel="Travail en cours"
        statusKind="working"
      />,
    );
    expect(html).not.toContain('is thinking');
    expect(html).not.toContain('class="thinking"');
    expect(html).toContain('turn-status-word');
    expect(html).toContain(THINKING_WORDS.think[0]);
    // Libellé fixe pour les lecteurs d'écran.
    expect(html).toContain('Travail en cours');
  });
});

describe('Afficher plus', () => {
  it('replie à 20 lignes, par le début ou par la fin', () => {
    const text = Array.from({ length: 50 }, (_, i) => `l${i}`).join('\n');
    const head = foldText(text);
    expect(head.hidden).toBe(30);
    expect(head.shown.split('\n')[0]).toBe('l0');
    const tail = foldText(text, true);
    expect(tail.shown.split('\n').at(-1)).toBe('l49');
    expect(foldText('court').hidden).toBe(0);
  });
});

describe('fichiers envoyés dans le chat', () => {
  const id = '0b6f3c1e-1d2a-4f5b-9c8d-7e6f5a4b3c2d';
  const messages = [
    { id: 'q', role: 'user', content: 'Envoie le fichier' },
    {
      id: 'a',
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'generate_archive', arguments: '{}' },
        },
        {
          id: 'c2',
          type: 'function',
          function: { name: 'computer_exec', arguments: '{}' },
        },
      ],
    },
    {
      id: 't1',
      role: 'tool',
      toolCallId: 'c1',
      content: JSON.stringify({ id, name: 'fix.tar.gz', size: 2048 }),
    },
    {
      id: 't2',
      role: 'tool',
      toolCallId: 'c2',
      content: JSON.stringify({ id, name: 'pas-un-fichier', size: 1 }),
    },
    { id: 'b', role: 'assistant', content: 'Voici le fichier.' },
  ] as unknown as Message[];

  it('lit les fichiers dans les résultats d’outils, pas dans le texte', () => {
    const files = producedFilesByMessage(messages);
    expect(files.get('a')).toEqual([{ id, name: 'fix.tar.gz', size: 2048 }]);
    expect(files.has('b')).toBe(false);
  });

  it('ignore un identifiant qui n’est pas une pièce jointe', () => {
    const bad = messages.map((message) =>
      message.id === 't1'
        ? {
            ...message,
            content: JSON.stringify({ id: '../../etc', name: 'x', size: 1 }),
          }
        : message,
    ) as Message[];
    expect(producedFilesByMessage(bad).size).toBe(0);
  });

  it('rend la carte avec le lien de téléchargement', () => {
    const html = renderToStaticMarkup(
      <ChatTranscript messages={messages} calls={[]} />,
    );
    expect(html).toContain('produced-file');
    expect(html).toContain('fix.tar.gz');
    expect(html).toContain(`/api/attachments/${id}/content?download=1`);
  });
});

describe('generate_archive', () => {
  it('produit un tar.gz ustar lisible', () => {
    const buffer = buildTarGz(
      [
        { path: 'src/a.ts', content: 'export const a = 1;\n' },
        { path: 'README.md', content: '# Titre\n' },
      ],
      0,
    );
    const tar = gunzipSync(buffer);
    expect(tar.length % 512).toBe(0);
    expect(tar.subarray(0, 8).toString()).toBe('src/a.ts');
    expect(tar.subarray(257, 262).toString()).toBe('ustar');
    expect(tar.subarray(512, 532).toString()).toBe('export const a = 1;\n');
    expect(tar.subarray(1024, 1033).toString()).toBe('README.md');
    // Somme de contrôle valide.
    const header = Buffer.from(tar.subarray(0, 512));
    const stored = parseInt(header.subarray(148, 154).toString(), 8);
    header.fill(0x20, 148, 156);
    expect([...header].reduce((sum, byte) => sum + byte, 0)).toBe(stored);
  });

  it('refuse les chemins dangereux et les doublons', () => {
    expect(sanitizeArchivePath('../x')).toBeNull();
    expect(sanitizeArchivePath('/etc/passwd')).toBeNull();
    expect(sanitizeArchivePath('a//b')).toBeNull();
    expect(sanitizeArchivePath('C:/x')).toBeNull();
    expect(sanitizeArchivePath('src\\a.ts')).toBe('src/a.ts');
    expect(() =>
      buildTarGz([
        { path: 'a', content: '1' },
        { path: 'a', content: '2' },
      ]),
    ).toThrow(/double/);
    expect(() => buildTarGz([])).toThrow(/vide/);
  });

  it('nomme toujours l’archive en .tar.gz', () => {
    expect(archiveFilename('fix-v1.tar.gz')).toBe('fix-v1.tar.gz');
    expect(archiveFilename('fix v1')).toBe('fix_v1.tar.gz');
    expect(archiveFilename('')).toBe('fichiers.tar.gz');
  });
});
