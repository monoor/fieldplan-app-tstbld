// Catalog import: what the store listing already told us (name, model, description, price, kind) fills in whatever the product page
// itself could not give — many stores build their pages with scripts, so the page text is often nearly empty.
import { CATEGORIES, DEVICE_TYPE_KEYS, type CatalogItemInput, type Specs } from '@fieldplan/shared';

export interface ImportHint { title?: string; model?: string; description?: string; price?: string; group?: string }
type Category = (typeof CATEGORIES)[number];

/** Is this error the AI service being briefly overloaded (worth a retry)? */
export const isBusyError = (msg: string) => /\b(503|429|529)\b|overload|high demand|unavailable|try again|rate.?limit/i.test(msg);
/** Run an AI call, trying again (1.2 s, 2.4 s) when the service is busy. Throws the last error. */
export async function withRetry<T>(fn: () => Promise<T>, tries = 3, waitMs = 1200): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) { if (i >= tries - 1 || !isBusyError((e as Error).message)) throw e; await new Promise(r => setTimeout(r, waitMs * (i + 1))); }
  }
}

const num = (s: string | undefined) => (s === undefined ? undefined : Number(s.replace(/,/g, '')));
const sum = (text: string, re: RegExp) => { let n = 0, hit = false; for (const m of text.matchAll(re)) { n += Number(m[1]); hit = true; } return hit ? n : undefined; };

/** Specs that can be read straight out of a listing's name and description ("(40) GbE and (8) 2.5GbE PoE++ ports, (4) 10G SFP+", "4K PoE+ camera", "2U"). Conservative: only what the text says. */
export function specsFromText(text: string): Specs {
  const s: Specs = {}, t = text.replace(/\s+/g, ' ');
  const mp = /(\d+(?:\.\d+)?)\s?(?:MP|megapixels?)\b/i.exec(t); if (mp && Number(mp[1]) <= 200) s.megapixels = Number(mp[1]);
  else if (/\b4K\b/i.test(t) && /camera/i.test(t)) s.megapixels = 8;
  const ru = /\b(\d{1,2})\s?U\b(?!\w)/.exec(t); if (ru && Number(ru[1]) >= 1 && Number(ru[1]) <= 60) s.rackUnits = Number(ru[1]);
  const sfp = sum(t, /\((\d+)\)\s*(?:\d+(?:\.\d+)?\s?G\s*)?SFP/gi) ?? num(/(\d+)\s*[x×]\s*SFP/i.exec(t)?.[1]); if (sfp) s.sfpPorts = sfp;
  const eth = sum(t, /\((\d+)\)\s*(?:\d+(?:\.\d+)?\s?G(?:b?E)?|GbE|Gigabit|RJ45|Ethernet|10\/100)(?!\s*(?:SFP|fiber|fibre|optical))/gi) ?? num(/\b(\d+)[- ]port\b/i.exec(t)?.[1]) ?? num(/\b(\d+) (?:ethernet |network |LAN )?ports\b/i.exec(t)?.[1]);
  if (eth && eth <= 512) s.ports = eth;
  if (/PoE/i.test(t)) {
    const poeGroups = sum(t, /\((\d+)\)\s*(?:[^(),;|]|(?<=\d)\.(?=\d)){0,28}?PoE/gi);
    const poeOnly = /\b(\d+)[- ]port\b[^.,;]*PoE|PoE[^.,;]*\b(\d+)[- ]port\b/i.exec(t);
    const n = poeGroups ?? num(poeOnly?.[1] ?? poeOnly?.[2]); if (n && n <= 512) s.poePorts = n;
    s.poeStandard = /PoE\+\+|802\.3bt/i.test(t) ? 'PoE++' : /PoE\+|802\.3at/i.test(t) ? 'PoE+' : /802\.3af/i.test(t) ? 'PoE (802.3af)' : 'PoE';
  }
  const budget = num(/(\d+)\s?W\s*(?:total\s*)?PoE(?:\s*budget)?/i.exec(t)?.[1]) ?? num(/PoE\s*(?:budget|power)[^\d]{0,12}(\d+)\s?W/i.exec(t)?.[1]); if (budget) s.poeBudgetW = budget;
  const pw = num(/(?:max(?:imum)? power(?: consumption)?|power consumption)[^\d]{0,10}(\d+(?:\.\d+)?)\s?W/i.exec(t)?.[1]); if (pw) s.maxPowerW = pw;
  const ch = num(/up to \(?(\d+)\)?\s*(?:4K\s*|HD\s*)?(?:cameras|channels)/i.exec(t)?.[1]); if (ch) s.channels = ch;
  const fov = num(/(\d{2,3})\s?°\s*(?:H\b|horizontal|FOV|field)/i.exec(t)?.[1]); if (fov && fov <= 360) s.hfovDeg = fov;
  const ir = /(\d+)\s?(ft|feet|m)\b[^.]{0,20}\b(?:IR|night)/i.exec(t) ?? /\bIR\b[^.\d]{0,25}(\d+)\s?(ft|feet|m)\b/i.exec(t);
  if (ir) s.irRangeFt = Math.round(Number(ir[1]) * (/^m$/i.test(ir[2]!) ? 3.281 : 1));
  const ip = /\bIP\s?(\d{2})\b/i.exec(t); if (ip) s.ipRating = 'IP' + ip[1];
  const ik = /\bIK\s?(\d{2})\b/i.exec(t); if (ik) s.ikRating = 'IK' + ik[1];
  return s;
}

