import { describe, expect, it } from 'vitest';
import { installProgress, landCables, portRef, type Rec } from '../src/index';

const dev = (id: string, data: Record<string, any>): Rec => ({ id, kind: 'device', data: { x: 0, y: 0, typeId: 'generic', catKey: 'network', ...data } });
const cab = (id: string, data: Record<string, any>): Rec => ({ id, kind: 'cable', data: { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], cableType: 'cat6', category: 'network', tag: id, ...data } });
const sw = dev('sw', { tag: 'SW-1', ports: [{ id: 'lan', name: 'LAN', kind: 'rj45', count: 2 }, { id: 'poe', name: 'PoE LAN', kind: 'rj45', count: 2, poe: true, watts: 30 }] });
const cam = (id: string) => dev(id, { tag: id, catKey: 'camera', typeId: 'cam-dome', watts: 8 });

describe('landCables', () => {
  it('prefers PoE ports for powered devices, fills the lowest free port, and adds a port to a camera that has none', () => {
    const recs = [sw, cam('c1'), cam('c2'), cab('k1', { from: 'sw', to: 'c1' }), cab('k2', { from: 'sw', to: 'c2' })];
    const r = landCables(recs, ['k1', 'k2'], true);
    expect(r.cables.get('k1')).toMatchObject({ landed: true, fromPort: portRef('poe', 1), autoFrom: true });
    expect(r.cables.get('k2')).toMatchObject({ fromPort: portRef('poe', 2) });
    const g = r.devices.get('c1')![0]!; expect(g).toMatchObject({ kind: 'rj45', count: 1 }); expect(r.cables.get('k1')!.toPort).toBe(portRef(g.id, 1));
    expect(r.assigned).toBe(4);
  });
  it('avoids ports already used by other cables and keeps hand-set ports', () => {
    const recs = [sw, cam('c1'), cam('c2'), cab('k1', { from: 'sw', to: 'c1', fromPort: portRef('poe', 1) }), cab('k2', { from: 'sw', to: 'c2' })];
    const r = landCables(recs, ['k1', 'k2'], true);
    expect('fromPort' in r.cables.get('k1')!).toBe(false); expect(r.cables.get('k1')!.autoFrom).toBeUndefined();
    expect(r.cables.get('k2')!.fromPort).toBe(portRef('poe', 2));
  });
  it('uses plain ports for non-powered devices and reports when a switch is full', () => {
    const pc = dev('pc', { tag: 'PC-1' });
    const full = dev('s2', { tag: 'SW-2', ports: [{ id: 'l', name: 'LAN', kind: 'rj45', count: 1 }] });
    const recs = [full, pc, dev('pc2', { tag: 'PC-2' }), cab('a', { from: 's2', to: 'pc' }), cab('b', { from: 's2', to: 'pc2' })];
    const r = landCables(recs, ['a', 'b'], true);
    expect(r.cables.get('a')!.fromPort).toBe(portRef('l', 1)); expect(r.cables.get('b')!.fromPort).toBeUndefined();
    expect(r.notes[0]).toMatch(/SW-2: no free RJ45 port/);
  });
  it('un-landing frees auto-filled ports but not manual ones', () => {
    const recs = [sw, cam('c1'), cab('k1', { from: 'sw', to: 'c1', landed: true, fromPort: portRef('poe', 1), autoFrom: true, toPort: 'x:1' })];
    const p = landCables(recs, ['k1'], false).cables.get('k1')!;
    expect(p).toMatchObject({ landed: false, fromPort: undefined, autoFrom: undefined }); expect('toPort' in p).toBe(false);
  });
  it('maps fiber to SFP and counts progress', () => {
    const recs = [dev('a', { tag: 'A', ports: [{ id: 'u', name: 'Uplink', kind: 'sfp', count: 2 }] }), dev('b', { tag: 'B' }), cab('f', { from: 'a', to: 'b', cableType: 'fiber' })];
    expect(landCables(recs, ['f'], true).cables.get('f')!.fromPort).toBe(portRef('u', 1));
    expect(installProgress([{ ...recs[0]!, data: { ...recs[0]!.data, landed: true } }, recs[1]!, recs[2]!])).toMatchObject({ done: 1, total: 3, pct: 33 });
  });
});
