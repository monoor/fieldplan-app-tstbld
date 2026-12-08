// Web import: product page → draft catalog item (published page data + optional Claude extraction);
// datasheet / photo URLs → file store; stored datasheet → specs via Claude.
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { z } from 'zod';
import type { ImportDraft, Specs } from '@fieldplan/shared';
import { HttpError, parse, requirePerm } from '../http.js';
import { fetchSafe } from '../import/fetcher.js';
import { extractFromHtml } from '../import/extract.js';
import { applyHint, isBusyError, withRetry, type ImportHint } from '../import/hint.js';
import { PRODUCT_GROUPS, classifyProduct, collectLinks, looksLikeProduct, normUrl, sitemapLocs, titleFromUrl, type ScanLink } from '../import/scan.js';
import { applyRefresh } from '../import/refresh.js';
import { schema, nowIso } from '../db/index.js';
import { eq } from 'drizzle-orm';
import type { CatalogItemInput } from '@fieldplan/shared';
import { sniffMime } from '../files.js';
import type { Ctx } from '../context.js';

const Url = z.object({ url: z.string().max(2000) });
const merge = (a: Specs, b: Specs | undefined): Specs => {
  const out: Specs = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) if (v !== null && v !== undefined && k !== 'extra') (out as Record<string, unknown>)[k] = v;
  if (a.extra || b?.extra) out.extra = { ...(a.extra ?? {}), ...(b?.extra ?? {}) };
  return out;
};

