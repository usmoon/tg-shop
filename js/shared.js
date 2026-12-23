// Shop rules shared by the storefront and the demo backend. The Edge Function
// (supabase/functions/shop/index.ts) repeats the same rules on the server; tests/rules.test.ts
// checks that both give the same answers. Keep the two in step.

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const int = (v) => {
  const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, '')));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const HEX = /^#[0-9a-f]{6}$/i;
const HTTPS = /^(https:\/\/|data:image\/)/;

export const STATUSES = ['new', 'accepted', 'shipping', 'done', 'canceled'];
export const PAYMENTS = ['cash', 'card', 'click', 'payme'];
export const LIMITS = {
  lines: 50, qty: 99, colors: 20, sizes: 40, photos: 30, colorPhotos: 5, stock: 100000, openOrders: 3,
  waits: 30, chart: 1500, news: 800, review: 1000, favs: 100, zones: 8, zoneDays: 60,
  receipts: 5, gifts: 5, promoBatch: 100, promos: 900, bulk: 300,
  looks: 30, lookItems: 6, posts: 100, hall: 4,
};
export const SETTINGS_KEYS = [
  'shop_name', 'tagline_uz', 'tagline_ru', 'delivery_price', 'free_from', 'pickup_address',
  'card_number', 'card_owner', 'channel', 'contact', 'orders_chat', 'post_lang', 'admin_lang',
  'pay_click', 'pay_payme', 'seller_info', 'remind_hours', 'digest_hour', 'low_stock', 'zones',
  'pay_hours', 'gifts', 'looks', 'showroom',
];
export const REMIND_HOURS = [0, 1, 3, 6, 24];
// Morning summary for the owners: the Tashkent hour it comes at (0 = off) and what counts as "running out".
export const DIGEST_HOURS = [0, 8, 9, 10, 12];
export const LOW_STOCK = [1, 2, 3, 5];
// Hours to pay for an order before it is cancelled by itself (0 = never).
export const PAY_HOURS = [0, 3, 6, 12, 24, 48];

// ---------- variants and stock ----------
// A variant is colour × size; its key is "<hex>|<size>" (an empty part when the product has no colours or sizes).
export const vkey = (hex, size) => `${hex || ''}|${size || ''}`;

// How many of this variant can be bought: the stock count, or Infinity / 0 by the old "in stock" switch.
export function variantQty(p, hex, size) {
  if (!p || !p.visible) return 0;
  if (!p.track_stock) return p.in_stock ? Infinity : 0;
  return Math.max(0, Number(p.stock?.[vkey(hex, size)]) || 0);
}
// Sizes on sale for a colour (all sizes if the product does not count stock).
export function sizesFor(p, hex) {
  const sizes = p?.sizes || [];
  return p?.track_stock ? sizes.filter((s) => variantQty(p, hex, s) > 0) : sizes;
}
// Colours that still have something to sell.
export function colorsFor(p) {
  const colors = p?.colors || [];
  if (!p?.track_stock) return colors;
  return colors.filter((c) => (p.sizes?.length ? p.sizes : ['']).some((s) => variantQty(p, c.hex, s) > 0));
}
export function totalStock(p) {
  if (!p?.track_stock) return p?.in_stock ? Infinity : 0;
  return Object.values(p.stock || {}).reduce((a, n) => a + (Number(n) || 0), 0);
}
export const available = (p) => !!p?.visible && totalStock(p) > 0;

// ---------- product views (the owner's report) ----------
// "People look but do not buy": enough people to judge by, and fewer than 2 in 100 of them bought.
export const WEAK_VIEWERS = 10;
export const isWeak = (x) => x.viewers >= WEAK_VIEWERS && x.buyers / x.viewers < 0.02;
// The first thing to check, from what the shop knows about the product: [code, detail].
export function weakReason(p, x) {
  if (totalStock(p) < 1) return ['out'];
  const hexes = p.colors?.length ? p.colors.map((c) => c.hex) : [null];
  const gone = p.track_stock ? (p.sizes || []).filter((z) => !hexes.some((hex) => variantQty(p, hex, z) > 0)) : [];
  if (gone.length) return ['sizes', gone.join(', ')];
  if (x.carted / x.viewers >= 0.2) return ['cart'];
  if ((p.photos || []).length < 2) return ['photos'];
  return ['price'];
}

// Photos of a colour: its own list, or one photo per colour by position (older products), or all photos.
export function photosFor(p, hex) {
  const c = p?.colors?.find((x) => x.hex === hex);
  if (c?.photos?.length) return c.photos;
  const all = p?.photos || [];
  if (c && p.colors.length > 1 && all.length === p.colors.length) return [all[p.colors.indexOf(c)]];
  return all;
}

// Every variant key the product has (used by the stock editor and to validate stock).
export function variantKeys(p) {
  const colors = p.colors?.length ? p.colors.map((c) => c.hex) : [''];
  const sizes = p.sizes?.length ? p.sizes : [''];
  return colors.flatMap((h) => sizes.map((s) => vkey(h, s)));
}

// A low-stock warning is due when a variant drops from 3+ to 1–2, or from something to 0.
export function stockAlerts(moves) {
  return moves.filter((m) => (m.before > 0 && m.after === 0) || (m.before >= 3 && m.after >= 1 && m.after <= 2));
}

// ---------- delivery time (Tashkent, UTC+5) ----------
export const SLOTS = ['10:00 – 14:00', '14:00 – 20:00'];
const SLOT_END = [14, 20];
export function deliveryClock(now = Date.now()) {
  const local = new Date(now + 5 * 3600 * 1000);
  return {
    today: local.toISOString().slice(0, 10),
    tomorrow: new Date(+local + 86400 * 1000).toISOString().slice(0, 10),
    last: new Date(+local + 30 * 86400 * 1000).toISOString().slice(0, 10),
    hour: local.getUTCHours(),
  };
}
// A slot can be chosen until it ends; dates go up to 30 days ahead.
export function slotOpen(date, slot, clock = deliveryClock()) {
  const i = SLOTS.indexOf(slot);
  if (i < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || date > clock.last) return false;
  return date > clock.today || (date === clock.today && clock.hour < SLOT_END[i]);
}
export function firstDate(clock = deliveryClock()) {
  return clock.hour < SLOT_END[SLOTS.length - 1] ? clock.today : clock.tomorrow;
}

