import { describe, expect, it } from 'vitest';
import { buildingLocked, lockModeOf, onlyLockChanged, recordLocked, serverBuildingLocked } from '../src/lock.js';

describe('building lock rules', () => {
  it('is automatic by default: unlocked in Build, locked in Systems and Install', () => {
    expect(lockModeOf({})).toBe('auto'); expect(lockModeOf(undefined)).toBe('auto');
    expect(buildingLocked({}, 'build')).toBe(false); expect(buildingLocked({}, 'systems')).toBe(true); expect(buildingLocked({}, 'install')).toBe(true);
    expect(buildingLocked({ buildingLocked: true }, 'build')).toBe(false); // the manual flag is ignored in automatic mode
  });
  it('manual mode follows the flag in every phase', () => {
    for (const p of ['build', 'systems', 'install'] as const) { expect(buildingLocked({ lockMode: 'manual', buildingLocked: true }, p)).toBe(true); expect(buildingLocked({ lockMode: 'manual' }, p)).toBe(false); }
  });
  it('only building records freeze; devices and cables never do', () => {
    for (const kind of ['wall', 'opening', 'surface', 'underlay']) { expect(recordLocked({ kind, data: {} }, true)).toBe(true); expect(recordLocked({ kind, data: {} }, false)).toBe(false); expect(recordLocked({ kind, data: { locked: true } }, false)).toBe(true); }
    for (const kind of ['device', 'cable', 'label', 'dim', 'bundle']) expect(recordLocked({ kind, data: { locked: true } }, true)).toBe(false);
  });
  it('the server only enforces the manual lock', () => {
    expect(serverBuildingLocked({ lockMode: 'manual', buildingLocked: true })).toBe(true);
    expect(serverBuildingLocked({ buildingLocked: true })).toBe(false); expect(serverBuildingLocked(null)).toBe(false);
  });
  it('flipping only the lock flag is allowed through', () => {
    expect(onlyLockChanged({ a: 1 }, { a: 1, locked: true })).toBe(true); expect(onlyLockChanged({ a: 1, locked: true }, { a: 1 })).toBe(true);
    expect(onlyLockChanged({ a: 1, locked: true }, { a: 2, locked: true })).toBe(false);
  });
});

describe('onlyLockChanged on nested data', () => {
  it('sees changed point coordinates and ignores field order', () => {
    expect(onlyLockChanged({ points: [{ x: 0, y: 0 }] }, { points: [{ x: 5, y: 0 }], locked: true })).toBe(false);
    expect(onlyLockChanged({ a: 1, points: [{ x: 0, y: 0 }] }, { points: [{ y: 0, x: 0 }], a: 1, locked: true })).toBe(true);
  });
});
