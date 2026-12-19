import { describe, expect, it } from 'vitest';
import type { Message } from '@ag-ui/core';
import { formatToolCallDetails } from '../src/shared/activity';
import {
  enrichStepFromTranscript,
  openTargetForStep,
  type AgentStep,
} from '../src/client/useAgentSteps';

function step(partial: Partial<AgentStep> & { id: string }): AgentStep {
  return { label: 'Étape', status: 'done', ...partial };
}

describe('formatToolCallDetails (vue dépliée)', () => {
  it('formate les arguments en lignes clé: valeur', () => {
    const details = formatToolCallDetails({
      service: 'gmail',
      method: 'GET',
      path: '/users/me/messages',
    })!;
    expect(details.args).toContain('service: gmail');
    expect(details.args).toContain('method: GET');
    expect(details.args).toContain('path: /users/me/messages');
    expect(details.result).toBe('');
  });

  it('ne montre jamais les secrets, même tronqués', () => {
    const details = formatToolCallDetails({
      token: 'ghp_secret',
      password: 'hunter2',
      apiKey: 'sk-xyz',
      service: 'github',
    })!;
    expect(details.args).toContain('service: github');
    expect(details.args).not.toContain('ghp_secret');
    expect(details.args).not.toContain('hunter2');
    expect(details.args).not.toContain('sk-xyz');
    expect(details.args).not.toMatch(/token|password|apiKey/);
  });

  it('tronque les longues valeurs d’arguments, garde le résultat entier jusqu’à 100 000 car.', () => {
    const details = formatToolCallDetails(
      { path: '/a/b', note: 'x'.repeat(5000) },
      'y'.repeat(9000),
    )!;
    expect(details.args).toContain('…');
    expect(details.args.length).toBeLessThan(1200);
    // Plus de coupe à 4000 : l'interface replie, la donnée reste entière.
    expect(details.result).toBe('y'.repeat(9000));
    const huge = formatToolCallDetails({}, 'z'.repeat(150_000))!;
    expect(huge.result).toContain('… (tronqué)');
    expect(huge.result.length).toBeLessThan(100_100);
  });

  it('sort le code écrit des arguments (coloration) avec son langage', () => {
    const details = formatToolCallDetails(
      { path: 'src/app.ts', content: 'const a = 1;\n'.repeat(400) },
      '{"ok":true}',
      'computer_files_write',
    )!;
    expect(details.args).toContain('path: src/app.ts');
    expect(details.args).not.toContain('const a');
    expect(details.code).toEqual({
      language: 'typescript',
      path: 'src/app.ts',
      text: 'const a = 1;\n'.repeat(400),
    });
  });

  it('shell : sortie lisible (stdout, stderr, code retour) lue par la fin', () => {
    const details = formatToolCallDetails(
      { command: 'npm test' },
      JSON.stringify({ stdout: 'ok 1\nok 2\n', stderr: 'warn', exitCode: 1 }),
      'computer_exec',
    )!;
    expect(details.tail).toBe(true);
    expect(details.result).toBe('ok 1\nok 2\n[stderr]\nwarn\n[code retour 1]');
    const long = formatToolCallDetails(
      { command: 'yes' },
      JSON.stringify({ stdout: `${'a'.repeat(120_000)}FIN`, exitCode: 0 }),
      'computer_exec',
    )!;
    expect(long.result.startsWith('… (')).toBe(true);
    expect(long.result).toContain('FIN');
  });

  it('rend null quand il n’y a rien à montrer', () => {
    expect(formatToolCallDetails({})).toBeNull();
    expect(formatToolCallDetails({ token: 'x' })).toBeNull();
  });
});

describe('openTargetForStep', () => {
  it('fichiers workspace et pages d’espace', () => {
    expect(
      openTargetForStep('computer_files_read', { path: 'notes.md' }),
    ).toEqual({ kind: 'computer-file', path: 'notes.md' });
    expect(
      openTargetForStep('computer_exec', { command: 'ls' }),
    ).toBeUndefined();
    expect(
      openTargetForStep('read_space_page', { id: 'p1', spaceId: 's1' }),
    ).toEqual({ kind: 'space-page', spaceId: 's1', id: 'p1' });
    expect(
      openTargetForStep('external_service_call', { path: '/x' }),
    ).toBeUndefined();
  });
});

describe('enrichissement des étapes (details + openTarget)', () => {
  const messages = (args: unknown, result: unknown) =>
    [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: {
              name: 'computer_files_read',
              arguments: JSON.stringify(args),
            },
          },
        ],
      },
      {
        id: 't1',
        role: 'tool',
        toolCallId: 'call-1',
        content: JSON.stringify(result),
      },
    ] as unknown as Message[];

  it('joint args, résultat et cible Ouvrir', () => {
    const enriched = enrichStepFromTranscript(
      step({ id: 's1', toolCallId: 'call-1' }),
      messages({ path: 'notes.md' }, { text: 'bonjour' }),
    );
    expect(enriched.details?.args).toContain('path: notes.md');
    expect(enriched.details?.result).toContain('bonjour');
    expect(enriched.openTarget).toEqual({
      kind: 'computer-file',
      path: 'notes.md',
    });
  });
});
