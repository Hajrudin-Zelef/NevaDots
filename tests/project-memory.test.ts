import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';

const closers: Array<() => unknown> = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});

function fixture() {
  const store = new Store(':memory:').forUser('owner');
  closers.push(() => store.close());
  return store;
}

describe('mémoire projet — stockage séparé', () => {
  it('démarre désactivée par scope et isole les réglages entre Espaces et Dots', () => {
    const store = fixture();
    const pm = store.projectMemory;
    expect(pm.settings('space', 's1')).toEqual({
      enabled: false,
      autoExtract: false,
      injectEnabled: false,
    });
    const updated = pm.updateSettings('space', 's1', { enabled: true });
    expect(updated).toEqual({
      enabled: true,
      autoExtract: false,
      injectEnabled: false,
    });
    expect(pm.settings('space', 's2').enabled).toBe(false);
    expect(pm.settings('dot', 's1').enabled).toBe(false);
    expect(
      pm.updateSettings('dot', 'd1', { autoExtract: true }).autoExtract,
    ).toBe(true);
    expect(pm.settings('space', 's1').autoExtract).toBe(false);
    // Les réglages du compte (Lot 10) restent totalement indépendants.
    expect(store.settings()).toMatchObject({
      memoryAllowed: true,
      memoryAutoExtract: true,
      memoryInjectionEnabled: true,
    });
  });

  it('enregistre un fait manuel avec provenance et déduplique par scope', () => {
    const store = fixture();
    const pm = store.projectMemory;
    const first = pm.saveMemory('space', 's1', 'Le projet utilise SQLite.');
    expect(first).toMatchObject({
      scopeType: 'space',
      scopeId: 's1',
      userId: 'owner',
      text: 'Le projet utilise SQLite.',
      source: 'manual',
      origin: 'settings',
    });
    expect(typeof first.createdAt).toBe('number');
    const duplicate = pm.saveMemory(
      'space',
      's1',
      '  le projet utilise sqlite ',
    );
    expect(duplicate.id).toBe(first.id);
    expect(pm.memories('space', 's1')).toHaveLength(1);
    // Même texte dans un autre scope = fait indépendant (pas de fusion).
    const otherScope = pm.saveMemory(
      'space',
      's2',
      'Le projet utilise SQLite.',
    );
    expect(otherScope.id).not.toBe(first.id);
    const dotScope = pm.saveMemory('dot', 'd1', 'Le projet utilise SQLite.');
    expect(dotScope.id).not.toBe(first.id);
    expect(pm.memories('space', 's1')).toHaveLength(1);
    expect(pm.memories('space', 's2')).toHaveLength(1);
    expect(pm.memories('dot', 'd1')).toHaveLength(1);
    // Aucune écriture dans la mémoire du compte.
    expect(store.memories()).toHaveLength(0);
  });

  it('exige threadId et messageId pour les faits appris et met à jour les doublons du scope', () => {
    const store = fixture();
    const pm = store.projectMemory;
    expect(
      pm.learnMemory({
        scopeType: 'space',
        scopeId: 's1',
        text: 'Fait projet.',
      }),
    ).toBeNull();
    expect(
      pm.learnMemory({
        scopeType: 'space',
        scopeId: 's1',
        text: 'Fait projet avec fil mais sans message.',
        threadId: 't1',
      }),
    ).toBeNull();
    const first = pm.learnMemory({
      scopeType: 'space',
      scopeId: 's1',
      text: 'Le projet utilise TypeScript.',
      threadId: 't1',
      messageId: 'm1',
      source: 'extracted',
    });
    expect(first).toMatchObject({
      scopeType: 'space',
      scopeId: 's1',
      source: 'extracted',
      origin: 'chat',
      threadId: 't1',
      messageId: 'm1',
    });
    const duplicate = pm.learnMemory({
      scopeType: 'space',
      scopeId: 's1',
      text: 'le projet utilise typescript',
      threadId: 't2',
      messageId: 'm2',
      source: 'explicit',
    });
    expect(duplicate?.id).toBe(first?.id);
    expect(duplicate?.threadId).toBe('t2');
    expect(duplicate?.messageId).toBe('m2');
    expect(duplicate?.source).toBe('explicit');
    expect(pm.memories('space', 's1')).toHaveLength(1);
    expect(store.memories()).toHaveLength(0);
  });

  it('refuse les secrets et filtre les faits invalides', () => {
    const store = fixture();
    const pm = store.projectMemory;
    expect(() =>
      pm.saveMemory('space', 's1', 'ma clé est sk-abcdef123456'),
    ).toThrow('Memory contains a secret.');
    expect(
      pm.learnMemory({
        scopeType: 'dot',
        scopeId: 'd1',
        text: 'password: hunter2',
        threadId: 't',
        messageId: 'm',
      }),
    ).toBeNull();
    expect(
      pm.learnMemory({
        scopeType: 'dot',
        scopeId: 'd1',
        text: '   ',
        threadId: 't',
        messageId: 'm',
      }),
    ).toBeNull();
    expect(pm.memories('space', 's1')).toHaveLength(0);
    expect(pm.memories('dot', 'd1')).toHaveLength(0);
  });

  it('modifie un fait sans changer de scope ni perdre sa provenance', () => {
    const store = fixture();
    const pm = store.projectMemory;
    const learned = pm.learnMemory({
      scopeType: 'dot',
      scopeId: 'd1',
      text: 'Le projet utilise Node 24.',
      threadId: 't1',
      messageId: 'm1',
      source: 'extracted',
    })!;
    const edited = pm.editMemory(learned.id, 'Le projet utilise Node 26.');
    expect(edited).toMatchObject({
      id: learned.id,
      scopeType: 'dot',
      scopeId: 'd1',
      text: 'Le projet utilise Node 26.',
      source: 'extracted',
      origin: 'chat',
      threadId: 't1',
      messageId: 'm1',
    });
    expect(() => pm.editMemory(learned.id, 'password: hunter2')).toThrow(
      'Memory contains a secret.',
    );
    expect(pm.editMemory('missing', 'Texte valide pour un autre test.')).toBe(
      null,
    );
    expect(pm.memories('dot', 'd1')[0].text).toBe('Le projet utilise Node 26.');
  });

  it('isole comptes, espaces et Dots, et nettoie par scope ou compte', () => {
    const store = fixture();
    const pm = store.projectMemory;
    pm.saveMemory('space', 's1', 'Fait de s1.');
    const s2 = pm.saveMemory('space', 's2', 'Fait de s2.');
    pm.saveMemory('dot', 'd1', 'Fait de d1.');
    store.saveMemory('Fait du compte conservé.');

    const other = store.forUser('other-account');
    expect(other.projectMemory.memories('space', 's1')).toHaveLength(0);
    expect(other.projectMemory.settings('space', 's1').enabled).toBe(false);
    other.projectMemory.saveMemory('space', 's1', 'Fait du voisin.');
    expect(other.projectMemory.memories('space', 's1')[0].text).toBe(
      'Fait du voisin.',
    );
    expect(store.projectMemory.memories('space', 's1')[0].text).toBe(
      'Fait de s1.',
    );
    expect(other.projectMemory.deleteMemory(s2.id)).toBe(false);
    expect(
      other.projectMemory.editMemory(s2.id, 'Tentative de vol.'),
    ).toBeNull();

    pm.updateSettings('space', 's1', { enabled: true, autoExtract: true });
    const removed = pm.deleteScope('space', 's1');
    expect(removed).toBe(1);
    expect(pm.memories('space', 's1')).toHaveLength(0);
    expect(pm.settings('space', 's1')).toEqual({
      enabled: false,
      autoExtract: false,
      injectEnabled: false,
    });
    expect(pm.memories('space', 's2')).toHaveLength(1);
    expect(pm.memories('dot', 'd1')).toHaveLength(1);
    expect(store.memories()).toHaveLength(1);

    pm.deleteMemory(s2.id);
    expect(pm.memories('space', 's2')).toHaveLength(0);
    expect(store.projectMemory.memories('dot', 'd1')).toHaveLength(1);

    pm.updateSettings('dot', 'd1', { enabled: true });
    store.deleteUserData('owner');
    expect(store.projectMemory.memories('dot', 'd1')).toHaveLength(0);
    expect(store.projectMemory.settings('dot', 'd1').enabled).toBe(false);
    expect(store.memories()).toHaveLength(0);
    expect(other.projectMemory.memories('space', 's1')).toHaveLength(1);
  });
});

