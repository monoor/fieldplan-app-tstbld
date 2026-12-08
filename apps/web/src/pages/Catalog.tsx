import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CATEGORIES, DEVICE_TYPE_KEYS, type CatalogItem, type CatalogItemInput, type ImportDraft, type Specs } from '@fieldplan/shared';
import { api, can, fileUrl } from '../api';
import { useMe } from '../App';

interface ImportStatus { claude: { configured: boolean; enabled: boolean; provider: 'claude' | 'gemini' | null; model: string; usedToday: number; dailyLimit: number }; allowedDomains: string[] }
interface Stored { sha256: string; mime: string; size: number }
type Category = (typeof CATEGORIES)[number];

// Spec fields shown in the editor, grouped. Kind n = number, s = text.
const GROUPS: { title: string; cats: Category[]; fields: [keyof Specs, string, 'n' | 's'][] }[] = [
  { title: 'Camera', cats: ['camera'], fields: [['hfovDeg', 'Horizontal FOV (°)', 'n'], ['vfovDeg', 'Vertical FOV (°)', 'n'], ['megapixels', 'Megapixels', 'n'], ['resolutionPx', 'Horizontal pixels', 'n'], ['irRangeFt', 'IR range (ft)', 'n'], ['lens', 'Lens', 's']] },
  { title: 'Capacity', cats: ['camera', 'electrical', 'access', 'av'], fields: [['channels', 'Channels / circuits / doors', 'n']] },
  { title: 'Network', cats: ['network', 'camera', 'access', 'av'], fields: [['ports', 'Ports', 'n'], ['poePorts', 'PoE ports', 'n'], ['sfpPorts', 'SFP ports', 'n'], ['poeBudgetW', 'PoE budget (W)', 'n'], ['poeStandard', 'PoE standard', 's'], ['wireless', 'Wireless', 's']] },
  { title: 'Power', cats: ['camera', 'network', 'access', 'electrical', 'smart', 'av', 'mech'], fields: [['maxPowerW', 'Max power (W)', 'n'], ['voltageV', 'Voltage (V)', 'n'], ['currentA', 'Current (A)', 'n'], ['va', 'VA', 'n']] },
  { title: 'Physical', cats: [], fields: [['rackUnits', 'Rack units', 'n'], ['ipRating', 'IP rating', 's'], ['ikRating', 'IK rating', 's'], ['tempMinC', 'Min temp (°C)', 'n'], ['tempMaxC', 'Max temp (°C)', 'n'], ['widthMm', 'Width (mm)', 'n'], ['heightMm', 'Height (mm)', 'n'], ['depthMm', 'Depth (mm)', 'n'], ['weightKg', 'Weight (kg)', 'n']] },
];
const NUMERIC = new Set(GROUPS.flatMap(g => g.fields.filter(f => f[2] === 'n').map(f => f[0] as string)));

interface PriceRow { source: string; price: string; currency: string; note: string; updatedAt?: string }
interface Form {
  id?: string; vendor: string; model: string; name: string; category: Category; typeKey: string; sourceUrl: string; notes: string;
  datasheetSha?: string; imageSha?: string; specs: Record<string, string>; extra: [string, string][]; prices: PriceRow[];
}
const toForm = (i: Partial<CatalogItemInput> & { id?: string }): Form => {
  const { extra, ...specs } = i.specs ?? {};
  return {
    id: i.id, vendor: i.vendor ?? '', model: i.model ?? '', name: i.name ?? '', category: i.category ?? 'other', typeKey: i.typeKey ?? '', sourceUrl: i.sourceUrl ?? '', notes: i.notes ?? '',
    datasheetSha: i.datasheetSha, imageSha: i.imageSha,
    specs: Object.fromEntries(Object.entries(specs).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, String(v)])),
    extra: Object.entries(extra ?? {}).map(([k, v]) => [k, String(v)]),
    prices: (i.prices ?? []).map(p => ({ source: p.source, price: String(p.price), currency: p.currency ?? 'USD', note: p.note ?? '', updatedAt: p.updatedAt })),
  };
};
function fromForm(f: Form): CatalogItemInput {
  const specs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f.specs)) { const t = v.trim(); if (!t) continue; specs[k] = NUMERIC.has(k) ? Number(t) : t; }
  const extra = Object.fromEntries(f.extra.filter(([k, v]) => k.trim() && v.trim()).map(([k, v]) => [k.trim().slice(0, 60), v.trim()]));
  if (Object.keys(extra).length) specs.extra = extra;
  return {
    vendor: f.vendor.trim(), model: f.model.trim(), name: f.name.trim(), category: f.category, specs: specs as Specs,
    prices: f.prices.filter(p => p.source.trim() || p.price.trim()).map(p => ({ source: p.source.trim(), price: Number(p.price), currency: (p.currency.trim() || 'USD').toUpperCase(), ...(p.note.trim() ? { note: p.note.trim() } : {}), ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}) })),
    ...(f.typeKey.trim() ? { typeKey: f.typeKey.trim() } : {}), ...(f.sourceUrl.trim() ? { sourceUrl: f.sourceUrl.trim() } : {}), ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
    ...(f.datasheetSha ? { datasheetSha: f.datasheetSha } : {}), ...(f.imageSha ? { imageSha: f.imageSha } : {}),
  };
}
const money = (n: number, cur: string) => { try { return n.toLocaleString(undefined, { style: 'currency', currency: cur }); } catch { return cur + ' ' + n.toFixed(2); } };
const priceSummary = (i: CatalogItem) => {
  if (!i.prices.length) return '—';
  const low = i.prices.reduce((a, b) => (b.price < a.price ? b : a));
  return money(low.price, low.currency) + (i.prices.length > 1 ? ' · ' + i.prices.length + ' sources' : '');
};
const specSummary = (s: Specs) => [s.megapixels && s.megapixels + ' MP', s.hfovDeg && s.hfovDeg + '° H', s.ports && s.ports + ' ports', s.poeBudgetW && s.poeBudgetW + ' W PoE', s.maxPowerW && s.maxPowerW + ' W', s.rackUnits && s.rackUnits + 'U', s.ipRating].filter(Boolean).join(' · ');
const upload = (file: File) => { const fd = new FormData(); fd.append('file', file); return api<Stored>('/api/files', { method: 'POST', body: fd }); };

