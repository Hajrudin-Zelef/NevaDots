import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/server/store.js';

const resources: { store: Store; dir: string }[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'opendots-memory-'));
  const path = join(dir, 'test.sqlite');
  const store = new Store(path).forUser('owner');
  resources.push({ store, dir });
  return { store, path };
}
afterEach(() =>
  resources.splice(0).forEach(({ store, dir }) => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }),
);

describe('mémoire apprise', () => {
  it('enregistre une mémoire avec sa provenance', () => {
    const { store } = fixture();
    const memory = store.learnMemory({
      text: 'je m’appelle Sam',
      threadId: 'thread-1',
      messageId: 'message-1',
    });
    expect(memory).not.toBeNull();
    expect(memory?.text).toBe('je m’appelle Sam');
    expect(memory?.source).toBe('explicit');
    expect(memory?.origin).toBe('chat');
    expect(memory?.threadId).toBe('thread-1');
    expect(memory?.messageId).toBe('message-1');
    expect(store.memories()).toHaveLength(1);
  });

  it('refuse une provenance incomplète (threadId et messageId requis)', () => {
    const { store } = fixture();
    expect(store.learnMemory({ text: 'je préfère le thé' })).toBeNull();
    expect(
      store.learnMemory({ text: 'je préfère le thé', threadId: 't' }),
    ).toBeNull();
    expect(
      store.learnMemory({
        text: 'je préfère le thé',
        threadId: 't',
        messageId: '',
      }),
    ).toBeNull();
    expect(store.memories()).toHaveLength(0);
  });

  it('met à jour un fait déjà connu au lieu de le dupliquer (empreinte normalisée)', () => {
    const { store } = fixture();
    const first = store.learnMemory({
      text: 'je m’appelle Sam',
      threadId: 't1',
      messageId: 'm1',
    });
    expect(first).not.toBeNull();
    const duplicate = store.learnMemory({
      text: 'Je m appelle Sam',
      threadId: 't2',
      messageId: 'm2',
      source: 'extracted',
    });
    expect(duplicate).not.toBeNull();
    expect(duplicate?.id).toBe(first?.id);
    expect(duplicate?.text).toBe('Je m appelle Sam');
    expect(duplicate?.source).toBe('extracted');
    expect(duplicate?.threadId).toBe('t2');
    expect(duplicate?.messageId).toBe('m2');
    expect(store.memories()).toHaveLength(1);
  });

  it('refuse les secrets dans learnMemory et saveMemory', () => {
    const { store } = fixture();
    expect(
      store.learnMemory({
        text: 'ma clé sk-abcdef123456',
        threadId: 't',
        messageId: 'm',
      }),
    ).toBeNull();
    expect(() => store.saveMemory('password: hunter2')).toThrow();
    expect(store.memories()).toHaveLength(0);
  });

  it('accepte une extraction de tour avec provenance', () => {
    const { store } = fixture();
    const memory = store.learnMemory({
      text: 'Sam travaille sur NevaDots.',
      threadId: 'thread-9',
      messageId: 'u-9',
      source: 'extracted',
    });
    expect(memory?.source).toBe('extracted');
    expect(memory?.origin).toBe('chat');
    expect(memory?.threadId).toBe('thread-9');
    expect(memory?.messageId).toBe('u-9');
    expect(typeof memory?.createdAt).toBe('number');
  });

  it('déduplique aussi une création manuelle identique', () => {
    const { store } = fixture();
    const first = store.saveMemory('Réponses courtes.');
    const second = store.saveMemory('  reponses   courtes ');
    expect(second.id).toBe(first.id);
    expect(store.memories()).toHaveLength(1);
    expect(store.memories()[0].text).toBe('reponses   courtes');
  });

  it('ignore un texte vide ou trop long', () => {
    const { store } = fixture();
    expect(
      store.learnMemory({ text: '   ', threadId: 't', messageId: 'm' }),
    ).toBeNull();
    expect(
      store.learnMemory({
        text: 'a'.repeat(501),
        threadId: 't',
        messageId: 'm',
      }),
    ).toBeNull();
    expect(store.memories()).toHaveLength(0);
  });

  it('refuse au-delà du plafond sans supprimer', () => {
    const { store } = fixture();
    for (let index = 0; index < 200; index += 1)
      store.learnMemory({
        text: `fait numéro ${index}`,
        threadId: 't',
        messageId: `m${index}`,
      });
    expect(store.memories()).toHaveLength(200);
    expect(
      store.learnMemory({
        text: 'fait de trop',
        threadId: 't',
        messageId: 'm200',
      }),
    ).toBeNull();
    expect(store.memories()).toHaveLength(200);
  });

  it('isole les mémoires par compte', () => {
    const { store, path } = fixture();
    store.learnMemory({
      text: 'je m’appelle Sam',
      threadId: 't',
      messageId: 'm',
    });
    const other = new Store(path).forUser('someone-else');
    expect(other.memories()).toHaveLength(0);
    other.close();
  });

  it('préserve la mémoire manuelle (Réglages) avec provenance et date', () => {
    const { store } = fixture();
    const manual = store.saveMemory('Mon ton préféré est direct');
    expect(manual.source).toBe('manual');
    expect(manual.origin).toBe('settings');
    expect(typeof manual.createdAt).toBe('number');
    expect(store.memories()).toHaveLength(1);
  });
});