export default async function importRoutes(app: FastifyInstance, { auth, audit, files, claude, settings, store: { db } }: Ctx) {
  const limit = { rateLimit: { max: 20, timeWindow: '1 minute' } };
  const domains = () => settings.effective().importAllowedDomains;
  const aiFailed = (e: unknown) => (isBusyError((e as Error).message) ? 'The AI was busy right now, so only what the page and the store listing say was filled in — read it again in a minute for the rest.' : 'AI reading skipped: ' + (e as Error).message);

  app.get('/api/import/status', { preHandler: requirePerm(auth, 'catalog:read') }, async () => ({ claude: claude.status(), allowedDomains: domains() }));

  /** Scan a store / category / brand page (or its sitemap) for product links, optionally narrowed by an instruction. */
  app.post('/api/import/scan', { preHandler: requirePerm(auth, 'import:run'), config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async req => {
    const { url, prompt, useAi } = parse(Url.extend({ prompt: z.string().max(500).default(''), useAi: z.boolean().default(true) }), req.body);
    if (/(^|\.)amazon\.[a-z.]+$/i.test(new URL(url.includes('://') ? url : 'https://' + url).hostname))
      throw new HttpError(422, 'Amazon does not allow automated reading of its pages. Use the brand\'s own store, or paste individual product links.');
    const opts = { maxBytes: 8 * 1024 * 1024, accept: 'text/html,application/xhtml+xml,application/xml,text/xml;q=0.9', allowedDomains: domains() };
    const page = await fetchSafe(url, opts), warnings: string[] = [];
    let links: ScanLink[] = /xml/i.test(page.contentType) ? [] : collectLinks(page.body.toString('utf8'), page.url), source = 'page';
    if (links.filter(l => looksLikeProduct(l.url)).length < 5) { // script-rendered stores publish few links in the HTML: fall back to the sitemap
      try {
        const origin = new URL(page.url).origin, found: string[] = [], queue = [origin + '/sitemap.xml'];
        for (let i = 0; i < queue.length && i < 6 && found.length < 3000; i++) {
          const m = sitemapLocs((await fetchSafe(queue[i]!, opts)).body.toString('utf8'));
          found.push(...m.urls); for (const s of m.sitemaps) if (queue.length < 6 && new URL(s).origin === origin) queue.push(s);
        }
        const more = found.filter(looksLikeProduct).map(u => ({ url: normUrl(u), title: titleFromUrl(u) }));
        if (more.length) { links = [...new Map([...links, ...more].map(l => [l.url, l])).values()]; source = 'sitemap'; warnings.push('This page shows few links, so the site\'s sitemap was read too.'); }
      } catch { /* no sitemap: keep what the page gave */ }
    }
    if (!links.length) throw new HttpError(422, 'No links found. The page may load its products with scripts; try a category page or the store\'s sitemap address.');
    links = links.filter(l => looksLikeProduct(l.url) || links.length < 60);
    const words = prompt.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
    links = links.map(l => ({ ...l, title: l.title || titleFromUrl(l.url) })); for (const l of links) l.group = classifyProduct(l);
    const score = (l: ScanLink) => words.filter(w => [l.title, l.model, l.description, l.group, l.url].join(' ').toLowerCase().includes(w)).length;
    links = links.sort((a, b) => score(b) - score(a)).slice(0, 400);
    let ai = false;
    if (useAi && claude.status().enabled && links.length) {
      try { const keep = await withRetry(() => claude.pick(links, prompt)); links = keep.map(i => links[i]!); ai = true; } // retries when the AI service is busy
      catch (e) { const msg = (e as Error).message; warnings.push(isBusyError(msg) ? 'The AI was busy right now, so the list was filtered by your keywords instead — press Scan again to retry the AI.' : 'AI filtering skipped: ' + msg); }
    }
    if (!ai && words.length) { const m = links.filter(l => score(l) > 0); if (m.length) links = m; }
    const known = new Set(db.select().from(schema.catalogItems).all().map(r => (JSON.parse(r.data) as CatalogItemInput).sourceUrl).filter(Boolean).map(u => normUrl(u!)));
    const out = links.slice(0, 200).map(l => ({ ...l, title: l.title || titleFromUrl(l.url), inCatalog: known.has(l.url) }));
    audit.log({ userId: req.user!.id, userEmail: req.user!.email, ip: req.ip, action: 'import.scan', detail: { url: page.url.slice(0, 300), found: out.length, ai, source } });
    const groups = PRODUCT_GROUPS.map(g => ({ id: g.id, label: g.label })).concat([{ id: 'other', label: 'Other' }]);
    return { sourceUrl: page.url, source, ai, links: out, groups, warnings };
  });

  app.post('/api/import/page', { preHandler: requirePerm(auth, 'import:run'), config: limit }, async req => {
    const { url, useClaude, hint } = parse(Url.extend({ useClaude: z.boolean().default(true), hint: z.object({ title: z.string().max(300), model: z.string().max(120), description: z.string().max(600), price: z.string().max(40), group: z.string().max(40) }).partial().optional() }), req.body);
    const page = await fetchSafe(url, { maxBytes: 25 * 1024 * 1024, accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.5', allowedDomains: domains() });
    const draft: ImportDraft = { sourceUrl: page.url, item: { specs: {}, sourceUrl: page.url }, datasheets: [], images: [], via: [], warnings: [] };
    const useAi = useClaude && claude.status().enabled;

    if (sniffMime(page.body) === 'application/pdf') { // the link was a datasheet itself
      const stored = files.put(page.body, { name: decodeURIComponent(new URL(page.url).pathname.split('/').pop() ?? 'datasheet.pdf'), sourceUrl: page.url, createdBy: req.user!.id });
      draft.item.datasheetSha = stored.sha256; draft.datasheets.push(page.url);
      if (useAi) { try { const x = await withRetry(() => claude.extract({ url: page.url, pdf: page.body })); Object.assign(draft.item, x.item, { specs: merge(draft.item.specs, x.item.specs) }); draft.via.push(claude.status().provider ?? 'claude'); draft.warnings.push(...x.warnings); } catch (e) { draft.warnings.push(aiFailed(e)); } }
      else draft.warnings.push('PDF stored. Turn on Claude import to read specs from datasheets.');
    } else {
      if (!/html|xml|text\/plain/i.test(page.contentType)) throw new HttpError(415, 'That link is not a web page or PDF (' + (page.contentType || 'unknown type') + ')');
      const facts = extractFromHtml(page.body.toString('utf8'), page.url);
      draft.datasheets = facts.datasheets; draft.images = facts.images;
      if (facts.product) {
        draft.via.push('json-ld');
        Object.assign(draft.item, { ...(facts.product.brand ? { vendor: facts.product.brand } : {}), ...(facts.product.model ? { model: facts.product.model } : {}), ...(facts.product.name ? { name: facts.product.name } : {}) });
        draft.item.specs = merge(draft.item.specs, facts.product.specs);
      } else if (facts.title) { draft.via.push('opengraph'); draft.item.name = facts.title.slice(0, 200); }
      if (useAi) {
        // what the store listing already said goes to the AI too: script-built pages often have almost no text of their own
        const known = hint ? 'Known from the store listing — name: ' + (hint.title ?? '') + '; model: ' + (hint.model ?? '') + '; description: ' + (hint.description ?? '') + '; price: ' + (hint.price ?? '') + '\n\n' : '';
        try {
          const x = await withRetry(() => claude.extract({ url: page.url, text: known + facts.text }));
          draft.item = { ...draft.item, ...Object.fromEntries(Object.entries(x.item).filter(([, v]) => v !== undefined && v !== '')), specs: merge(draft.item.specs, x.item.specs) };
          if (x.datasheetUrl && !draft.datasheets.includes(x.datasheetUrl)) draft.datasheets.unshift(x.datasheetUrl);
          if (x.imageUrl && !draft.images.includes(x.imageUrl)) draft.images.unshift(x.imageUrl);
          draft.via.push(claude.status().provider ?? 'claude'); draft.warnings.push(...x.warnings);
        } catch (e) { draft.warnings.push(aiFailed(e)); } // not fatal: the page data and the store listing still fill the form
      } else if (!facts.product && !hint) draft.warnings.push('This page does not publish structured product data. Turn on Claude import, or fill in the specs by hand.');
    }
    const filled = applyHint(draft.item, hint as ImportHint | undefined, page.url);
    if (filled.length) { draft.via.push('store listing'); draft.warnings.push('Filled from the store listing: ' + filled.join(', ') + '.'); }
    audit.log({ userId: req.user!.id, userEmail: req.user!.email, ip: req.ip, action: 'import.page', detail: { url: page.url.slice(0, 300), via: draft.via } });
    return draft;
  });

  app.post('/api/import/file', { preHandler: requirePerm(auth, 'import:run'), config: limit }, async (req, reply) => {
    const { url } = parse(Url, req.body);
    const got = await fetchSafe(url, { maxBytes: 50 * 1024 * 1024, accept: 'application/pdf,image/*;q=0.9', allowedDomains: domains() });
    const stored = files.put(got.body, { name: decodeURIComponent(new URL(got.url).pathname.split('/').pop() ?? '').slice(0, 200) || null, sourceUrl: got.url, createdBy: req.user!.id });
    audit.log({ userId: req.user!.id, userEmail: req.user!.email, ip: req.ip, action: 'import.file', detail: { url: got.url.slice(0, 300), sha256: stored.sha256, mime: stored.mime } });
    return reply.code(201).send(stored);
  });

  app.post('/api/import/datasheet', { preHandler: requirePerm(auth, 'import:run'), config: limit }, async req => {
    const { sha256 } = parse(z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/) }), req.body);
    const f = files.get(sha256); if (!f || f.mime !== 'application/pdf') throw new HttpError(404, 'No stored PDF with that id');
    const x = await claude.extract({ url: f.sourceUrl ?? 'uploaded datasheet', pdf: fs.readFileSync(files.pathOf(sha256)) });
    audit.log({ userId: req.user!.id, userEmail: req.user!.email, ip: req.ip, action: 'import.datasheet', detail: { sha256 } });
    const draft: ImportDraft = { sourceUrl: f.sourceUrl ?? '', item: { ...x.item, specs: x.item.specs ?? {}, datasheetSha: sha256 }, datasheets: [], images: x.imageUrl ? [x.imageUrl] : [], via: [claude.status().provider ?? 'claude'], warnings: x.warnings };
    return draft;
  });

  /** Re-read the product pages of catalog items: updates the price for that site and fills empty specs. */
  const refreshOne = async (id: string, userId: string) => {
    const row = db.select().from(schema.catalogItems).where(eq(schema.catalogItems.id, id)).get(); if (!row) throw new HttpError(404, 'Catalog item not found');
    const item = JSON.parse(row.data) as CatalogItemInput; if (!item.sourceUrl) throw new HttpError(400, 'This item has no source link to refresh from');
    const page = await fetchSafe(item.sourceUrl, { maxBytes: 25 * 1024 * 1024, accept: 'text/html,application/xhtml+xml', allowedDomains: domains() });
    if (!/html|xml/i.test(page.contentType)) throw new HttpError(415, 'The source link is no longer a web page');
    const r = applyRefresh(item, extractFromHtml(page.body.toString('utf8'), page.url), page.url, nowIso());
    db.update(schema.catalogItems).set({ data: JSON.stringify(r.item), updatedAt: nowIso() }).where(eq(schema.catalogItems.id, id)).run();
    void userId; return r;
  };
  app.post('/api/catalog/:id/refresh', { preHandler: requirePerm(auth, 'import:run'), config: limit }, async req => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params), r = await refreshOne(id, req.user!.id);
    audit.log({ userId: req.user!.id, userEmail: req.user!.email, ip: req.ip, action: 'catalog.refresh', detail: { id, changes: r.changes.length } });
    return { changes: r.changes, prices: r.item.prices };
  });
  app.post('/api/catalog/refresh-all', { preHandler: requirePerm(auth, 'import:run'), config: { rateLimit: { max: 3, timeWindow: '10 minutes' } } }, async req => {
    const rows = db.select().from(schema.catalogItems).all().filter(r => (JSON.parse(r.data) as CatalogItemInput).sourceUrl).slice(0, 60), results: { id: string; name: string; changes: string[]; error?: string }[] = [];
    for (const row of rows) { const it = JSON.parse(row.data) as CatalogItemInput, name = it.vendor + ' ' + it.model;
      try { results.push({ id: row.id, name, changes: (await refreshOne(row.id, req.user!.id)).changes }); } catch (e) { results.push({ id: row.id, name, changes: [], error: (e as Error).message }); } }
    audit.log({ userId: req.user!.id, userEmail: req.user!.email, ip: req.ip, action: 'catalog.refresh-all', detail: { items: results.length, failed: results.filter(r => r.error).length } });
    return { results };
  });

  app.post('/api/import/test', { preHandler: requirePerm(auth, 'settings:manage'), config: limit }, async () => claude.test());
}
