import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { landCables, newId, type ProjectRecord, type ProjectSummary } from '@fieldplan/shared';
import { api, can, ApiError, fileUrl } from '../api';
import { loadLocal, mergeLocal, type LocalRec } from '../editor/offline';
import { useMe } from '../App';
import { EditorStore, useStoreVersion } from '../editor/store';
import { EditorCanvas, type Placement } from '../editor/EditorCanvas';
import { Palette, type Picks } from '../editor/Palette';
import { ChecksView, useChecks } from '../components/ChecksView';
import { InstallPanel } from '../editor/InstallPanel';
import { RackDialog } from '../editor/RackDialog';
import { PanelDialog } from '../editor/PanelDialog';
import { ExportMenu } from '../editor/ExportMenu';
import { CanvasDialog } from '../editor/CanvasDialog';
import { canvasOf } from '../editor/canvas';
import { Inspector, uploadUnderlay } from '../editor/Inspector';
import { useConeOptions } from '../editor/ConeControls';
import { modeOf, type Mode, type Tool } from '../editor/tools';
import { lockModeOf } from '@fieldplan/shared';
import type { SceneRec } from '../editor/Scene';

interface Snapshot { project: ProjectSummary; seq: number; records: ProjectRecord[] }
interface EditorSnapshot { project: ProjectSummary; seq: number; records: LocalRec[]; dirty: string[]; offline: boolean }

/** Server copy plus this device's unsent edits; if the server can't be reached, the copy kept on this device. */
async function loadSnapshot(id: string): Promise<EditorSnapshot> {
  const local = await loadLocal(id);
  try {
    const net = await api<Snapshot>('/api/projects/' + encodeURIComponent(id) + '/snapshot'), m = mergeLocal(net.records, local);
    return { project: net.project, seq: net.seq, records: m.records, dirty: m.dirty, offline: false };
  } catch (e) {
    if (e instanceof ApiError || !local?.project) throw e;
    return { project: local.project as ProjectSummary, seq: local.seq, records: local.records, dirty: local.dirty, offline: true };
  }
}

export function Editor() {
  const { id = '' } = useParams(), me = useMe().data;
  const snap = useQuery({ queryKey: ['editor-snapshot', id], queryFn: () => loadSnapshot(id), staleTime: Infinity, gcTime: 0 });
  if (snap.isLoading) return <div className="page muted">Loading…</div>;
  if (snap.isError) return <div className="page"><div className="bad">{snap.error.message}</div></div>;
  if (!can(me, 'project:write')) return <div className="page"><div className="bad">Your role can't edit plans.</div><Link to={'/p/' + id}>Back to the project</Link></div>;
  return <EditorShell key={id} id={id} snapshot={snap.data!} />;
}

