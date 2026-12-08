// Rack inside view: U-by-U elevation of a server rack or wall enclosure. Drag equipment (built-in gear, your catalog, devices already
// on the plan) onto a U, drag mounted gear to a new U, see ports and what is landed, and set up the rack's power.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RACK_PRESETS, catalogDevice, deviceType, isPowerGear, isRackMountable, isRackType, newId, portSummary, rackFeeds, rackFirstFree, rackFits, rackHeightFor, rackItems, rackPower,
  rackPresetPorts, rackRu, rackStep, type CatalogItem, type PortGroup, type RackFeed } from '@fieldplan/shared';
import { api } from '../api';
import type { EditorStore, Rec } from './store';
import { nextTag, placeDevice } from './tools';

const COLOR: Record<string, string> = { patch: '#4fd1c5', nswitch: '#5fb8ff', 'poe-sw': '#5fb8ff', 'generic-sw': '#5fb8ff', router: '#8fa8ff', firewall: '#8fa8ff', nvr: '#c496ff', modem: '#e8a33d', mconv: '#e8a33d', generic: '#7d8fa3' };
const UH = 34, W = 640, TOP = 8;
type Item = ReturnType<typeof rackItems>[number];
/** Something that can be put in the rack: how tall it is, what it is called, and a function that builds its device fields (fresh port ids each time). */
interface Spec { key: string; label: string; sub: string; h: number; typeId: string; tagPrefix: string; make: () => Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
type Drag = { kind: 'move'; id: string; h: number; grab: number; x0: number; y0: number; moved: boolean } | { kind: 'add'; spec: Spec; h: number; grab: number; x0: number; y0: number; moved: boolean };
type Tab = 'add' | 'rack' | 'power';

const presetSpec = (p: (typeof RACK_PRESETS)[number]): Spec => {
  const t = deviceType(p.typeId)!, ports = () => rackPresetPorts(p.id, p.typeId);
  return { key: 'preset:' + p.id, label: p.name, sub: p.h + 'U' + (ports() ? ' · ' + portSummary(ports()) : ''), h: p.h, typeId: p.typeId, tagPrefix: p.typeId === 'generic' ? p.id.slice(0, 3).toUpperCase() : t.tag,
    make: () => { const ps = ports(); return { catKey: t.cat === 'other' ? 'network' : t.cat, label: p.name, ...(ps ? { ports: ps } : {}) }; } };
};
const catalogSpec = (i: CatalogItem): Spec => {
  const d = catalogDevice(i), t = deviceType(d.typeId);
  return { key: 'cat:' + i.id, label: i.vendor + ' ' + i.model, sub: d.rackH + 'U' + (d.ports ? ' · ' + portSummary(d.ports) : '') + (i.name ? ' · ' + i.name : ''), h: d.rackH, typeId: d.typeId, tagPrefix: t?.tag || 'DEV',
    make: () => catalogDevice(i).data };
};

/** Small jacks drawn along the front of a mounted device so you can see what ports it has. */
function jacksOf(ports: readonly PortGroup[] | undefined): { c: string; gap: boolean }[] {
  const out: { c: string; gap: boolean }[] = [];
  for (const g of ports ?? []) {
    if (g.kind !== 'rj45' && g.kind !== 'sfp' && g.kind !== 'power-out') continue;
    const c = g.kind === 'sfp' ? '#e8a33d' : g.kind === 'power-out' ? '#9aa7b4' : g.poe ? '#3fb950' : '#5fb8ff';
    for (let i = 0; i < Math.min(g.count, 52); i++) out.push({ c, gap: i === 0 && out.length > 0 });
  }
  return out.slice(0, 64);
}

export function RackDialog({ store, rack, onClose, onSelect }: { store: EditorStore; rack: Rec; onClose: () => void; onSelect: (id: string) => void }) {
  const [tab, setTab] = useState<Tab>('add'), [src, setSrc] = useState<'gear' | 'catalog' | 'plan'>('gear'), [q, setQ] = useState(''), [allProducts, setAllProducts] = useState(false);
  const [pickU, setPickU] = useState<number | null>(null), [selId, setSelId] = useState<string | null>(null), [note, setNote] = useState('');
  const [drag, setDrag] = useState<Drag | null>(null), [pos, setPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const svgRef = useRef<SVGSVGElement>(null), sideRef = useRef<HTMLDivElement>(null);
  const version = useStoreTick(store);

  const devs = useMemo(() => store.all().filter(r => r.kind === 'device'), [store, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const ru = rackRu(rack), items = rackItems(devs, rack.id), used = items.reduce((s, i) => s + i.h, 0);
  const name = String(rack.data.tag ?? 'Rack') + (rack.data.label ? ' — ' + rack.data.label : '');
  const free = devs.filter(d => !d.data.rackId && d.id !== rack.id && !isRackType(d.data.typeId) && d.sheetId === rack.sheetId);
  const catalog = useQuery({ queryKey: ['catalog'], queryFn: () => api<CatalogItem[]>('/api/catalog'), enabled: src === 'catalog' && tab === 'add', staleTime: 60_000 });
  useEffect(() => { if (selId) sideRef.current?.scrollTo({ top: 0, behavior: 'smooth' }); }, [selId]);
  const rows = Array.from({ length: ru }, (_, i) => ru - i), H = ru * UH + 16;
  const sel = selId ? items.find(i => i.id === selId) : undefined;
  const at = (u: number) => items.find(i => u >= i.bottom && u <= i.bottom + i.h - 1);

  // ---- drag and drop (pointer events: mouse, finger and pencil) ----
  const uAt = (cy: number): number | null => { const r = svgRef.current?.getBoundingClientRect(); if (!r || !r.height) return null; return ru - Math.floor(((cy - r.top) * (H / r.height) - TOP) / UH); };
  const overRack = (cx: number, cy: number) => { const r = svgRef.current?.getBoundingClientRect(); return !!r && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom; };
  const target = useMemo(() => {
    if (!drag?.moved || !overRack(pos.x, pos.y)) return null;
    const u = uAt(pos.y); if (u === null) return null;
    const bottom = Math.max(1, Math.min(ru - drag.h + 1, u - drag.grab));
    return { bottom, ok: rackFits(items, ru, bottom, drag.h, drag.kind === 'move' ? drag.id : undefined) };
  }, [drag, pos]); // eslint-disable-line react-hooks/exhaustive-deps

  const dragRef = useRef<Drag | null>(null); dragRef.current = drag;
  const targetRef = useRef(target); targetRef.current = target;
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current; if (!d) return; setPos({ x: e.clientX, y: e.clientY });
      if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 5) setDrag({ ...d, moved: true });
    };
    const up = () => {
      const d = dragRef.current, t = targetRef.current; setDrag(null); if (!d) return;
      if (!d.moved) { if (d.kind === 'move') { setSelId(d.id); setTab('rack'); } else addAt(d.spec, pickU); return; } // a tap: select / add to the first free spot
      if (!t) return; if (!t.ok) return setNote('Not enough room there.');
      setNote(''); if (d.kind === 'move') store.edit(tx => tx.patch(d.id, { rackU: t.bottom }), d.id + ':rack'); else addAt(d.spec, t.bottom);
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setDrag(null); } };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up); window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); window.removeEventListener('keydown', key, true); };
  }, [!!drag]); // eslint-disable-line react-hooks/exhaustive-deps

  const startAdd = (e: React.PointerEvent, spec: Spec) => {
    if (e.button !== 0 || (e.pointerType !== 'mouse' && !(e.target as Element).closest('.grip'))) return; // on touch only the handle drags, so the list still scrolls
    if ((e.target as Element).closest('button.addbtn')) return;
    e.preventDefault(); setPos({ x: e.clientX, y: e.clientY }); setDrag({ kind: 'add', spec, h: spec.h, grab: spec.h - 1, x0: e.clientX, y0: e.clientY, moved: false });
  };
  const startMove = (e: React.PointerEvent, it: Item) => {
    if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
    const u = uAt(e.clientY) ?? it.bottom, grab = Math.max(0, Math.min(it.h - 1, u - it.bottom));
    setPos({ x: e.clientX, y: e.clientY }); setDrag({ kind: 'move', id: it.id, h: it.h, grab, x0: e.clientX, y0: e.clientY, moved: false });
  };

  // ---- editing ----
  const addAt = (spec: Spec, at?: number | null) => {
    const bottom = at && rackFits(items, ru, at, spec.h) ? at : rackFirstFree(items, ru, spec.h);
    if (!bottom) return setNote('No room for ' + spec.h + 'U.');
    const id = newId(), t = deviceType(spec.typeId);
    store.edit(tx => tx.put({ id, kind: 'device', sheetId: rack.sheetId, data: { catKey: t?.cat === 'other' || !t ? 'network' : t.cat, typeId: spec.typeId, x: rack.data.x, y: rack.data.y, rotation: 0, tag: nextTag(store, spec.tagPrefix), ...spec.make(), rackId: rack.id, rackU: bottom, rackH: spec.h } }));
    setNote(''); setPickU(null); setSelId(id);
  };
  const mountExisting = (d: Rec) => {
    const h = Number(d.data.rackH) || rackHeightFor(d.data.typeId), bottom = pickU && rackFits(items, ru, pickU, h) ? pickU : rackFirstFree(items, ru, h);
    if (!bottom) return setNote('No room for ' + h + 'U.');
    store.edit(tx => placeDevice(tx, store, d.id, rack.data.x, rack.data.y, { rackId: rack.id, rackU: bottom, rackH: h })); setNote(''); setPickU(null); setSelId(d.id);
  };
  const patch = (id: string, p: Record<string, unknown>, key?: string) => store.edit(tx => tx.patch(id, p), key ?? id + ':rack');
  const setU = (it: Item, bottom: number, h: number) => { if (!(bottom >= 1 && h >= 1)) return; if (!rackFits(items, ru, bottom, h, it.id)) return setNote('Not enough room there.'); setNote(''); patch(it.id, { rackU: bottom, rackH: h }); };
  const step = (it: Item, dir: 1 | -1) => { const b = rackStep(items, ru, it.id, dir); if (b === null) return setNote('No free space ' + (dir > 0 ? 'above' : 'below') + '.'); setNote(''); patch(it.id, { rackU: b }); };
  const unmount = (id: string) => { store.edit(tx => placeDevice(tx, store, id, rack.data.x + 30, rack.data.y + 30, { rackId: undefined, rackU: undefined, rackH: undefined })); setSelId(null); };
  const remove = (id: string) => { if (confirm('Delete this device and its cables?')) { store.edit(tx => { for (const c of store.all()) if (c.kind === 'cable' && (c.data.from === id || c.data.to === id)) tx.del(c.id); tx.del(id); }); setSelId(null); } };

  const feeds = rackFeeds(rack), power = rackPower(rack, items), panels = devs.filter(d => d.data.typeId === 'panel' || d.data.typeId === 'subpanel');
  const setFeeds = (next: RackFeed[]) => store.edit(tx => tx.patch(rack.id, { rack: { ...rack.data.rack, feeds: next } }), rack.id + ':feeds');
  const addFeed = () => setFeeds([...feeds, { id: newId(), name: 'Breaker ' + String.fromCharCode(65 + feeds.length % 26), amps: 20, volt: 120 }]);
  const editFeed = (id: string, p: Partial<RackFeed>) => setFeeds(feeds.map(f => f.id === id ? { ...f, ...p } : f));
  const delFeed = (id: string) => { setFeeds(feeds.filter(f => f.id !== id)); store.edit(tx => { for (const i of items) if (i.data.powerFrom === id) tx.patch(i.id, { powerFrom: undefined }); }); };

  // ---- what the Add tab lists ----
  const ql = q.trim().toLowerCase(), has = (s: string) => !ql || s.toLowerCase().includes(ql);
  const gear = useMemo(() => RACK_PRESETS.map(presetSpec).filter(s => has(s.label)), [ql]); // eslint-disable-line react-hooks/exhaustive-deps
  const products = useMemo(() => (catalog.data ?? []).filter(i => (allProducts || isRackMountable(i)) && has(i.vendor + ' ' + i.model + ' ' + i.name)).map(catalogSpec), [catalog.data, allProducts, ql]); // eslint-disable-line react-hooks/exhaustive-deps
  const specRow = (s: Spec) => <div key={s.key} className="rk-spec" onPointerDown={e => startAdd(e, s)} title="Drag onto the rack, or press Add">
    <span className="grip" title="Drag">⠿</span><div className="grow"><b>{s.label}</b><small>{s.sub}</small></div>
    <button className="btn sm addbtn" onClick={() => addAt(s, pickU)}>Add</button></div>;

  const dragLabel = drag?.moved ? (drag.kind === 'add' ? drag.spec.label : String(store.get(drag.id)?.data.tag ?? '')) : '';
  return (
    <div className="modal-back" onPointerDown={e => { if (e.target === e.currentTarget && !drag) onClose(); }}>
      <div className={'modal wide rack-dialog' + (drag?.moved ? ' dragging' : '')}>
        <div className="row"><h2 className="grow">{name} <small className="muted">{ru}U · {used}U used · {ru - used}U free · {items.filter(i => i.data.landed).length}/{items.length} landed</small></h2><button className="btn primary" onClick={onClose}>Done</button></div>
        <div className="rack-body">
          <div className="rack-elev">
            <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="rack-svg" role="img" aria-label="Rack elevation">
              <rect x={44} y={4} width={W - 52} height={H - 8} rx={6} fill="#0d1620" stroke="#3a4a5a" strokeWidth={3} />
              {rows.map((u, i) => { const y = TOP + i * UH, it = at(u); return <g key={u}>
                <text x={36} y={y + UH / 2 + 4} textAnchor="end" fontSize={11} fill="#6f8296">{u}</text>
                {!it && <rect x={50} y={y} width={W - 64} height={UH - 2} fill={pickU === u ? '#1b3550' : '#111c28'} stroke="#223142" className="rack-free" onClick={() => setPickU(pickU === u ? null : u)} />}
              </g>; })}
              {items.map(it => { const y = TOP + (ru - (it.bottom + it.h - 1)) * UH, h = it.h * UH - 2, c = COLOR[it.data.typeId] ?? '#5f7a9a', t = deviceType(it.data.typeId), jacks = jacksOf(it.data.ports);
                const jw = Math.min(11, Math.max(3.5, (W - 130) / Math.max(1, jacks.length + 2))), isSel = it.id === selId, ghost = drag?.kind === 'move' && drag.id === it.id && drag.moved;
                let jx = 60;
                return <g key={it.id} className="rack-item" opacity={ghost ? 0.3 : 1} onPointerDown={e => startMove(e, it)} style={{ touchAction: 'none' }}>
                  <rect x={50} y={y} width={W - 64} height={h} rx={3} fill={c} fillOpacity={0.22} stroke={isSel ? '#fff' : c} strokeWidth={isSel ? 2.6 : it.data.landed ? 2.4 : 1} strokeDasharray={it.data.landed || isSel ? undefined : '5 4'} />
                  <text x={60} y={y + 15} fontSize={13} fontWeight={700} fill="#e6eef6" pointerEvents="none">{it.data.tag}<tspan fontWeight={400} fill="#9fb3c6"> {it.data.label || t?.label}</tspan></text>
                  {it.data.landed && <text x={W - 24} y={y + 18} textAnchor="end" fontSize={14} fill="#3fb950" pointerEvents="none">✓</text>}
                  {jacks.length > 0 && <g pointerEvents="none">{jacks.map((j, k) => { if (j.gap) jx += jw; const x = jx; jx += jw + 1.5; return <rect key={k} x={x} y={y + (it.h > 1 ? 24 : 21)} width={jw} height={it.h > 1 ? 10 : 8} rx={1.5} fill={j.c} fillOpacity={0.85} />; })}</g>}
                  {it.h > 1 && <text x={60} y={y + h - 8} fontSize={10.5} fill="#6f8296" pointerEvents="none">{it.h}U{it.data.ports ? ' · ' + portSummary(it.data.ports) : ''}</text>}
                </g>; })}
              {target && drag && <rect x={50} y={TOP + (ru - (target.bottom + drag.h - 1)) * UH} width={W - 64} height={drag.h * UH - 2} rx={3} fill={target.ok ? '#3fb950' : '#f85149'} fillOpacity={0.28} stroke={target.ok ? '#3fb950' : '#f85149'} strokeWidth={2} pointerEvents="none" />}
              {pickU !== null && !drag && <text x={W / 2} y={TOP + (ru - pickU) * UH + UH / 2 + 4} textAnchor="middle" fontSize={12} fill="#9fd0ff" pointerEvents="none">U{pickU} — Add puts the next piece here</text>}
            </svg>
          </div>

          <div className="rack-side" ref={sideRef}>
            <div className="seg rk-tabs"><button className={tab === 'add' ? 'on' : ''} onClick={() => setTab('add')}>Add equipment</button><button className={tab === 'rack' ? 'on' : ''} onClick={() => setTab('rack')}>In this rack ({items.length})</button><button className={tab === 'power' ? 'on' : ''} onClick={() => setTab('power')}>Power</button></div>
            {note && <div className="bad small">{note}</div>}

            {sel && <div className="rk-card">
              <div className="row"><h4 className="grow">{sel.data.tag} <small className="muted">{sel.data.label || deviceType(sel.data.typeId)?.label}</small></h4><button className="btn sm" onClick={() => setSelId(null)} title="Close">✕</button></div>
              <div className="rk-grid">
                <label>Tag<input value={sel.data.tag ?? ''} maxLength={40} onChange={e => patch(sel.id, { tag: e.target.value || undefined }, sel.id + ':tag')} /></label>
                <label>Name<input value={sel.data.label ?? ''} maxLength={200} onChange={e => patch(sel.id, { label: e.target.value || undefined }, sel.id + ':label')} /></label>
                <label>Bottom U<input type="number" min={1} max={ru} value={sel.bottom} onChange={e => setU(sel, Number(e.target.value), sel.h)} /></label>
                <label>Height (U)<input type="number" min={1} max={ru} value={sel.h} onChange={e => setU(sel, sel.bottom, Number(e.target.value))} /></label>
                <label>Draws (W)<input type="number" min={0} step={5} value={sel.data.watts ?? ''} placeholder="0" onChange={e => patch(sel.id, { watts: e.target.value === '' ? undefined : Number(e.target.value) }, sel.id + ':w')} /></label>
                <label>Powered from<select value={sel.data.powerFrom ?? ''} onChange={e => patch(sel.id, { powerFrom: e.target.value || undefined })}><option value="">No power</option>
                  {feeds.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}{items.filter(o => o.id !== sel.id && isPowerGear(o)).map(o => <option key={o.id} value={o.id}>{o.data.tag} {o.data.label}</option>)}</select></label>
                {isPowerGear(sel) && <label>Capacity (W)<input type="number" min={0} step={50} value={sel.data.capW ?? ''} placeholder="cap" onChange={e => patch(sel.id, { capW: e.target.value === '' ? undefined : Number(e.target.value) }, sel.id + ':cap')} /></label>}
              </div>
              <p className="small rk-ports"><b>Ports:</b> {sel.data.ports?.length ? portSummary(sel.data.ports) : <span className="muted">none yet</span>}</p>
              <div className="row wrap">
                <button className="btn sm" onClick={() => step(sel, 1)}>▲ Up</button><button className="btn sm" onClick={() => step(sel, -1)}>▼ Down</button>
                <button className="btn sm" onClick={() => onSelect(sel.id)} title="Closes the rack and opens this device in the plan inspector">Edit ports &amp; details →</button>
                <span className="grow" />
                <button className="btn sm" title="Take it out of the rack (keeps it on the plan)" onClick={() => unmount(sel.id)}>Take out</button><button className="btn sm danger" onClick={() => remove(sel.id)}>Delete</button>
              </div>
            </div>}

            {tab === 'add' && <div className="rk-pane">
              <div className="seg"><button className={src === 'gear' ? 'on' : ''} onClick={() => setSrc('gear')}>Rack gear</button><button className={src === 'catalog' ? 'on' : ''} onClick={() => setSrc('catalog')}>My catalog</button><button className={src === 'plan' ? 'on' : ''} onClick={() => setSrc('plan')}>On this plan ({free.length})</button></div>
              <input placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} />
              <p className="muted small">{drag ? 'Drop on a U in the rack.' : pickU !== null ? 'Add puts the next piece at U' + pickU + '.' : 'Drag onto the rack (use the ⠿ handle on a tablet), or press Add to use the first free spot. Click a free U first to choose where.'}</p>
              <div className="rk-list">
                {src === 'gear' && gear.map(specRow)}
                {src === 'catalog' && <>
                  <label className="inline small"><input type="checkbox" checked={allProducts} onChange={e => setAllProducts(e.target.checked)} /> Show every product, not just rack gear</label>
                  {catalog.isLoading ? <p className="muted small">Loading your catalog…</p> : catalog.isError ? <p className="bad small">Couldn't load the catalog (offline?).</p>
                    : !products.length ? <p className="muted small">{catalog.data?.length ? 'No matches. Tick “Show every product” to include items that aren’t marked as rack gear.' : 'Your catalog is empty. Add or import products on the Catalog page.'}</p> : products.map(specRow)}
                </>}
                {src === 'plan' && (free.length ? free.filter(d => has(String(d.data.tag) + ' ' + String(d.data.label ?? '') + ' ' + (deviceType(d.data.typeId)?.label ?? ''))).map(d => <div key={d.id} className="rk-spec">
                  <div className="grow"><b>{d.data.tag}</b> {d.data.label || deviceType(d.data.typeId)?.label}<small>{(Number(d.data.rackH) || rackHeightFor(d.data.typeId))}U{d.data.ports?.length ? ' · ' + portSummary(d.data.ports) : ''}</small></div>
                  <button className="btn sm addbtn" onClick={() => mountExisting(d)}>Mount</button></div>) : <p className="muted small">Every device on this sheet is already in a rack, or none have been placed.</p>)}
              </div>
            </div>}

            {tab === 'rack' && <div className="rk-pane"><div className="rk-list">
              {[...items].sort((a, b) => b.bottom - a.bottom).map(it => <div key={it.id} className={'rk-spec pick' + (it.id === selId ? ' on' : '')} onClick={() => setSelId(it.id)}>
                <span className="u">U{it.bottom}{it.h > 1 ? '–' + (it.bottom + it.h - 1) : ''}</span>
                <div className="grow"><b>{it.data.tag}</b> {it.data.label || deviceType(it.data.typeId)?.label}<small>{it.data.ports?.length ? portSummary(it.data.ports) : 'no ports'}{it.data.landed ? ' · landed ✓' : ''}</small></div></div>)}
              {!items.length && <p className="muted small">Empty. Drag equipment from the Add tab onto the rack.</p>}
            </div></div>}

            {tab === 'power' && <div className="rk-pane">
              <div className="row"><h4 className="grow">Breaker feeds</h4><button className="btn sm" onClick={addFeed}>+ Breaker feed</button></div>
              {feeds.map(f => <div className="rk-feed" key={f.id}>
                <div className="rk-grid">
                  <label>Name<input value={f.name} onChange={e => editFeed(f.id, { name: e.target.value })} /></label>
                  <label>Amps<input type="number" min={5} max={200} value={f.amps} onChange={e => editFeed(f.id, { amps: Number(e.target.value) || 20 })} /></label>
                  <label>Volts<input type="number" min={12} max={600} value={f.volt} onChange={e => editFeed(f.id, { volt: Number(e.target.value) || 120 })} /></label>
                  <label>Circuit<input placeholder="e.g. 14" value={f.breaker ?? ''} onChange={e => editFeed(f.id, { breaker: e.target.value || undefined })} /></label>
                  {panels.length > 0 && <label>Panel<select value={f.panelId ?? ''} onChange={e => editFeed(f.id, { panelId: e.target.value || undefined })}><option value="">—</option>{panels.map(d => <option key={d.id} value={d.id}>{d.data.tag}</option>)}</select></label>}
                  <label>&nbsp;<button className="btn sm danger" onClick={() => delFeed(f.id)}>Remove</button></label>
                </div></div>)}
              {power.nodes.map(n => <div key={n.id} className={'small ' + (n.over ? 'bad' : 'muted')}>{n.name}: {n.watts} W{n.capW ? ' of ' + n.capW + ' W' : ''}{n.over ? ' — overloaded' : ''}{n.loops ? ' — power loop' : ''}</div>)}
              {power.unpowered.length > 0 && <div className="small bad">No power source: {power.unpowered.map(id => store.get(id)?.data.tag).join(', ')}</div>}
              {!feeds.length && <p className="muted small">Add a breaker feed, then pick it under “Powered from” on each device (or on each UPS / PDU). Add as many UPS and PDU units as you need from the Rack gear list.</p>}
              <p className="muted small">Equipment is a normal device: land cables to it in Install mode, and it shows in the cable schedule and PoE checks.</p>
            </div>}
          </div>
        </div>
        {drag?.moved && <div className="rk-chip" style={{ left: pos.x + 14, top: pos.y + 10 }}>{dragLabel}</div>}
      </div>
    </div>
  );
}

/** Re-render when the store changes. */
function useStoreTick(store: EditorStore) {
  const [v, setV] = useState(store.version);
  useEffect(() => store.subscribe(() => setV(store.version)), [store]);
  return v;
}