describe('mémoire projet — permission distincte par Dot', () => {
  it('défaut autorisé, modifiable séparément de la mémoire du compte, copié à la duplication', () => {
    const workspace = new WorkspaceStore(':memory:', 'owner');
    closers.push(() => workspace.close());
    workspace.ensureSeed();
    const original = workspace.dots()[0];
    expect(original.projectMemoryAllowed).toBe(true);
    expect(original.memoryAllowed).toBe(true);

    const updated = workspace.updateDot(original.id, {
      name: original.name,
      instructions: original.instructions,
      researchAllowed: original.researchAllowed,
      memoryAllowed: original.memoryAllowed,
      projectMemoryAllowed: false,
    });
    expect(updated.projectMemoryAllowed).toBe(false);
    expect(updated.memoryAllowed).toBe(true);

    const copy = workspace.duplicateDot(original.id)!;
    expect(copy.projectMemoryAllowed).toBe(false);
    expect(copy.memoryAllowed).toBe(true);
    // La permission de la mémoire du compte reste modifiable sans toucher la mémoire projet.
    const accountOff = workspace.updateDot(original.id, {
      name: original.name,
      instructions: original.instructions,
      researchAllowed: original.researchAllowed,
      memoryAllowed: false,
    });
    expect(accountOff.memoryAllowed).toBe(false);
    expect(accountOff.projectMemoryAllowed).toBe(false);
  });
});
