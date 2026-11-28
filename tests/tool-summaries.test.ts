import { describe, expect, it } from 'vitest';
import {
  describeTool,
  safeArgSummary,
  summarizeToolCall,
} from '../src/shared/activity.js';

describe('résumés d’appels pour la StepCard (revue demandée)', () => {
  it('external_service_call : service + méthode + chemin, jamais le reste', () => {
    const summary = summarizeToolCall('external_service_call', {
      service: 'gmail',
      method: 'GET',
      path: '/users/me/messages',
      query: { q: 'is:unread' },
      body: { raw: 'données sensibles' },
    });
    expect(summary.label).toBe('Service externe');
    expect(summary.subtitle).toBe('gmail GET /users/me/messages');
    expect(summary.subtitle).not.toContain('is:unread');
    expect(summary.subtitle).not.toContain('sensibles');
  });

  it('load_tools : groupes chargés', () => {
    const summary = summarizeToolCall('load_tools', {
      groups: ['research', 'pdf'],
    });
    expect(summary.label).toBe('Chargement d’outils');
    expect(summary.subtitle).toBe('research, pdf');
  });

  it('skills : requête, id, fichier — sans contenu', () => {
    expect(
      summarizeToolCall('search_skills', { query: 'merge pdf' }).subtitle,
    ).toBe('« merge pdf »');
    expect(
      summarizeToolCall('load_skill', { id: 'local/nevadots-workflow' })
        .subtitle,
    ).toBe('local/nevadots-workflow');
    expect(
      summarizeToolCall('read_skill_file', {
        id: 'a/b',
        path: 'scripts/run.py',
      }).subtitle,
    ).toBe('a/b / scripts/run.py');
  });

  it('notes de session : libellé seul, contenu jamais exposé', () => {
    const summary = summarizeToolCall('session_brain_write', {
      content: 'secret personnel à ne jamais afficher',
    });
    expect(summary.label).toBe('Note de session');
    expect(summary.subtitle).toBe('');
  });

  it('rappels, listes, pages, PDF, fichiers : détail utile et borné', () => {
    expect(summarizeToolCall('recall', { id: 'abc123' }).subtitle).toBe(
      'abc123',
    );
    expect(
      summarizeToolCall('recall_search', { query: 'facture' }).subtitle,
    ).toBe('« facture »');
    expect(
      summarizeToolCall('grep_page', { pattern: 'total.*€' }).subtitle,
    ).toBe('« total.*€ »');
    expect(
      summarizeToolCall('generate_file', {
        filename: 'rapport.md',
        content: '# secret',
      }).subtitle,
    ).toBe('rapport.md · +1');
    expect(summarizeToolCall('computer_git', { op: 'status' }).subtitle).toBe(
      'status',
    );
  });

  it('filet générique : scalaires sûrs, jamais les secrets ni les contenus', () => {
    const { label, detail } = describeTool('conn__monservice__faire', {
      id: 'abc',
      count: 3,
      verbose: true,
      token: 'ghp_secret',
      password: 'hunter2',
      body: { gros: 'contenu' },
      nested: { a: 1 },
    });
    expect(label).toBe('Outil · conn__monservice__faire');
    expect(detail).toContain('id=abc');
    expect(detail).toContain('count=3');
    expect(detail).not.toContain('ghp_secret');
    expect(detail).not.toContain('hunter2');
    expect(detail).not.toContain('gros');
    expect(detail).not.toContain('nested');
  });

  it('filet générique : vide quand rien n’est montrable', () => {
    expect(safeArgSummary({ token: 'x', body: 'y' })).toBe('');
    expect(safeArgSummary({})).toBe('');
  });
});
