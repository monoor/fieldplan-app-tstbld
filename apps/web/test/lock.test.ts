import { describe, expect, it, vi } from 'vitest';
import { EditorStore } from '../src/editor/store';

const rec = (id: string, kind: string, data: Record<string, unknown>, sheetId: string | null = 's1') => ({ id, kind, sheetId, data, seq: 1 }) as never;
function store(meta: Record<string, unknown> = {}) {
  return new EditorStore('p', { seq: 1, records: [
    rec('meta', 'meta', { name: 'x', ...meta }, null), rec('s1', 'sheet', { name: 'A', order: 0 }, null),
    rec('w1', 'wall', { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }), rec('f1', 'surface', { points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], matId: 'floor' }),
    rec('d1', 'device', { catKey: 'camera', typeId: 'cam-dome', x: 5, y: 5 }),
  ] });
}

describe('EditorStore building lock', () => {
  it('automatic: walls move in Build, are frozen in Systems and Install, devices always move', () => {
    const s = store(), blocked = vi.fn(); s.onBlocked = blocked;
    s.phase = 'build'; s.edit(tx => tx.patch('w1', { points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] })); expect(s.get('w1')!.data.points[0]).toEqual({ x: 1, y: 1 }); expect(blocked).not.toHaveBeenCalled();
    for (const phase of ['systems', 'install'] as const) {
      s.phase = phase;
      s.edit(tx => { tx.patch('w1', { points: [{ x: 9, y: 9 }, { x: 8, y: 8 }] }); tx.del('f1'); tx.put({ id: 'w9', kind: 'wall', sheetId: 's1', data: { points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } }); });
      expect(s.get('w1')!.data.points[0]).toEqual({ x: 1, y: 1 }); expect(s.get('f1')).toBeDefined(); expect(s.get('w9')).toBeUndefined(); expect(blocked).toHaveBeenLastCalledWith(3, 'local');
      s.edit(tx => tx.patch('d1', { x: 50 })); expect(s.get('d1')!.data.x).toBe(50);
    }
  });
  it('manual: follows the flag whatever the phase, and unlocking works', () => {
    const s = store({ lockMode: 'manual', buildingLocked: true }); s.phase = 'build';
    s.edit(tx => tx.patch('w1', { thick: 9 })); expect(s.get('w1')!.data.thick).toBeUndefined();
    s.edit(tx => tx.patch('meta', { buildingLocked: false })); s.phase = 'systems';
    s.edit(tx => tx.patch('w1', { thick: 9 })); expect(s.get('w1')!.data.thick).toBe(9);
  });
  it('a single locked item stays put even when the building is open, but its own lock can be flipped', () => {
    const s = store(); s.phase = 'build';
    s.edit(tx => tx.patch('f1', { locked: true })); expect(s.get('f1')!.data.locked).toBe(true);
    s.edit(tx => tx.patch('f1', { matId: 'tile' })); expect(s.get('f1')!.data.matId).toBe('floor');
    s.edit(tx => tx.patch('w1', { thick: 6 })); expect(s.get('w1')!.data.thick).toBe(6);
    s.edit(tx => tx.patch('f1', { locked: false })); s.edit(tx => tx.patch('f1', { matId: 'tile' })); expect(s.get('f1')!.data.matId).toBe('tile');
  });
  it('undo and redo cannot move a locked wall', () => {
    const s = store(); s.phase = 'build';
    s.edit(tx => tx.patch('w1', { thick: 6 })); s.phase = 'systems'; s.undo(); expect(s.get('w1')!.data.thick).toBe(6);
    s.phase = 'build'; s.redo(); s.undo(); expect(s.get('w1')!.data.thick).toBeUndefined();
  });
  it('a sheet that holds locked building records cannot be deleted', () => {
    const s = store(); s.phase = 'systems'; s.edit(tx => tx.del('s1')); expect(s.get('s1')).toBeDefined(); expect(s.get('w1')).toBeDefined();
  });
});
