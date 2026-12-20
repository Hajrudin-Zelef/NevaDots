import { describe, expect, it } from 'vitest';
import type { RunAgentInput } from '@ag-ui/core';
import {
  lastUserText,
  messageText,
  ragQueriesForTurn,
  topicHint,
} from '../src/server/thread-context.js';

function msg(
  id: string,
  role: 'user' | 'assistant',
  content: string,
): RunAgentInput['messages'][number] {
  return { id, role, content } as RunAgentInput['messages'][number];
}

describe('thread-context — ancrage RAG sur le fil et les notes', () => {
  it('repli ancré : Kimi + question courante + notes', () => {
    const messages: RunAgentInput['messages'] = [
      msg('u1', 'user', 'Parle-moi de Kimi K3 en local'),
      msg('a1', 'assistant', 'Kimi K3 est un modèle open-weight.'),
      msg('u2', 'user', 'Combien de GPU pour Kimi K3 ?'),
      msg('a2', 'assistant', 'Cela dépend de la quantisation.'),
      msg('u3', 'user', 'Combien de GPU ?'),
    ];
    const queries = ragQueriesForTurn(
      messages,
      'Combien de GPU ?',
      '# Session notes\n\n- Kimi K2 est un MoE\n',
    );
    expect(queries.primary).toBe('Combien de GPU ?');
    expect(queries.fallback).toContain('Kimi');
    expect(queries.fallback).toContain('MoE');
    expect(queries.fallback.length).toBeLessThanOrEqual(1200);
  });

  it('réserve un budget aux notes même avec trois messages très longs', () => {
    const long = 'contexte très long '.repeat(120);
    const messages: RunAgentInput['messages'] = [
      msg('u1', 'user', `Kimi cloud ${long}`),
      msg('u2', 'user', `Kimi Hugging Face ${long}`),
      msg('u3', 'user', `Kimi GGUF ${long}`),
    ];
    const queries = ragQueriesForTurn(
      messages,
      'Et pour le MoE ?',
      '# Session notes\n\n- Kimi K3 est un MoE open-weight\n- NOTE-CLE-sur-le-corpus\n',
    );
    expect(queries.primary).toBe('Et pour le MoE ?');
    expect(queries.fallback).toContain('NOTE-CLE-sur-le-corpus');
    expect(queries.fallback.length).toBeLessThanOrEqual(1200);
  });

  it('ignore en-tête, lignes vides et marqueur de troncature des notes', () => {
    const messages: RunAgentInput['messages'] = [
      msg('u1', 'user', 'Parle-moi de Kimi K3'),
    ];
    const queries = ragQueriesForTurn(
      messages,
      'Et le MoE ?',
      '# Session notes\n\n- Kimi K3 est un MoE\n…[tronqué — session_brain_read pour le reste]\n',
    );
    expect(queries.fallback).toContain('Kimi');
    expect(queries.fallback).toContain('MoE');
    expect(queries.fallback).not.toContain('# Session notes');
    expect(queries.fallback).not.toContain('tronqué');
  });

  it('primary vide → primary = fallback', () => {
    const messages: RunAgentInput['messages'] = [
      msg('u1', 'user', 'Explique-moi Kimi K3 en local'),
    ];
    const queries = ragQueriesForTurn(messages, '', '- Kimi K2 est un MoE\n');
    expect(queries.fallback).toContain('Explique-moi Kimi K3');
    expect(queries.primary).toBe(queries.fallback);
    expect(queries.primary.length).toBeLessThanOrEqual(1200);
  });

  it('sans notes : repli limité aux deux messages utilisateur précédents + question', () => {
    const messages: RunAgentInput['messages'] = [
      msg('u1', 'user', 'Bonjour'),
      msg('a1', 'assistant', 'Salut'),
      msg('u2', 'user', 'Explique moi Kimi K3 en local'),
      msg('a2', 'assistant', 'Je peux détailler.'),
      msg('u3', 'user', 'Et MoE ?'),
      msg('u4', 'user', 'Combien de GPU ?'),
    ];
    const queries = ragQueriesForTurn(messages, 'Combien de GPU ?', '');
    expect(queries.primary).toBe('Combien de GPU ?');
    expect(queries.fallback).toBe(
      'Explique moi Kimi K3 en local Et MoE ? Combien de GPU ?',
    );
  });

  it.each([
    "Nous sommes a quel date aujourd'hui ?",
    'Google a fait sorti un modèle dernièrement ?',
    'Quels sont les derniers modèles Gemini annoncés ?',
    'Depuis 2025 il non pas fait sorti de nouveau modeles?',
  ])('ne ramène pas l’ancien fil pour la question autonome %s', (question) => {
    const messages: RunAgentInput['messages'] = [
      msg('u0', 'user', 'Salut comment tu va?'),
      msg('u1', 'user', "Nous sommes a quel date aujourd'hui ?"),
      msg('u2', 'user', 'Google a fait sorti un modèle dernièrement ?'),
    ];
    const queries = ragQueriesForTurn(messages, question, '- note ancienne');
    expect(queries.primary).toBe(question);
    expect(queries.fallback).toBe(question);
    expect(queries.fallback).not.toContain('Salut comment');
    expect(queries.fallback).not.toContain('note ancienne');
  });

  it('borne le repli à 1200 caractères', () => {
    const huge = 'mot '.repeat(5000);
    const messages: RunAgentInput['messages'] = [
      msg('u1', 'user', huge),
      msg('u2', 'user', huge),
      msg('u3', 'user', huge),
    ];
    const queries = ragQueriesForTurn(messages, 'Combien de GPU ?', '- note');
    expect(queries.fallback.length).toBeLessThanOrEqual(1200);
    expect(queries.fallback).toContain('Combien de GPU ?');
  });

  it('topicHint est borné à 300 caractères et utilise le message le plus récent', () => {
    const messages: RunAgentInput['messages'] = [
      msg('u1', 'user', 'Salut comment tu va?'),
      msg('u2', 'user', 'Quels sont les derniers modèles Gemini annoncés ?'),
    ];
    const hint = topicHint(
      messages,
      '# Session notes\n\n- Kimi K3 est un MoE\n- GGUF et Hugging Face\n',
    );
    expect(hint).toContain('Gemini');
    expect(hint).not.toContain('Salut comment');
    expect(hint).toContain('MoE');
    expect(hint.length).toBeLessThanOrEqual(300);
  });

  it('messageText et lastUserText gèrent chaînes, parties et messages vides', () => {
    const arrayMessage = {
      id: 'u1',
      role: 'user',
      content: [{ type: 'text', text: 'Bonjour' }, { text: 'Kimi' }],
    } as unknown as RunAgentInput['messages'][number];
    expect(messageText(arrayMessage)).toBe('Bonjour Kimi');
    expect(
      lastUserText([
        msg('u1', 'user', 'Premier'),
        msg('a1', 'assistant', 'Réponse'),
        msg('u2', 'user', ''),
        msg('u3', 'user', 'Dernier'),
      ]),
    ).toBe('Dernier');
  });
});
