// Install tracking: mark devices and cables as "landed" (installed) and fill in port mappings for the cables landed.
// Pure functions over plain records, so the editor and the tests share them.
import type { Rec } from './checks.js';
import { PORT_KIND_LABELS, portRef, type PortGroup, type PortKind } from './ports.js';

export type End = 'from' | 'to';

/** Port kinds a cable type plugs into, best first, for the given end (from = source side). */
export function portKindsFor(cableType: string, end: End): PortKind[] {
  const t = cableType.toLowerCase();
  if (/^cat|ethernet/.test(t)) return ['rj45'];
  if (t === 'fiber') return ['sfp', 'fiber'];
  if (t.startsWith('coax')) return ['coax'];
  if (t.startsWith('spk')) return ['audio'];
  if (t.startsWith('nm')) return end === 'from' ? ['power-out', 'power-in'] : ['power-in', 'power-out'];
  if (t.startsWith('sec')) return ['serial', 'input', 'relay', 'dc-in', 'other'];
  if (t.startsWith('lv')) return end === 'from' ? ['dc-out', 'input', 'other'] : ['dc-in', 'input', 'other'];
  return ['rj45', 'other'];
}

export interface Assignment { end: End; devId: string; ref: string; /** the port list to store on the device when a group had to be added */ newPorts?: PortGroup[] }
export interface LandResult {
  /** data patches per cable id (landed flags + port refs + auto flags) */
  cables: Map<string, Record<string, unknown>>;
  /** new `ports` arrays per device id, where a group was added */
  devices: Map<string, PortGroup[]>;
  /** human-readable problems, e.g. "SW-1: no free RJ45 port for C-4" */
  notes: string[];
  assigned: number;
}

const live = (recs: readonly Rec[]) => recs.filter(r => !r.deleted);
const parseRef = (ref?: string) => { const [g, n] = (ref ?? '').split(':'); return g && Number(n) ? { g, n: Number(n) } : null; };
let gseq = 0; const newGroupId = () => 'a' + (++gseq).toString(36) + Math.random().toString(36).slice(2, 5);

/**
 * Land (or un-land) cables and fill their port mappings. For each connected end without a port, the lowest free port in
 * the first compatible group is used — PoE ports when the far end is a powered device, plain ports otherwise. A device with no
 * compatible port group at all (a camera, say) gets one added. Ports set by hand are never changed; ports filled here are
 * flagged (`autoFrom` / `autoTo`) so un-landing the cable frees them again.
 */
export function landCables(recs: readonly Rec[], cableIds: readonly string[], landed: boolean, at = new Date().toISOString()): LandResult {
  const out: LandResult = { cables: new Map(), devices: new Map(), notes: [], assigned: 0 };
  const items = live(recs), dev = new Map(items.filter(r => r.kind === 'device').map(d => [d.id, d])), cab = new Map(items.filter(r => r.kind === 'cable').map(c => [c.id, c]));
  // working copies, updated as we go so the next cable sees the ports the previous one took
  const ports = new Map<string, PortGroup[]>([...dev].map(([id, d]) => [id, structuredClone((d.data.ports as PortGroup[] | undefined) ?? [])]));
  const cdata = new Map<string, Record<string, any>>([...cab].map(([id, c]) => [id, { ...c.data }])); // eslint-disable-line @typescript-eslint/no-explicit-any
  const used = (devId: string, exceptCable: string) => {
    const u = new Set<string>();
    for (const [cid, d] of cdata) { if (cid === exceptCable) continue; if (d.from === devId && d.fromPort) u.add(d.fromPort); if (d.to === devId && d.toPort) u.add(d.toPort); }
    return u;
  };
  const tagOf = (id: string) => dev.get(id)?.data.tag ?? dev.get(id)?.data.typeId ?? '?';
  const patch = (id: string, p: Record<string, unknown>) => { Object.assign(cdata.get(id)!, p); out.cables.set(id, { ...(out.cables.get(id) ?? {}), ...p }); };

  for (const id of cableIds) {
    const c = cdata.get(id); if (!c) continue;
    if (!landed) {
      const p: Record<string, unknown> = { landed: false, landedAt: undefined };
      if (c.autoFrom) { p.fromPort = undefined; p.autoFrom = undefined; }
      if (c.autoTo) { p.toPort = undefined; p.autoTo = undefined; }
      patch(id, p); continue;
    }
    patch(id, { landed: true, landedAt: at });
    for (const end of ['from', 'to'] as const) {
      const devId = c[end] as string | null | undefined, portKey = end === 'from' ? 'fromPort' : 'toPort';
      if (!devId || !dev.has(devId) || c[portKey]) continue;
      const other = dev.get((end === 'from' ? c.to : c.from) as string);
      const wantPoe = !!other && Number(other.data.watts) > 0 && c.category !== 'electrical' && /^cat|ethernet/i.test(String(c.cableType));
      const kinds = portKindsFor(String(c.cableType), end), list = ports.get(devId)!, taken = used(devId, id);
      let ref: string | null = null, any = false;
      for (const kind of kinds) {
        const groups = list.filter(g => g.kind === kind).sort((a, b) => (wantPoe ? Number(!!b.poe) - Number(!!a.poe) : Number(!!a.poe) - Number(!!b.poe)));
        if (groups.length) any = true;
        for (const g of groups) { for (let n = 1; n <= g.count && !ref; n++) if (!taken.has(portRef(g.id, n))) ref = portRef(g.id, n); if (ref) break; }
        if (ref) break;
      }
      if (!ref && !any) { // nothing of that kind on the device: add one port group for it
        const kind = kinds[0]!, g: PortGroup = { id: newGroupId(), name: kind === 'rj45' ? 'LAN' : PORT_KIND_LABELS[kind].split(' /')[0]!, kind, count: 1 };
        list.push(g); out.devices.set(devId, list); ref = portRef(g.id, 1);
      }
      if (!ref) { out.notes.push(`${tagOf(devId)}: no free ${PORT_KIND_LABELS[kinds[0]!].split(' /')[0]} port for ${c.tag ?? 'a cable'}`); continue; }
      patch(id, { [portKey]: ref, [end === 'from' ? 'autoFrom' : 'autoTo']: true }); out.assigned++;
    }
  }
  return out;
}

/** Progress counts for the header: landed / total, devices and cables. */
export function installProgress(recs: readonly Rec[]) {
  const items = live(recs), count = (kind: string) => { const l = items.filter(r => r.kind === kind); return { done: l.filter(r => r.data.landed).length, total: l.length }; };
  const devices = count('device'), cables = count('cable'), total = devices.total + cables.total, done = devices.done + cables.done;
  return { devices, cables, total, done, pct: total ? Math.round((done / total) * 100) : 0 };
}