// ---------- phones ----------
// Uzbek numbers become +998XXXXXXXXX; other countries keep their + code. Returns '' when it is not a phone.
export function normalizePhone(v) {
  let p = String(v ?? '').replace(/[\s()\-.]/g, '');
  if (/^\d{9}$/.test(p)) p = '+998' + p;
  else if (/^998\d{9}$/.test(p)) p = '+' + p;
  if (!/^\+[1-9]\d{8,14}$/.test(p)) return '';
  if (p.startsWith('+998') && p.length !== 13) return '';
  return p;
}
export function cleanCourier(c) {
  const name = str(c?.name, 64).replace(/\s+/g, ' ');
  const phone = normalizePhone(c?.phone);
  if (!name || !/^\p{L}/u.test(name) || !phone) return null;
  return { name, phone };
}

// ---------- products, categories, settings ----------
// A real calendar day as YYYY-MM-DD, otherwise null.
export function cleanDay(v) {
  const d = String(v ?? '');
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN;
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === d ? d : null;
}
// The last day of a sale has passed: the regular price is back. The database does the same every few
// minutes (shop_end_sales); this covers the time in between.
export function endSale(p, today = deliveryClock().today) {
  if (!p.sale_until || p.sale_until >= today) return p;
  return { ...p, price: p.old_price > p.price ? p.old_price : p.price, old_price: null, sale_until: null };
}
// How a thing sits against its label: as usual, runs small, runs large.
export const FITS = ['', 'small', 'large'];
export function cleanProduct(p) {
  const price = int(p.price);
  const old = int(p.old_price);
  const photos = (Array.isArray(p.photos) ? p.photos : []).map((u) => String(u)).filter((u) => HTTPS.test(u))
    .filter((u, i, a) => a.indexOf(u) === i).slice(0, LIMITS.photos);
  const sizes = (Array.isArray(p.sizes) ? p.sizes : [])
    .map((s) => str(s, 12)).filter(Boolean).filter((s, i, a) => a.indexOf(s) === i).slice(0, LIMITS.sizes);
  const colors = (Array.isArray(p.colors) ? p.colors : [])
    .filter((c) => c && HEX.test(c.hex))
    .map((c) => ({
      hex: c.hex.toLowerCase(), name_uz: str(c.name_uz, 30), name_ru: str(c.name_ru, 30),
      photos: (Array.isArray(c.photos) ? c.photos : []).map(String).filter((u) => photos.includes(u))
        .filter((u, i, a) => a.indexOf(u) === i).slice(0, LIMITS.colorPhotos),
    }))
    .filter((c, i, a) => a.findIndex((x) => x.hex === c.hex) === i)
    .slice(0, LIMITS.colors);
  const out = {
    category_id: p.category_id ? Number(p.category_id) : null,
    name_uz: str(p.name_uz, 120),
    name_ru: str(p.name_ru, 120),
    desc_uz: str(p.desc_uz, 2000),
    desc_ru: str(p.desc_ru, 2000),
    price,
    old_price: old > price ? old : null,
    sale_until: old > price ? cleanDay(p.sale_until) : null, // the last day of the lower price
    sizes, colors, photos,
    in_stock: p.in_stock !== false,
    visible: p.visible !== false,
    is_new: !!p.is_new,
    track_stock: !!p.track_stock,
    stock: {},
    fit: sizes.length && FITS.includes(p.fit) ? p.fit : '',
    model_photos: photos.filter((u) => Array.isArray(p.model_photos) && p.model_photos.includes(u)),
  };
  if (out.track_stock) {
    for (const k of variantKeys(out)) {
      const n = Math.floor(Number(p.stock?.[k]));
      out.stock[k] = Number.isFinite(n) ? Math.max(0, Math.min(LIMITS.stock, n)) : 0;
    }
  }
  return out;
}

export function cleanCategory(c) {
  const chart = String(c.size_chart ?? '').replace(/\r\n?/g, '\n').split('\n').map((r) => r.trim()).filter(Boolean)
    .slice(0, 16).join('\n').slice(0, LIMITS.chart);
  return { name_uz: str(c.name_uz, 60), name_ru: str(c.name_ru, 60), visible: c.visible !== false, size_chart: chart };
}

// A size chart: rows of cells split by "|" (or a tab or ";"); the first row is the header.
// A cell written "uz text / ru text" shows the part for the language. Returns null without at least 2 rows.
export function parseSizeChart(text, l) {
  const rows = String(text || '').split('\n').map((r) => r.trim()).filter(Boolean).slice(0, 16)
    .map((r) => r.split(/\s*[|\t;]\s*/).slice(0, 8).map((cell) => {
      const parts = cell.split(' / ');
      return (parts.length === 2 ? parts[l === 'ru' ? 1 : 0] : cell).trim();
    }));
  return rows.length >= 2 ? rows : null;
}

export function cleanSettings(s) {
  const out = {};
  for (const k of SETTINGS_KEYS) {
    if (k === 'delivery_price' || k === 'free_from') out[k] = int(s[k]);
    else if (k === 'post_lang') out[k] = ['uz', 'ru', 'both'].includes(s[k]) ? s[k] : 'uz';
    else if (k === 'admin_lang') out[k] = s[k] === 'ru' ? 'ru' : 'uz';
    else if (k === 'pay_click' || k === 'pay_payme') out[k] = s[k] !== false;
    else if (k === 'remind_hours') out[k] = REMIND_HOURS.includes(Number(s[k])) ? Number(s[k]) : 0;
    else if (k === 'digest_hour') out[k] = DIGEST_HOURS.includes(Number(s[k])) ? Number(s[k]) : 0;
    else if (k === 'low_stock') out[k] = LOW_STOCK.includes(Number(s[k])) ? Number(s[k]) : 2;
    else if (k === 'zones') out[k] = cleanZones(s[k]);
    else if (k === 'gifts') out[k] = cleanGifts(s[k]);
    else if (k === 'looks') out[k] = cleanLooks(s[k]);
    else if (k === 'showroom') out[k] = cleanShowroom(s[k]);
    else if (k === 'pay_hours') out[k] = PAY_HOURS.includes(Number(s[k])) ? Number(s[k]) : 0;
    else out[k] = str(s[k], k === 'seller_info' ? 400 : k.startsWith('tagline') ? 140 : 120);
  }
  return out;
}