export const categoryFor = (group?: string): Category | undefined => ({
  cameras: 'camera', recorders: 'camera', switches: 'network', wireless: 'network', gateways: 'network', access: 'access', sensors: 'smart', accessories: 'other',
} as Record<string, Category>)[group ?? ''];

/** The Fieldplan device type a product behaves like on a plan, guessed from its kind and name. */
export function typeKeyFor(group: string | undefined, text: string): string | undefined {
  const t = text.toLowerCase(); let k: string | undefined;
  switch (group) {
    case 'cameras': k = /ptz/.test(t) ? 'cam-ptz' : /fisheye/.test(t) ? 'cam-fisheye' : /lpr|license plate/.test(t) ? 'cam-lpr' : /doorbell/.test(t) ? 'doorbell' : /multi.?sensor/.test(t) ? 'cam-multi' : /360|panoramic|pano/.test(t) ? 'cam-pano' : /dome/.test(t) ? 'cam-dome' : /bullet/.test(t) ? 'cam-bullet' : 'cam-fixed'; break;
    case 'recorders': k = 'nvr'; break;
    case 'switches': k = /poe/.test(t) ? 'poe-sw' : 'nswitch'; break;
    case 'wireless': k = /outdoor|weather|long.?range|bridge|mesh/.test(t) ? 'ap-out' : 'ap'; break;
    case 'gateways': k = /firewall/.test(t) ? 'firewall' : /modem|\bont\b/.test(t) ? 'modem' : 'router'; break;
    case 'access': k = /keypad/.test(t) ? 'reader-kp' : /reader/.test(t) ? 'reader' : /intercom/.test(t) ? 'intercom' : /hub|controller/.test(t) ? 'ctrl' : /lock|strike/.test(t) ? 'maglock' : undefined; break;
  }
  return k && (DEVICE_TYPE_KEYS as readonly string[]).includes(k) ? k : undefined;
}

/** A readable vendor name from the store's address (store.ui.com → "UI", shop.reolink.com → "Reolink"). Only a last resort. */
export function vendorFromHost(host: string): string {
  const parts = host.replace(/^www\./, '').split('.'); const sld = (parts.length > 2 && parts[parts.length - 1]!.length === 2 && parts[parts.length - 2]!.length <= 3 ? parts[parts.length - 3] : parts[parts.length - 2]) ?? parts[0] ?? host;
  return sld.length <= 3 ? sld.toUpperCase() : sld.charAt(0).toUpperCase() + sld.slice(1);
}

const looksLikeModel = (c: string) => /^[A-Za-z0-9][A-Za-z0-9._/+-]{2,39}$/.test(c) && (/[-_/]/.test(c) || /\d/.test(c));
const slugModel = (url: string) => { try { return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '').slice(0, 60); } catch { return ''; } };

/**
 * Fill what the page and the AI left empty from the store listing. Nothing already read is overwritten.
 * Returns what was filled in, for a one-line note.
 */
export function applyHint(item: Partial<CatalogItemInput> & { specs: Specs }, hint: ImportHint | undefined, sourceUrl: string, now = new Date().toISOString()): string[] {
  const filled: string[] = [], host = (() => { try { return new URL(sourceUrl).hostname; } catch { return ''; } })();
  const h = hint ?? {};
  const text = [h.title, h.model, h.description].filter(Boolean).join(' | '); // '|' keeps one piece's numbers from running into the next
  if (!item.model) { const m = h.model || (h.title && looksLikeModel(h.title) ? h.title : '') || slugModel(sourceUrl).toUpperCase(); if (m) { item.model = m.slice(0, 120); filled.push('model'); } }
  if (!item.name) { const n = h.title && h.title !== item.model ? h.title : h.description; if (n) { item.name = n.slice(0, 200); filled.push('name'); } }
  if (!item.vendor && host) { item.vendor = vendorFromHost(host); filled.push('vendor (guessed from the site)'); }
  if (!item.category || item.category === 'other') { const c = categoryFor(h.group); if (c && c !== 'other') { item.category = c; filled.push('category'); } }
  if (!item.typeKey) { const k = typeKeyFor(h.group, text); if (k) { item.typeKey = k; filled.push('device type'); } }
  const fromText = specsFromText(text), have = item.specs as Record<string, unknown>; let specs = 0;
  for (const [k, v] of Object.entries(fromText)) if (have[k] === undefined || have[k] === null) { have[k] = v; specs++; }
  if (specs) filled.push(specs + ' spec' + (specs === 1 ? '' : 's'));
  if (!item.prices?.length && h.price) {
    const amount = num(/\d[\d,]*(?:\.\d+)?/.exec(h.price)?.[0]), cur = /€/.test(h.price) ? 'EUR' : /£/.test(h.price) ? 'GBP' : 'USD';
    if (amount !== undefined && Number.isFinite(amount) && host) { item.prices = [{ source: host.replace(/^www\./, ''), price: amount, currency: cur, note: 'from store listing', updatedAt: now }]; filled.push('price'); }
  }
  if (!item.notes && h.description) { item.notes = h.description.slice(0, 500); filled.push('notes'); }
  return filled;
}