/** How old the newest price is; prices older than 30 days are flagged. */
function priceAge(i: CatalogItem) {
  const at = i.prices.map(p => Date.parse(p.updatedAt ?? '')).filter(Number.isFinite); if (!at.length) return null;
  const days = Math.floor((Date.now() - Math.max(...at)) / 86400000);
  return <div className={days > 30 ? 'warn' : 'muted'} style={{ fontSize: 10.5 }}>{days <= 0 ? 'updated today' : days + 'd old'}</div>;
}

interface Hint { title?: string; model?: string; description?: string; price?: string; group?: string }
const hintOf = (l: { title: string; model?: string; description?: string; price?: string; group?: string }): Hint => ({ title: l.title, model: l.model, description: l.description, price: l.price, group: l.group });
/** Outcome of a Quick add: saved straight to the catalog, needs the review form, or failed. */
type QuickState = { s: 'busy' } | { s: 'saved'; item: CatalogItem; filled: string } | { s: 'review'; why: string; draft: ImportDraft } | { s: 'error'; msg: string };
interface ScanRow { url: string; title: string; model?: string; description?: string; price?: string; group?: string; inCatalog: boolean }

export function Catalog() {
  const me = useMe().data, qc = useQueryClient();
  const [q, setQ] = useState(''), [cat, setCat] = useState<string>('');
  const items = useQuery({ queryKey: ['catalog'], queryFn: () => api<CatalogItem[]>('/api/catalog') });
  const status = useQuery({ queryKey: ['import-status'], queryFn: () => api<ImportStatus>('/api/import/status') });
  const [open, setOpen] = useState<{ form: Form; draft?: ImportDraft } | null>(null);
  const [url, setUrl] = useState(''), [useClaude, setUseClaude] = useState(true), [err, setErr] = useState('');
  const writer = can(me, 'catalog:write'), importer = can(me, 'import:run'), claude = status.data?.claude;

  const [scanOpen, setScanOpen] = useState(false), [scanUrl, setScanUrl] = useState(''), [scanPrompt, setScanPrompt] = useState(''), [scanAi, setScanAi] = useState(true), [scanOnlyNew, setScanOnlyNew] = useState(true);
  const [scan, setScan] = useState<{ sourceUrl: string; source: string; ai: boolean; links: ScanRow[]; groups: { id: string; label: string }[]; warnings: string[] } | null>(null);
  const [scanGroup, setScanGroup] = useState('all'), [scanQ, setScanQ] = useState(''), [scanSort, setScanSort] = useState<'relevance' | 'name' | 'price'>('relevance');
  const runScan = useMutation({
    mutationFn: () => api<NonNullable<typeof scan>>('/api/import/scan', { method: 'POST', json: { url: scanUrl.trim(), prompt: scanPrompt.trim(), useAi: !!claude?.enabled && scanAi } }),
    onSuccess: r => { setScan(r); setPicked(new Set()); setScanGroup('all'); setScanQ(''); setErr(''); qc.invalidateQueries({ queryKey: ['import-status'] }); }, onError: e => setErr(e.message),
  });
  const [refreshed, setRefreshed] = useState<{ id: string; name: string; changes: string[]; error?: string }[] | null>(null);
  const refreshAll = useMutation({
    mutationFn: () => api<{ results: { id: string; name: string; changes: string[]; error?: string }[] }>('/api/catalog/refresh-all', { method: 'POST' }),
    onSuccess: r => { setRefreshed(r.results); setErr(''); qc.invalidateQueries({ queryKey: ['catalog'] }); }, onError: e => setErr(e.message),
  });
  const imp = useMutation({
    mutationFn: (a?: string | { url: string; hint?: Hint }) => { const u = typeof a === 'object' ? a.url : a ?? url, hint = typeof a === 'object' ? a.hint : undefined; return api<ImportDraft>('/api/import/page', { method: 'POST', json: { url: u.trim(), useClaude: !!claude?.enabled && useClaude, ...(hint ? { hint } : {}) } }); },
    onSuccess: d => { setErr(''); setOpen({ form: toForm(d.item), draft: d }); qc.invalidateQueries({ queryKey: ['import-status'] }); },
    onError: e => setErr(e.message),
  });

  // Quick add: read the page (plus what the store listing said), and save straight to the catalog; the review form only opens if something essential is missing.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [quick, setQuick] = useState<Record<string, QuickState>>({}), [bulk, setBulk] = useState<{ done: number; total: number; saved: number; review: number; failed: number } | null>(null);
  const quickAdd = async (pageUrl: string, hint?: Hint, withImage = true): Promise<QuickState> => {
    const u = pageUrl.trim(); setQuick(q => ({ ...q, [u]: { s: 'busy' } })); let st: QuickState;
    try {
      const d = await api<ImportDraft>('/api/import/page', { method: 'POST', json: { url: u, useClaude: !!claude?.enabled && useClaude, ...(hint ? { hint } : {}) } });
      const form = toForm(d.item);
      if (withImage && d.images[0]) { try { const f = await api<Stored>('/api/import/file', { method: 'POST', json: { url: d.images[0] } }); if (f.mime.startsWith('image/')) form.imageSha = f.sha256; } catch { /* the photo is a nice-to-have */ } }
      const body = fromForm(form), missing = !body.vendor ? 'vendor' : !body.model ? 'model' : body.prices.some(p => !p.source || !Number.isFinite(p.price)) ? 'a price' : '';
      if (missing) st = { s: 'review', why: 'No ' + missing + ' found', draft: d };
      else {
        const item = await api<CatalogItem>('/api/catalog', { method: 'POST', json: body });
        const filled = [body.category !== 'other' && 'category', body.typeKey && 'device type', Object.keys(body.specs).length && Object.keys(body.specs).length + ' specs', body.prices.length && 'price', body.imageSha && 'photo'].filter(Boolean).join(', ');
        st = { s: 'saved', item, filled }; qc.invalidateQueries({ queryKey: ['catalog'] });
      }
      qc.invalidateQueries({ queryKey: ['import-status'] });
    } catch (e) { st = { s: 'error', msg: (e as Error).message }; }
    setQuick(q => ({ ...q, [u]: st })); return st;
  };
  const quickAll = async (list: ScanRow[]) => {
    const todo = list.filter(l => !l.inCatalog && !(quick[l.url] && quick[l.url]!.s !== 'error')), tally = { done: 0, total: todo.length, saved: 0, review: 0, failed: 0 }; setBulk({ ...tally });
    for (const l of todo) {
      const st = await quickAdd(l.url, hintOf(l), false); // photos are skipped in bulk to keep it quick
      tally.done++; if (st.s === 'saved') tally.saved++; else if (st.s === 'review') tally.review++; else tally.failed++; setBulk({ ...tally });
      if (st.s === 'saved') setPicked(p => { const n = new Set(p); n.delete(l.url); return n; }); // done: untick it
    }
  };
  const rows = useMemo(() => (items.data ?? []).filter(i => (!cat || i.category === cat) && (!q || [i.vendor, i.model, i.name, i.typeKey].join(' ').toLowerCase().includes(q.toLowerCase()))), [items.data, q, cat]);

  return (
    <div className="page wide">
      <div className="page-head">
        <h1>Catalog</h1>
        <input className="search" placeholder="Search vendor, model, name" value={q} onChange={e => setQ(e.target.value)} />
        <select value={cat} onChange={e => setCat(e.target.value)}><option value="">All categories</option>{CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}</select>
        {importer && writer && <button className="btn" disabled={refreshAll.isPending} title="Re-read every item's source page for current prices" onClick={() => refreshAll.mutate()}>{refreshAll.isPending ? 'Refreshing…' : 'Refresh prices'}</button>}
        {importer && writer && <button className="btn" title="Find product links on a store, category or brand page" onClick={() => setScanOpen(o => !o)}>Scan a store</button>}
        {writer && <button className="btn primary" onClick={() => setOpen({ form: toForm({}) })}>New item</button>}
      </div>
      {refreshed && <div className="card"><div className="row"><b className="grow">Price refresh: {refreshed.filter(r => r.changes.length && !r.error).length} updated, {refreshed.filter(r => r.error).length} failed, {refreshed.length} checked</b><button className="btn sm" onClick={() => setRefreshed(null)}>Dismiss</button></div>
        <ul className="issues">{refreshed.filter(r => r.error || r.changes.some(c => !/^No price/.test(c))).map(r => <li key={r.id} className={r.error ? 'error' : 'info'}><span>{r.error ? '●' : '○'}</span><b style={{ minWidth: 160 }}>{r.name}</b><span className="grow">{r.error ?? r.changes.join(' · ')}</span></li>)}</ul></div>}

      {importer && writer && scanOpen && (
        <div className="card stack">
          <form className="row wrap" onSubmit={e => { e.preventDefault(); if (scanUrl.trim()) runScan.mutate(); }}>
            <input className="grow" type="url" placeholder="Store, category or brand page, e.g. https://store.ui.com/us/en/category/all-cameras" value={scanUrl} onChange={e => setScanUrl(e.target.value)} required />
            <button className="btn primary" disabled={runScan.isPending}>{runScan.isPending ? 'Scanning…' : 'Scan'}</button>
          </form>
          <textarea rows={2} placeholder="What to look for (optional), e.g. “only 4K cameras”, “latest products”, “PoE switches with 24+ ports”" value={scanPrompt} onChange={e => setScanPrompt(e.target.value)} />
          <div className="row wrap small">
            {claude?.enabled && <label className="inline"><input type="checkbox" checked={scanAi} onChange={e => setScanAi(e.target.checked)} /> Let AI pick the matching products</label>}
            <label className="inline"><input type="checkbox" checked={scanOnlyNew} onChange={e => setScanOnlyNew(e.target.checked)} /> Hide items already in the catalog</label>
            <span className="muted">Amazon is not supported (it blocks automated reading). Import opens each product in the usual review form.</span>
          </div>
          {scan && (() => {
            const base = scan.links.filter(l => !scanOnlyNew || !l.inCatalog), q = scanQ.trim().toLowerCase();
            const counts = new Map<string, number>(); for (const l of base) counts.set(l.group ?? 'other', (counts.get(l.group ?? 'other') ?? 0) + 1);
            const price = (l: ScanRow) => { const m = /[\d,]+(?:\.\d+)?/.exec(l.price ?? ''); return m ? Number(m[0].replace(/,/g, '')) : Infinity; };
            const shown = base.filter(l => (scanGroup === 'all' || (l.group ?? 'other') === scanGroup) && (!q || [l.title, l.model, l.description].join(' ').toLowerCase().includes(q)))
              .sort((a, b) => (scanSort === 'name' ? a.title.localeCompare(b.title) : scanSort === 'price' ? price(a) - price(b) : 0));
            return <>
              {scan.warnings.map(w => <div key={w} className="muted small">{w}</div>)}
              <div className="row wrap small"><span className="grow"><b>{shown.length}</b> of {base.length} products from {scan.source}{scan.ai ? ', picked by AI' : ''} · {scan.links.filter(l => l.inCatalog).length} already in your catalog</span>
                {bulk && bulk.done < bulk.total ? <span className="muted">Adding {bulk.done + 1} of {bulk.total}…</span> : bulk ? <span className="muted">Added {bulk.saved}{bulk.review ? ' · ' + bulk.review + ' need review' : ''}{bulk.failed ? ' · ' + bulk.failed + ' failed' : ''}</span> : null}
                {(() => { const pickable = shown.filter(l => !l.inCatalog && quick[l.url]?.s !== 'saved'), on = pickable.filter(l => picked.has(l.url)), running = !!bulk && bulk.done < bulk.total;
                  return <>
                    <label className="inline" title="Tick or untick every product shown that can still be added"><input type="checkbox" checked={!!pickable.length && on.length === pickable.length} ref={el => { if (el) el.indeterminate = on.length > 0 && on.length < pickable.length; }}
                      disabled={!pickable.length || running} onChange={e => setPicked(p => { const n = new Set(p); for (const l of pickable) { if (e.target.checked) n.add(l.url); else n.delete(l.url); } return n; })} /> Select all shown</label>
                    <button type="button" className="btn sm primary" disabled={!on.length || running} title="Read each ticked product's page and save it to the catalog right away" onClick={() => void quickAll(on)}>Quick add selected ({on.length})</button></>; })()}</div>
              <div className="scan-filters">
                <div className="chips"><button type="button" className={'chip' + (scanGroup === 'all' ? ' on' : '')} onClick={() => setScanGroup('all')}>All <small>{base.length}</small></button>
                  {scan.groups.filter(g => counts.get(g.id)).map(g => <button type="button" key={g.id} className={'chip' + (scanGroup === g.id ? ' on' : '')} onClick={() => setScanGroup(g.id)}>{g.label} <small>{counts.get(g.id)}</small></button>)}</div>
                <div className="row wrap"><input className="grow" type="search" placeholder="Search these results by name, model or description…" value={scanQ} onChange={e => setScanQ(e.target.value)} />
                  <select value={scanSort} onChange={e => setScanSort(e.target.value as typeof scanSort)} title="Sort"><option value="relevance">Page order</option><option value="name">Name A–Z</option><option value="price">Price, low to high</option></select></div>
              </div>
              <div className="scan-list">{shown.map(l => <div key={l.url} className={'scan-row' + (picked.has(l.url) ? ' picked' : '')}>
                <input type="checkbox" className="scan-pick" aria-label={'Select ' + l.title} checked={picked.has(l.url)} disabled={l.inCatalog || quick[l.url]?.s === 'saved' || quick[l.url]?.s === 'busy'}
                  onChange={e => setPicked(p => { const n = new Set(p); if (e.target.checked) n.add(l.url); else n.delete(l.url); return n; })} />
                <div className="scan-main">
                  <div className="scan-name"><b title={l.url}>{l.title}</b>{l.model && <code className="scan-model">{l.model}</code>}{l.inCatalog && <span className="muted small">in catalog</span>}</div>
                  {l.description && <div className="scan-desc">{l.description}</div>}
                </div>
                <div className="scan-side">{l.price && <span className="scan-price">{l.price}</span>}<span className="scan-kind">{scan.groups.find(g => g.id === (l.group ?? 'other'))?.label ?? 'Other'}</span></div>
                <div className="scan-actions">{(() => { const st = quick[l.url];
                  if (st?.s === 'busy') return <button type="button" className="btn sm" disabled>Adding…</button>;
                  if (st?.s === 'saved') return <><span className="ok small" title={st.filled ? 'Filled: ' + st.filled : ''}>✓ Added</span><button type="button" className="btn sm" onClick={() => setOpen({ form: toForm(st.item) })}>Edit</button></>;
                  if (st?.s === 'review') return <><span className="warn small">{st.why}</span><button type="button" className="btn sm primary" onClick={() => setOpen({ form: toForm(st.draft.item), draft: st.draft })}>Review…</button></>;
                  return <>{st?.s === 'error' && <span className="bad small" title={st.msg}>{/already in the catalog/i.test(st.msg) ? 'Already in catalog' : 'Failed'}</span>}
                    <button type="button" className="btn sm primary" disabled={imp.isPending || !!bulk && bulk.done < bulk.total} title="Read the page and save it to the catalog right away" onClick={() => void quickAdd(l.url, hintOf(l))}>Quick add</button>
                    <button type="button" className="btn sm" disabled={imp.isPending} title="Read the page and check every field before saving" onClick={() => imp.mutate({ url: l.url, hint: hintOf(l) })}>Review…</button></>; })()}</div></div>)}
                {!shown.length && <p className="muted small">Nothing matches. Clear the search or pick another kind.</p>}</div>
            </>;
          })()}
        </div>
      )}
      {importer && writer && (
        <form className="card row wrap" onSubmit={e => { e.preventDefault(); if (url.trim()) imp.mutate(); }}>
          <input className="grow" type="url" placeholder="Paste a product page or datasheet PDF link" value={url} onChange={e => setUrl(e.target.value)} required />
          {claude?.enabled && <label className="inline small" title={'Model ' + claude.model + ' · ' + claude.usedToday + ' of ' + claude.dailyLimit + ' calls used today'}><input type="checkbox" checked={useClaude} onChange={e => setUseClaude(e.target.checked)} /> Read with {claude.provider === 'gemini' ? 'Gemini' : 'Claude'}</label>}
          <button type="button" className="btn primary" disabled={imp.isPending || quick[url.trim()]?.s === 'busy' || !url.trim()} title="Read the page and save it to the catalog right away" onClick={() => void quickAdd(url)}>{quick[url.trim()]?.s === 'busy' ? 'Adding…' : 'Quick add'}</button>
          <button className="btn" disabled={imp.isPending}>{imp.isPending ? 'Reading page…' : 'Review & import'}</button>
          {(() => { const st = quick[url.trim()]; if (!st || st.s === 'busy') return null;
            if (st.s === 'saved') return <span className="small ok">✓ Added {st.item.vendor} {st.item.model}{st.filled ? ' (' + st.filled + ')' : ''} <button type="button" className="btn sm" onClick={() => setOpen({ form: toForm(st.item) })}>Edit</button></span>;
            if (st.s === 'review') return <span className="small warn">{st.why} <button type="button" className="btn sm" onClick={() => setOpen({ form: toForm(st.draft.item), draft: st.draft })}>Review…</button></span>;
            return <span className="small bad">{st.msg}</span>; })()}
          <div className="muted small full">
            {claude?.enabled ? 'Published product data is read first; ' + (claude.provider === 'gemini' ? 'Gemini' : 'Claude') + ' fills in the rest. You review everything before it is saved.'
              : claude?.configured ? 'AI import is turned off in Settings — only published product data (JSON-LD/OpenGraph) is read.'
              : 'Reads published product data (JSON-LD/OpenGraph). Add a Claude or Gemini API key in Settings to have AI read pages and datasheets.'}
            {!!status.data?.allowedDomains.length && ' Allowed sites: ' + status.data.allowedDomains.join(', ') + '.'}
          </div>
        </form>
      )}
      {err && <div className="bad">{err}</div>}

      {items.isLoading ? <p className="muted">Loading…</p> : items.isError ? <div className="bad">{items.error.message}</div> : !rows.length ? (
        <p className="muted">{items.data?.length ? 'Nothing matches.' : 'The catalog is empty. Import a product page or add an item by hand.'}</p>
      ) : (
        <table className="table hover">
          <thead><tr><th /><th>Vendor</th><th>Model</th><th>Name</th><th>Category</th><th>Specs</th><th>Price</th><th>Datasheet</th></tr></thead>
          <tbody>{rows.map(i => (
            <tr key={i.id} onClick={() => setOpen({ form: toForm(i) })}>
              <td className="thumb">{i.imageSha && <img src={fileUrl(i.imageSha)} alt="" loading="lazy" />}</td>
              <td>{i.vendor}</td><td className="mono">{i.model}</td><td>{i.name}</td><td><span className={'dot cat-' + i.category} />{i.category}</td>
              <td className="small muted">{specSummary(i.specs)}</td><td className="mono small">{priceSummary(i)}{priceAge(i)}</td>
              <td>{i.datasheetSha && <a href={fileUrl(i.datasheetSha)} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>PDF</a>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}

      {open && <ItemEditor key={open.form.id ?? 'new'} initial={open.form} draft={open.draft} readOnly={!writer} canImport={importer} claudeOn={!!claude?.enabled}
        onClose={() => setOpen(null)} onSaved={() => { setOpen(null); qc.invalidateQueries({ queryKey: ['catalog'] }); }} />}
    </div>
  );
}

function ItemEditor({ initial, draft, readOnly, canImport, claudeOn, onClose, onSaved }: { initial: Form; draft?: ImportDraft; readOnly: boolean; canImport: boolean; claudeOn: boolean; onClose: () => void; onSaved: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(initial), [err, setErr] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState('');
  const [fileUrlIn, setFileUrlIn] = useState('');
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF(prev => ({ ...prev, [k]: v }));
  const spec = (k: string, v: string) => setF(prev => ({ ...prev, specs: { ...prev.specs, [k]: v } }));

  const run = async (label: string, fn: () => Promise<void>) => { setBusy(label); setErr(''); setNote(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const attach = (s: Stored) => {
    if (s.mime === 'application/pdf') { set('datasheetSha', s.sha256); setNote('Datasheet attached.'); }
    else { set('imageSha', s.sha256); setNote('Photo attached.'); }
  };
  const saveFromUrl = (u: string) => run('Downloading…', async () => attach(await api<Stored>('/api/import/file', { method: 'POST', json: { url: u } })));
  const readDatasheet = () => run('Reading the datasheet…', async () => {
    const d = await api<ImportDraft>('/api/import/datasheet', { method: 'POST', json: { sha256: f.datasheetSha } });
    qc.invalidateQueries({ queryKey: ['import-status'] });
    const got = toForm(d.item); let filled = 0, kept = 0;
    setF(prev => {
      const next = { ...prev, specs: { ...prev.specs } };
      for (const k of ['vendor', 'model', 'name', 'typeKey'] as const) if (!next[k] && got[k]) next[k] = got[k];
      if (next.category === 'other' && got.category !== 'other') next.category = got.category;
      for (const [k, v] of Object.entries(got.specs)) { if (!next.specs[k]?.trim()) { next.specs[k] = v; filled++; } else if (next.specs[k] !== v) kept++; }
      const have = new Set(next.extra.map(([k]) => k));
      next.extra = [...next.extra, ...got.extra.filter(([k]) => !have.has(k))];
      return next;
    });
    setNote('Filled ' + filled + ' empty field(s)' + (kept ? '; ' + kept + ' differed from what you had — kept yours' : '') + '.' + (d.warnings.length ? ' ' + d.warnings.join(' ') : ''));
  });
  const save = () => run('Saving…', async () => {
    const body = fromForm(f);
    if (body.prices.some(p => !p.source || !Number.isFinite(p.price))) throw new Error('Each price needs a source and a number');
    for (const [k, v] of Object.entries(body.specs)) if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(k + ' must be a number');
    await api(f.id ? '/api/catalog/' + f.id : '/api/catalog', { method: f.id ? 'PUT' : 'POST', json: body });
    onSaved();
  });
  const remove = () => { if (confirm('Delete ' + f.vendor + ' ' + f.model + ' from the catalog?')) void run('Deleting…', async () => { await api('/api/catalog/' + f.id, { method: 'DELETE' }); onSaved(); }); };
  const refreshItem = () => run('Reading source page…', async () => { const r = await api<{ changes: string[] }>('/api/catalog/' + f.id + '/refresh', { method: 'POST' }); alert(r.changes.join('\n') || 'Nothing changed.'); onSaved(); });
  const today = () => new Date().toISOString().slice(0, 10);
  const setPrice = (i: number, patch: Partial<PriceRow>) => set('prices', f.prices.map((p, j) => (j === i ? { ...p, ...patch, updatedAt: today() } : p)));

  return (
    <div className="drawer-bg" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="drawer" role="dialog" aria-label="Catalog item">
        <div className="drawer-head">
          <h2>{f.id ? f.vendor + ' ' + f.model : draft ? 'Review import' : 'New catalog item'}</h2>
          <span className="spacer" /><button className="btn sm" onClick={onClose}>Close</button>
        </div>
        {draft && (
          <div className="card small">
            <div>From <a href={draft.sourceUrl} target="_blank" rel="noopener noreferrer">{draft.sourceUrl}</a></div>
            <div className="muted">Read via {draft.via.length ? draft.via.join(' + ') : 'nothing structured'} — check every field before saving.</div>
            {draft.warnings.map((w, i) => <div key={i} className="warn">{w}</div>)}
          </div>
        )}
        <fieldset disabled={readOnly || !!busy} className="form">
          <div className="grid2">
            <label>Vendor<input value={f.vendor} onChange={e => set('vendor', e.target.value)} maxLength={80} required /></label>
            <label>Model<input value={f.model} onChange={e => set('model', e.target.value)} maxLength={120} required /></label>
            <label className="span2">Name<input value={f.name} onChange={e => set('name', e.target.value)} maxLength={200} /></label>
            <label>Category<select value={f.category} onChange={e => set('category', e.target.value as Category)}>{CATEGORIES.map(c => <option key={c}>{c}</option>)}</select></label>
            <label>Plan type<input list="typekeys" value={f.typeKey} onChange={e => set('typeKey', e.target.value)} maxLength={60} placeholder="e.g. cam-dome" /></label>
            <label className="span2">Product page<input type="url" value={f.sourceUrl} onChange={e => set('sourceUrl', e.target.value)} maxLength={2000} /></label>
          </div>
          <datalist id="typekeys">{DEVICE_TYPE_KEYS.map(k => <option key={k} value={k} />)}</datalist>

          <h3>Prices</h3>
          <p className="muted small">Add one row per source — distributor, retailer, quote. Prices are never pulled automatically.</p>
          {f.prices.map((p, i) => (
            <div key={i} className="price-row">
              <input placeholder="Source" value={p.source} onChange={e => setPrice(i, { source: e.target.value })} maxLength={120} />
              <input placeholder="0.00" inputMode="decimal" value={p.price} onChange={e => setPrice(i, { price: e.target.value })} />
              <input placeholder="USD" value={p.currency} onChange={e => setPrice(i, { currency: e.target.value })} maxLength={3} className="cur" />
              <input placeholder="Note (qty break, quote #)" value={p.note} onChange={e => setPrice(i, { note: e.target.value })} maxLength={300} />
              <span className="muted small mono">{p.updatedAt?.slice(0, 10) ?? ''}</span>
              <button type="button" className="btn sm" onClick={() => set('prices', f.prices.filter((_, j) => j !== i))} aria-label="Remove price">✕</button>
            </div>
          ))}
          <button type="button" className="btn sm" onClick={() => set('prices', [...f.prices, { source: '', price: '', currency: f.prices[0]?.currency ?? 'USD', note: '', updatedAt: today() }])}>+ Price</button>

          <h3>Specifications</h3>
          {GROUPS.map(g => {
            const relevant = !g.cats.length || g.cats.includes(f.category) || g.fields.some(([k]) => f.specs[k]);
            return (
              <details key={g.title} open={relevant}>
                <summary>{g.title}</summary>
                <div className="grid3">{g.fields.map(([k, label, kind]) => (
                  <label key={g.title + k}>{label}<input value={f.specs[k] ?? ''} onChange={e => spec(k, e.target.value)} inputMode={kind === 'n' ? 'decimal' : 'text'} maxLength={80} /></label>
                ))}</div>
              </details>
            );
          })}
          <details open={f.extra.length > 0}>
            <summary>Other specs ({f.extra.length})</summary>
            {f.extra.map(([k, v], i) => (
              <div key={i} className="row">
                <input placeholder="Name" value={k} onChange={e => set('extra', f.extra.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))} maxLength={60} />
                <input className="grow" placeholder="Value" value={v} onChange={e => set('extra', f.extra.map((x, j) => (j === i ? [x[0], e.target.value] : x)))} maxLength={300} />
                <button type="button" className="btn sm" onClick={() => set('extra', f.extra.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
              </div>
            ))}
            <button type="button" className="btn sm" onClick={() => set('extra', [...f.extra, ['', '']])}>+ Spec</button>
          </details>

          <h3>Datasheet &amp; photo</h3>
          <div className="media">
            <div className="media-box">
              {f.datasheetSha ? (<>
                <a href={fileUrl(f.datasheetSha)} target="_blank" rel="noopener noreferrer">Open datasheet (PDF)</a>
                <div className="row wrap">
                  {canImport && claudeOn && <button type="button" className="btn sm" onClick={readDatasheet}>Read specs with AI</button>}
                  <button type="button" className="btn sm" onClick={() => set('datasheetSha', undefined)}>Remove</button>
                </div>
              </>) : <span className="muted small">No datasheet</span>}
            </div>
            <div className="media-box">
              {f.imageSha ? (<><img src={fileUrl(f.imageSha)} alt="" /><button type="button" className="btn sm" onClick={() => set('imageSha', undefined)}>Remove</button></>) : <span className="muted small">No photo</span>}
            </div>
          </div>
          {canImport && (<>
            {!!draft?.datasheets.length && <div className="cands"><span className="small muted">Datasheets found:</span>{draft.datasheets.slice(0, 6).map(u => <button type="button" key={u} className="chip" title={u} onClick={() => saveFromUrl(u)}>{decodeURIComponent(u.split('/').pop() || u).slice(0, 48)}</button>)}</div>}
            {!!draft?.images.length && <div className="cands"><span className="small muted">Photos found:</span>{draft.images.slice(0, 6).map(u => <button type="button" key={u} className="chip" title={u} onClick={() => saveFromUrl(u)}>{decodeURIComponent(u.split('/').pop()?.split('?')[0] || u).slice(0, 40)}</button>)}</div>}
            <div className="row wrap">
              <input className="grow" type="url" placeholder="Datasheet PDF or photo link" value={fileUrlIn} onChange={e => setFileUrlIn(e.target.value)} />
              <button type="button" className="btn sm" disabled={!fileUrlIn.trim()} onClick={() => { void saveFromUrl(fileUrlIn.trim()); setFileUrlIn(''); }}>Download</button>
              <label className="btn sm">Upload file…<input type="file" accept="application/pdf,image/png,image/jpeg,image/gif,image/webp" hidden onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void run('Uploading…', async () => attach(await upload(file))); }} /></label>
            </div>
          </>)}

          <h3>Notes</h3>
          <textarea rows={3} value={f.notes} onChange={e => set('notes', e.target.value)} maxLength={5000} />
        </fieldset>

        {busy && <div className="muted">{busy}</div>}
        {note && <div className="ok">{note}</div>}
        {err && <div className="bad">{err}</div>}
        {!readOnly && (
          <div className="drawer-foot">
            {f.id && f.sourceUrl && canImport && <button className="btn" onClick={refreshItem} disabled={!!busy} title="Re-read the source page for current price and missing specs">Refresh from source</button>}
            {f.id && <button className="btn danger" onClick={remove} disabled={!!busy}>Delete</button>}
            <span className="spacer" />
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" onClick={save} disabled={!!busy || !f.vendor.trim() || !f.model.trim()}>{f.id ? 'Save changes' : 'Add to catalog'}</button>
          </div>
        )}
      </div>
    </div>
  );
}