// ---------- delivery zones ----------
// Without zones the courier costs settings.delivery_price everywhere (free from settings.free_from).
// With zones the buyer picks one (Tashkent, the region, other regions…): each has its own price, its own
// "free from" sum and either a day and time the buyer chooses (slots) or a term in days.
export function cleanZones(list) {
  const out = [];
  const ids = new Set();
  for (const z of (Array.isArray(list) ? list : []).slice(0, LIMITS.zones)) {
    if (!z || typeof z !== 'object') continue;
    const name_uz = str(z.name_uz, 60) || str(z.name_ru, 60);
    const name_ru = str(z.name_ru, 60) || name_uz;
    if (!name_uz) continue;
    let id = /^[a-z0-9]{1,12}$/.test(String(z.id ?? '')) ? String(z.id) : '';
    if (!id || ids.has(id)) {
      let n = out.length + 1;
      while (ids.has(`z${n}`)) n += 1;
      id = `z${n}`;
    }
    ids.add(id);
    const slots = z.slots === true;
    const min = slots ? 0 : Math.min(LIMITS.zoneDays, Math.max(1, int(z.days_min)));
    const max = slots ? 0 : Math.min(LIMITS.zoneDays, Math.max(min, int(z.days_max)));
    out.push({ id, name_uz, name_ru, price: int(z.price), free_from: int(z.free_from), slots, days_min: min, days_max: max });
  }
  return out;
}
export const zonesOf = (settings) => (Array.isArray(settings?.zones) ? settings.zones : []);
// The zone for a price shown before the buyer picks one: the chosen zone, else the first.
export function zoneFor(settings, id) {
  const zones = zonesOf(settings);
  return zones.find((z) => z.id === id) || zones[0] || null;
}
// True when the buyer chooses the day and the time (pickup, no zones, or a zone with slots).
export const needsSlot = (method, zone) => method === 'pickup' || !zone || zone.slots;

export function deliveryCost(settings, method, subtotal, zoneId = null) {
  if (method === 'pickup') return 0;
  const zone = zoneFor(settings, zoneId);
  const price = int(zone ? zone.price : settings.delivery_price);
  const freeFrom = int(zone ? zone.free_from : settings.free_from);
  return freeFrom && subtotal >= freeFrom ? 0 : price;
}
// ---------- gifts for the sum of an order ----------
// settings.gifts: levels {id, from, product_id} or {id, from, name_uz, name_ru}, the lowest sum first. A gift is a
// product without sizes (its first colour in stock) or just a name. One order gets one gift, the highest level it has
// reached. The sum is the same as for free delivery: the goods after the promo code. A level whose product is sold
// out, hidden or deleted is left out, so nobody is promised what the shop does not have.
export function cleanGifts(list) {
  const out = [];
  for (const g of (Array.isArray(list) ? list : []).slice(0, LIMITS.gifts)) {
    if (!g || typeof g !== 'object') continue;
    const from = int(g.from);
    const product_id = int(g.product_id) || null;
    const name_uz = product_id ? '' : str(g.name_uz, 60) || str(g.name_ru, 60);
    const name_ru = product_id ? '' : str(g.name_ru, 60) || name_uz;
    if (!from || (!product_id && !name_uz) || out.some((x) => x.from === from)) continue;
    let id = /^[a-z0-9]{1,12}$/.test(String(g.id ?? '')) ? String(g.id) : '';
    if (!id || out.some((x) => x.id === id)) {
      let n = out.length + 1;
      while (out.some((x) => x.id === `g${n}`)) n += 1;
      id = `g${n}`;
    }
    out.push({ id, from, product_id, name_uz, name_ru });
  }
  return out.sort((a, b) => a.from - b.from);
}
export const giftsOf = (settings) => (Array.isArray(settings?.gifts) ? settings.gifts : []);
// What this level gives right now, or null when there is nothing to give. lines: the order, so that a buyer who
// takes the last piece is not promised one more.
export function giftItem(g, products, lines = []) {
  if (!g.product_id) {
    return { id: g.id, from: g.from, name_uz: g.name_uz, name_ru: g.name_ru, product_id: null, color: null, key: '|', tracked: false, photo: null };
  }
  const p = products.find((x) => x.id === g.product_id);
  if (!p || p.sizes?.length) return null;
  const left = (hex) => variantQty(p, hex, null)
    - lines.filter((l) => l.id === p.id && (l.color?.hex || '') === (hex || '')).reduce((a, l) => a + l.qty, 0);
  const color = p.colors?.length ? p.colors.find((c) => left(c.hex) > 0) : null;
  if (p.colors?.length ? !color : left(null) < 1) return null;
  return {
    id: g.id, from: g.from, name_uz: p.name_uz, name_ru: p.name_ru, product_id: p.id,
    color: color ? { hex: color.hex, name_uz: color.name_uz, name_ru: color.name_ru } : null,
    key: vkey(color?.hex, null), tracked: !!p.track_stock, photo: photosFor(p, color?.hex)[0] || null,
  };
}
export function giftFor(settings, products, sum, lines = []) {
  for (const g of [...giftsOf(settings)].reverse()) {
    const item = sum >= g.from ? giftItem(g, products, lines) : null;
    if (item) return item;
  }
  return null;
}

