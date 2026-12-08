// Install mode side panel: progress, a checklist of every device and cable, and port auto-fill.
import { useMemo, useState } from 'react';
import { deviceType, installProgress, type PortGroup } from '@fieldplan/shared';
import type { Rec } from './store';

const portLabel = (d: Rec | undefined, ref?: string) => { if (!ref || !d) return ''; const [g, n] = ref.split(':'), grp = (d.data.ports as PortGroup[] | undefined)?.find(x => x.id === g); return grp ? grp.name + ' ' + n : ''; };

export function InstallPanel({ recs, sheetName, onToggle, onFocus, onFill, onPin, onRack, notes }: {
  recs: Rec[]; sheetName: (id: string | null) => string; onToggle: (ids: string[], landed: boolean) => void; onFocus: (id: string) => void; onFill: () => void; onPin: (id: string) => void; onRack: (id: string) => void; notes: string[];
}) {
  const [q, setQ] = useState(''), [show, setShow] = useState<'todo' | 'all' | 'done'>('todo');
  const pr = useMemo(() => installProgress(recs), [recs]);
  const dev = useMemo(() => new Map(recs.filter(r => r.kind === 'device').map(d => [d.id, d])), [recs]);
  const tag = (id?: string | null) => (id ? String(dev.get(id)?.data.tag ?? deviceType(dev.get(id)?.data.typeId)?.label ?? '?') : '—');
  const items = useMemo(() => {
    const rows = recs.filter(r => r.kind === 'device' || r.kind === 'cable').map(r => r.kind === 'device'
      ? { r, name: String(r.data.tag ?? ''), sub: String(r.data.label || deviceType(r.data.typeId)?.label || r.data.typeId), ports: '' }
      : { r, name: String(r.data.tag ?? 'Cable'), sub: tag(r.data.from) + ' → ' + tag(r.data.to), ports: [portLabel(dev.get(r.data.from), r.data.fromPort), portLabel(dev.get(r.data.to), r.data.toPort)].filter(Boolean).join(' → ') });
    const needle = q.trim().toLowerCase();
    return rows.filter(x => (show === 'all' || (show === 'done') === !!x.r.data.landed) && (!needle || (x.name + ' ' + x.sub + ' ' + x.ports).toLowerCase().includes(needle)))
      .sort((a, b) => (a.r.kind === b.r.kind ? 0 : a.r.kind === 'device' ? -1 : 1) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [recs, q, show, dev]); // eslint-disable-line react-hooks/exhaustive-deps
  const where = (r: Rec) => (r.data.rackId ? 'Rack ' + String(dev.get(r.data.rackId)?.data.tag ?? '?') + ' · U' + r.data.rackU : r.data.landedPos ? 'pinned' : '');
  const unmapped = recs.filter(r => r.kind === 'cable' && r.data.landed && ((r.data.from && !r.data.fromPort) || (r.data.to && !r.data.toPort))).length;
  const bar = (label: string, p: { done: number; total: number }) => <div className="inst-bar"><span>{label}</span><div><i style={{ width: (p.total ? (p.done / p.total) * 100 : 0) + '%' }} /></div><b>{p.done}/{p.total}</b></div>;
  return (
    <div className="opts install">
      <h4>Landed · {pr.pct}%</h4>
      {bar('Devices', pr.devices)}{bar('Cables', pr.cables)}
      <p className="muted small">Tap a device or cable in the plan to mark it landed. Landing a cable fills its port on both ends (PoE ports for powered devices).</p>
      <div className="row"><button className="btn sm grow" disabled={!unmapped} onClick={onFill} title="Fill ports for landed cables that don't have one yet">Fill missing ports{unmapped ? ' (' + unmapped + ')' : ''}</button></div>
      {notes.length > 0 && <ul className="inst-notes">{notes.slice(0, 6).map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <div className="seg"><button className={show === 'todo' ? 'on' : ''} onClick={() => setShow('todo')}>To do</button><button className={show === 'done' ? 'on' : ''} onClick={() => setShow('done')}>Landed</button><button className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>All</button></div>
      <input placeholder="Search tag, device, port" value={q} onChange={e => setQ(e.target.value)} />
      <div className="inst-list">
        {items.map(({ r, name, sub, ports }) => <div key={r.id} className={'inst-row' + (r.data.landed ? ' done' : '')}>
          <input type="checkbox" aria-label={'Landed: ' + name} checked={!!r.data.landed} onChange={e => onToggle([r.id], e.target.checked)} />
          <button className="inst-main" onClick={() => onFocus(r.id)} title={sheetName(r.sheetId ?? null)}><b>{r.kind === 'device' ? name : '⌇ ' + name}</b><small>{sub}</small>{ports && <small className="mono">{ports}</small>}{(where(r) || r.data.landedNote) && <small className="where">{where(r)}{where(r) && r.data.landedNote ? ' · ' : ''}{r.data.landedNote}</small>}</button>
          {r.kind === 'device' && r.data.rackId ? <button className="btn sm inst-pin" title={'In rack ' + (dev.get(r.data.rackId)?.data.tag ?? '') + ' — open it'} onClick={() => onRack(r.data.rackId)}>🗄</button>
            : <button className={'btn sm inst-pin' + (r.data.landedPos ? ' set' : '')} title={r.data.landedPos ? 'Move the pin (where it was landed)' : 'Mark on the plan where it was landed'} onClick={() => onPin(r.id)}>📍</button>}
        </div>)}
        {!items.length && <p className="muted small">{show === 'todo' ? 'Everything is landed.' : 'Nothing here yet.'}</p>}
      </div>
      <div className="row"><button className="btn sm grow" onClick={() => onToggle(items.map(x => x.r.id), show !== 'done')} disabled={!items.length || show === 'all'}>{show === 'done' ? 'Un-land listed' : 'Land all listed'}</button></div>
    </div>
  );
}
