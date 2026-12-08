// Server racks and wall enclosures: devices that hold other devices in U positions, plus the field changes that happen
// when a device's type is swapped.
import { defaultPorts, type PortGroup } from './ports.js';
import { deviceType } from './devicetypes.js';

export const RACK_TYPES: Readonly<Record<string, { ru: number }>> = { rack: { ru: 42 }, enclosure: { ru: 6 } };
export const isRackType = (typeId: string) => typeId in RACK_TYPES;
export const MAX_RU = 60;

/** Equipment you can add to a rack: the device type it creates, its height in U and a label. */
export const RACK_PRESETS: readonly { id: string; name: string; typeId: string; h: number }[] = [
  { id: 'patch24', name: 'Patch panel 24p', typeId: 'patch', h: 1 },
  { id: 'sw24', name: 'Switch 24p', typeId: 'nswitch', h: 1 },
  { id: 'poe48', name: 'PoE switch 48p', typeId: 'poe-sw', h: 1 },
  { id: 'router', name: 'Router / firewall', typeId: 'router', h: 1 },
  { id: 'nvr', name: 'NVR', typeId: 'nvr', h: 2 },
  { id: 'modem', name: 'Modem / ONT', typeId: 'modem', h: 1 },
  { id: 'mconv', name: 'Media converter', typeId: 'mconv', h: 1 },
  { id: 'ups', name: 'UPS', typeId: 'generic', h: 2 },
  { id: 'server', name: 'Server', typeId: 'generic', h: 2 },
  { id: 'pdu', name: 'PDU / power strip', typeId: 'generic', h: 1 },
  { id: 'shelf', name: 'Shelf', typeId: 'generic', h: 1 },
  { id: 'cman', name: 'Cable manager', typeId: 'generic', h: 1 },
];
/** Default height (U) when mounting an existing device of this type. */
export const rackHeightFor = (typeId: string) => RACK_PRESETS.find(p => p.typeId === typeId && p.typeId !== 'generic')?.h ?? 1;

export interface RackItem { id: string; bottom: number; h: number }
/** Mounted devices of a rack: records with `rackId` = the rack's id and a bottom U. */
export function rackItems(devs: readonly { id: string; data: Record<string, any> }[], rackId: string): (RackItem & { data: Record<string, any> })[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  return devs.filter(d => d.data.rackId === rackId && Number(d.data.rackU) >= 1).map(d => ({ id: d.id, bottom: Number(d.data.rackU), h: Math.max(1, Number(d.data.rackH) || 1), data: d.data }));
}
export const rackRu = (rack: { data: Record<string, any> }) => Math.min(MAX_RU, Math.max(1, Number(rack.data.rack?.ru) || RACK_TYPES[rack.data.typeId]?.ru || 12)); // eslint-disable-line @typescript-eslint/no-explicit-any
export function rackFits(items: readonly RackItem[], ru: number, bottom: number, h: number, ignoreId?: string) {
  if (bottom < 1 || bottom + h - 1 > ru) return false;
  return items.every(i => i.id === ignoreId || bottom + h - 1 < i.bottom || bottom > i.bottom + i.h - 1);
}
/** The top-most free run of `h` U (racks are filled from the top, like v1). */
export function rackFirstFree(items: readonly RackItem[], ru: number, h: number, ignoreId?: string): number | null {
  for (let b = ru - h + 1; b >= 1; b--) if (rackFits(items, ru, b, h, ignoreId)) return b;
  return null;
}
/** Move an item by one step up (+1) or down (-1) into free space; returns the new bottom or null. */
export function rackStep(items: readonly RackItem[], ru: number, id: string, dir: 1 | -1): number | null {
  const it = items.find(i => i.id === id); if (!it) return null;
  for (let b = it.bottom + dir; b >= 1 && b + it.h - 1 <= ru; b += dir) if (rackFits(items, ru, b, it.h, id)) return b;
  return null;
}

const sig = (ports?: readonly PortGroup[]) => JSON.stringify((ports ?? []).map(p => [p.name, p.kind, p.count, !!p.poe, p.watts ?? null, p.speed ?? null]));
/** True when a device's ports are exactly its type's starting layout (nobody has customised them). */
export const hasDefaultPorts = (ports: readonly PortGroup[] | undefined, typeId: string) => sig(ports) === sig(defaultPorts(typeId));

export interface SwapResult {
  /** field changes for the device (undefined = remove the field) */
  patch: Record<string, unknown>;
  /** devices mounted in this rack that must be taken out (the device is no longer a rack) */
  unmount: string[];
  /** what changed, for a one-line message */
  notes: string[];
}
/**
 * Everything that follows from changing a device's type: category, an auto tag re-prefixed to the new type, ports reset to the
 * new type's layout (unless the ports were customised), coverage back to the type default, rack fields added or dropped,
 * and a label that merely repeated the old type's name cleared. Customised ports and hand-written tags/labels are kept.
 */
