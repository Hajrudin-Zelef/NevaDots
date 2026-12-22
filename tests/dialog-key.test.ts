import { describe, expect, it } from 'vitest';
import { dialogKey, type Dialog } from '../src/client/WorkspaceDialog';

describe('dialogKey', () => {
  it('change de clé entre Paramètres et Personnaliser ce Dot (remontage)', () => {
    const settings: Dialog = { type: 'settings' };
    const edit = {
      type: 'dot',
      dot: { id: 'leo' },
      spaceId: 's1',
    } as unknown as Dialog;
    expect(dialogKey(settings)).not.toBe(dialogKey(edit));
    expect(dialogKey(edit)).toBe('dot:leo');
  });

  it('distingue création et édition d’un Dot, et deux Dots', () => {
    const create: Dialog = { type: 'dot', spaceId: 's1' };
    const other = {
      type: 'dot',
      dot: { id: 'max' },
      spaceId: 's1',
    } as unknown as Dialog;
    expect(dialogKey(create)).toBe('dot:new:s1');
    expect(dialogKey(other)).toBe('dot:max');
  });
});
