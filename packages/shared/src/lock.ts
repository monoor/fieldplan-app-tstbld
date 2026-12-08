// Building lock: walls, doors/windows, floors and the plan image can be frozen so later phases (systems, install) can't move them.
//  - automatic (default): the building is locked in every phase except Build
//  - manual: the building is locked while the project's `buildingLocked` flag is on, whatever the phase
//  - any single record can also carry its own `locked: true`
// The flag and mode live on the project's meta record, so they sync (and work offline) like any other edit.
import type { RecordKind } from './model.js';

export const BUILDING_KINDS = ['wall', 'opening', 'surface', 'underlay'] as const satisfies readonly RecordKind[];
export type LockMode = 'auto' | 'manual';
export type Phase = 'build' | 'systems' | 'install';

export const isBuildingKind = (kind: string): boolean => (BUILDING_KINDS as readonly string[]).includes(kind);
export const lockModeOf = (meta: Record<string, unknown> | undefined | null): LockMode => (meta?.lockMode === 'manual' ? 'manual' : 'auto');

/** Is the building as a whole locked right now? `phase` only matters in automatic mode. */
export function buildingLocked(meta: Record<string, unknown> | undefined | null, phase: Phase): boolean {
  return lockModeOf(meta) === 'manual' ? meta?.buildingLocked === true : phase !== 'build';
}

/** Is this record frozen? Only building records can be; devices, cables and labels never are. */
export function recordLocked(rec: { kind: string; data: Record<string, unknown> }, buildingIsLocked: boolean): boolean {
  return isBuildingKind(rec.kind) && (buildingIsLocked || rec.data.locked === true);
}

/** What the server can enforce on its own: the manual lock and per-record locks. (The automatic lock depends on the phase of each device, so it stays in the editor.) */
export const serverBuildingLocked = (meta: Record<string, unknown> | undefined | null): boolean => lockModeOf(meta) === 'manual' && meta?.buildingLocked === true;

/** JSON with object keys sorted at every depth, so two records compare equal whatever order their fields were written in. */
const canon = (v: unknown): string => (Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v as object).sort().map(k => JSON.stringify(k) + ':' + canon((v as Record<string, unknown>)[k])).join(',') + '}' : JSON.stringify(v) ?? 'null');

/** True when the only difference between two records' data is the `locked` flag (locking or unlocking one item is always allowed). */
export function onlyLockChanged(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  const strip = (d: Record<string, unknown>) => { const { locked: _l, ...rest } = d; return canon(rest); };
  return strip(before) === strip(after);
}
