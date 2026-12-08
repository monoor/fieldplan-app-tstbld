// Store scanning: collects product-looking links from a store / category / brand page (or its sitemap).
import * as cheerio from 'cheerio';

export interface ScanLink {
  url: string; title: string;
  /** Model / SKU as shown on the card (e.g. UVC-G6-Turret). */
  model?: string;
  description?: string;
  /** Price text as shown, e.g. "$199.00". */
  price?: string;
  /** Kind of product, guessed from its name (see classifyProduct). */
  group?: string;
}

/** Same page without tracking noise, so catalog matches and duplicates line up. */
export function normUrl(raw: string): string {
  try { const u = new URL(raw); u.hash = ''; for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|tag$)/i.test(k)) u.searchParams.delete(k); const s = u.toString(); return s.endsWith('/') && u.pathname !== '/' ? s.slice(0, -1) : s; } catch { return raw; }
}
const PRODUCT = /\/(products?|p|item|items|shop|store|catalog|sku|dp)\/[^/?#]+/i;
const NOISE = /\/(cart|checkout|login|account|search|blog|news|support|help|contact|about|careers|privacy|terms|returns|shipping|wishlist|collections?\/?$|category\/?$)(\/|$|\?)|\.(jpe?g|png|gif|svg|webp|css|js|pdf|zip)(\?|$)/i;
export const looksLikeProduct = (u: string) => { try { const p = new URL(u).pathname; return PRODUCT.test(p) && !NOISE.test(p); } catch { return false; } };

// Words that sit on product cards but are not part of the product: badges, buttons, stock labels.
const CARD_NOISE = /^(featured|partner program|learn more|compare|new|sale|best ?seller|top pick|popular|add to (cart|bag)|buy( now)?|shop( now)?|view( details)?|details|quick ?view|in stock|out of stock|sold out|coming soon|notify me|pre-?order|limited( edition)?|save \d+%|free shipping|see more|read more|more|select options|choose options|\d+ reviews?)$/i;
const PRICE = /(?:US)?[$€£]\s?\d[\d,]*(?:\.\d{2})?/;
const looksLikeModel = (c: string) => /^[A-Za-z0-9][A-Za-z0-9._/+-]{2,39}$/.test(c) && (/[-_/]/.test(c) || /\d/.test(c) || /^[A-Z]{3,}$/.test(c)) && !/^\d+$/.test(c);

/** The separate pieces of text inside a link (a product card is several elements: badge, name, model, description, price, button). */
function textChunks($: cheerio.CheerioAPI, el: Parameters<cheerio.CheerioAPI>[0]): string[] {
  const out: string[] = [];
  const walk = (node: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (node.type === 'text') { const t = String(node.data).replace(/\s+/g, ' ').trim(); if (t) out.push(t); }
    else if (node.type === 'tag' && !/^(script|style|svg|noscript)$/i.test(node.name)) for (const c of node.children ?? []) walk(c);
  };
  for (const n of $(el).toArray()) walk(n);
  return out;
}

/** Split a card's text chunks into name, model, description and price. */
export function parseCard(chunks: string[], fallbackTitle = ''): { title: string; model?: string; description?: string; price?: string } {
  const price = chunks.map(c => PRICE.exec(c)?.[0]).find(Boolean);
  const useful = [...new Set(chunks)].filter(c => c.length > 1 && !CARD_NOISE.test(c) && !(PRICE.test(c) && c.replace(PRICE, '').trim().length < 6));
  const model = useful.find(looksLikeModel);
  const rest = useful.filter(c => c !== model);
  const title = rest.find(c => c.length <= 90) ?? (rest[0] ? rest[0].slice(0, 90) : '') ?? '';
  const description = rest.filter(c => c !== title).sort((x, y) => y.length - x.length)[0];
  return { title: title || model || fallbackTitle, ...(model && model !== title ? { model } : {}), ...(description && description.length > 15 ? { description: description.slice(0, 220) } : {}), ...(price ? { price } : {}) };
}

const richness = (l: ScanLink) => (l.title ? 1 : 0) + (l.model ? 1 : 0) + (l.description ? 2 : 0) + (l.price ? 1 : 0);
const mergeLinks = (a: ScanLink, b: ScanLink): ScanLink => { const [hi, lo] = richness(b) > richness(a) ? [b, a] : [a, b]; return { ...lo, ...Object.fromEntries(Object.entries(hi).filter(([, v]) => v)) } as ScanLink; };

/** Links on a page that stay on the same site (the host or one of its subdomains), with each card read into its parts. */
export function collectLinks(html: string, pageUrl: string): ScanLink[] {
  const $ = cheerio.load(html), base = new URL(pageUrl), host = base.hostname.replace(/^www\./, ''), seen = new Map<string, ScanLink>();
  $('a[href]').each((_, el) => {
    let u: URL; try { u = new URL($(el).attr('href') ?? '', base); } catch { return; }
    if (!/^https?:$/.test(u.protocol)) return;
    const h = u.hostname.replace(/^www\./, ''); if (h !== host && !h.endsWith('.' + host) && !host.endsWith('.' + h)) return;
    const n = normUrl(u.toString()); if (NOISE.test(u.pathname) || n === normUrl(pageUrl)) return;
    const attr = ($(el).attr('aria-label') || $(el).attr('title') || '').replace(/\s+/g, ' ').trim();
    const card = parseCard(textChunks($, el), attr);
    const link: ScanLink = { url: n, ...card, title: (card.title || attr).slice(0, 140) };
    const old = seen.get(n); seen.set(n, old ? mergeLinks(old, link) : link);
  });
  return [...seen.values()];
}

/** Kinds of product the scan list can be filtered by. Order matters: the first match wins. */
export const PRODUCT_GROUPS: readonly { id: string; label: string; re: RegExp }[] = [
  { id: 'accessories', label: 'Mounts & accessories', re: /\b(mount|bracket|cable|adapter|cover|enclosure|stand|junction|sfp|transceiver|module|patch|hdd|ssd|drive|battery|power supply|injector|kit|tool|lens|housing|extension|pole|plate|gang box|dc )\b/i },
  { id: 'recorders', label: 'Recorders & storage', re: /\b(nvr|unvr|recorder|vms|network video|storage|cloud ?key|cloudkey|protect appliance)\b/i },
  { id: 'cameras', label: 'Cameras', re: /\b(camera|cam|turret|bullet|dome|doorbell|ptz|fisheye|lpr|panoramic|pano|uvc|ai (pro|theta|dslr)|g[3-6]\b)/i },
  { id: 'access', label: 'Access control', re: /\b(access (hub|reader|control|door)|reader|keypad|intercom|door ?(lock|hub|bell)|lock|strike|maglock|turnstile|ua-)\b/i },
  { id: 'wireless', label: 'Wi-Fi & wireless', re: /\b(access point|wifi|wi-fi|wireless|u[5-7]\b|uap|ap\b|antenna|bridge|airmax|mesh|point to point)\b/i },
  { id: 'gateways', label: 'Gateways & routers', re: /\b(gateway|router|firewall|udm|ucg|ugw|dream (machine|router)|modem|cloud gateway|ont)\b/i },
  { id: 'switches', label: 'Switches', re: /\b(switch|usw|poe\+?\+? (switch|injector)|aggregation)\b/i },
  { id: 'sensors', label: 'Sensors & alarms', re: /\b(sensor|alarm|siren|motion|smoke|leak|detector)\b/i },
];
/** Which group a product belongs to, from its name, model and URL (then its description). */
export function classifyProduct(l: Pick<ScanLink, 'url' | 'title' | 'model' | 'description'>): string {
  const slug = (() => { try { return decodeURIComponent(new URL(l.url).pathname.split('/').filter(Boolean).pop() ?? '').replace(/[-_]+/g, ' '); } catch { return ''; } })();
  for (const text of [[l.title, l.model, slug].join(' '), l.description ?? '']) { const g = PRODUCT_GROUPS.find(x => x.re.test(text)); if (g) return g.id; }
  return 'other';
}

/** <loc> entries of a sitemap or sitemap index. */
export function sitemapLocs(xml: string): { urls: string[]; sitemaps: string[] } {
  const $ = cheerio.load(xml, { xmlMode: true }), urls: string[] = [], sitemaps: string[] = [];
  $('sitemap > loc').each((_, e) => { sitemaps.push($(e).text().trim()); });
  $('url > loc').each((_, e) => { urls.push($(e).text().trim()); });
  return { urls, sitemaps };
}
/** A readable name from a link's last path segment. */
export const titleFromUrl = (u: string) => { try { return decodeURIComponent(new URL(u).pathname.split('/').filter(Boolean).pop() ?? '').replace(/[-_]+/g, ' ').trim().slice(0, 140); } catch { return u; } };
