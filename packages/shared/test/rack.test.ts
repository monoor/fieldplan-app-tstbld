import { describe, expect, it } from 'vitest';
import { defaultPorts, rackFirstFree, rackFits, rackRu, rackStep, swapDeviceType } from '../src/index';

const next = (p: string) => p + '-9';
describe('swapDeviceType', () => {
  it('turning a device into a server rack adds the rack fields, ports reset, tag re-prefixed', () => {
    const r = swapDeviceType({ typeId: 'nswitch', tag: 'SW-3', catKey: 'network', ports: defaultPorts('nswitch'), x: 1, y: 1 }, 'rack', { nextTag: next });
    expect(r.patch).toMatchObject({ typeId: 'rack', rack: { ru: 42 }, tag: 'RK-9', ports: undefined });
  });
  it('keeps custom ports and hand-written tags', () => {
    const r = swapDeviceType({ typeId: 'nswitch', tag: 'CORE', catKey: 'network', ports: [{ id: 'x', name: 'Mine', kind: 'rj45', count: 5 }] }, 'router', { nextTag: next });
    expect('ports' in r.patch).toBe(false); expect('tag' in r.patch).toBe(false);
  });
  it('gets the new type\'s default ports when ports were default', () => {
    const r = swapDeviceType({ typeId: 'generic', tag: 'GEN-1', catKey: 'network', ports: defaultPorts('generic') }, 'poe-sw', { nextTag: next });
    expect((r.patch.ports as unknown[]).length).toBe(2); expect(r.patch.tag).toBe('PoE-9');
  });
  it('leaving a rack unmounts what was inside and drops the rack field; a rack cannot be mounted', () => {
    const r = swapDeviceType({ typeId: 'rack', tag: 'RK-1', catKey: 'network', rack: { ru: 12 } }, 'nswitch', { nextTag: next, mountedIds: ['a', 'b'] });
    expect(r.unmount).toEqual(['a', 'b']); expect(r.patch.rack).toBeUndefined(); expect('rack' in r.patch).toBe(true);
    const m = swapDeviceType({ typeId: 'nswitch', tag: 'SW-1', catKey: 'network', rackId: 'r', rackU: 3, rackH: 1 }, 'enclosure', { nextTag: next });
    expect(m.patch).toMatchObject({ rack: { ru: 6 }, rackId: undefined, rackU: undefined });
  });
  it('clears a camera type default cone and a label that repeated the old type', () => {
    const r = swapDeviceType({ typeId: 'cam-dome', catKey: 'camera', label: 'Camera (Dome/Turret)', fov: 80, range: 40 }, 'cam-fixed', { nextTag: next });
    expect(r.patch).toMatchObject({ fov: undefined, range: undefined, label: undefined });
  });
});
describe('rack geometry', () => {
  const items = [{ id: 'a', bottom: 10, h: 2 }, { id: 'b', bottom: 5, h: 1 }];
  it('fits / first free from the top / step', () => {
    expect(rackFits(items, 12, 12, 1)).toBe(true); expect(rackFits(items, 12, 11, 1)).toBe(false); expect(rackFits(items, 12, 8, 2)).toBe(true); expect(rackFits(items, 12, 9, 2)).toBe(false); expect(rackFits(items, 12, 12, 2)).toBe(false);
    expect(rackFirstFree(items, 12, 1)).toBe(12); expect(rackFirstFree(items, 12, 2)).toBe(8); expect(rackFirstFree([{ id: 'x', bottom: 1, h: 12 }], 12, 1)).toBeNull();
    expect(rackStep(items, 12, 'b', 1)).toBe(6); expect(rackStep(items, 12, 'a', 1)).toBe(11); expect(rackStep(items, 12, 'a', -1)).toBe(9);
  });
  it('rackRu defaults by type', () => { expect(rackRu({ data: { typeId: 'rack' } })).toBe(42); expect(rackRu({ data: { typeId: 'enclosure', rack: { ru: 9 } } })).toBe(9); });
});