// ---------- ready looks ----------
// settings.looks: things that go together: {id, name_uz, name_ru, photo, pct, visible, items: [{id, color}]}, each
// product once. The buyer picks the sizes and takes everything at once. pct (0 = none) is the discount for taking all
// the things: it works in the cart by itself, whatever sizes and colours are chosen, and goes when one thing is removed.
export function cleanLooks(list) {
  const out = [];
  for (const x of (Array.isArray(list) ? list : []).slice(0, LIMITS.looks)) {
    if (!x || typeof x !== 'object') continue;
    const name_uz = str(x.name_uz, 60) || str(x.name_ru, 60);
    const name_ru = str(x.name_ru, 60) || name_uz;
    const items = (Array.isArray(x.items) ? x.items : [])
      .map((i) => ({ id: int(i?.id), color: HEX.test(String(i?.color ?? '')) ? String(i.color).toLowerCase() : null }))
      .filter((i, k, a) => i.id && a.findIndex((y) => y.id === i.id) === k).slice(0, LIMITS.lookItems);
    if (!name_uz || items.length < 2) continue;
    let id = /^[a-z0-9]{1,12}$/.test(String(x.id ?? '')) ? String(x.id) : '';
    if (!id || out.some((y) => y.id === id)) {
      let n = out.length + 1;
      while (out.some((y) => y.id === `l${n}`)) n += 1;
      id = `l${n}`;
    }
    out.push({ id, name_uz, name_ru, photo: HTTPS.test(String(x.photo ?? '')) ? String(x.photo) : '', pct: Math.min(90, int(x.pct)), visible: x.visible !== false, items });
  }
  return out;
}
// ---------- the showroom ----------
// settings.showroom: where the shop itself is, with a button that opens the map:
// {on, addr_uz, addr_ru, hours, text_uz, text_ru, map, photos: [up to LIMITS.hall]}.
// A link as people paste it: with words around it (the map app's "Share"), or without https://.
export function webLink(v) {
  const s = String(v ?? '').trim();
  const found = s.match(/https?:\/\/[^\s<>"']+/i)?.[0] || (/^[a-z0-9-]+(\.[a-z0-9-]+)+\/[^\s<>"']*$/i.test(s) ? `https://${s}` : '');
  return found.length > 600 ? '' : found.replace(/^https?:/i, 'https:');
}
export function cleanShowroom(x) {
  const o = x && typeof x === 'object' ? x : {};
  const addr_uz = str(o.addr_uz, 160) || str(o.addr_ru, 160);
  const text_uz = str(o.text_uz, 300) || str(o.text_ru, 300);
  return {
    on: o.on === true && !!addr_uz, addr_uz, addr_ru: str(o.addr_ru, 160) || addr_uz, hours: str(o.hours, 60),
    text_uz, text_ru: str(o.text_ru, 300) || text_uz, map: webLink(o.map),
    photos: (Array.isArray(o.photos) ? o.photos : []).map(String).filter((u) => HTTPS.test(u)).slice(0, LIMITS.hall),
  };
}
export const showroomOf = (settings) => (settings?.showroom?.on ? settings.showroom : null);
// Without a link the button looks the address up in Yandex Maps.
export const mapOf = (x) => x.map || `https://yandex.uz/maps/?text=${encodeURIComponent(x.addr_ru || x.addr_uz)}`;
export const looksOf = (settings) => (Array.isArray(settings?.looks) ? settings.looks : []).filter((x) => x.visible);
// The complete looks among the lines of an order and what each takes off. One thing counts for one look only; the
// look that saves the buyer more goes first.
export function lookDeals(looks, lines) {
  const left = new Map();
  const price = new Map();
  for (const l of lines) {
    const id = Number(l.id);
    left.set(id, (left.get(id) || 0) + l.qty);
    price.set(id, Math.min(price.get(id) ?? Infinity, l.price));
  }
  const out = [];
  looks.filter((x) => x.pct > 0 && x.items.length && x.items.every((i) => left.has(i.id)))
    .map((x) => ({ x, off: Math.floor((x.items.reduce((a, i) => a + price.get(i.id), 0) * x.pct) / 100) }))
    .sort((a, b) => b.off - a.off || (a.x.id < b.x.id ? -1 : 1))
    .forEach(({ x, off }) => {
      const n = Math.min(...x.items.map((i) => left.get(i.id)));
      if (n < 1 || off < 1) return;
      x.items.forEach((i) => left.set(i.id, left.get(i.id) - n));
      out.push({ id: x.id, name_uz: x.name_uz, name_ru: x.name_ru, pct: x.pct, items: x.items.map((i) => ({ id: i.id })), n, off: off * n });
    });
  return out;
}
export const lookOff = (deals) => (deals || []).reduce((a, x) => a + x.off, 0);
// The things of a look, each in its colour, or null while one of them cannot be bought (storefront and admin only).
export function lookParts(look, products) {
  const parts = look.items.map((i) => {
    const p = products.find((x) => x.id === i.id);
    if (!p || !available(p)) return null;
    if (!p.colors?.length) return { p, hex: null };
    const have = colorsFor(p);
    const c = i.color ? have.find((x) => x.hex === i.color) : have[0];
    return c ? { p, hex: c.hex } : null;
  });
  return parts.every(Boolean) ? parts : null;
}

export function paymentsFor(settings) {
  return PAYMENTS.filter((m) => m === 'cash' || (m === 'card' && settings.card_number)
    || (m === 'click' && settings.pay_click !== false) || (m === 'payme' && settings.pay_payme !== false));
}

// ---------- the time to pay ----------
// The same rules as shop_pay_waits and shop_pay_times in supabase/schema.sql.
// Is the shop waiting for the buyer's money? Click and Payme are agreed with the manager, so their time starts
// when the shop accepts the order.
export function payWaits(o) {
  if (o.paid || o.pay_hold || o.receipt) return false;
  return o.payment === 'card' ? ['new', 'accepted'].includes(o.status)
    : (o.payment === 'click' || o.payment === 'payme') && o.status === 'accepted';
}
// When to remind and when to cancel: the reminder comes a third of the term before the end, 3 hours at most,
// and only from 9:00 to 21:00 in Tashkent, so a term that ends at night gets longer.
export function payTimes(from, hours) {
  const H = 3600000;
  const lead = Math.min(3, hours / 3) * H;
  let at = from + hours * H - lead + 5 * H; // as if Tashkent were UTC
  const day = Math.floor(at / (24 * H)) * 24 * H;
  if (at - day >= 21 * H) at = day + 33 * H;
  else if (at - day < 9 * H) at = day + 9 * H;
  return { remind: at - 5 * H, due: at - 5 * H + lead };
}
// "23.12, 14:37" in Tashkent, whatever the phone's own time zone is.
export function shortTime(iso) {
  const d = new Date(Date.parse(iso) + 5 * 3600000).toISOString();
  return `${d.slice(8, 10)}.${d.slice(5, 7)}, ${d.slice(11, 16)}`;
}

// ---------- promo codes ----------
export const PROMO_RE = /^[A-Z0-9_-]{3,20}$/;
export const cleanCode = (v) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 20);
export function cleanPromo(p) {
  const kind = p.kind === 'amount' ? 'amount' : 'percent';
  const value = int(p.value);
  return {
    code: cleanCode(p.code),
    kind,
    value: kind === 'percent' ? Math.min(90, value) : Math.min(100000000, value),
    min_total: int(p.min_total),
    max_uses: int(p.max_uses) || null,
    once_per_user: p.once_per_user !== false,
    until: /^\d{4}-\d{2}-\d{2}$/.test(String(p.until || '')) ? String(p.until) : null,
    active: p.active !== false,
  };
}
// A made-up code: the shop's letters and random characters. No vowels, so no accidental words, and none of the
// look-alikes 0/O and 1/I/L. A code for one person is longer, so it cannot be guessed.
const CODE_CHARS = 'BCDFGHJKMNPQRSTVWXYZ23456789';
export function newCode(shop, len = 4) {
  const words = String(shop ?? '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const pre = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 4) : (words[0] || '').slice(0, 3);
  const tail = Array.from(crypto.getRandomValues(new Uint32Array(len)), (x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
  return pre ? `${pre}-${tail}` : tail;
}
export function newCodes(shop, count) {
  const set = new Set();
  while (set.size < count) set.add(newCode(shop, 6));
  return [...set];
}
// '' when the code works for this sum of goods, otherwise why not ('promo' or 'promo_min').
export function promoProblem(promo, subtotal, clock = deliveryClock()) {
  if (!promo || !promo.active) return 'promo';
  if (promo.until && promo.until < clock.today) return 'promo';
  if (promo.max_uses && promo.used >= promo.max_uses) return 'promo';
  if (subtotal < (Number(promo.min_total) || 0)) return 'promo_min';
  return '';
}
export function promoDiscount(promo, subtotal) {
  if (!promo) return 0;
  return promo.kind === 'amount' ? Math.min(Number(promo.value), subtotal) : Math.floor((subtotal * Number(promo.value)) / 100);
}

// ---------- the order ----------
// Builds a priced order from the buyer's cart. Prices and stock always come from the catalogue, never
// from the client. The database checks prices and takes the stock again in the same transaction.
// promo: the promo code row when the buyer entered a code (null when the code does not exist).
export function buildOrder(products, settings, body, clock = deliveryClock(), promo = null) {
  const items = (Array.isArray(body.items) ? body.items : []);
  if (!items.length) throw new Error('empty');
  if (items.length > LIMITS.lines) throw new Error('limit');
  const lines = [];
  const seen = new Set();
  for (const it of items) {
    const p = products.find((x) => x.id === Number(it.id));
    if (!p || !p.visible) throw new Error('unavailable');
    const qty = Math.floor(Number(it.qty));
    if (!(qty >= 1 && qty <= LIMITS.qty)) throw new Error('limit');
    let size = null;
    if (p.sizes?.length) {
      if (!p.sizes.includes(it.size)) throw new Error('unavailable');
      size = it.size;
    }
    let color = null;
    if (p.colors?.length) {
      color = p.colors.find((c) => c.hex === it.color);
      if (!color) throw new Error('unavailable');
    }
    const key = vkey(color?.hex, size);
    if (seen.has(`${p.id}/${key}`)) throw new Error('unavailable');
    seen.add(`${p.id}/${key}`);
    if (variantQty(p, color?.hex, size) < qty) throw new Error('unavailable');
    lines.push({
      id: p.id, name_uz: p.name_uz, name_ru: p.name_ru, size,
      color: color ? { hex: color.hex, name_uz: color.name_uz, name_ru: color.name_ru } : null,
      qty, price: p.price, photo: photosFor(p, color?.hex)[0] || null, key, tracked: !!p.track_stock,
    });
  }
  const c = body.customer || {};
  const delivery = c.delivery === 'pickup' && settings.pickup_address ? 'pickup' : 'courier';
  const payment = paymentsFor(settings).includes(c.payment) ? c.payment : 'cash';
  const customer_name = str(c.name, 80);
  const phone = normalizePhone(c.phone);
  const address = delivery === 'courier' ? str(c.address, 300) : '';
  let zone = null;
  if (delivery === 'courier' && zonesOf(settings).length) {
    zone = zonesOf(settings).find((z) => z.id === c.zone) || null;
    if (!zone) throw new Error('zone');
  }
  const withSlot = needsSlot(delivery, zone);
  const loc = c.location;
  const location = loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lon) && Math.abs(loc.lat) <= 90 && Math.abs(loc.lon) <= 180
    ? { lat: Math.round(loc.lat * 1e6) / 1e6, lon: Math.round(loc.lon * 1e6) / 1e6 } : null;
  if (!customer_name) throw new Error('name');
  if (!phone) throw new Error('phone');
  if (delivery === 'courier' && address.length < 3 && !location) throw new Error('address');
  if (withSlot && !slotOpen(c.date, c.slot, clock)) throw new Error('slot');
  const subtotal = lines.reduce((a, l) => a + l.price * l.qty, 0);
  // The sum of goods the buyer saw. A sale may have ended while the mini app was open.
  if (body.shown !== undefined && Number(body.shown) !== subtotal) throw new Error('stale');
  const looks = lookDeals(looksOf(settings), lines);
  const look_discount = lookOff(looks);
  // The discount for the looks that the buyer saw: the shop may have changed them.
  if (body.look !== undefined && Number(body.look) !== look_discount) throw new Error('stale');
  const goods = subtotal - look_discount; // everything below counts from this sum
  const code = cleanCode(c.promo);
  if (code) {
    const why = promoProblem(promo && promo.code === code ? promo : null, goods, clock);
    if (why) throw new Error(why);
  }
  const discount = code ? promoDiscount(promo, goods) : 0;
  const delivery_price = deliveryCost(settings, delivery, goods - discount, zone?.id);
  const gift = giftFor(settings, products, goods - discount, lines);
  // The gift the buyer saw. It may have run out, or the shop may have changed the gifts.
  if (body.gift !== undefined && (body.gift || null) !== (gift?.id || null)) throw new Error('stale');
  return {
    lang: body.lang === 'ru' ? 'ru' : 'uz',
    nonce: /^[\w-]{8,64}$/.test(String(body.nonce || '')) ? String(body.nonce) : null,
    customer_name, phone, delivery, address, comment: str(c.comment, 500), payment,
    delivery_date: withSlot ? c.date : null, delivery_slot: withSlot ? c.slot : '',
    contact_method: c.contact === 'telegram' ? 'telegram' : 'phone', location,
    items: lines, subtotal, delivery_price, total: goods - discount + delivery_price, status: 'new',
    promo_code: code || null, discount, gift, looks: looks.length ? looks : null, look_discount,
    zone: zoneCopy(zone),
  };
}
// What an order keeps about its delivery zone.
const zoneCopy = (z) => (z ? { id: z.id, name_uz: z.name_uz, name_ru: z.name_ru, slots: z.slots, days_min: z.days_min, days_max: z.days_max } : null);

// ---------- changing an order that is already placed ----------
// The goods as they would be without this order: its own pieces and its gift are back on the shelf.
export function withoutOrder(products, o) {
  const back = new Map();
  const put = (id, key, qty) => back.set(`${id}/${key}`, (back.get(`${id}/${key}`) || 0) + qty);
  for (const i of o.items) if (i.tracked) put(i.id, i.key, i.qty);
  if (o.gift?.tracked) put(o.gift.product_id, o.gift.key, 1);
  return products.map((p) => {
    if (!p.track_stock) return p;
    const stock = { ...p.stock };
    let hit = false;
    for (const k of Object.keys(stock)) {
      const n = back.get(`${p.id}/${k}`);
      if (n) { stock[k] = (Number(stock[k]) || 0) + n; hit = true; }
    }
    return hit ? { ...p, stock } : p;
  });
}
// The shop changes an order on the buyer's word: another size, one thing more or less, another address.
// Things of a product that is already in the order keep the price of the order, new ones cost what they cost today.
// The promo code, the delivery and the gift are counted again only when the sum (or the place) has changed, so a new
// size alone changes no money. body: { items: [{id, size, color, qty}], customer: {name, phone, delivery, zone,
// address, date, slot, location: false to drop the point on the map} }. promo: the row of the order's code or null.
export function editOrder(o, products, settings, body, promo = null, clock = deliveryClock()) {
  const shelf = withoutOrder(products, o);
  const wanted = new Map();
  for (const it of Array.isArray(body.items) ? body.items : []) {
    const id = Number(it.id);
    const key = vkey(it.color, it.size);
    const qty = Math.floor(Number(it.qty));
    if (!(qty >= 1)) throw new Error('limit');
    const w = wanted.get(`${id}/${key}`);
    if (w) w.qty += qty; else wanted.set(`${id}/${key}`, { id, key, size: it.size || null, color: it.color || null, qty });
  }
  if (!wanted.size) throw new Error('empty');
  if (wanted.size > LIMITS.lines) throw new Error('limit');
  const items = [...wanted.values()].map((w) => {
    if (w.qty > LIMITS.qty) throw new Error('limit');
    const mine = o.items.filter((i) => Number(i.id) === w.id);
    const same = mine.find((i) => i.key === w.key);
    if (same && w.qty <= same.qty) return { ...same, qty: w.qty }; // also when the product is hidden or deleted by now
    const p = shelf.find((x) => x.id === w.id);
    if (!p || (!mine.length && !p.visible)) throw new Error('unavailable');
    if (p.sizes?.length ? !p.sizes.includes(w.size) : w.size) throw new Error('unavailable');
    const color = p.colors?.length ? p.colors.find((c) => c.hex === w.color) : null;
    if (p.colors?.length ? !color : w.color) throw new Error('unavailable');
    if (variantQty({ ...p, visible: true }, w.color, w.size) < w.qty) throw new Error('unavailable');
    return {
      id: p.id, name_uz: p.name_uz, name_ru: p.name_ru, size: w.size,
      color: color ? { hex: color.hex, name_uz: color.name_uz, name_ru: color.name_ru } : null,
      qty: w.qty, price: mine[0]?.price ?? p.price, photo: photosFor(p, w.color)[0] || null, key: w.key, tracked: !!p.track_stock,
    };
  });
  const c = body.customer || {};
  const customer_name = str(c.name, 80);
  const phone = normalizePhone(c.phone);
  if (!customer_name) throw new Error('name');
  if (!phone) throw new Error('phone');
  const delivery = c.delivery === 'pickup' && (settings.pickup_address || o.delivery === 'pickup') ? 'pickup' : 'courier';
  const old = o.delivery === 'courier' ? o.zone || null : null; // the order's own copy: the zone may be gone by now
  let zone = null;
  if (delivery === 'courier') {
    const found = zonesOf(settings).find((z) => z.id === c.zone);
    if (old && old.id === c.zone) zone = old;
    else if (found) zone = zoneCopy(found);
    else if (zonesOf(settings).length && (c.zone || old || o.delivery !== 'courier')) throw new Error('zone');
  }
  const address = delivery === 'courier' ? str(c.address, 300) : '';
  const location = delivery === 'courier' && c.location !== false ? o.location || null : null;
  if (delivery === 'courier' && address.length < 3 && !location) throw new Error('address');
  const withSlot = needsSlot(delivery, zone);
  const sameTime = !!o.delivery_date && c.date === o.delivery_date && c.slot === o.delivery_slot; // it may have passed
  if (withSlot && !sameTime && !slotOpen(c.date, c.slot, clock)) throw new Error('slot');

  const subtotal = items.reduce((a, l) => a + l.price * l.qty, 0);
  // The looks: the same things keep their discount; otherwise they are counted again, and a look the order already
  // has keeps its percent even if the shop has changed or removed it.
  const count = (list) => {
    const n = {};
    for (const i of list) n[i.id] = (n[i.id] || 0) + i.qty;
    return Object.entries(n).map((x) => x.join('×')).sort().join();
  };
  const own = o.looks || [];
  const looks = count(items) === count(o.items) ? own
    : lookDeals([...own, ...looksOf(settings).filter((x) => !own.some((y) => y.id === x.id))], items);
  const look_discount = lookOff(looks);
  const goods = subtotal - look_discount;
  const before = o.subtotal - (o.look_discount || 0);
  let discount = 0;
  if (o.promo_code && goods === before) discount = o.discount;
  else if (o.promo_code && promo) discount = goods < (Number(promo.min_total) || 0) ? 0 : promoDiscount(promo, goods);
  else if (o.promo_code) discount = Math.min(o.discount, Math.floor((o.discount * goods) / before)); // the code is deleted
  const sum = goods - discount;
  const sameSum = sum === before - o.discount;
  const samePlace = delivery === o.delivery && (zone?.id || null) === (old?.id || null);
  const priced = zone ? zonesOf(settings).some((z) => z.id === zone.id) : !zonesOf(settings).length;
  const delivery_price = delivery === 'pickup' ? 0
    : samePlace && (sameSum || !priced) ? o.delivery_price : deliveryCost(settings, delivery, sum, zone?.id);
  let gift = o.gift || null;
  if (!sameSum) {
    const g = giftFor(settings, shelf, sum, items);
    if (!g || g.id !== gift?.id) gift = g; // the same level: the gift that was promised stays
  }
  return {
    customer_name, phone, delivery, address, location, zone,
    delivery_date: withSlot ? c.date : null, delivery_slot: withSlot ? c.slot : '',
    items, subtotal, discount, looks: looks.length ? looks : null, look_discount, delivery_price, total: sum + delivery_price, gift,
  };
}
// What is different after a change: [] when nothing is, so nobody gets a message about it.
export function orderChanges(o, n) {
  const lines = (x) => x.items.map((i) => `${i.id}/${i.key}×${i.qty}`).sort().join();
  const out = [];
  if (lines(o) !== lines(n)) out.push('items');
  if (o.customer_name !== n.customer_name || o.phone !== n.phone) out.push('contact');
  if (o.delivery !== n.delivery || (o.zone?.id || '') !== (n.zone?.id || '') || (o.address || '') !== n.address || !o.location !== !n.location) out.push('place');
  if ((o.delivery_date || '') !== (n.delivery_date || '') || (o.delivery_slot || '') !== n.delivery_slot) out.push('time');
  return out;
}

// ---------- a discount for many products at once ----------
// The price after the discount, a round number: whole thousands from 10 000, whole hundreds from 1 000.
// The same as shop_sale_price in supabase/schema.sql. The discount is always counted from the regular price.
export function salePrice(regular, pct) {
  const raw = Math.floor((regular * (100 - pct)) / 100);
  const step = raw >= 10000 ? 1000 : raw >= 1000 ? 100 : 1;
  return Math.max(1, Math.floor(raw / step) * step);
}
export const regularPrice = (p) => (p.old_price > p.price ? p.old_price : p.price);

// ---------- posts in the channel by a schedule ----------
export const POST_TIMES = ['09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00'];
// When `count` posts go out: every day from `start` at the chosen times (Tashkent), skipping the moments that have
// passed and the ones already taken by other posts.
export function planPosts(count, start, times, taken = [], now = Date.now()) {
  const day = cleanDay(start);
  const ts = POST_TIMES.filter((x) => Array.isArray(times) && times.includes(x));
  if (!day || !ts.length) return [];
  const minute = (ms) => Math.floor(ms / 60000);
  const busy = new Set(taken.map((x) => minute(Date.parse(x))));
  const out = [];
  for (let d = Date.parse(`${day}T00:00:00+05:00`), i = 0; i < 400 && out.length < count; i += 1, d += 86400000) {
    for (const x of ts) {
      const at = d + (Number(x.slice(0, 2)) * 60 + Number(x.slice(3))) * 60000;
      if (at > now && !busy.has(minute(at)) && out.length < count) out.push(new Date(at).toISOString());
    }
  }
  return out;
}

// ---------- who gets the news ----------
// all: every subscriber; bought / never: with and without orders; idle: ordered before, but not for `days`;
// size: bought a thing of this size. Cancelled orders do not count. The database picks the people (shop_audience).
export const IDLE_DAYS = [30, 60, 90];
export function cleanAudience(a) {
  const kind = String(a?.kind ?? 'all');
  if (['all', 'bought', 'never'].includes(kind)) return { kind };
  if (kind === 'idle' && IDLE_DAYS.includes(Number(a.days))) return { kind, days: Number(a.days) };
  if (kind === 'size' && str(a.size, 12)) return { kind, size: str(a.size, 12) };
  return null; // never "everyone" by mistake
}

// ---------- the cart kept on the server for reminders ----------
export function cleanCart(items) {
  return (Array.isArray(items) ? items : []).slice(0, LIMITS.lines).map((i) => ({
    id: Math.floor(Number(i?.id)) || 0,
    size: i?.size ? str(i.size, 12) : null,
    color: HEX.test(String(i?.color || '')) ? String(i.color).toLowerCase() : null,
    qty: Math.max(1, Math.min(LIMITS.qty, Math.floor(Number(i?.qty)) || 1)),
  })).filter((i) => i.id > 0);
}

// ---------- favourites kept on the server, to tell about a lower price ----------
export function cleanFavs(ids) {
  const out = (Array.isArray(ids) ? ids : []).map((n) => Math.floor(Number(n))).filter((n) => Number.isSafeInteger(n) && n > 0);
  return [...new Set(out)].slice(0, LIMITS.favs);
}

// ---------- catalogue filters and sorting (storefront only) ----------
export const SORTS = ['default', 'new', 'cheap', 'dear', 'sale'];
export const emptyFilter = () => ({ sort: 'default', sizes: [], colors: [], min: 0, max: 0, inStock: false });
export const filterCount = (f) =>
  f.sizes.length + f.colors.length + (f.min ? 1 : 0) + (f.max ? 1 : 0) + (f.inStock ? 1 : 0) + (f.sort !== 'default' ? 1 : 0);

// Letter sizes in their usual order, then numbers, then anything else.
const LETTER_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', 'XXXL', '3XL', '4XL', '5XL'];
export function compareSizes(a, b) {
  const kind = (z) => (LETTER_SIZES.includes(String(z).toUpperCase()) ? 0 : /^\d+([.,]\d+)?$/.test(String(z)) ? 1 : 2);
  const ka = kind(a);
  const kb = kind(b);
  if (ka !== kb) return ka - kb;
  if (ka === 0) return LETTER_SIZES.indexOf(String(a).toUpperCase()) - LETTER_SIZES.indexOf(String(b).toUpperCase());
  if (ka === 1) return parseFloat(String(a).replace(',', '.')) - parseFloat(String(b).replace(',', '.'));
  return String(a).localeCompare(String(b));
}

// What there is to choose from among these products: sizes and colours that can be bought, and the price range.
export function facets(ps) {
  const sizes = new Set();
  const colors = new Map();
  let min = 0;
  let max = 0;
  for (const p of ps) {
    if (p.price) {
      min = min ? Math.min(min, p.price) : p.price;
      max = Math.max(max, p.price);
    }
    if (!available(p)) continue;
    const shades = colorsFor(p);
    for (const c of shades) if (!colors.has(c.hex)) colors.set(c.hex, c);
    for (const hex of shades.length ? shades.map((c) => c.hex) : [null]) for (const z of sizesFor(p, hex)) sizes.add(z);
  }
  return { sizes: [...sizes].sort(compareSizes), colors: [...colors.values()], min, max };
}

// A product passes the size and colour filter when one of the chosen variants can be bought.
function hasVariant(p, sizes, colors) {
  const hexes = p.colors?.length ? p.colors.map((c) => c.hex) : [null];
  const zs = p.sizes?.length ? p.sizes : [null];
  return hexes.some((hex) => (!colors.length || colors.includes(hex)) &&
    zs.some((z) => (!sizes.length || sizes.includes(z)) && variantQty(p, hex, z) > 0));
}

export function applyFilter(ps, f) {
  let [lo, hi] = [f.min || 0, f.max || 0];
  if (lo && hi && lo > hi) [lo, hi] = [hi, lo];
  const out = ps.filter((p) => {
    if (lo && p.price < lo) return false;
    if (hi && p.price > hi) return false;
    if (f.sizes.length || f.colors.length) return hasVariant(p, f.sizes, f.colors);
    return !f.inStock || available(p);
  });
  const off = (p) => (p.old_price > p.price ? 1 - p.price / p.old_price : 0);
  const by = {
    new: (a, b) => Number(!!b.is_new) - Number(!!a.is_new) || b.id - a.id,
    cheap: (a, b) => a.price - b.price,
    dear: (a, b) => b.price - a.price,
    sale: (a, b) => off(b) - off(a),
  }[f.sort];
  // What can be bought comes first; otherwise the chosen order, otherwise the shop's own order.
  return out.map((p, i) => [p, i])
    .sort(([a, i], [b, j]) => Number(available(b)) - Number(available(a)) || (by ? by(a, b) : 0) || i - j)
    .map(([p]) => p);
}

// ---------- size hint (storefront only) ----------
const CHAIN = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', '4XL', '5XL'];
const ALIAS = { '2XL': 'XXL', '3XL': 'XXXL' };
// The size next to this one: letters by the usual row, numbers only by the product's own sizes and not further than 2
// (jeans 30 → 32, shoes 40 → 41). '' when there is no such size ("44–46", "one size").
function nextSize(p, size, step) {
  const s = String(size).toUpperCase();
  const i = CHAIN.indexOf(ALIAS[s] || s);
  if (i >= 0) {
    const to = CHAIN[i + step];
    if (!to) return '';
    return (p.sizes || []).find((x) => { const u = String(x).toUpperCase(); return (ALIAS[u] || u) === to; }) || to;
  }
  const n = (x) => (/^\d+([.,]\d+)?$/.test(String(x)) ? parseFloat(String(x).replace(',', '.')) : NaN);
  const from = n(size);
  if (!Number.isFinite(from)) return '';
  const near = (p.sizes || []).filter((x) => (step > 0 ? n(x) > from && n(x) - from <= 2 : n(x) < from && from - n(x) <= 2))
    .sort((a, b) => Math.abs(n(a) - from) - Math.abs(n(b) - from));
  return near[0] ? String(near[0]) : '';
}
// What to tell about the size: null for a thing that sits as usual, else { fit, usual, take }: "if you usually wear
// `usual`, take `take`". With a chosen size `take` is that size; without one it is a middle size on sale.
// usual and take are '' when the neighbour is not known: then "take one size up / down" is all that can be said.
export function fitHint(p, size = '') {
  if (!p?.sizes?.length || !['small', 'large'].includes(p.fit)) return null;
  const step = p.fit === 'small' ? -1 : 1; // from the size on the label to the size it feels like
  const pair = (take) => ({ fit: p.fit, usual: nextSize(p, take, step), take: String(take) });
  if (size) {
    const x = pair(size);
    return x.usual ? x : { fit: p.fit, usual: '', take: '' };
  }
  const hexes = p.colors?.length ? p.colors.map((c) => c.hex) : [null];
  const pairs = [...p.sizes].sort(compareSizes).map(pair).filter((x) => x.usual);
  const known = pairs.filter((x) => p.sizes.map(String).includes(x.usual));
  const onSale = (list) => list.filter((x) => hexes.some((hex) => variantQty(p, hex, x.take) > 0));
  const list = [onSale(known), known, onSale(pairs), pairs].find((x) => x.length) || [];
  return list[Math.floor((list.length - 1) / 2)] || { fit: p.fit, usual: '', take: '' };
}

// ---------- the photo on a catalogue card (storefront only) ----------
// mode 'item': the thing itself, 'model': the thing on a person. Without such a photo the first one is shown.
export function cardPhoto(p, hex = '', mode = 'item') {
  const list = photosFor(p, hex);
  const worn = p?.model_photos || [];
  const fits = (u) => worn.includes(u) === (mode === 'model');
  return list.find(fits) || list[0] || '';
}
// The switch makes sense only when some product has both kinds of photos.
export const hasBothPhotos = (ps) => ps.some((p) => {
  const n = (p.photos || []).filter((u) => (p.model_photos || []).includes(u)).length;
  return n > 0 && n < p.photos.length;
});

// ---------- "add to the order" (storefront only) ----------
// What to offer next to a cart: first what is bought together with its things, then other categories in turn, cheaper
// things first (an addition should not cost more than the order itself), then the same categories.
export function addOns(products, cart, together = {}, max = 8) {
  const inCart = new Set(cart.map((i) => i.id));
  const have = products.filter((p) => inCart.has(p.id));
  const cats = new Set(have.map((p) => p.category_id));
  const can = products.filter((p) => !inCart.has(p.id) && available(p));
  const out = [];
  const put = (p) => { if (p && out.length < max && !out.includes(p)) out.push(p); };
  const votes = new Map();
  for (const p of have) (together[p.id] || []).forEach((id, i) => votes.set(id, (votes.get(id) || 0) + 10 - i));
  [...votes].sort((a, b) => b[1] - a[1]).slice(0, Math.ceil(max / 2)).forEach(([id]) => put(can.find((p) => p.id === id)));
  const inTurn = (list) => {
    const groups = new Map();
    for (const p of [...list].sort((a, b) => a.price - b.price)) groups.set(p.category_id, [...(groups.get(p.category_id) || []), p]);
    for (let i = 0; out.length < max && [...groups.values()].some((g) => g[i]); i += 1) for (const g of groups.values()) put(g[i]);
  };
  inTurn(can.filter((p) => !cats.has(p.category_id)));
  inTurn(can.filter((p) => cats.has(p.category_id)));
  return out;
}