function EditorShell({ id, snapshot }: { id: string; snapshot: EditorSnapshot }) {
  const nav = useNavigate(), qc = useQueryClient();
  const store = useMemo(() => { const st = new EditorStore(id, snapshot, snapshot.dirty); st.project = snapshot.project; return st; }, [id, snapshot]);
  const [, netTick] = useState(0);
  useEffect(() => { const f = () => netTick(n => n + 1); window.addEventListener('online', f); window.addEventListener('offline', f); return () => { window.removeEventListener('online', f); window.removeEventListener('offline', f); }; }, []);
  const version = useStoreVersion(store);
  const [sheetId, setSheet] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [placement, setPlacement] = useState<Placement>({ typeId: 'cam-dome' });
  const [mode, setModeState] = useState<Mode>('build');
  const [picks, setPicks] = useState<Picks>({ wall: 'stud', door: 'single', window: 'fixed', surface: 'tile', cable: 'cat6' });
  const setPick = (k: keyof Picks, v: string) => setPicks(p => ({ ...p, [k]: v }));
  // Automatic building lock: going back to Build unlocks walls, doors, windows and floors, so ask first.
  const canEnter = (m: Mode) => m === mode || m !== 'build' || lockModeOf(store.meta()?.data) === 'manual' || confirm('Unlock the building to edit walls, doors, windows and floors?\n\nThey lock again when you switch to Systems or Install.');
  const setMode = (m: Mode) => { if (!canEnter(m)) return; setModeState(m); setTool(m === 'build' ? 'wall' : m === 'install' ? 'land' : 'device'); setSel(new Set()); };
  const changeTool = (t: Tool) => { const m = modeOf(t); if (m && !canEnter(m)) return; if (m) setModeState(m); setTool(t); if (t !== 'select') setSel(new Set()); };
  const [sel, setSel] = useState<ReadonlySet<string>>(new Set());
  const [cones, setCones] = useConeOptions();
  const [panelId, setPanelId] = useState<string | null>(null), [checksOpen, setChecksOpen] = useState(false);
  const [canvasOpen, setCanvasOpen] = useState(false), [snapOn, setSnapOn] = useState(true), [msg, setMsg] = useState('');
  const fileIn = useRef<HTMLInputElement>(null);
  // Keep underlay images on the device so the plan still draws with no signal.
  useEffect(() => { for (const r of store.all()) if (r.kind === 'underlay' && r.data.fileSha) void fetch(fileUrl(r.data.fileSha)).catch(() => undefined); }, [store, version]);
  const wasOffline = useRef(snapshot.offline);
  useEffect(() => {
    if (store.saveState === 'saved' && store.restored > 0) { setMsg('Sent ' + store.restored + ' edit' + (store.restored === 1 ? '' : 's') + ' made offline.'); store.restored = 0; }
    else if (store.saveState === 'saved' && wasOffline.current && !store.offline) { wasOffline.current = false; void store.refresh(); }
  }, [store.saveState, version, store]);

  const sheets = store.sheets(), meta = store.meta()?.data ?? {};
  store.phase = mode;
  const lockMode = lockModeOf(meta), locked = store.buildingLocked;
  useEffect(() => {
    store.onBlocked = (n, why) => setMsg(why === 'server'
      ? n + ' edit' + (n === 1 ? ' was' : 's were') + ' not saved: the building was locked on another device. The locked version is back.'
      : 'Building is locked — ' + n + ' edit' + (n === 1 ? '' : 's') + ' not applied. ' + (lockMode === 'manual' ? 'Tap Unlock building in the top bar to change it.' : 'Switch to Build to change walls, doors, windows and floors.'));
    return () => { store.onBlocked = null; };
  }, [store, lockMode]);
  const toggleLock = () => {
    if (lockMode === 'manual') { if (locked && !confirm('Unlock the building so walls, doors, windows and floors can be edited?')) return; store.edit(tx => tx.patch('meta', { buildingLocked: !locked })); }
    else if (locked) setMode('build');
    else setMsg('Automatic lock: the building locks itself when you switch to Systems or Install. Choose Manual in Canvas & scale to lock it by hand.');
  };
  const current = sheets.find(s => s.id === sheetId) ?? sheets[0];
  const scale = Number(meta.scale) || 20, gridFt = Number(meta.gridFt) || 1, canvas = canvasOf(meta);

  // Make sure there is always a sheet to draw on.
  useEffect(() => { if (!store.sheets().length) store.edit(tx => tx.put({ id: newId(), kind: 'sheet', sheetId: null, data: { name: 'Floor 1', order: 0 } })); }, [store]);
  // Pick up edits from other devices, save on the way out, warn if something is unsaved.
  useEffect(() => {
    const t = setInterval(() => void store.refresh(), 15000);
    const warn = (e: BeforeUnloadEvent) => { if (store.unsaved) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => { clearInterval(t); window.removeEventListener('beforeunload', warn); void store.flush().finally(() => { store.dispose(); void qc.invalidateQueries({ queryKey: ['project', id] }); void qc.invalidateQueries({ queryKey: ['projects'] }); }); };
  }, [store, qc, id]);
  useEffect(() => { setSel(prev => new Set([...prev].filter(i => store.get(i)))); }, [version, store]);

  const [landNotes, setLandNotes] = useState<string[]>([]);
  const [rackId, setRackId] = useState<string | null>(null);
  // "Mark where it was landed": the next click on the plan drops a pin on that device or cable
  const [pinFor, setPinFor] = useState<string | null>(null), prevTool = useRef<Tool>('select');
  const startPin = (id: string) => { prevTool.current = tool === 'pin' ? prevTool.current : tool; setPinFor(id); setTool('pin'); setMsg('Click the plan where ' + String(store.get(id)?.data.tag ?? 'it') + ' was landed (Esc cancels).'); };
  useEffect(() => { if (tool !== 'pin' && pinFor) { setPinFor(null); setMsg(''); } }, [tool, pinFor]);
  const dropPin = (p: { x: number; y: number }) => { if (!pinFor) return; const id = pinFor; store.edit(tx => tx.patch(id, { landedPos: { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 } })); setPinFor(null); setTool(prevTool.current); setSel(new Set([id])); setMsg(''); };
  /** Mark devices/cables landed (or not). Landing a cable fills its port mapping on both ends. */
  const setLanded = (ids: string[], landed: boolean) => {
    const recs = store.all(), now = new Date().toISOString();
    const devIds = ids.filter(i => store.get(i)?.kind === 'device'), cabIds = ids.filter(i => store.get(i)?.kind === 'cable');
    // cables already landed that touch a device landed just now and still lack a port get filled too
    const extra = landed ? recs.filter(r => r.kind === 'cable' && r.data.landed && !cabIds.includes(r.id) && ((r.data.from && !r.data.fromPort) || (r.data.to && !r.data.toPort))).map(r => r.id) : [];
    const res = landCables(recs as never[], [...cabIds, ...extra], landed, now);
    for (const id of extra) { const p = res.cables.get(id); if (p) delete p.landedAt; }
    store.edit(tx => {
      for (const id of devIds) tx.patch(id, { landed, landedAt: landed ? now : undefined });
      for (const [id, p] of res.cables) tx.patch(id, p);
      for (const [id, ports] of res.devices) tx.patch(id, { ports });
    });
    setLandNotes(res.notes);
  };
  const toggleLand = (id: string) => { const r = store.get(id); if (r) setLanded([id], !r.data.landed); };
  const fillPorts = () => { const ids = store.all().filter(r => r.kind === 'cable' && r.data.landed).map(r => r.id); const res = landCables(store.all() as never[], ids, true); for (const id of ids) { const p = res.cables.get(id); if (p) { delete p.landed; delete p.landedAt; } } store.edit(tx => { for (const [id, p] of res.cables) tx.patch(id, p); for (const [id, ports] of res.devices) tx.patch(id, { ports }); }); setLandNotes(res.notes); setMsg(res.assigned ? 'Filled ' + res.assigned + ' port' + (res.assigned === 1 ? '' : 's') + '.' : 'No ports could be filled.'); };
  const addSheet = () => { const sid = newId(); store.edit(tx => tx.put({ id: sid, kind: 'sheet', sheetId: null, data: { name: 'Floor ' + (sheets.length + 1), order: sheets.length } })); setSheet(sid); };
  const renameSheet = () => { if (!current) return; const n = prompt('Sheet name', current.data.name)?.trim(); if (n) store.edit(tx => tx.patch(current.id, { name: n.slice(0, 120) })); };
  const deleteSheet = () => { if (!current || sheets.length < 2) return; if (confirm('Delete “' + current.data.name + '” and everything on it?')) { store.edit(tx => tx.del(current.id)); setSheet(null); setSel(new Set()); } };
  const addUnderlay = async (f: File) => {
    if (!current) return; setMsg('');
    try {
      const up = await uploadUnderlay(f);
      if (!up.mime.startsWith('image/')) throw new Error('Underlays must be images (PNG/JPEG/WebP). Export the PDF page as an image first.');
      const img = new Image(); img.src = '/api/files/' + up.sha256; await img.decode();
      const w = scale * 60, h = (w * img.naturalHeight) / img.naturalWidth, uid = newId();
      store.edit(tx => tx.put({ id: uid, kind: 'underlay', sheetId: current.id, data: { fileSha: up.sha256, x: 0, y: 0, w, h, opacity: 0.5, name: f.name.slice(0, 100) } }));
      setSel(new Set([uid])); setTool('select'); setMsg('Underlay added at 60 ft wide — set its real width in the panel on the right.');
    } catch (e) { setMsg((e as Error).message); }
  };
  const allRecs = useMemo(() => store.all() as never[], [store, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const issues = useChecks(allRecs, scale).issues.filter(i => i.severity !== 'info').length;
  const pick = (rid: string) => { const r = store.get(rid); if (r?.sheetId) setSheet(r.sheetId); setSel(new Set([rid])); setChecksOpen(false); };
  const ul = current ? store.ofSheet(current.id).find(r => r.kind === 'underlay') : undefined;
  const state = store.saveState, name = String(meta.name ?? 'Project');
  const leave = async () => { await store.flush(); nav('/p/' + id); };

  return (
    <div className="editor">
      <div className="editor-bar">
        <button className="btn sm" onClick={() => void leave()}>← Done</button>
        <strong className="ename">{name}</strong>
        <select value={current?.id ?? ''} onChange={e => { setSheet(e.target.value); setSel(new Set()); }} aria-label="Sheet">{sheets.map(s => <option key={s.id} value={s.id}>{s.data.name}</option>)}</select>
        <details className="menu"><summary className="btn sm">Sheet ▾</summary><div className="popover left">
          <button className="btn sm" onClick={addSheet}>Add sheet</button><button className="btn sm" onClick={renameSheet}>Rename</button>
          {sheets.length > 1 && <button className="btn sm danger" onClick={deleteSheet}>Delete sheet</button>}
          <button className="btn sm" onClick={() => (ul ? setSel(new Set([ul.id])) : fileIn.current?.click())}>{ul ? 'Edit underlay' : 'Add underlay image'}</button>
          <button className="btn sm" onClick={() => setCanvasOpen(true)}>Canvas &amp; scale…</button>
          <label className="inline small"><input type="checkbox" checked={snapOn} onChange={e => setSnapOn(e.target.checked)} /> Snap to {gridFt}′ grid</label>
        </div></details>
        <input ref={fileIn} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void addUnderlay(f); }} />
        <button className="btn sm" onClick={() => setCanvasOpen(true)} title="Canvas size and drawing scale">{canvas ? canvas.w + '′×' + canvas.h + '′' : 'Canvas'} · {scale} px/ft</button>
        <button className={'btn sm' + (locked ? ' on' : '')} onClick={toggleLock} title={lockMode === 'manual' ? (locked ? 'Building locked — tap to unlock' : 'Tap to lock the building (walls, doors, windows, floors)') : locked ? 'Locked automatically outside Build — tap to go to Build and unlock' : 'Unlocked while you are in Build; locks automatically in Systems and Install'}>{locked ? '🔒 ' + (lockMode === 'manual' ? 'Unlock building' : 'Building locked') : '🔓 ' + (lockMode === 'manual' ? 'Lock building' : 'Building unlocked')}</button>
        <button className="btn sm" disabled={!store.canUndo} onClick={() => store.undo()} title="Undo (Ctrl+Z)">↶</button>
        <button className="btn sm" disabled={!store.canRedo} onClick={() => store.redo()} title="Redo (Ctrl+Shift+Z)">↷</button>
        <ExportMenu allSheets={() => sheets.map(sh => ({ name: String(sh.data.name), recs: store.ofSheet(sh.id) as SceneRec[] }))} recs={() => (current ? (store.ofSheet(current.id) as SceneRec[]) : [])} cones={cones} projectName={name} client={snapshot.project.client} sheetName={String(current?.data.name ?? 'Sheet')} scale={scale} canvas={canvas} />
        <button className={'btn sm' + (issues ? ' warn-btn' : '')} onClick={() => setChecksOpen(true)}>Checks{issues ? ' (' + issues + ')' : ''}</button>
        <span className="spacer" />
        {store.conflicts > 0 && <span className="warn-chip" title="Another device changed the same items; your version was kept">{store.conflicts} overwritten</span>}
        <span className={'save ' + (store.offline && state !== 'saved' ? 'error' : state)} title={store.lastError}>{store.offline ? (store.pending ? 'Offline — ' + store.pending + ' change' + (store.pending === 1 ? '' : 's') + ' saved on this device' : 'Offline') : state === 'saved' ? 'Saved' : state === 'saving' ? 'Saving…' : state === 'dirty' ? 'Unsaved…' : 'Not synced — ' + (store.lastError || 'offline') + ' (kept on this device, retrying)'}</span>
      </div>
      {canvasOpen && <CanvasDialog initial={{ canvas, scale, gridFt, lockMode }} dims={current ? store.ofSheet(current.id).filter(r => r.kind === 'dim' && Array.isArray(r.data.points) && r.data.points.length >= 2) : []}
        onClose={() => setCanvasOpen(false)} onApply={v => store.edit(tx => tx.patch('meta', { ...v, lockMode: v.lockMode === 'manual' ? 'manual' : undefined }))} />}
      {msg && <div className="ok small" onClick={() => setMsg('')}>{msg}</div>}
      {checksOpen && <div className="modal-back" onPointerDown={e => { if (e.target === e.currentTarget) setChecksOpen(false); }}><div className="modal wide"><div className="row"><h2 className="grow">Checks</h2><button className="btn" onClick={() => setChecksOpen(false)}>Done</button></div><ChecksView records={allRecs} scale={scale} projectName={name} onPick={pick} /></div></div>}
      {rackId && store.get(rackId) && <RackDialog store={store} rack={store.get(rackId)!} onClose={() => setRackId(null)} onSelect={id => { setSel(new Set([id])); setRackId(null); }} />}
      {panelId && store.get(panelId) && <PanelDialog dev={store.get(panelId)!} devs={store.all().filter(r => r.kind === 'device')} onClose={() => setPanelId(null)} onChange={pn => store.edit(tx => tx.patch(panelId, { panel: pn }), 'panel:' + panelId)} />}
      <div className="editor-body">
        <Palette mode={mode} setMode={setMode} tool={tool} setTool={changeTool} placement={placement} setPlacement={setPlacement} picks={picks} setPick={setPick}
          install={<InstallPanel recs={allRecs as never[]} sheetName={sid => String(sheets.find(x => x.id === sid)?.data.name ?? '')} onToggle={setLanded} onFocus={pick} onFill={fillPorts} onPin={startPin} onRack={setRackId} notes={landNotes} />} />
        <div className="canvas-wrap">
          {current ? <EditorCanvas store={store} sheetId={current.id} scale={scale} gridFt={gridFt} canvas={canvas} tool={tool} setTool={changeTool} placement={placement} cableType={picks.cable} matId={picks.surface} wallMatId={picks.wall} doorType={picks.door} windowType={picks.window} sel={sel} setSel={setSel} cones={cones} setCones={setCones} snapOn={snapOn} install={mode === 'install'} onLand={toggleLand} onPin={dropPin} /> : <div className="plan" />}
          {sel.size > 0 && <aside className="inspector float"><Inspector store={store} sel={sel} scale={scale} onSelect={ids => setSel(new Set(ids))} onOpenPanel={setPanelId} onOpenRack={setRackId} onLand={setLanded} onPin={startPin} /></aside>}
        </div>
      </div>
    </div>
  );
}
