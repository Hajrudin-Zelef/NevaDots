import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceStore } from '../src/server/workspace.js';

function setup() {
  const store = new WorkspaceStore(':memory:', 'alice');
  const space = store.createSpace('Atelier', '');
  const dot = store.createDot(space.id, 'LEO', 'Aide-moi', true, true);
  store.bindThread('thread-1', dot.id, 'Kimi');
  return { store, dot };
}

describe('WorkspaceStore — thread_followups', () => {
  it('stocke, remplace et relit les suggestions pour le bon message', () => {
    const { store } = setup();
    const first = ['Combien de GPU faut-il ?', 'Quelle quantisation choisir ?'];
    store.setThreadFollowUps('thread-1', 'msg-1', first);
    expect(store.threadFollowUps('thread-1', 'msg-1')).toEqual(first);
    expect(store.threadFollowUps('thread-1', 'msg-other')).toEqual([]);
    const second = ['Comment déployer Kimi K3 ?'];
    store.setThreadFollowUps('thread-1', 'msg-2', second);
    expect(store.threadFollowUps('thread-1', 'msg-1')).toEqual([]);
    expect(store.threadFollowUps('thread-1', 'msg-2')).toEqual(second);
    store.setThreadFollowUps('thread-1', 'msg-2', []);
    expect(store.threadFollowUps('thread-1', 'msg-2')).toEqual([]);
    store.close();
  });

  it('rejette les suggestions invalides et les fils inconnus', () => {
    const { store } = setup();
    expect(() =>
      store.setThreadFollowUps('thread-1', 'msg', 'nope' as never),
    ).toThrow();
    expect(() =>
      store.setThreadFollowUps('thread-1', 'msg', [1] as never),
    ).toThrow();
    expect(() =>
      store.setThreadFollowUps(
        'thread-1',
        'msg',
        Array.from({ length: 4 }, (_, i) => `Question ${i} assez longue ?`),
      ),
    ).toThrow();
    expect(() =>
      store.setThreadFollowUps('thread-1', 'msg', ['x'.repeat(161)]),
    ).toThrow();
    expect(() =>
      store.setThreadFollowUps('missing-thread', 'msg', ['Question valide ?']),
    ).toThrow();
    store.close();
  });

  it('lit [] sur un JSON corrompu ou un tableau non textuel', () => {
    const db = new DatabaseSync(':memory:');
    const store = new WorkspaceStore(db, 'alice');
    const space = store.createSpace('Atelier', '');
    const dot = store.createDot(space.id, 'LEO', 'Aide-moi', true, true);
    store.bindThread('thread-1', dot.id, 'Kimi');
    store.setThreadFollowUps('thread-1', 'msg-1', ['Combien de GPU faut-il ?']);
    db.prepare(
      'UPDATE thread_followups SET suggestions=? WHERE threadId=? AND user_id=?',
    ).run('{pas du json', 'thread-1', 'alice');
    expect(store.threadFollowUps('thread-1', 'msg-1')).toEqual([]);
    db.prepare(
      'UPDATE thread_followups SET suggestions=? WHERE threadId=? AND user_id=?',
    ).run(JSON.stringify([1, null]), 'thread-1', 'alice');
    expect(store.threadFollowUps('thread-1', 'msg-1')).toEqual([]);
    store.close();
  });

  it('supprime les suggestions avec le fil et avec les données du compte', () => {
    const db = new DatabaseSync(':memory:');
    const alice = new WorkspaceStore(db, 'alice');
    const space = alice.createSpace('Atelier', '');
    const dot = alice.createDot(space.id, 'LEO', 'Aide-moi', true, true);
    alice.bindThread('thread-1', dot.id, 'Kimi');
    alice.bindThread('thread-2', dot.id, 'Autre');
    alice.setThreadFollowUps('thread-1', 'm1', ['Question assez longue ?']);
    alice.setThreadFollowUps('thread-2', 'm2', ['Autre question longue ?']);
    expect(alice.deleteThread('thread-1')).toBe(true);
    const count = (threadId: string) =>
      (
        db
          .prepare(
            'SELECT COUNT(*) AS c FROM thread_followups WHERE threadId=? AND user_id=?',
          )
          .get(threadId, 'alice') as { c: number }
      ).c;
    expect(count('thread-1')).toBe(0);
    expect(count('thread-2')).toBe(1);
    alice.deleteUserData('alice');
    expect(count('thread-2')).toBe(0);
    alice.close();
  });

  it('isole les suggestions entre comptes', () => {
    const db = new DatabaseSync(':memory:');
    const alice = new WorkspaceStore(db, 'alice');
    const bob = new WorkspaceStore(db, 'bob');
    const aSpace = alice.createSpace('Alice', '');
    const aDot = alice.createDot(aSpace.id, 'LEO', 'Aide-moi', true, true);
    alice.bindThread('alice-thread', aDot.id, 'Kimi');
    alice.setThreadFollowUps('alice-thread', 'm1', [
      'Question privée assez longue ?',
    ]);
    expect(bob.threadFollowUps('alice-thread', 'm1')).toEqual([]);
    expect(() =>
      bob.setThreadFollowUps('alice-thread', 'm1', ['Tentative de lecture ?']),
    ).toThrow();
    alice.close();
  });
});