import { rackPower, rackFeeds } from '../src/rack.js';
describe('rack power', () => {
  const rack = { data: { rack: { ru: 42, feeds: [{ id: 'A', name: 'Breaker A', amps: 20, volt: 120 }, { id: 'B', name: 'Breaker B', amps: 15, volt: 120 }] } } };
  const items = [
    { id: 'u1', data: { tag: 'UPS-1', label: 'UPS', typeId: 'generic', capW: 1000, powerFrom: 'A' } },
    { id: 'p1', data: { tag: 'PDU-1', label: 'PDU / power strip', typeId: 'generic', powerFrom: 'u1' } },
    { id: 's1', data: { tag: 'SW-1', watts: 150, powerFrom: 'p1' } },
    { id: 'n1', data: { tag: 'NVR-1', watts: 900, powerFrom: 'u1' } },
    { id: 'r1', data: { tag: 'RTR-1', watts: 40, powerFrom: 'B' } },
    { id: 'x1', data: { tag: 'X-1', watts: 30 } },
  ];
  it('adds load through UPS and PDU chains to the breaker feed', () => {
    const { nodes, unpowered } = rackPower(rack, items), n = (id: string) => nodes.find(x => x.id === id)!;
    expect(rackFeeds(rack)).toHaveLength(2);
    expect(n('A').watts).toBe(1050); expect(n('A').capW).toBe(1920); expect(n('A').over).toBe(false);
    expect(n('u1').watts).toBe(1050); expect(n('u1').over).toBe(true); // 1050 W on a 1000 W UPS
    expect(n('p1').watts).toBe(150); expect(n('B').watts).toBe(40);
    expect(unpowered).toEqual(['x1']);
  });
  it('survives a powerFrom loop', () => {
    const { nodes } = rackPower(rack, [{ id: 'a', data: { label: 'UPS', powerFrom: 'b', watts: 10 } }, { id: 'b', data: { label: 'PDU', powerFrom: 'a' } }]);
    expect(nodes.every(n => Number.isFinite(n.watts))).toBe(true);
  });
});

describe('ports for rack equipment', () => {
  it('UPS, PDU and server presets get real ports, shelf and cable manager get none', async () => {
    const { rackPresetPorts } = await import('../src/index');
    expect(rackPresetPorts('ups', 'generic')!.map(g => g.kind)).toEqual(['power-in', 'power-out', 'rj45']);
    expect(rackPresetPorts('pdu', 'generic')!.find(g => g.kind === 'power-out')!.count).toBe(8);
    expect(rackPresetPorts('server', 'generic')!.reduce((n, g) => n + (g.kind === 'rj45' ? g.count : 0), 0)).toBe(3);
    expect(rackPresetPorts('shelf', 'generic')).toBeUndefined(); expect(rackPresetPorts('cman', 'generic')).toBeUndefined();
    expect(rackPresetPorts('sw24', 'nswitch')!.map(g => g.count)).toEqual([24, 2]);
  });
});

describe('catalog items become devices with their ports', () => {
  const item = (specs: Record<string, unknown>, typeKey?: string) => ({ id: 'c1', vendor: 'Ubiquiti', model: 'USW-Pro-48-PoE', category: 'network' as const, typeKey, specs });
  it('splits PoE ports from plain ports and adds SFP, with watts from the PoE standard', async () => {
    const { catalogDevice } = await import('../src/index');
    const d = catalogDevice(item({ ports: 48, poePorts: 40, sfpPorts: 4, poeStandard: '802.3bt', rackUnits: 1, poeBudgetW: 600 }, 'poe-sw'));
    expect(d.ports!.map(g => [g.name, g.count, !!g.poe, g.watts ?? null])).toEqual([['PoE LAN', 40, true, 60], ['LAN', 8, false, null], ['SFP', 4, false, null]]);
    expect(d.data).toMatchObject({ label: 'Ubiquiti USW-Pro-48-PoE', catalogId: 'c1', poeBudget: 600 }); expect(d.rackH).toBe(1); expect(d.typeId).toBe('poe-sw');
  });
  it('rounds rack units up, defaults to 1U, and falls back to the type layout when specs have no ports', async () => {
    const { catalogDevice, isRackMountable } = await import('../src/index');
    expect(catalogDevice(item({ rackUnits: 1.5 }, 'nvr')).rackH).toBe(2);
    expect(catalogDevice(item({}, 'nswitch')).rackH).toBe(1);
    expect(catalogDevice(item({}, 'nswitch')).ports).toEqual(expect.arrayContaining([expect.objectContaining({ count: 24 })]));
    expect(isRackMountable({ typeKey: 'cam-dome', specs: {} })).toBe(false); expect(isRackMountable({ typeKey: 'cam-dome', specs: { rackUnits: 1 } })).toBe(true); expect(isRackMountable({ typeKey: 'nvr', specs: {} })).toBe(true);
  });
});