export function swapDeviceType(data: Record<string, any>, newTypeId: string, opts: { nextTag: (prefix: string) => string; mountedIds?: readonly string[] }): SwapResult { // eslint-disable-line @typescript-eslint/no-explicit-any
  const old = deviceType(data.typeId), nt = deviceType(newTypeId), notes: string[] = [], unmount: string[] = [];
  const patch: Record<string, unknown> = { typeId: newTypeId };
  if (!nt) return { patch, unmount, notes };
  patch.catKey = nt.cat === 'other' ? data.catKey : nt.cat;
  patch.fov = undefined; patch.range = undefined;
  // tag: re-prefix only automatic tags (PREFIX-number)
  const oldPrefix = old?.tag, auto = oldPrefix && new RegExp('^' + oldPrefix.replace(/[^A-Za-z0-9]/g, '\\$&') + '-\\d+$').test(String(data.tag ?? ''));
  if ((!data.tag || auto) && nt.tag !== oldPrefix) { patch.tag = opts.nextTag(nt.tag || 'DEV'); notes.push('tag ' + patch.tag); }
  if (old && data.label === old.label) patch.label = undefined;
  // ports
  const ports = defaultPorts(newTypeId);
  if (!data.ports || hasDefaultPorts(data.ports, data.typeId)) {
    if (ports) { patch.ports = ports; notes.push('ports'); } else if (data.ports) { patch.ports = undefined; notes.push('ports cleared'); }
  } else notes.push('kept your custom ports');
  // racks
  if (isRackType(newTypeId)) {
    if (!data.rack || !isRackType(data.typeId)) { patch.rack = { ru: RACK_TYPES[newTypeId]!.ru }; notes.push(RACK_TYPES[newTypeId]!.ru + 'U rack'); }
    else if (data.typeId !== newTypeId && Number(data.rack.ru) === RACK_TYPES[data.typeId]!.ru) { patch.rack = { ...data.rack, ru: RACK_TYPES[newTypeId]!.ru }; }
    patch.rackId = undefined; patch.rackU = undefined; patch.rackH = undefined; // a rack can't sit inside another
  } else if (isRackType(data.typeId)) {
    patch.rack = undefined; unmount.push(...(opts.mountedIds ?? [])); if (unmount.length) notes.push(unmount.length + ' device(s) taken out of the rack');
  }
  if (data.typeId !== newTypeId && !isRackType(newTypeId) && data.rackId && !isRackType(data.typeId)) patch.rackH = rackHeightFor(newTypeId); // stays mounted, new height
  return { patch, unmount, notes };
}

// ---- rack power: any number of breaker feeds, UPS units and PDUs, chained by "powered from" ----
export interface RackFeed { id: string; name: string; amps: number; volt: number; panelId?: string; breaker?: string }
export const rackFeeds = (rack: { data: Record<string, any> }): RackFeed[] => (Array.isArray(rack.data.rack?.feeds) ? rack.data.rack.feeds : []) as RackFeed[]; // eslint-disable-line @typescript-eslint/no-explicit-any
export const isPowerGear = (d: { data: Record<string, any> }) => /\b(ups|pdu|power strip)\b/i.test(String(d.data.label ?? '') + ' ' + String(d.data.typeId ?? '')); // eslint-disable-line @typescript-eslint/no-explicit-any

export interface PowerNode { id: string; name: string; kind: 'feed' | 'gear'; watts: number; capW?: number; over: boolean; loops?: boolean }
/**
 * Load per breaker feed and per UPS/PDU. A device's `powerFrom` names a feed id or another mounted device (a UPS or PDU); load
 * adds up through the chain. Capacity is amps × volt × 0.8 (continuous load) for feeds, and the `capW` field for UPS/PDU gear.
 */
export function rackPower(rack: { data: Record<string, any> }, items: readonly { id: string; data: Record<string, any> }[]): { nodes: PowerNode[]; unpowered: string[] } { // eslint-disable-line @typescript-eslint/no-explicit-any
  const feeds = rackFeeds(rack), byId = new Map(items.map(i => [i.id, i])), own = new Map(items.map(i => [i.id, Math.max(0, Number(i.data.watts) || 0)]));
  const total = new Map<string, number>(), loops = new Set<string>();
  const unpowered: string[] = [];
  for (const i of items) {
    const w = own.get(i.id) ?? 0;
    // add this device's own watts to every upstream UPS/PDU and the feed at the end of the chain
    const seen = new Set<string>([i.id]); let cur = i.data.powerFrom as string | undefined, ok = false;
    while (cur && !seen.has(cur)) { seen.add(cur); total.set(cur, (total.get(cur) ?? 0) + w); if (feeds.some(f => f.id === cur)) { ok = true; break; } cur = byId.get(cur)?.data.powerFrom; }
    if (cur && seen.has(cur)) loops.add(i.id);
    if (!ok && (w > 0 || i.data.powerFrom) && !isPowerGear(i)) unpowered.push(i.id);
  }
  const nodes: PowerNode[] = [
    ...feeds.map(f => { const capW = Math.round(f.amps * f.volt * 0.8), watts = Math.round(total.get(f.id) ?? 0); return { id: f.id, name: f.name, kind: 'feed' as const, watts, capW, over: watts > capW }; }),
    ...items.filter(isPowerGear).map(i => { const capW = Number(i.data.capW) || undefined, watts = Math.round(total.get(i.id) ?? 0); return { id: i.id, name: String(i.data.tag ?? '') + ' ' + String(i.data.label ?? ''), kind: 'gear' as const, watts, capW, over: !!capW && watts > capW, loops: loops.has(i.id) || undefined }; }),
  ];
  return { nodes, unpowered };
}
