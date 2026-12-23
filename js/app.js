// Storefront: four tabs (catalogue, favourites, cart, profile), a product sheet over them,
// and inner screens (checkout, terms, done, admin) that hide the tabs and use Telegram's main button.
import { t, lang, setLang, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';
import {
  deliveryCost, variantQty, sizesFor, colorsFor, available, photosFor, SLOTS, deliveryClock, slotOpen,
  paymentsFor, normalizePhone, LIMITS, vkey, parseSizeChart, promoDiscount, cleanCode,
  SORTS, emptyFilter, filterCount, facets, applyFilter, compareSizes, cleanFavs, zonesOf, zoneFor, needsSlot,
  shortTime, fitHint, cardPhoto, hasBothPhotos, addOns, giftsOf, giftItem, giftFor,
  looksOf, lookParts, lookDeals, lookOff, showroomOf, mapOf,
} from './shared.js';
import { installAdmin } from './admin.js';
import { CONFIG } from './config.js';

const root = document.getElementById('app');
const tabsEl = document.getElementById('tabs');
const sheetEl = document.getElementById('sheet');
const V = {}; // views
const A = {}; // click actions (data-act)

// Cart, favourites and the pending order are kept per Telegram account on this device.
const UID = TG.user()?.id || 'guest';
const KEY = {
  cart: `shop_cart_v2_${UID}`, favs: `shop_fav_v2_${UID}`, nonce: `shop_nonce_${UID}`, profile: `shop_profile_v2_${UID}`,
  waits: `shop_waits_${UID}`, favSync: `shop_fav_sync_${UID}`, worn: 'shop_worn', seen: `shop_seen_${UID}`,
};

const S = {
  catalog: null,
  loadErr: null,
  cat: null,
  q: '',
  f: emptyFilter(), // catalogue filters and sorting
  cart: readJSON(KEY.cart, null) ?? readJSON('shop_cart_v1', []),
  favs: readJSON(KEY.favs, null) ?? readJSON('shop_fav_v1', []),
  stack: [{ name: 'home' }],
  homeY: 0,
  admin: false,
  role: null,
  sheet: null, // { id, fresh } while the product sheet is open
  sel: {},
  form: {},
  sending: false,
  geoBusy: false,
  geoErr: false,
  lastOrder: null,
  myOrders: null,
  waits: readJSON(KEY.waits, []), // "<product id>:<variant key>" the buyer asked to be told about
  promo: null, // the promo code checked in the checkout
  promoIn: '',
  promoBusy: false,
  news: null, // news from the bot: on / off (null until known)
  bt: null, // bought together: { product id: [ids] }
  rate: {}, // rating drafts by order id: { n, text }
  canceling: null, // the order being cancelled
  receiptBusy: null, // the order whose receipt is being sent
  tone: {}, // the colour chosen on a catalogue card: { product id: hex }
  worn: localStorage.getItem(KEY.worn) === '1', // cards show the thing on a person where there is such a photo
  seen: cleanFavs(readJSON(KEY.seen, [])), // ids of the products opened last, the newest first; only on this device
  adds: null, // "add to the order": the ids on the screen, so that they keep their places
};

// ---------- helpers ----------
function readJSON(key, dflt) {
  try { return JSON.parse(localStorage.getItem(key)) ?? dflt; } catch { return dflt; }
}
export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function errText(e) {
  const m = String(e?.message || e);
  const known = {
    forbidden: 'noAccess', unavailable: 'soldOut', stale: 'stale', too_many: 'tooMany', too_many_open: 'tooManyOpen',
    name: 'needName', phone: 'needPhone', address: 'needAddress', slot: 'needSlot', limit: 'limitErr',
    courier: 'needCourier', closed: 'closedHint', no_channel: 'needChannel', demo_post: 'demoPost',
    bad_id: 'badId', is_owner: 'isOwnerErr', bad_amount: 'restockAmount',
    promo: 'promoBad', promo_used: 'promoUsed', promo_min: 'promoMinErr', rated: 'rateAlready', bad_rating: 'rateAlready',
    in_stock: 'waitInStock', news_limit: 'newsLimit', news_busy: 'newsBusy', news_text: 'newsText', news_test: 'newsTestFail',
    promo_code: 'promoCodeErr', promo_value: 'promoValueErr', promo_exists: 'promoExists', promo_limit: 'promoLimitErr', batch_count: 'batchCountErr', export_send: 'exportFail',
    demo_export: 'demoExport', digest_send: 'digestFail', demo_digest: 'demoDigest', zone: 'needZone',
    confirmed: 'cancelLate', paid_order: 'cancelPaid',
    receipt_paid: 'receiptPaid', receipt_limit: 'receiptLimit', image: 'badPhoto', image_size: 'badPhoto',
    bad_price: 'needSalePrice', sale_date: 'salePast',
    news_empty: 'newsEmpty', bad_audience: 'newsEmpty', post_limit: 'postLimit', post_plan: 'planErr', channel_rights: 'channelRights',
  };
  if (m === 'auth') return TG.inTg ? t('sessionOld') : t('openInTg');
  if (known[m]) return t(known[m]);
  if (e instanceof TypeError) return t('errNet');
  return `${t('err')}: ${m}`;
}

const prod = (id) => S.catalog?.products.find((p) => p.id === Number(id));
const settings = () => S.catalog?.settings || {};
const colorOf = (p, hex) => p?.colors?.find((c) => c.hex === hex);
const discount = (p) => (p.old_price > p.price ? Math.round((1 - p.price / p.old_price) * 100) : 0);
// Until when the lower price lasts: a sentence for the product sheet, a short mark for the card.
const saleEnds = (p, short) => {
  if (!discount(p) || !p.sale_until) return '';
  const { today, tomorrow } = deliveryClock();
  const [, m, d] = p.sale_until.split('-');
  if (p.sale_until === today) return t(short ? 'saleTodayS' : 'saleToday');
  if (p.sale_until === tomorrow) return t(short ? 'saleTomorrowS' : 'saleTomorrow');
  return t(short ? 'saleUntilS' : 'saleUntil', `${d}.${m}`);
};
const firstHex = (p) => colorsFor(p)[0]?.hex ?? p.colors?.[0]?.hex ?? null;
// The photo on a catalogue card: the colour chosen there, the thing itself or on a person.
const cardHex = (p) => (colorOf(p, S.tone[p.id]) ? S.tone[p.id] : firstHex(p));
const cardSrc = (p) => cardPhoto(p, cardHex(p), S.worn ? 'model' : 'item') || p.photos?.[0] || '';
// "Runs small: if you usually wear M, take L"; with a chosen size "L fits like M". '' for a usual fit.
const fitText = (p, size) => {
  const x = fitHint(p, size || '');
  return x ? t(`fit_${x.fit}${!x.usual ? '_any' : size ? '_sel' : ''}`, x.usual, x.take) : '';
};
const cover = (p) => photosFor(p, colorsFor(p)[0]?.hex ?? p.colors?.[0]?.hex)[0] || p.photos?.[0] || '';

// ---------- cart & favourites ----------
// The cart also goes to the server (a moment after the last change), so the bot can remind about it.
let cartTimer;
function syncCart() {
  if (api.isDemo || !TG.user()) return;
  clearTimeout(cartTimer);
  cartTimer = setTimeout(() => {
    api.call('cart', { lang: lang(), items: S.cart.map(({ id, size, color, qty }) => ({ id, size, color, qty })) }).catch(() => {});
  }, 1500);
}
const saveCart = () => { localStorage.setItem(KEY.cart, JSON.stringify(S.cart)); syncCart(); };
// Favourites go to the server too, so the bot can say when one of them gets cheaper.
let favTimer;
function syncFavs() {
  if (api.isDemo || !TG.user()) return;
  const ids = cleanFavs(S.favs);
  const sig = [...ids].sort((a, b) => a - b).join(',');
  clearTimeout(favTimer);
  if (sig === (localStorage.getItem(KEY.favSync) ?? '')) return;
  favTimer = setTimeout(() => {
    api.call('favs', { lang: lang(), ids }).then(() => localStorage.setItem(KEY.favSync, sig)).catch(() => {});
  }, 1500);
}
const saveFavs = () => { localStorage.setItem(KEY.favs, JSON.stringify(S.favs)); syncFavs(); };
// A new cart is a new order: forget the retry key of the previous attempt.
const dropNonce = () => localStorage.removeItem(KEY.nonce);

function cartLines() {
  return S.cart.map((it) => {
    const p = prod(it.id);
    const valid = !!p && (!p.sizes?.length || p.sizes.includes(it.size)) && (!p.colors?.length || !!colorOf(p, it.color));
    const left = valid ? variantQty(p, it.color, it.size) : 0;
    const ok = valid && left >= it.qty;
    return { ...it, p, left, ok, sum: ok ? p.price * it.qty : 0 };
  });
}
const cartCount = () => cartLines().reduce((a, l) => a + (l.ok ? l.qty : 0), 0);
const subtotal = () => cartLines().reduce((a, l) => a + l.sum, 0);
// The complete looks in the cart and what they take off (the server counts them the same way).
const cartDeals = () => (S.catalog
  ? lookDeals(looksOf(settings()), cartLines().filter((l) => l.ok).map((l) => ({ id: l.id, qty: l.qty, price: l.p.price }))) : []);
const goodsSum = () => subtotal() - lookOff(cartDeals());
const lookName = (x) => `${t('lookLine', L(x, 'name'), x.pct)}${x.n > 1 ? ` × ${x.n}` : ''}`;
const dealRows = (deals) => deals.map((x) => `<div class="sum-row disc"><span>${esc(lookName(x))}</span><span>−${money(x.off)}</span></div>`).join('');

// ---------- views ----------
// Products this person opened or put in the cart, for the owner's report: each once per visit, sent in batches.
const seen = { views: new Set(), carts: new Set(), done: new Set(), timer: 0 };
function track(kind, id) {
  const key = `${kind}:${id}`;
  if (api.isDemo || !TG.user() || seen.done.has(key)) return;
  seen.done.add(key);
  seen[kind].add(id);
  clearTimeout(seen.timer);
  seen.timer = setTimeout(sendSeen, 4000);
}
function sendSeen() {
  clearTimeout(seen.timer);
  if (!seen.views.size && !seen.carts.size) return;
  const batch = { views: [...seen.views], carts: [...seen.carts] };
  seen.views.clear();
  seen.carts.clear();
  api.call('seen', batch, true).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.hidden) sendSeen(); });
window.addEventListener('pagehide', sendSeen);

function putInCart(p, size, color) {
  const key = [p.id, size || '', color || ''].join('|');
  const ex = S.cart.find((i) => i.key === key);
  if (!ex && S.cart.length >= LIMITS.lines) { TG.haptic.err(); toast(t('cartFull')); return false; }
  const qty = (ex?.qty || 0) + 1;
  if (qty > Math.min(LIMITS.qty, variantQty(p, color, size))) { TG.haptic.err(); toast(t('maxQty')); return false; }
  if (ex) ex.qty = qty;
  else S.cart.push({ key, id: p.id, size, color, qty: 1 });
  saveCart();
  dropNonce();
  track('carts', p.id);
  return true;
}

// ---------- navigation ----------
const TABS = [['home', 'catalog', 'grid'], ['favs', 'favs', 'heart'], ['cart', 'cart', 'bag'], ['profile', 'profile', 'user']];
const cur = () => S.stack[S.stack.length - 1];
const onTabs = () => S.stack.length === 1;

function go(name, params = {}) {
  if (cur().name === 'home') S.homeY = window.scrollY;
  S.stack.push({ name, ...params });
  render(0);
}
function back() {
  if (S.stack.length < 2) return;
  S.stack.pop();
  // A link from the bot opens the admin panel over a profile that has not loaded its orders yet.
  if (cur().name === 'profile' && !S.myOrders) loadMyOrders();
  render(cur().name === 'home' ? S.homeY : 0);
}
function reset(name, params) {
  S.stack = [{ name: 'home' }];
  if (name) S.stack.push({ name, ...params });
  render(0);
}
function openTab(name) {
  if (S.sheet) closeSheet(true);
  const same = onTabs() && cur().name === name;
  if (!same) S.adds = null;
  if (cur().name === 'home') S.homeY = window.scrollY;
  S.stack = [{ name }];
  if (name === 'profile' && !same) loadMyOrders();
  render(same || name !== 'home' ? 0 : S.homeY);
}

// render(y): y = scroll position to jump to (navigation); undefined = keep position (refresh in place).
function render(y) {
  const r = cur();
  const v = V[r.name] || V.home;
  const keepY = y ?? window.scrollY;
  const chipsX = root.querySelector('.chips')?.scrollLeft || 0;
  const addsX = root.querySelector('.adds')?.scrollLeft || 0;
  const nav = !onTabs() && !TG.hasNativeBack()
    ? `<div class="navbar"><button class="ibtn" data-act="back" aria-label="${t('back')}">${icon.back}</button><span class="nav-title">${esc(v.title ? v.title(r) : '')}</span></div>`
    : '';
  root.innerHTML = nav + (onTabs() ? topBar() : '') + v.html(r);
  renderTabs();
  syncChrome();
  showChosen(y === undefined ? chipsX : 0);
  if (y === undefined && addsX && root.querySelector('.adds')) root.querySelector('.adds').scrollLeft = addsX;
  v.after?.(r);
  window.scrollTo(0, keepY);
}

// A row of categories or filters keeps its place, and the chosen one is always in sight.
function showChosen(x) {
  const row = root.querySelector('.chips');
  if (!row) return;
  row.scrollLeft = x;
  const on = row.querySelector('.on');
  if (on && (on.offsetLeft < row.scrollLeft || on.offsetLeft + on.offsetWidth > row.scrollLeft + row.clientWidth)) {
    row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
  }
}

// Telegram back button and main button follow the screen and the sheet.
function syncChrome() {
  TG.setBack(S.stack.length > 1 || !!S.sheet, () => (S.sheet ? closeSheet() : back()));
  updateMain();
}
function updateMain() {
  const r = cur();
  TG.setMain(S.sheet ? null : (V[r.name] || V.home).main?.(r) || null);
}

function renderTabs() {
  const show = onTabs();
  document.body.classList.toggle('has-tabs', show);
  tabsEl.hidden = !show;
  if (!show) { tabsEl.innerHTML = ''; return; }
  const n = cartCount();
  tabsEl.innerHTML = TABS.map(([k, label, ic]) => {
    const on = cur().name === k;
    return `<button class="${on ? 'on' : ''}" data-act="tab" data-v="${k}"${on ? ' aria-current="page"' : ''}>
      ${icon[ic]}${k === 'cart' && n ? `<sup>${n}</sup>` : ''}<span>${t(label)}</span></button>`;
  }).join('');
}

function initials(name) {
  const w = String(name).replace(/[^\p{L}\p{N}\s]/gu, '').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '';
  return (w.length > 1 ? w[0][0] + w[1][0] : w[0][0]).toUpperCase();
}

function topBar() {
  const langs = ['ru', 'uz'].map((l) =>
    `<button class="${lang() === l ? 'on' : ''}" data-act="lang" data-v="${l}" aria-pressed="${lang() === l}">${l.toUpperCase()}</button>`).join('');
  if (!S.catalog) {
    return `<header class="top"><div class="logo"><div class="skel" style="width:46px;height:46px"></div><div class="skel" style="width:110px;height:16px"></div></div><div class="langs">${langs}</div></header>`;
  }
  const name = settings().shop_name || t('shop');
  return `<header class="top">
    <button class="logo" data-act="tab" data-v="home" aria-label="${esc(name)}">${CONFIG.LOGO
      ? `<img class="wordmark" src="${esc(CONFIG.LOGO)}" alt="${esc(name)}">`
      : `<span class="mono" aria-hidden="true">${esc(initials(name))}</span><span class="word">${esc(name)}</span>`}</button>
    <div class="langs" role="group" aria-label="Til / Язык">${langs}</div>
  </header>${api.isDemo ? `<div class="demo-bar">${t('demo')}</div>` : ''}`;
}

const spinner = () => '<div class="spinner"><i></i></div>';
const emptyBlock = (ic, title, hint = '', btn = '') =>
  `<div class="empty">${ic}<h2>${esc(title)}</h2>${hint ? `<p>${esc(hint)}</p>` : ''}${btn}</div>`;
const pageTitle = (s) => `<h1 class="page-title">${esc(s)}</h1>`;

// ---------- catalogue ----------
// The chosen chip and the search; the filters and the sorting come on top (applyFilter).
function scope() {
  let ps = S.catalog.products;
  if (S.cat === 'sale') ps = ps.filter((p) => p.old_price > p.price);
  else if (S.cat) ps = ps.filter((p) => p.category_id === S.cat);
  const q = S.q.trim().toLowerCase();
  if (q) ps = ps.filter((p) => [p.name_uz, p.name_ru, p.desc_uz, p.desc_ru].join(' ').toLowerCase().includes(q));
  return ps;
}
const filtered = () => applyFilter(scope(), S.f);
function colorName(hex) {
  for (const p of S.catalog?.products || []) {
    const c = p.colors?.find((x) => x.hex === hex);
    if (c && L(c, 'name')) return L(c, 'name');
  }
  return hex;
}

const heartBtn = (id) => {
  const on = S.favs.includes(id);
  return `<button class="round heart" data-act="fav" data-id="${id}" aria-pressed="${on}" aria-label="${t(on ? 'favRemove' : 'favAdd')}">${on ? icon.heartOn : icon.heart}</button>`;
};

// The sizes a buyer can get now, in any colour or in the one chosen on the card: a quiet line there.
function sizesLine(p) {
  const tone = colorOf(p, S.tone[p.id]);
  if (tone && !colorsFor(p).includes(tone)) return t('toneOut');
  if (!p.sizes?.length) return '';
  const shades = p.track_stock ? (tone ? [tone] : colorsFor(p)) : [];
  const have = new Set((shades.length ? shades.map((c) => c.hex) : [null]).flatMap((hex) => sizesFor(p, hex)));
  return p.sizes.filter((z) => have.has(z)).join(' · ');
}

function card(p) {
  const off = discount(p);
  const name = L(p, 'name');
  const ok = available(p);
  const src = cardSrc(p);
  const img = src ? `<img src="${esc(src)}" loading="lazy" alt="">` : `<div class="noimg">${icon.image}</div>`;
  const badge = off ? `<span class="badge sale">−${off}%</span>` : p.is_new ? `<span class="badge">${t('isNew')}</span>` : '';
  // Every colour of the product; a tap shows it on the card. Sold-out ones are crossed out.
  const shades = p.colors || [];
  const have = colorsFor(p);
  const most = shades.length > 5 ? 4 : 5;
  const tones = shades.length > 1
    ? `<div class="tones" role="group" aria-label="${t('color')}">${shades.slice(0, most).map((c) =>
      `<button class="tone${ok && have.includes(c) ? '' : ' gone'}" data-act="tone" data-id="${p.id}" data-hex="${esc(c.hex)}" aria-pressed="${c.hex === cardHex(p)}" aria-label="${esc(L(c, 'name') || c.hex)}${ok && have.includes(c) ? '' : `, ${t('out')}`}"><i style="background:${esc(c.hex)}"></i></button>`).join('')}${
      shades.length > most ? `<button class="tone-n" data-act="open" data-id="${p.id}" aria-label="${t('allColors', shades.length)}">+${shades.length - most}</button>` : ''}</div>`
    : '';
  const sizes = ok ? sizesLine(p) : '';
  return `<article class="card${ok ? '' : ' is-out'}">
    <div class="photo-wrap"><button class="photo" data-act="open" data-id="${p.id}" aria-label="${esc(name)}">${img}</button>${badge}${saleEnds(p) ? `<span class="badge till">${saleEnds(p, true)}</span>` : ''}${heartBtn(p.id)}</div>
    <button class="title" data-act="open" data-id="${p.id}"><span>${esc(name)}</span></button>
    ${sizes || tones ? `<div class="card-sizes">${esc(sizes) || '&nbsp;'}</div>` : ''}${tones}
    <div class="price-row">
      <div class="price">${money(p.price)}${off ? `<s>${fmt(p.old_price)}</s>` : ''}</div>
      ${ok
        ? `<button class="plus" data-act="quick" data-id="${p.id}" aria-label="${t('addCart')}">${icon.plus}</button>`
        : `<span class="out-sm">${t('out')}</span>`}
    </div>
  </article>`;
}

// A colour chosen on the card: only this card changes, so the list does not jump.
A.tone = (d, el) => {
  const p = prod(d.id);
  const box = el.closest('.card');
  if (!p || !box) return;
  S.tone[p.id] = d.hex;
  TG.haptic.sel();
  const img = box.querySelector('.photo img');
  if (img) img.src = cardSrc(p);
  box.querySelectorAll('.tone').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.hex === d.hex)));
  const sizes = box.querySelector('.card-sizes');
  if (sizes) sizes.textContent = (available(p) && sizesLine(p)) || '\u00a0';
};
// Photos of the thing or of the thing on a person, for the whole catalogue.
A.worn = () => {
  S.worn = !S.worn;
  localStorage.setItem(KEY.worn, S.worn ? '1' : '0');
  TG.haptic.sel();
  refreshGrid();
};

// The chosen filters as small chips: a tap takes one away.
function pillsHTML() {
  const f = S.f;
  const pills = [];
  if (f.sort !== 'default') pills.push(['sort', '', t(`sort_${f.sort}`)]);
  for (const z of f.sizes) pills.push(['size', z, z]);
  for (const hex of f.colors) pills.push(['color', hex, colorName(hex)]);
  if (f.min) pills.push(['min', '', t('priceFrom', fmt(f.min))]);
  if (f.max) pills.push(['max', '', t('priceTo', fmt(f.max))]);
  if (f.inStock) pills.push(['stock', '', t('inStockOnly')]);
  if (!pills.length) return '';
  return `<div class="fpills">${pills.map(([k, v, label]) =>
    `<button class="chip sm" data-act="f-drop" data-k="${k}" data-v="${esc(v)}" aria-label="${esc(label)} · ${t('remove')}">${k === 'color' ? `<i class="dot" style="background:${esc(v)}"></i>` : ''}${esc(label)}${icon.x}</button>`).join('')}</div>`;
}

// ---------- ready looks ----------
// Looks whose things can all be bought now: { x: the look, parts: [{p, hex}] }.
const looksNow = () => (S.catalog ? looksOf(settings()).map((x) => ({ x, parts: lookParts(x, S.catalog.products) })).filter((v) => v.parts) : []);
function lookPrice(v) {
  const sum = v.parts.reduce((a, q) => a + q.p.price, 0);
  return { sum, off: Math.floor((sum * v.x.pct) / 100) };
}
const partPhoto = (q) => photosFor(q.p, q.hex)[0] || q.p.photos?.[0] || '';
function lookFace(v) {
  if (v.x.photo) return `<img src="${esc(v.x.photo)}" alt="" loading="lazy" draggable="false">`;
  const more = v.parts.length - 4;
  return `<span class="lk-mix n${Math.min(4, v.parts.length)}">${v.parts.slice(0, 4).map((q, i) =>
    `<span>${partPhoto(q) ? `<img src="${esc(partPhoto(q))}" alt="" loading="lazy" draggable="false">` : icon.image}${i === 3 && more > 0 ? `<i>+${more}</i>` : ''}</span>`).join('')}</span>`;
}
function lookCard(v) {
  const { sum, off } = lookPrice(v);
  return `<button class="lk" data-act="look" data-id="${esc(v.x.id)}"><span class="lk-ph">${lookFace(v)}${off ? `<span class="badge sale">−${v.x.pct}%</span>` : ''}</span>
    <span class="lk-name">${esc(L(v.x, 'name'))}</span><small>${t('lookItems', v.parts.length)}</small><b>${money(sum - off)}${off ? ` <s>${fmt(sum)}</s>` : ''}</b></button>`;
}
function lookSheetHTML(v) {
  const { sum, off } = lookPrice(v);
  const { sizes, added } = S.lsel;
  const need = v.parts.some((q) => q.p.sizes?.length && !sizes[q.p.id]);
  return `<div class="gal-wrap lk-big">${lookFace(v)}${off ? `<span class="badge sale">−${v.x.pct}%</span>` : ''}
      <button class="round close" data-act="sheet-close" aria-label="${t('close')}">${icon.x}</button></div>
    <div class="ph-head"><h2>${esc(L(v.x, 'name'))}</h2><div class="unit">${money(sum - off)}${off ? `<s>${fmt(sum)}</s>` : ''}</div></div>
    ${off ? `<div class="facts">${t('lookHint', v.x.pct)}</div>` : ''}
    ${v.parts.map((q) => {
      const p = q.p;
      const list = p.sizes?.length ? sizesFor(p, q.hex) : [];
      const color = p.colors?.length > 1 ? L(colorOf(p, q.hex), 'name') : '';
      return `<div class="lk-line" data-line="${p.id}">
        <button class="add-top" data-act="open" data-id="${p.id}" data-hex="${esc(q.hex || '')}"><span class="add-ph">${partPhoto(q) ? `<img src="${esc(partPhoto(q))}" alt="" draggable="false">` : icon.image}</span>
          <span class="add-main"><span class="add-name">${esc(L(p, 'name'))}</span>${color ? `<small>${esc(color)}</small>` : ''}<b>${money(p.price)}</b></span></button>
        ${list.length ? `<small class="add-pick">${t(p.fit === 'small' ? 'addSizeSmall' : p.fit === 'large' ? 'addSizeLarge' : 'addSize')}</small>
          <div class="add-sizes">${list.map((z) => `<button class="size sm${sizes[p.id] === z ? ' on' : ''}" data-act="look-size" data-id="${p.id}" data-v="${esc(z)}" aria-pressed="${sizes[p.id] === z}">${esc(z)}</button>`).join('')}</div>` : ''}
      </div>`;
    }).join('')}
    <div class="buybar">${added ? `<button class="primary" data-act="sheet-cart">${t('goCart')} · ${cartCount()}</button>`
      : `<button class="primary${need ? ' dim' : ''}" data-act="look-add">${need ? t('lookPickAll') : `${t('lookTake')} · ${money(sum - off)}`}</button>`}</div>`;
}
function renderLookSheet() {
  const v = looksNow().find((x) => x.x.id === S.sheet.look);
  if (!v) { closeSheet(); toast(t('lookGone')); return; }
  const top = sheetEl.querySelector('.sheet')?.scrollTop || 0;
  sheetEl.innerHTML = `<div class="backdrop" data-act="sheet-close"></div>
    <div class="sheet psheet${S.sheet.fresh ? ' enter' : ''}" role="dialog" aria-modal="true" aria-label="${esc(L(v.x, 'name'))}">${lookSheetHTML(v)}</div>`;
  if (!S.sheet.fresh) sheetEl.querySelector('.sheet').scrollTop = top;
  S.sheet.fresh = false;
  sheetEl.hidden = false;
  document.body.classList.add('sheet-open');
}
A.look = (d) => {
  const v = looksNow().find((x) => x.x.id === d.id);
  if (!v) return;
  TG.haptic.tap();
  const sizes = {};
  for (const q of v.parts) { const z = q.p.sizes?.length ? sizesFor(q.p, q.hex) : []; if (z.length === 1) sizes[q.p.id] = z[0]; }
  S.lsel = { sizes, added: false };
  const inside = !!S.sheet; // from a product: the look starts at the top, without the slide-in
  if (inside) { const old = sheetEl.querySelector('.sheet'); if (old) old.scrollTop = 0; }
  S.sheet = { kind: 'look', look: v.x.id, fresh: !inside };
  renderLookSheet();
  syncChrome();
};
A['look-size'] = (d) => {
  S.lsel.sizes[d.id] = d.v;
  S.lsel.added = false;
  TG.haptic.sel();
  renderLookSheet();
};
// Everything at once. A thing that is already in the cart in this size is not added again.
A['look-add'] = () => {
  const v = looksNow().find((x) => x.x.id === S.sheet?.look);
  if (!v) { renderLookSheet(); return; }
  const { sizes } = S.lsel;
  const miss = v.parts.find((q) => q.p.sizes?.length && !sizes[q.p.id]);
  if (miss) {
    TG.haptic.err();
    toast(t('lookPick', L(miss.p, 'name')));
    const el = sheetEl.querySelector(`[data-line="${miss.p.id}"] .add-sizes`);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }
    return;
  }
  for (const q of v.parts) {
    const size = q.p.sizes?.length ? sizes[q.p.id] : null;
    if (S.cart.some((i) => i.id === q.p.id && (i.size || null) === size && (i.color || null) === (q.hex || null))) continue;
    if (!putInCart(q.p, size, q.hex)) return;
  }
  S.lsel.added = true;
  TG.haptic.ok();
  toast(t('lookAdded'));
  renderLookSheet();
  renderTabs();
};

function gridHTML() {
  if (!S.catalog.products.length) return emptyBlock(icon.bag, t('emptyShop'), t('emptyShopHint'));
  const ps = filtered();
  const n = filterCount(S.f);
  const worn = hasBothPhotos(S.catalog.products)
    ? `<button class="fbtn worn${S.worn ? ' on' : ''}" data-act="worn" aria-pressed="${S.worn}">${icon.user}${t('onModel')}</button>` : '';
  const tools = `<div class="ftools"><span>${esc(t('models', ps.length))}</span>${worn}
    <button class="fbtn${n ? ' on' : ''}" data-act="filter-open">${icon.sliders}${t('filters')}${n ? `<b>${n}</b>` : ''}</button></div>${pillsHTML()}`;
  if (!ps.length) {
    return tools + (n
      ? emptyBlock(icon.search, t('nothing'), t('filterNoneHint'), `<button class="secondary" data-act="f-reset">${t('filterReset')}</button>`)
      : emptyBlock(icon.search, t('nothing'), t('nothingHint')));
  }
  // The looks and "you looked at" stand first while nothing is searched for or filtered.
  const start = S.cat === null && !S.q.trim() && !n;
  const looks = start ? looksNow() : [];
  return `${looks.length ? `<div class="looks-box"><div class="rail-h">${t('looks')}</div><div class="rail looks">${looks.map(lookCard).join('')}</div></div>` : ''}${start ? `<div class="seen" id="seen">${seenHTML()}</div>` : ''}${tools}<div class="grid">${ps.slice(0, HALL_AT).map(card).join('')}${start ? hallHTML() : ''}${ps.slice(HALL_AT).map(card).join('')}</div>`;
}
// ---------- the showroom: among the goods of the catalogue, after whole rows of two or three ----------
const HALL_AT = 6;
const contactName = () => String(settings().contact || '').trim().replace(/^@/, '').replace(/^https?:\/\/t\.me\//, '');
const mapBtn = () => `<button class="primary" data-act="hall-map">${icon.pin}${t('howToGet')}</button>`;
function hallHTML() {
  const x = showroomOf(settings());
  if (!x) return '';
  const contact = contactName();
  return `<section class="hall">
    <h2>${t('showroom')}</h2>
    <p class="hall-sub">${esc([L(x, 'addr'), x.hours].filter(Boolean).join(' · '))}</p>
    ${L(x, 'text') ? `<p class="hall-text">${esc(L(x, 'text'))}</p>` : ''}
    ${x.photos.length ? `<div class="hall-ph${x.photos.length % 2 ? ' odd' : ''}">${x.photos.map((u) => `<img src="${esc(u)}" loading="lazy" alt="">`).join('')}</div>` : ''}
    ${mapBtn()}
    ${contact ? `<button class="secondary" data-act="contact" data-v="${esc(contact)}">${icon.chat}${t('writeManager')}</button>` : ''}
  </section>`;
}
A['hall-map'] = () => { const x = showroomOf(settings()); if (x) { TG.haptic.tap(); TG.openLink(mapOf(x)); } };

// ---------- "you looked at" ----------
const SEEN_MAX = 12;
// One more than is shown: the product that is open now is left out of its own rail.
function markSeen(id) {
  S.seen = cleanFavs([id, ...S.seen]).slice(0, SEEN_MAX + 1);
  try { localStorage.setItem(KEY.seen, JSON.stringify(S.seen)); } catch { /* storage full: kept until the shop is closed */ }
}
const seenNow = (but) => S.seen.map(prod).filter((x) => x?.visible && x.id !== but).slice(0, SEEN_MAX);
function seenHTML() {
  const ps = seenNow();
  return ps.length ? `<div class="rail-h">${t('seen')}</div><div class="rail">${ps.map((x) => miniCard(x, true)).join('')}</div>` : '';
}
// After a product is closed. When the rail is above the screen, the goods on the screen stay where they are:
// Chromium does it by itself (scroll anchoring), an iPhone needs the page moved.
const ANCHORS = !!window.CSS?.supports?.('overflow-anchor: auto');
function refreshSeen() {
  const box = document.getElementById('seen');
  if (!box) return;
  const above = box.getBoundingClientRect().bottom < root.querySelector('.chips').getBoundingClientRect().bottom;
  const h = box.offsetHeight;
  box.innerHTML = seenHTML();
  if (above && !ANCHORS) window.scrollBy(0, box.offsetHeight - h);
}

// A new category or filter starts from its first model, right under the chips, which stay on screen while scrolling.
function toFirstModel() {
  const grid = document.getElementById('grid');
  const chips = root.querySelector('.chips');
  if (grid && chips) window.scrollTo(0, Math.min(window.scrollY, grid.offsetTop - chips.offsetHeight));
}

function refreshGrid() {
  const g = document.getElementById('grid');
  if (g && cur().name === 'home') g.innerHTML = gridHTML();
  if (S.sheet?.kind === 'filter') renderSheet();
}

// ---------- filters sheet ----------
function filterSheetHTML() {
  const base = scope();
  const fc = facets(base);
  const f = S.f;
  const sizes = [...new Set([...fc.sizes, ...f.sizes])].sort(compareSizes);
  const colors = [...fc.colors, ...f.colors.filter((h) => !fc.colors.some((c) => c.hex === h)).map((hex) => ({ hex, name_uz: colorName(hex), name_ru: colorName(hex) }))];
  const n = applyFilter(base, f).length;
  const byVariant = f.sizes.length > 0 || f.colors.length > 0;
  const chip = (act, v, on, label, dot = '') =>
    `<button class="chip${on ? ' on' : ''}" data-act="${act}" data-v="${esc(v)}" aria-pressed="${on}">${dot}${esc(label)}</button>`;
  return `
    <div class="fs-head"><h2>${t('filters')}</h2><button class="round sm" data-act="sheet-close" aria-label="${t('close')}">${icon.x}</button></div>
    <div class="legend">${t('sortBy')}</div>
    <div class="fwrap">${SORTS.map((k) => chip('f-sort', k, f.sort === k, t(`sort_${k}`))).join('')}</div>
    ${sizes.length ? `<div class="legend">${t('size')}</div>
      <div class="sizes">${sizes.map((z) => `<button class="size${f.sizes.includes(z) ? ' on' : ''}" data-act="f-size" data-v="${esc(z)}" aria-pressed="${f.sizes.includes(z)}">${esc(z)}</button>`).join('')}</div>` : ''}
    ${colors.length > 1 || f.colors.length ? `<div class="legend">${t('color')}</div>
      <div class="fwrap">${colors.map((c) => chip('f-color', c.hex, f.colors.includes(c.hex), L(c, 'name') || c.hex, `<i class="dot" style="background:${esc(c.hex)}"></i>`)).join('')}</div>` : ''}
    <div class="legend">${t('priceRange')}</div>
    <div class="price-in">
      <input class="in" inputmode="numeric" enterkeyhint="done" data-fprice="min" value="${f.min ? fmt(f.min) : ''}" placeholder="${esc(t('priceFrom', fmt(fc.min)))}" aria-label="${t('priceMin')}">
      <span aria-hidden="true">—</span>
      <input class="in" inputmode="numeric" enterkeyhint="done" data-fprice="max" value="${f.max ? fmt(f.max) : ''}" placeholder="${esc(t('priceTo', fmt(fc.max)))}" aria-label="${t('priceMax')}">
    </div>
    <label class="tgl-row fstock"><span><b>${t('inStockOnly')}</b>${byVariant ? `<small>${t('inStockBySize')}</small>` : ''}</span>
      <input type="checkbox" class="switch" data-act="f-stock"${f.inStock || byVariant ? ' checked' : ''}${byVariant ? ' disabled' : ''}></label>
    <div class="fs-acts">
      <button class="secondary" data-act="f-reset"${filterCount(f) ? '' : ' disabled'}>${t('filterReset')}</button>
      <button class="primary" data-act="f-done">${n ? t('showN', n) : t('showNone')}</button>
    </div>`;
}
function renderFilterSheet() {
  const old = sheetEl.querySelector('.sheet');
  const top = old?.scrollTop || 0;
  sheetEl.innerHTML = `<div class="backdrop" data-act="sheet-close"></div>
    <div class="sheet fsheet${S.sheet.fresh ? ' enter' : ''}" role="dialog" aria-modal="true" aria-label="${t('filters')}">${filterSheetHTML()}</div>`;
  S.sheet.fresh = false;
  sheetEl.hidden = false;
  document.body.classList.add('sheet-open');
  sheetEl.querySelector('.sheet').scrollTop = top;
}
function toggleIn(list, v) { return list.includes(v) ? list.filter((x) => x !== v) : [...list, v]; }
A['filter-open'] = () => {
  TG.haptic.tap();
  S.sheet = { kind: 'filter', fresh: true };
  renderSheet();
  syncChrome();
};
A['f-sort'] = (d) => { S.f.sort = SORTS.includes(d.v) ? d.v : 'default'; TG.haptic.sel(); refreshGrid(); };
A['f-size'] = (d) => { S.f.sizes = toggleIn(S.f.sizes, d.v); TG.haptic.sel(); refreshGrid(); };
A['f-color'] = (d) => { S.f.colors = toggleIn(S.f.colors, d.v); TG.haptic.sel(); refreshGrid(); };
A['f-stock'] = () => { S.f.inStock = !S.f.inStock; TG.haptic.sel(); refreshGrid(); };
A['f-reset'] = () => { S.f = emptyFilter(); TG.haptic.sel(); refreshGrid(); };
A['f-drop'] = (d) => {
  const f = S.f;
  if (d.k === 'sort') f.sort = 'default';
  else if (d.k === 'size') f.sizes = f.sizes.filter((z) => z !== d.v);
  else if (d.k === 'color') f.colors = f.colors.filter((h) => h !== d.v);
  else if (d.k === 'min') f.min = 0;
  else if (d.k === 'max') f.max = 0;
  else if (d.k === 'stock') f.inStock = false;
  TG.haptic.sel();
  refreshGrid();
};
A['f-done'] = () => {
  closeSheet();
  toFirstModel();
};
// Prices are typed: the grid and the button follow without redrawing the sheet (the keyboard stays open).
sheetEl.addEventListener('input', (e) => {
  const k = e.target.dataset?.fprice;
  if (k !== 'min' && k !== 'max') return;
  S.f[k] = Math.min(999999999, Number(String(e.target.value).replace(/\D/g, '')) || 0);
  const g = document.getElementById('grid');
  if (g && cur().name === 'home') g.innerHTML = gridHTML();
  const n = applyFilter(scope(), S.f).length;
  const done = sheetEl.querySelector('[data-act="f-done"]');
  if (done) done.textContent = n ? t('showN', n) : t('showNone');
  const rs = sheetEl.querySelector('[data-act="f-reset"]');
  if (rs) rs.disabled = !filterCount(S.f);
});

// The banner follows the chosen chip: that category (how many models, one of its photos),
// the sale (the biggest discount) or, with "All", the collection and the newest photo.
function heroHTML() {
  const s = settings();
  const all = S.catalog.products;
  const withPhoto = all.filter((p) => available(p) && cover(p));
  const cat = typeof S.cat === 'number' ? S.catalog.categories.find((c) => c.id === S.cat) : null;
  let title = t('collection');
  let note = (lang() === 'ru' ? s.tagline_ru || s.tagline_uz : s.tagline_uz || s.tagline_ru) || s.shop_name || t('shop');
  let first = withPhoto[0];
  if (S.cat === 'sale') {
    const off = (p) => Math.round((1 - p.price / p.old_price) * 100);
    const sale = withPhoto.filter((p) => p.old_price > p.price);
    title = t('sale');
    note = t('saleUpTo', Math.max(0, ...all.filter((p) => p.old_price > p.price).map(off)));
    first = sale.reduce((a, b) => (off(b) > off(a) ? b : a), sale[0]);
  } else if (cat) {
    title = L(cat, 'name');
    note = t('models', all.filter((p) => p.category_id === cat.id).length);
    first = withPhoto.find((p) => p.category_id === cat.id);
  }
  const img = first ? cover(first) : '';
  return `<section class="hero">
    ${img ? `<img src="${esc(img)}" alt="">` : ''}
    <small>${esc(note)}</small>
    <strong>${esc(title)}</strong>
    <button data-act="hero">${t('viewModels')}${icon.arrow}</button>
  </section>`;
}

V.home = {
  html() {
    if (S.loadErr) {
      return emptyBlock(icon.x, t('err'), errText(S.loadErr), `<button class="btn" data-act="reload">${t('retry')}</button>`);
    }
    if (!S.catalog) {
      const sk = Array.from({ length: 4 }, () => '<div><div class="skel" style="aspect-ratio:3/4"></div><div class="skel" style="height:14px;margin-top:10px;width:80%"></div><div class="skel" style="height:14px;margin-top:8px;width:50%"></div></div>').join('');
      return `<div class="skel" style="margin:0 var(--pad);height:160px"></div><div class="skel" style="margin:12px var(--pad) 18px;height:47px"></div><div class="grid">${sk}</div>`;
    }
    const all = S.catalog.products;
    const cats = S.catalog.categories.filter((c) => all.some((p) => p.category_id === c.id));
    const hasSale = all.some((p) => p.old_price > p.price);
    const chip = (v, label) => `<button class="chip${S.cat === v ? ' on' : ''}" data-act="cat" data-v="${v ?? ''}">${esc(label)}</button>`;
    return `${heroHTML()}
      <div class="search">${icon.search}<input id="q" type="search" enterkeyhint="search" placeholder="${t('searchPh')}" value="${esc(S.q)}" autocomplete="off" aria-label="${t('search')}"><button class="ibtn sm" data-act="search-clear" aria-label="${t('closeSearch')}">${icon.x}</button></div>
      <nav class="chips">${chip(null, t('all'))}${hasSale ? chip('sale', t('sale')) : ''}${cats.map((c) => chip(c.id, L(c, 'name'))).join('')}</nav>
      <div id="grid">${gridHTML()}</div>`;
  },
};

A.reload = () => boot();
A.cat = (d) => {
  S.cat = d.v === '' ? null : d.v === 'sale' ? 'sale' : Number(d.v);
  TG.haptic.sel();
  render();
  toFirstModel();
};
A.hero = () => {
  TG.haptic.sel();
  root.querySelector('.search')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};
A['search-clear'] = () => { S.q = ''; render(); };
A.lang = (d) => {
  if (d.v === lang()) return;
  setLang(d.v);
  TG.haptic.sel();
  render();
  if (S.sheet) renderSheet();
};
A.back = () => back();
A.tab = (d) => { TG.haptic.sel(); openTab(d.v); };
A.home = () => openTab('home');

A.fav = (d, el) => {
  const id = Number(d.id);
  S.favs = S.favs.includes(id) ? S.favs.filter((x) => x !== id) : [id, ...S.favs];
  saveFavs();
  TG.haptic.tap();
  if (cur().name === 'favs') render();
  else el.outerHTML = heartBtn(id);
};

// Share a product: in Telegram a card with the photo and an "open" button goes through the chat picker;
// older Telegram apps get Telegram's share link, a browser its share sheet or a copied link.
A.share = async (d) => {
  const p = prod(d.id);
  if (!p || S.sharing) return;
  S.sharing = true;
  TG.haptic.tap();
  try {
    let link = '';
    if (!api.isDemo && TG.inTg) {
      const r = await api.call('share', { id: p.id, lang: lang() }).catch(() => null);
      if (r?.prepared && TG.shareMessage(r.prepared, () => toast(t('shareSent')))) return;
      link = r?.link || '';
    }
    if (!link) link = S.appLink ? `${S.appLink}?startapp=p_${p.id}` : `${location.origin}${location.pathname}?startapp=p_${p.id}`;
    const text = `${L(p, 'name')} — ${money(p.price)}`;
    if (TG.inTg) { TG.openLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`); return; }
    if (navigator.share) { await navigator.share({ title: L(p, 'name'), text, url: link }).catch(() => {}); return; }
    if (await TG.copyText(link)) toast(t('linkCopied'));
    else TG.alertBox(link); // no clipboard: show the link to copy by hand
  } finally {
    S.sharing = false;
  }
};

A.quick = (d) => {
  const p = prod(d.id);
  if (!available(p)) return;
  const colors = p.track_stock ? colorsFor(p) : p.colors || [];
  const hex = colors[0]?.hex ?? null;
  const sizes = sizesFor(p, hex);
  if (colors.length > 1 || sizes.length > 1 || (p.sizes?.length && !sizes.length)) { openProduct(p.id, cardHex(p), cardSrc(p)); return; }
  if (!putInCart(p, sizes[0] ?? null, hex)) return;
  TG.haptic.ok();
  toast(t('added'));
  renderTabs();
};

// ---------- favourites ----------
V.favs = {
  html() {
    if (!S.catalog) return pageTitle(t('favs')) + spinner();
    const ps = S.favs.map(prod).filter(Boolean);
    if (!ps.length) {
      return pageTitle(t('favs')) + emptyBlock(icon.heart, t('favEmpty'), t('favEmptyHint'), `<button class="secondary" data-act="home">${t('catalog')}</button>`);
    }
    const note = (TG.user() || api.isDemo) && S.news !== false ? `<p class="fav-note">📉 ${t('favDropHint')}</p>` : '';
    return pageTitle(t('favs')) + note + `<div class="grid">${ps.map(card).join('')}</div>`;
  },
};

// ---------- product sheet ----------
function galleryIndex() {
  const g = sheetEl.querySelector('.gal');
  return g ? Math.round(g.scrollLeft / Math.max(1, g.clientWidth)) : 0;
}

// The size chart of the product's category, the selected size highlighted.
function chartHTML(p, open) {
  if (!p.sizes?.length) return '';
  const cat = S.catalog.categories.find((c) => c.id === p.category_id);
  const rows = parseSizeChart(cat?.size_chart, lang());
  if (!rows) return '';
  const [head, ...body] = rows;
  return `<details class="desc chart"${open ? ' open' : ''}><summary>${t('sizeChart')}</summary>
    <div class="tbl-wrap"><table><thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${body.map((r) => `<tr${r[0] && r[0] === S.sel.size ? ' class="on"' : ''}>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="muted sm">${t('sizeChartHint')}</p></details>`;
}

const waitMark = (p, size) => `${p.id}:${p.track_stock ? vkey(S.sel.color, size) : '|'}`;
const waiting = (p, size) => S.waits.includes(waitMark(p, size));
const waitChips = (p, sizes) => `<div class="sizes">${sizes.map((z) => {
  const on = waiting(p, z);
  return `<button class="size wait${on ? ' on' : ''}" data-act="wait" data-v="${esc(z)}" aria-pressed="${on}">${on ? icon.check : '🔔 '}${esc(z)}</button>`;
}).join('')}</div>`;

// A product in a rail; the short one has no name under the photo.
function miniCard(x, short) {
  const src = cover(x);
  const name = esc(L(x, 'name'));
  const price = available(x) ? `<b>${money(x.price)}</b>` : `<small>${t('out')}</small>`;
  return `<button class="mini" data-act="open" data-id="${x.id}">
    <span class="mini-ph">${src ? `<img src="${esc(src)}" loading="lazy" alt="${short ? name : ''}">` : icon.image}</span>
    ${short && src ? '' : `<span class="mini-name">${name}</span>`}${price}</button>`;
}
// "Bought together" (from real orders), "similar" (same category, closest price) and "you looked at" rails.
function railsHTML(p) {
  const rail = (title, ps) => (ps.length ? `<div class="rail-h">${t(title)}</div><div class="rail">${ps.map((x) => miniCard(x)).join('')}</div>` : '');
  const together = (S.bt?.[p.id] || []).map(prod).filter((x) => x && x.id !== p.id && available(x)).slice(0, 6);
  const similar = S.catalog.products
    .filter((x) => x.id !== p.id && x.category_id === p.category_id && available(x) && !together.includes(x))
    .sort((a, b) => Math.abs(a.price - p.price) - Math.abs(b.price - p.price)).slice(0, 6);
  const looks = looksNow().filter((v) => v.parts.some((q) => q.p.id === p.id));
  const inLooks = looks.length ? `<div class="rail-h">${t('lookWith')}</div><div class="rail">${looks.map(lookCard).join('')}</div>` : '';
  return inLooks + rail('boughtWith', together) + rail('similar', similar) + rail('seen', seenNow(p.id));
}

function sheetHTML(p, descOpen, chartOpen) {
  const sel = S.sel;
  const photos = photosFor(p, sel.color);
  const shown = photos.length ? photos : [null];
  const off = discount(p);
  const col = colorOf(p, sel.color);
  const s = settings();
  const anyOk = available(p);
  // Every colour can be chosen: a buyer may ask to be told about a sold-out one.
  const colors = p.colors || [];
  const have = colorsFor(p);
  const sizes = sizesFor(p, sel.color);
  const ok = anyOk && (!colors.length || have.some((c) => c.hex === sel.color));
  const fit = fitText(p, sel.size);
  const needSize = p.sizes?.length && !sel.size;
  const left = needSize ? null : variantQty(p, sel.color, sel.size);
  const outSizes = p.sizes?.length && p.track_stock ? p.sizes.filter((z) => variantQty(p, sel.color, z) < 1) : [];
  const waitBySize = !ok && p.track_stock && p.sizes?.length;
  let btn;
  if (!ok && !waitBySize) {
    btn = waiting(p, null)
      ? `<button class="primary dim" disabled>${icon.check}${t('waitOn')}</button>`
      : `<button class="primary" data-act="wait" data-v="">🔔 ${t('waitBtn')}</button>`;
  } else if (!ok) btn = `<button class="primary" disabled>${t('out')}</button>`;
  else if (sel.added) btn = `<button class="primary" data-act="sheet-cart">${t('goCart')} · ${cartCount()}</button>`;
  else if (needSize) btn = `<button class="primary dim" data-act="sheet-add">${t('chooseSize')}</button>`;
  else btn = `<button class="primary" data-act="sheet-add">${t('toCart')} · ${sel.size ? esc(sel.size) : money(p.price)}</button>`;
  const note = !ok || !p.track_stock ? '' : left === null ? t('sizesInStock') : left <= 2 ? t('leftN', left) : t('inStockN', left);
  const facts = [];
  const zones = zonesOf(s);
  if (zones.length) {
    const low = Math.min(...zones.map((z) => z.price));
    // Free delivery from a sum: for everyone, or with the names of the zones that have it.
    const free = sameFree(zones);
    const some = free ? [] : zones.filter((z) => z.price && z.free_from);
    const fact = free ? t('freeFromFact', money(free))
      : some.length && some.every((z) => z.free_from === some[0].free_from)
        ? t('freeZoneFact', esc(some.map((z) => L(z, 'name')).join(', ')), money(some[0].free_from)) : '';
    facts.push(low ? t('deliveryFromFact', money(low)) + (fact ? `. ${fact}` : '') : t('freeReached'));
  } else if (s.delivery_price) facts.push(t('deliveryFact', money(s.delivery_price)) + (s.free_from ? `. ${t('freeFromFact', money(s.free_from))}` : ''));
  if (s.pickup_address) facts.push(`${t('pickupFact')}: ${esc(s.pickup_address)}`);
  return `
    <div class="gal-wrap">
      <div class="gal">${shown.map((u) => (u ? `<img src="${esc(u)}" alt="">` : `<div class="noimg-big">${icon.image}</div>`)).join('')}</div>
      ${shown.length > 1 ? `<span class="gal-n">${(sel.photo || 0) + 1} / ${shown.length}</span>` : ''}
      ${off ? `<span class="badge sale">−${off}%</span>` : p.is_new ? `<span class="badge">${t('isNew')}</span>` : ''}
      <button class="round share" data-act="share" data-id="${p.id}" aria-label="${t('share')}">${icon.share}</button>
      <button class="round close" data-act="sheet-close" aria-label="${t('close')}">${icon.x}</button>
    </div>
    <div class="ph-head">
      <h2>${esc(L(p, 'name'))}</h2>
      <div class="unit">${money(p.price)}${off ? `<s>${fmt(p.old_price)}</s>` : ''}</div>
    </div>
    ${saleEnds(p) ? `<div class="sale-till">${icon.clock}${saleEnds(p)}</div>` : ''}
    ${ok ? '' : `<span class="p-out">${t('out')}</span>`}
    ${colors.length ? `
      <div class="legend">${t('color')} · <span>${esc(L(col, 'name'))}</span></div>
      <div class="swatches">${colors.map((c) => {
        const on = c.hex === sel.color;
        const gone = !anyOk || !have.includes(c);
        return `<button class="swatch${gone ? ' gone' : ''}" style="--tone:${esc(c.hex)}" data-act="color" data-hex="${esc(c.hex)}" aria-pressed="${on}" aria-label="${esc(L(c, 'name'))}${gone ? `, ${t('out')}` : ''}"><span>${on ? icon.check : ''}</span></button>`;
      }).join('')}</div>` : ''}
    ${p.sizes?.length && ok ? `
      <div class="legend">${t('size')}</div>
      ${fit ? `<div class="fit">${icon.ruler}<span>${esc(fit)}</span></div>` : ''}
      <div class="sizes">${sizes.map((z) => `<button class="size${z === sel.size ? ' on' : ''}" data-act="size" data-v="${esc(z)}" aria-pressed="${z === sel.size}">${esc(z)}</button>`).join('')}</div>
      ${outSizes.length ? (sel.waitOpen
        ? `<div class="legend">${t('waitPick')}</div>${waitChips(p, outSizes)}`
        : `<button class="link-btn wait-link" data-act="wait-open">${t('noSize')}</button>`) : ''}` : ''}
    ${waitBySize ? `<div class="legend">${t('waitPick')}</div>${waitChips(p, p.sizes)}` : ''}
    ${note ? `<div class="stock-note${left !== null && left <= 2 ? ' low' : ''}" aria-live="polite">${esc(note)}</div>` : ''}
    ${facts.length ? `<div class="facts">${facts.join('<br>')}</div>` : ''}
    ${chartHTML(p, chartOpen)}
    ${L(p, 'desc') ? `<details class="desc"${descOpen ? ' open' : ''}><summary>${t('descr')}</summary><p>${esc(L(p, 'desc'))}</p></details>` : ''}
    ${railsHTML(p)}
    <div class="buybar">${btn}</div>`;
}

function renderSheet() {
  if (S.sheet?.kind === 'filter') { renderFilterSheet(); return; }
  if (S.sheet?.kind === 'look') { renderLookSheet(); return; }
  const p = prod(S.sheet?.id);
  if (!p) { closeSheet(); return; }
  const old = sheetEl.querySelector('.sheet');
  const top = old?.scrollTop || 0;
  const descOpen = old?.querySelector('.desc:not(.chart)')?.open;
  const chartOpen = old?.querySelector('.chart')?.open;
  sheetEl.innerHTML = `<div class="backdrop" data-act="sheet-close"></div>
    <div class="sheet psheet${S.sheet.fresh ? ' enter' : ''}" role="dialog" aria-modal="true" aria-label="${esc(L(p, 'name'))}">${sheetHTML(p, descOpen, chartOpen)}</div>`;
  S.sheet.fresh = false;
  sheetEl.hidden = false;
  document.body.classList.add('sheet-open');
  sheetEl.querySelector('.sheet').scrollTop = top;
  const g = sheetEl.querySelector('.gal');
  if (S.sel.photo) g.scrollLeft = S.sel.photo * g.clientWidth;
  const num = sheetEl.querySelector('.gal-n');
  g.addEventListener('scroll', () => {
    if (num) num.textContent = `${galleryIndex() + 1} / ${g.children.length}`;
  }, { passive: true });
}

function openProduct(id, tone, src) {
  const p = prod(id);
  if (!p) return;
  const hex = colorOf(p, tone) ? tone : firstHex(p);
  const sizes = sizesFor(p, hex);
  S.sel = { color: hex, size: sizes.length === 1 && p.sizes?.length ? sizes[0] : null, added: false, photo: Math.max(0, photosFor(p, hex).indexOf(src)) };
  // From a rail inside the sheet: the next product starts at the top, without the slide-in.
  const old = sheetEl.querySelector('.sheet');
  if (old) { old.scrollTop = 0; old.querySelectorAll('details').forEach((d) => { d.open = false; }); }
  S.sheet = { id: p.id, fresh: !S.sheet };
  markSeen(p.id);
  track('views', p.id);
  renderSheet();
  syncChrome();
}
// A small sheet with a title and ready content (the admin panel's "More").
function openSheet(title, html) {
  S.sheet = { kind: 'menu' };
  sheetEl.innerHTML = `<div class="backdrop" data-act="sheet-close"></div>
    <div class="sheet fsheet enter" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="fs-head"><h2>${esc(title)}</h2><button class="round" data-act="sheet-close" aria-label="${t('close')}">${icon.x}</button></div>${html}</div>`;
  sheetEl.hidden = false;
  document.body.classList.add('sheet-open');
  syncChrome();
}
function closeSheet(quiet) {
  if (!S.sheet) return;
  S.sheet = null;
  sheetEl.hidden = true;
  sheetEl.innerHTML = '';
  document.body.classList.remove('sheet-open');
  refreshSeen();
  if (quiet) return;
  if (cur().name === 'cart') render(); else renderTabs();
  syncChrome();
}

// From a card the product opens in the colour and at the photo seen there, from the cart in the colour of the line.
A.open = (d, el) => {
  TG.haptic.tap();
  const p = prod(d.id);
  if (p && el?.closest('.card')) openProduct(p.id, cardHex(p), cardSrc(p));
  else openProduct(d.id, d.hex);
};
A['sheet-close'] = () => closeSheet();
A['sheet-cart'] = () => openTab('cart');
A['sheet-add'] = () => addToCart(prod(S.sheet?.id));
A.color = (d) => {
  const p = prod(S.sheet.id);
  S.sel.color = d.hex;
  S.sel.added = false;
  S.sel.waitOpen = false;
  S.sel.photo = 0;
  const sizes = sizesFor(p, d.hex);
  if (S.sel.size && !sizes.includes(S.sel.size)) S.sel.size = null;
  if (!S.sel.size && sizes.length === 1 && p.sizes?.length) S.sel.size = sizes[0];
  TG.haptic.sel();
  renderSheet();
};
A['wait-open'] = () => { S.sel.waitOpen = true; TG.haptic.sel(); renderSheet(); };
// "Tell me when it is back": the bot writes once the variant can be bought again.
A.wait = async (d) => {
  const p = prod(S.sheet?.id);
  if (!p) return;
  const size = d.v || null;
  const mark = waitMark(p, size);
  if (S.waits.includes(mark)) { toast(t('waitOn')); return; }
  if (!TG.user() && !api.isDemo) { TG.alertBox(t('openInTg')); return; }
  await TG.ensureWriteAccess();
  try {
    await api.call('wait_stock', { id: p.id, key: mark.slice(String(p.id).length + 1), lang: lang() });
    S.waits = [...S.waits, mark].slice(-100);
    localStorage.setItem(KEY.waits, JSON.stringify(S.waits));
    TG.haptic.ok();
    toast(t('waitOk'));
  } catch (e) {
    TG.haptic.err();
    toast(errText(e));
    if (e.message === 'in_stock') S.catalog = await api.loadCatalog().catch(() => S.catalog);
  }
  if (S.sheet) renderSheet();
};
A.size = (d) => {
  S.sel.size = d.v;
  S.sel.added = false;
  S.sel.photo = galleryIndex();
  TG.haptic.sel();
  renderSheet();
};

function addToCart(p) {
  if (!available(p)) return;
  if (p.sizes?.length && !S.sel.size) {
    TG.haptic.err();
    toast(t('chooseSize'));
    const el = sheetEl.querySelector('.sizes');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
    }
    return;
  }
  if (!putInCart(p, S.sel.size, S.sel.color)) return;
  TG.haptic.ok();
  S.sel.added = true;
  S.sel.photo = galleryIndex();
  toast(t('added'));
  renderSheet();
  renderTabs();
}

// ---------- gifts and free delivery ----------
// The gift this cart gets now (the server counts it the same way), or null.
const giftLines = () => cartLines().filter((l) => l.ok).map((l) => ({ id: l.id, qty: l.qty, color: l.color ? { hex: l.color } : null }));
const giftNow = (sum) => (S.catalog ? giftFor(settings(), S.catalog.products, sum, giftLines()) : null);
const giftName = (g) => [L(g, 'name'), g.color && L(g.color, 'name')].filter(Boolean).join(' · ');
// "Free from" when it is the same in every paid zone, else 0: then the words need no zone name.
const sameFree = (zones) => {
  const paid = zones.filter((z) => z.price);
  return paid.length && paid.every((z) => z.free_from === paid[0].free_from) ? paid[0].free_from : 0;
};
// "1,2 млн" where the whole number would not fit.
const shortSum = (n) => (n >= 1e6 && n % 1e4 === 0 ? t('mln', String(n / 1e6).replace('.', ',')) : fmt(n));
// What the buyer gets for a bigger order: free delivery (from ff) and the gifts, on one line. '' when there is nothing
// (in the checkout also when everything is reached: the gift and the delivery are in the sums below).
// zone: its name, when free delivery is not the same everywhere.
function goalsHTML(sum, ff, zone = '', ahead = false) {
  const where = zone ? ` <small>${esc(t('freeForZone', zone))}</small>` : '';
  const lines = giftLines();
  const goals = giftsOf(settings()).map((g) => giftItem(g, S.catalog.products, lines)).filter(Boolean).map((g) => ({ from: g.from, gift: g }));
  const gifts = goals.length;
  if (ff) goals.push({ from: ff, gift: null });
  if (!goals.length) return '';
  goals.sort((a, b) => a.from - b.from);
  const next = goals.findIndex((g) => sum < g.from);
  if (ahead && next < 0) return '';
  const n = goals.length;
  const now = goals.filter((g) => g.gift && sum >= g.from).pop();
  const text = next < 0
    ? [now ? t('giftYours', L(now.gift, 'name')) : '', ff ? t('freeReached') : ''].filter(Boolean).join('. ')
    : goals[next].gift ? t('leftForGift', money(goals[next].from - sum), L(goals[next].gift, 'name')) : t('leftForFree', money(ff - sum));
  const toFree = next < 0 ? !!ff : !goals[next].gift; // the zone is named only next to the words about delivery
  if (n === 1) {
    return `<div class="freebar"><p>${esc(text)}${toFree ? where : ''}</p><div class="bar"><i style="width:${Math.min(100, Math.round((sum / goals[0].from) * 100))}%"></i></div></div>`;
  }
  // The goals stand at equal distances; between two of them the line grows with the sum.
  const at = (i) => (i < 0 ? 0 : (i + 0.5) / n);
  const from = next > 0 ? goals[next - 1].from : 0;
  const part = next < 0 ? 1 : at(next - 1) + (at(next) - at(next - 1)) * ((sum - from) / (goals[next].from - from));
  return `<div class="freebar goals"><p>${esc(text)}${toFree ? where : ''}</p>
    <div class="g-line" style="--n:${n}"><i class="g-fill" style="width:${Math.round(part * 100)}%"></i>${goals.map((g, i) => {
      const done = next < 0 || i < next;
      const face = done ? icon.check : !g.gift ? icon.truck : g.gift.photo ? `<img src="${esc(g.gift.photo)}" alt="">` : icon.gift;
      return `<div class="g-goal${done ? ' done' : ''}"><span class="g-ic">${face}</span><b>${shortSum(g.from)}</b><small>${esc(g.gift ? L(g.gift, 'name') : zone ? t('freeShortZone', zone) : t('freeShort'))}</small></div>`;
    }).join('')}</div>${gifts > 1 ? `<p class="g-note">${t('giftOne')}</p>` : ''}</div>`;
}

// ---------- "add to the order" ----------
// One tap on a size (or on "Add") puts the thing in the cart. The things keep their places while the buyer adds.
function addsHTML() {
  const left = (p) => p && available(p) && !S.cart.some((i) => i.id === p.id);
  const keep = (S.adds || []).map(prod).filter(left);
  const ps = [...keep, ...addOns(S.catalog.products, S.cart, S.bt || {}, 8).filter((p) => !keep.includes(p))].slice(0, 8);
  S.adds = ps.map((p) => p.id);
  if (!ps.length) return '';
  const mine = new Set(S.cart.map((i) => i.size).filter(Boolean));
  return `<div class="adds-box"><div class="rail-h">${t('addMore')}</div><div class="rail adds">${ps.map((p) => {
    const hex = firstHex(p);
    const src = photosFor(p, hex)[0] || p.photos?.[0] || '';
    const name = L(p, 'name');
    const sizes = p.sizes?.length ? sizesFor(p, hex) : [];
    const add = (z, label, cls) => `<button class="${cls}" data-act="add-on" data-id="${p.id}" data-hex="${esc(hex || '')}" data-v="${esc(z)}" aria-label="${esc(t('addOne', name, z))}">${label}</button>`;
    const note = p.colors?.length > 1 ? L(colorOf(p, hex), 'name') : '';
    return `<article class="add">
      <button class="add-top" data-act="open" data-id="${p.id}"><span class="add-ph">${src ? `<img src="${esc(src)}" loading="lazy" alt="" draggable="false">` : icon.image}</span>
        <span class="add-main"><span class="add-name">${esc(name)}</span>${note ? `<small>${esc(note)}</small>` : ''}<b>${money(p.price)}</b></span></button>
      ${sizes.length
        ? `<small class="add-pick">${t(p.fit === 'small' ? 'addSizeSmall' : p.fit === 'large' ? 'addSizeLarge' : 'addSize')}</small><div class="add-sizes">${sizes.slice(0, sizes.length > 10 ? 9 : 10).map((z) => add(z, esc(z), `size sm${mine.has(z) ? ' mine' : ''}`)).join('')}${
          sizes.length > 10 ? `<button class="size sm" data-act="open" data-id="${p.id}" aria-label="${t('more')}">…</button>` : ''}</div>`
        : add('', `${icon.plus}${t('addBtn')}`, 'btn ghost add-btn')}
    </article>`;
  }).join('')}</div></div>`;
}
A['add-on'] = (d) => {
  const p = prod(d.id);
  if (!p || !putInCart(p, d.v || null, d.hex || null)) return;
  TG.haptic.ok();
  toast(t('addedOne', L(p, 'name') + (d.v ? ` · ${d.v}` : '')));
  // The new line pushes the page down: keep the rail under the finger.
  const top = () => root.querySelector('.adds-box')?.getBoundingClientRect().top;
  const was = top();
  render();
  const now = top();
  if (was !== undefined && now !== undefined) window.scrollBy(0, now - was);
};

// ---------- cart ----------
V.cart = {
  html() {
    if (!S.catalog) return pageTitle(t('cart')) + spinner();
    const lines = cartLines();
    if (!lines.length) {
      return pageTitle(t('cart')) + emptyBlock(icon.bag, t('cartEmpty'), t('cartEmptyHint'), `<button class="secondary" data-act="home">${t('catalog')}</button>`);
    }
    const s = settings();
    const deals = cartDeals();
    const sub = subtotal() - lookOff(deals);
    // With zones: the zone of this checkout or the last order (else the first) tells the price and "free from".
    const zones = zonesOf(s);
    const z = zones.length ? zoneFor(s, S.form.zone || readJSON(KEY.profile, {})?.zone) : null;
    const price = z ? z.price : Number(s.delivery_price) || 0;
    const ff = (z ? z.free_from : Number(s.free_from)) || 0;
    const rows = lines.map((l) => {
      const c = colorOf(l.p, l.color);
      const meta = [c && L(c, 'name'), l.size].filter(Boolean).join(' · ');
      const ph = l.p ? photosFor(l.p, l.color)[0] || '' : '';
      const short = !l.ok && l.left > 0;
      return `<div class="cl">
        <button class="thumb" data-act="open" data-id="${l.id}" data-hex="${esc(l.color || '')}" aria-label="${esc(l.p ? L(l.p, 'name') : '')}">${ph ? `<img src="${esc(ph)}" alt="">` : ''}</button>
        <div class="grow">
          <div class="cl-name">${esc(l.p ? L(l.p, 'name') : '—')}</div>
          ${meta ? `<div class="cl-meta">${esc(meta)}</div>` : ''}
          ${l.p && l.size && fitText(l.p, l.size) ? `<div class="cl-fit">${esc(fitText(l.p, l.size))}</div>` : ''}
          ${l.ok
            ? `<div class="cl-sum">${money(l.sum)}</div>${l.p.track_stock && l.left <= 2 ? `<div class="cl-left">${t('leftN', l.left)}</div>` : ''}`
            : `<div class="cl-na">${short ? t('onlyLeft', l.left) : t('unavailable')}</div>
               ${short ? `<button class="link-btn" data-act="keep" data-key="${esc(l.key)}" data-v="${l.left}">${t('keepN', l.left)}</button> · ` : ''}<button class="link-btn" data-act="rm" data-key="${esc(l.key)}">${t('remove')}</button>`}
        </div>
        ${l.ok ? `<div class="qty"><button data-act="qty" data-key="${esc(l.key)}" data-d="-1" aria-label="${l.qty > 1 ? t('less') : t('remove')}">−</button><span>${l.qty}</span><button data-act="qty" data-key="${esc(l.key)}" data-d="1" aria-label="${t('more')}"${l.qty >= Math.min(LIMITS.qty, l.left) ? ' disabled' : ''}>+</button></div>` : ''}
      </div>`;
    }).join('');
    const where = z && zones.length > 1 && !sameFree(zones) ? L(z, 'name') : '';
    const goals = goalsHTML(sub, price ? ff : 0, ff && price ? where : '');
    const gift = giftNow(sub);
    const giftRow = gift ? `<div class="cl gift"><span class="thumb">${gift.photo ? `<img src="${esc(gift.photo)}" alt="">` : icon.gift}</span>
        <div class="grow"><div class="cl-name">${esc(giftName(gift))}</div><div class="cl-meta">${t('giftIn')}</div></div><b>${t('free')}</b></div>` : '';
    const note = ff && price ? '' : `<p>${price || zones.some((x) => x.price) ? t('cartHint') : t('freeReached')}</p>`;
    const blocked = lines.some((l) => !l.ok);
    return `${pageTitle(t('cart'))}${goals ? `<div class="cart-goals">${goals}</div>` : ''}${rows}${giftRow}${addsHTML()}
      <div class="cart-total">${dealRows(deals)}<div class="jami">${t('total')} · ${money(sub)}</div>${note}</div>
      <div class="cart-actions"><button class="primary" data-act="checkout"${cartCount() && !blocked ? '' : ' disabled'}>${t('checkout')}</button></div>`;
  },
};

A.qty = (d) => {
  const it = S.cart.find((i) => i.key === d.key);
  if (!it) return;
  const p = prod(it.id);
  const max = Math.min(LIMITS.qty, variantQty(p, it.color, it.size));
  const next = Math.max(0, Math.min(max, it.qty + Number(d.d)));
  if (Number(d.d) > 0 && next === it.qty) { toast(t('maxQty')); return; }
  it.qty = next;
  if (!it.qty) S.cart = S.cart.filter((i) => i !== it);
  saveCart();
  dropNonce();
  TG.haptic.sel();
  render();
};
A.keep = (d) => {
  const it = S.cart.find((i) => i.key === d.key);
  if (it) it.qty = Number(d.v);
  saveCart();
  dropNonce();
  render();
};
A.rm = (d) => {
  S.cart = S.cart.filter((i) => i.key !== d.key);
  saveCart();
  dropNonce();
  TG.haptic.tap();
  render();
};
A.checkout = () => { if (cartCount() && cartLines().every((l) => l.ok)) startCheckout(); };

// ---------- checkout ----------
function openSlot(date) {
  const clock = deliveryClock();
  return SLOTS.find((s) => slotOpen(date, s, clock)) || null;
}
function startCheckout() {
  const saved = readJSON(KEY.profile, null) ?? readJSON('shop_profile_v1', {});
  const u = TG.user();
  const s = settings();
  const clock = deliveryClock();
  const f = S.form;
  const date = f.date && openSlot(f.date) ? f.date : clock.tomorrow;
  const zones = zonesOf(s);
  const zoneOk = (id) => (zones.some((z) => z.id === id) ? id : null);
  S.form = {
    name: f.name || saved.name || [u?.first_name, u?.last_name].filter(Boolean).join(' '),
    phone: f.phone || saved.phone || '',
    address: f.address || saved.address || '',
    comment: f.comment || '',
    delivery: f.delivery === 'pickup' && s.pickup_address ? 'pickup' : 'courier',
    zone: zoneOk(f.zone) || zoneOk(saved.zone) || (zones.length === 1 ? zones[0].id : null),
    payment: paymentsFor(s).includes(f.payment) ? f.payment : 'cash',
    date,
    slot: f.slot && slotOpen(date, f.slot, clock) ? f.slot : openSlot(date),
    contact: f.contact || saved.contact || 'phone',
    location: f.location || null,
    consent: f.consent ?? !!saved.consent,
  };
  S.geoErr = false;
  go('checkout');
}

const opt = (key, val, on, title, sub, extra = '') =>
  `<button class="opt${on ? ' on' : ''}" data-act="setf" data-k="${key}" data-v="${val}" role="radio" aria-checked="${on}"${extra}>
    <div class="o-main"><div>${esc(title)}</div>${sub ? `<div class="o-sub">${esc(sub)}</div>` : ''}</div>
    <span class="o-check">${on ? icon.check : ''}</span></button>`;

// The promo code discount for the current cart (0 while the sum is below the code's minimum).
function promoNow(sub = goodsSum()) {
  const pr = S.promo;
  if (!pr || sub < (Number(pr.min_total) || 0)) return 0;
  return promoDiscount(pr, sub);
}
// The zone the buyer chose (null for pickup, without zones, or while no zone is chosen).
function chosenZone(f = S.form) {
  return f.delivery === 'courier' ? zonesOf(settings()).find((z) => z.id === f.zone) || null : null;
}
const zoneMissing = (f = S.form) => f.delivery === 'courier' && zonesOf(settings()).length > 0 && !chosenZone(f);
function totals() {
  const deals = cartDeals();
  const sub = subtotal() - lookOff(deals); // the goods after the discount for complete looks
  const disc = promoNow(sub);
  const missing = zoneMissing();
  const del = missing ? 0 : deliveryCost(settings(), S.form.delivery, sub - disc, S.form.zone);
  return { sub, deals, disc, del, total: sub - disc + del, missing };
}
function promoHTML(sub) {
  const pr = S.promo;
  if (pr) {
    const short = sub < (Number(pr.min_total) || 0);
    const what = pr.kind === 'percent' ? `−${pr.value}%` : `−${money(pr.value)}`;
    return `<div class="promo-on${short ? ' short' : ''}">${icon.check}<span><b>${esc(pr.code)}</b> · ${what}${short ? `<br><small>${t('promoMin', money(pr.min_total))}</small>` : ''}</span>
      <button class="link-btn" data-act="promo-off">${t('remove')}</button></div>`;
  }
  return `<div class="promo-row"><input class="in" data-bind="promoIn" value="${esc(S.promoIn)}" placeholder="${t('promoPh')}" autocapitalize="characters" autocomplete="off" maxlength="20" aria-label="${t('promo')}">
    <button class="btn ghost" data-act="promo-apply"${S.promoBusy ? ' disabled' : ''}>${S.promoBusy ? '…' : t('apply')}</button></div>`;
}

V.checkout = {
  title: () => t('checkout'),
  html() {
    const f = S.form;
    const s = settings();
    const { sub, deals, disc, del, total, missing } = totals();
    const gift = giftNow(sub - disc);
    const courierPrice = deliveryCost(s, 'courier', sub - disc);
    const zones = zonesOf(s);
    const zone = chosenZone(f);
    const withSlot = needsSlot(f.delivery, zone);
    const ff = f.delivery === 'courier' && !missing ? Number(zone ? zone.price && zone.free_from : s.delivery_price && s.free_from) || 0 : 0;
    const goals = goalsHTML(sub - disc, ff, '', true);
    const bad = S.bad || {};
    const clock = deliveryClock();
    const minDate = SLOTS.some((x) => slotOpen(clock.today, x, clock)) ? clock.today : clock.tomorrow;
    const payNote = { cash: t('cashSub'), card: t('cardSub'), click: t('agreeSub'), payme: t('agreeSub') };
    const geo = f.location
      ? `<div class="geo on">${icon.check}<span>${t('geoOn')}</span><button class="link-btn" data-act="geo">${t('geoOff')}</button></div>`
      : `<button class="opt-row-btn" data-act="geo"${S.geoBusy ? ' disabled' : ''}>${icon.pin}${S.geoBusy ? t('geoWait') : t('geo')}</button>${S.geoErr ? `<div class="sec-f warn-text">${t('geoFail')}</div>` : ''}`;
    return `<h1 class="page-title">${t('checkout')}</h1>
      <div class="sec-h">${t('contacts')}</div>
      <div class="sec">
        <label class="field${bad.name ? ' bad' : ''}"><span>${t('name')}</span><input class="in" data-bind="form.name" value="${esc(f.name)}" placeholder="${t('namePh')}" autocomplete="name" maxlength="80"></label>
        <label class="field${bad.phone ? ' bad' : ''}"><span>${t('phone')}</span><input class="in" type="tel" inputmode="tel" data-bind="form.phone" value="${esc(f.phone)}" placeholder="+998 90 123 45 67" autocomplete="tel" maxlength="30"></label>
        ${TG.canRequestPhone() ? `<button class="opt-row-btn" data-act="share-phone">${icon.phone}${t('sharePhone')}</button>` : ''}
      </div>
      <div class="sec-h">${t('receive')}</div>
      <div class="sec${bad.zone ? ' bad-sec' : ''}" role="radiogroup">
        ${zones.length ? zones.map((z) => {
          const cost = deliveryCost(s, 'courier', sub - disc, z.id);
          const how = z.slots ? t('zoneSlots') : t('daysN', z.days_min, z.days_max);
          return opt('zone', z.id, f.delivery === 'courier' && f.zone === z.id, t('zoneOpt', L(z, 'name')), `${cost ? money(cost) : t('free')} · ${how}`);
        }).join('') : opt('delivery', 'courier', f.delivery === 'courier', t('courier'), courierPrice ? money(courierPrice) : t('free'))}
        ${s.pickup_address ? opt('delivery', 'pickup', f.delivery === 'pickup', t('pickup'), `${s.pickup_address} · ${t('free')}`) : ''}
      </div>
      ${f.delivery === 'courier' ? `<div class="sec" style="margin-top:12px">
        <label class="field${bad.address ? ' bad' : ''}"><span>${f.location ? t('addressOptional') : t('address')}</span><textarea rows="2" data-bind="form.address" placeholder="${t('addressPh')}" autocomplete="street-address" maxlength="300">${esc(f.address)}</textarea></label>
        ${geo}
      </div>` : ''}
      ${withSlot ? `<div class="sec-h">${f.delivery === 'pickup' ? t('whenPickup') : t('when')}</div>
      <div class="sec${bad.slot ? ' bad-sec' : ''}">
        <label class="field"><span>${t('date')}</span><input class="in" type="date" data-bind="form.date" value="${esc(f.date)}" min="${minDate}" max="${clock.last}"></label>
        <div role="radiogroup">${SLOTS.map((x, i) => {
          const open = slotOpen(f.date, x, clock);
          return opt('slot', x, f.slot === x && open, x, open ? t(`slot${i}`) : t('slotPast'), open ? '' : ' disabled');
        }).join('')}</div>
      </div>
      <div class="sec-f">${t('whenHint')}</div>` : `<div class="sec-h">${t('zoneTerm')}</div>
      <div class="sec"><div class="zone-term">${esc(t('zoneTermText', `${L(zone, 'name')} · ${t('daysN', zone.days_min, zone.days_max)}`))}</div></div>`}
      <div class="sec-h">${t('contactWay')}</div>
      <div class="sec" role="radiogroup">
        ${opt('contact', 'phone', f.contact !== 'telegram', t('byPhone'), t('byPhoneSub'))}
        ${opt('contact', 'telegram', f.contact === 'telegram', t('byTg'), t('byTgSub'))}
      </div>
      <div class="sec-h">${t('payment')}</div>
      <div class="sec" role="radiogroup">
        ${paymentsFor(s).map((m) => opt('payment', m, f.payment === m, t(m === 'cash' ? 'cash' : m === 'card' ? 'card' : m), payNote[m])).join('')}
      </div>
      ${Number(s.pay_hours) && f.payment !== 'cash' ? `<div class="sec-f">${t(f.payment === 'card' ? 'payInCard' : 'payInAgree', s.pay_hours)}</div>` : ''}
      <div class="sec-h">${t('comment')}</div>
      <div class="sec">
        <label class="field"><textarea rows="2" data-bind="form.comment" placeholder="${t('commentPh')}" maxlength="500" aria-label="${t('comment')}">${esc(f.comment)}</textarea></label>
      </div>
      ${addsHTML()}
      <div class="sec-h">${t('yourOrder')}</div>
      <div class="sec"><div style="padding:12px 14px">
        ${goals ? `<div class="co-goals">${goals}</div>` : ''}
        <div class="co-lines">${cartLines().filter((l) => l.ok).map((l) => `<div class="sum-row"><span>${esc([L(l.p, 'name'), l.color && L(colorOf(l.p, l.color), 'name'), l.size].filter(Boolean).join(' · '))}${l.qty > 1 ? ` × ${l.qty}` : ''}</span><span>${money(l.sum)}</span></div>`).join('')}
          ${gift ? `<div class="sum-row gift"><span>${icon.gift}${t('gift')}: ${esc(giftName(gift))}</span><span>${t('free')}</span></div>` : ''}
          <button class="link-btn" data-act="back">${t('editCart')}</button></div>
        ${promoHTML(sub)}
        <div class="sum-row"><span>${t('goods')} · ${cartCount()}</span><span>${money(subtotal())}</span></div>
        ${dealRows(deals)}
        ${disc ? `<div class="sum-row disc"><span>${t('discount')} · ${esc(S.promo.code)}</span><span>−${money(disc)}</span></div>` : ''}
        <div class="sum-row"><span>${t('delivery')}</span><span>${missing ? '—' : del ? money(del) : t('free')}</span></div>
        <div class="sum-row total"><span>${t('total')}</span><span>${money(total)}</span></div>
      </div></div>
      <label class="consent${bad.consent ? ' bad' : ''}"><input type="checkbox" data-bind="form.consent"${f.consent ? ' checked' : ''}>
        <span>${t('consent')} · <button class="link-btn" data-act="terms">${t('terms')}</button></span></label>`;
  },
  main() {
    return { text: `${t('order')} · ${money(totals().total)}`, onClick: submitOrder, progress: S.sending };
  },
};

A['promo-apply'] = async () => {
  const code = cleanCode(S.promoIn);
  if (!code) { toast(t('promoPh')); return; }
  S.promoBusy = true;
  render();
  try {
    const r = await api.call('promo', { code, subtotal: goodsSum() });
    S.promo = r.promo;
    S.promoIn = '';
    TG.haptic.ok();
    toast(r.problem === 'promo_min' ? t('promoMin', money(r.promo.min_total)) : t('promoOk'));
  } catch (e) {
    TG.haptic.err();
    toast(errText(e));
  }
  S.promoBusy = false;
  if (cur().name === 'checkout') render();
};
A['promo-off'] = () => { S.promo = null; TG.haptic.sel(); render(); };

A.setf = (d, el) => {
  if (el.disabled) return;
  S.form[d.k] = d.v;
  if (d.k === 'zone') { S.form.delivery = 'courier'; if (S.bad) delete S.bad.zone; }
  TG.haptic.sel();
  render();
};
A['share-phone'] = async () => {
  const ph = await TG.requestPhone();
  if (ph) { S.form.phone = normalizePhone(ph) || (ph.startsWith('+') ? ph : `+${ph}`); render(); }
};
A.geo = async () => {
  if (S.form.location) { S.form.location = null; render(); return; }
  S.geoBusy = true;
  S.geoErr = false;
  render();
  const loc = await TG.getLocation();
  S.geoBusy = false;
  if (cur().name !== 'checkout') return;
  if (loc) { S.form.location = loc; TG.haptic.ok(); } else { S.geoErr = true; TG.haptic.err(); }
  if (S.bad) delete S.bad.address;
  render();
};
A.terms = () => go('terms');

V.terms = {
  title: () => t('termsTitle'),
  html() {
    const s = settings();
    const contact = String(s.contact || '').trim();
    const shown = contact ? (contact.startsWith('@') || /^https?:/.test(contact) ? contact : `@${contact}`) : '';
    return `<h1 class="page-title">${t('termsTitle')}</h1>
      <div class="terms">${t('termsBody', s.shop_name || t('shop'), s.seller_info || '', shown, Number(s.pay_hours) || 0).map((x) => `<p>${esc(x)}</p>`).join('')}</div>`;
  },
};

async function submitOrder() {
  if (S.sending) return;
  const f = S.form;
  const phone = normalizePhone(f.phone);
  const zone = chosenZone(f);
  const withSlot = needsSlot(f.delivery, zone);
  const bad = {
    name: !f.name.trim(),
    phone: !phone,
    zone: zoneMissing(f),
    address: f.delivery === 'courier' && f.address.trim().length < 3 && !f.location,
    slot: withSlot && !slotOpen(f.date, f.slot),
    consent: !f.consent,
  };
  const first = ['name', 'phone', 'zone', 'address', 'slot', 'consent'].find((k) => bad[k]);
  if (first) {
    S.bad = bad;
    TG.haptic.err();
    render();
    toast(t({ name: 'needName', phone: 'needPhone', zone: 'needZone', address: 'needAddress', slot: 'needSlot', consent: 'needConsent' }[first]));
    root.querySelector('.bad, .bad-sec')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  S.bad = {};
  f.phone = phone;
  localStorage.setItem(KEY.profile, JSON.stringify({ name: f.name.trim(), phone, address: f.address.trim(), contact: f.contact, consent: true, zone: f.zone || null }));
  // The same key for every retry of this cart: a lost answer and a second tap still make one order.
  let nonce = localStorage.getItem(KEY.nonce);
  if (!nonce) { nonce = crypto.randomUUID(); localStorage.setItem(KEY.nonce, nonce); }
  S.sending = true;
  updateMain();
  try {
    await TG.ensureWriteAccess();
    const items = cartLines().filter((l) => l.ok).map((l) => ({ id: l.id, size: l.size, color: l.color, qty: l.qty }));
    const res = await api.call('order', {
      items,
      shown: subtotal(), // the server refuses the order if the prices are not the ones on the screen
      look: lookOff(cartDeals()), // the same for the looks and the gift
      gift: giftNow(goodsSum() - promoNow())?.id || null,
      lang: lang(),
      nonce,
      customer: {
        name: f.name, phone, delivery: f.delivery, address: f.address, comment: f.comment, payment: f.payment,
        date: withSlot ? f.date : '', slot: withSlot ? f.slot : '', contact: f.contact,
        location: f.delivery === 'courier' ? f.location : null, zone: zone ? zone.id : null,
        promo: promoNow() ? S.promo.code : '',
      },
    });
    S.lastOrder = {
      ...res, payment: f.payment, date: withSlot ? f.date : null, slot: f.slot, pickup: f.delivery === 'pickup',
      term: withSlot ? '' : `${L(zone, 'name')} · ${t('daysN', zone.days_min, zone.days_max)}`,
    };
    S.cart = [];
    saveCart();
    dropNonce();
    S.form.comment = '';
    S.form.location = null;
    S.promo = null;
    S.myOrders = null;
    S.sending = false;
    TG.haptic.ok();
    S.catalog = await api.loadCatalog().catch(() => S.catalog);
    S.stack = [{ name: 'home' }, { name: 'done' }];
    render(0);
  } catch (e) {
    S.sending = false;
    updateMain();
    TG.haptic.err();
    if (['promo', 'promo_used', 'promo_min'].includes(e.message)) {
      S.promo = null;
      dropNonce();
      render();
    } else if (e.message === 'unavailable' || e.message === 'stale') {
      S.promo = null;
      dropNonce();
      S.catalog = await api.loadCatalog().catch(() => S.catalog);
      S.stack = [{ name: 'cart' }];
      render(0);
    } else if (e.message === 'zone') {
      S.form.zone = null;
      S.catalog = await api.loadCatalog().catch(() => S.catalog);
      render();
    } else if (e.message === 'slot') {
      S.form.date = deliveryClock().tomorrow;
      S.form.slot = openSlot(S.form.date);
      render();
    }
    TG.alertBox(errText(e));
  }
}

// ---------- done ----------
const dmy = (d) => (d ? String(d).split('-').reverse().join('.') : '');
V.done = {
  title: () => t('yourOrder'),
  html() {
    const o = S.lastOrder || {};
    const s = settings();
    const card = o.payment === 'card' && s.card_number
      ? `<div class="paycard"><div class="muted sm">${t('payTo')} · ${money(o.total)}</div>
          <div class="pc-num">${esc(s.card_number)}</div>${s.card_owner ? `<div class="muted">${esc(s.card_owner)}</div>` : ''}
          <button class="link-btn" data-act="copy" data-v="${esc(s.card_number.replace(/\s/g, ''))}">${t('copy')}</button>
          <p class="muted sm">${t('payHint')}</p>${payTill(o)}${receiptBox(o)}</div>`
      : o.payment === 'click' || o.payment === 'payme'
        ? `<div class="paycard"><div class="muted sm">${t(`pay_${o.payment}`)}</div><p class="muted sm">${t('agreeDone')}</p></div>`
        : '';
    return `<div class="done"><div class="done-ic">${icon.check}</div>
      <h2>${t('thanks')}</h2>
      <p class="muted">${t('orderNo', o.id)} · ${money(o.total)}</p>
      ${o.gift ? `<p class="done-gift">${icon.gift}${t('gift')}: ${esc(giftName(o.gift))}</p>` : ''}
      ${o.date ? `<p class="muted">${t(o.pickup ? 'pickupWhen' : 'deliveryWhen')}: ${esc(dmy(o.date))} · ${esc(o.slot)}</p>` : o.term ? `<p class="muted">${t('zoneTerm')}: ${esc(o.term)}</p>` : ''}
      <p class="muted">${t('thanksHint')}</p>${card}
      <button class="secondary" data-act="tab" data-v="profile">${t('myOrders')}</button></div>`;
  },
  main: () => ({ text: t('backShop'), onClick: () => openTab('home') }),
};
A.copy = async (d) => { if (await TG.copyText(d.v)) { TG.haptic.ok(); toast(t('copied')); } };

// ---------- profile & my orders ----------
const itemsLine = (o) => o.items.map((i) => `${L(i, 'name')}${i.size ? ` (${i.size})` : ''} × ${i.qty}`).concat(o.gift ? `🎁 ${L(o.gift, 'name')}` : []).join(', ');
const dateStr = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const two = (n) => String(n).padStart(2, '0');
  return `${two(d.getDate())}.${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

// The photo of the payment receipt goes into the order itself, so the shop sees what it is for.
const receiptInput = (o, label, cls) =>
  `<label class="${cls}">${label}<input type="file" accept="image/*" class="file-in" data-receipt="${o.id}"${S.receiptBusy ? ' disabled' : ''}></label>`;
function receiptBox(o) {
  if (S.receiptBusy === o.id) return `<div class="rcpt"><span class="btn ghost rcpt-add busy">${t('receiptSending')}</span></div>`;
  if (!o.receipt_at) return `<div class="rcpt">${receiptInput(o, `${icon.camera}${t('receiptAdd')}`, 'btn ghost rcpt-add')}</div>`;
  return `<div class="rcpt on">${icon.check}<span><b>${t('receiptOn')}</b><small>${esc(dateStr(o.receipt_at))} · ${t('receiptWait')}</small></span>${receiptInput(o, t('receiptChange'), 'link-btn')}</div>`;
}
// "Pay by …": pay_due is set only while the shop waits for the money.
const payTill = (o) => (o.pay_due ? `<div class="pay-till">${icon.clock}<span>${t('payTill', shortTime(o.pay_due))}</span></div>` : '');
// Card and receipt for an order that is paid by transfer and not marked as paid yet.
function payBox(o) {
  if (o.paid || o.status === 'canceled' || !o.payment || o.payment === 'cash') return '';
  const s = settings();
  const card = o.payment === 'card' && s.card_number && !o.receipt_at
    ? `<div class="pay-to"><span><small>${t('payTo')}</small><b>${esc(s.card_number)}</b>${s.card_owner ? `<small>${esc(s.card_owner)}</small>` : ''}</span>
        <button class="link-btn" data-act="copy" data-v="${esc(s.card_number.replace(/\s/g, ''))}">${t('copy')}</button></div>`
    : '';
  return card + payTill(o) + receiptBox(o);
}
A.receipt = async (input) => {
  const id = Number(input.dataset.receipt);
  const file = input.files[0];
  input.value = '';
  if (!file || S.receiptBusy) return;
  S.receiptBusy = id;
  render();
  try {
    const data = await api.photoData(file, 1600, 0.82);
    const { receipt_at } = await api.call('receipt', { id, data });
    const o = Array.isArray(S.myOrders) && S.myOrders.find((x) => x.id === id);
    // With a receipt the order is no longer cancelled by itself.
    if (o) Object.assign(o, { receipt_at, pay_due: null });
    if (S.lastOrder?.id === id) Object.assign(S.lastOrder, { receipt_at, pay_due: null });
    TG.haptic.ok();
    toast(t('receiptSent'));
  } catch (e) {
    TG.haptic.err();
    toast(errText(e));
    if (['closed', 'receipt_paid', 'not_found'].includes(e.message)) loadMyOrders();
  }
  S.receiptBusy = null;
  render();
};

function orderCard(o) {
  const items = o.items.map((i) => {
    const meta = [i.color && L(i.color, 'name'), i.size].filter(Boolean).join(' · ');
    return `<div>${esc(L(i, 'name'))}${meta ? ` · ${esc(meta)}` : ''} × ${i.qty}</div>`;
  }).concat(o.gift ? `<div class="o-gift">${icon.gift}${t('gift')}: ${esc(giftName(o.gift))}</div>` : []).join('');
  const rows = [
    o.delivery_date ? `🗓 ${esc(dmy(o.delivery_date))} · ${esc(o.delivery_slot)}`
      : o.delivery === 'courier' && o.zone && !o.zone.slots ? `🗓 ${t('zoneTerm')}: ${t('daysN', o.zone.days_min, o.zone.days_max)}` : '',
    o.delivery === 'pickup' ? `🏬 ${t('pickup')}` : o.address || o.zone ? `🚚 ${[o.zone && esc(L(o.zone, 'name')), o.address && esc(o.address)].filter(Boolean).join(' · ')}` : '',
    o.payment ? `💳 ${t(`pay_${o.payment}`)}` : '',
  ].filter(Boolean).map((x) => `<div>${x}</div>`).join('');
  const courier = o.status === 'shipping' && o.courier
    ? `<div class="courier-box"><div><small>${t('courierLbl')}</small><b>${esc(o.courier.name)}</b></div><a class="btn ghost" href="tel:${esc(o.courier.phone)}">${icon.phone}${esc(o.courier.phone)}</a></div>`
    : '';
  const stars = (n) => `<span class="stars" aria-label="${n}/5">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`;
  let rate = '';
  if (o.status === 'done' && o.rating) {
    rate = `<div class="rate-box">${stars(o.rating)}${o.rating_comment ? `<p>«${esc(o.rating_comment)}»</p>` : ''}</div>`;
  } else if (o.status === 'done') {
    const d = S.rate[o.id] || {};
    rate = `<div class="rate-box"><small>${t('rateAsk')}</small>
      <div class="star-row" role="radiogroup" aria-label="${t('rateAsk')}">${[1, 2, 3, 4, 5].map((n) =>
        `<button class="${n <= (d.n || 0) ? 'on' : ''}" data-act="rate-star" data-id="${o.id}" data-v="${n}" role="radio" aria-checked="${n === d.n}" aria-label="${n}">★</button>`).join('')}</div>
      ${d.n ? `<textarea rows="2" class="in" data-bind="rate.${o.id}.text" maxlength="1000" placeholder="${t('ratePh')}">${esc(d.text || '')}</textarea>
        <button class="btn" data-act="rate-send" data-id="${o.id}"${d.busy ? ' disabled' : ''}>${t('rateSend')}</button>` : ''}</div>`;
  }
  return `<div class="ocard">
      <div class="ocard-top"><b>${t('orderNo', o.id)}</b><span class="pill st-${o.status}">${t(`st_${o.status}`)}</span></div>
      <div class="ocard-items">${esc(dateStr(o.created_at))}${o.status !== 'canceled' ? ` · <span class="paid-tag${o.paid ? ' on' : ''}">${t(o.paid ? 'paid' : 'unpaid')}</span>` : ''}</div>
      <div class="ocard-lines">${items}</div>
      ${rows ? `<div class="ocard-meta">${rows}</div>` : ''}
      ${courier}
      ${o.edited_at ? `<div class="ocard-meta"><div>✏️ ${t('editedByShop', dateStr(o.edited_at))}</div></div>` : ''}
      <div class="ocard-total">${(o.looks || []).map((x) => `<small>${esc(lookName(x))}: −${money(x.off)}</small>`).join('')}${o.discount ? `<small>${t('discount')} ${esc(o.promo_code || '')}: −${money(o.discount)}</small>` : ''}${money(o.total)}</div>
      ${o.paid && o.paid_total != null && o.status !== 'canceled' ? `<div class="ocard-gap">${t(o.total > o.paid_total ? 'needMore' : 'willReturn', money(Math.abs(o.total - o.paid_total)))}</div>` : ''}
      ${payBox(o)}${o.status === 'canceled' && o.canceled_by === 'unpaid' ? `<div class="pay-till off">${icon.clock}<span>${t('canceledUnpaid')}</span></div>` : ''}
      ${o.status === 'new' && !o.paid ? `<button class="link-btn ocard-cancel" data-act="order-cancel" data-id="${o.id}"${S.canceling === o.id ? ' disabled' : ''}>${t(S.canceling === o.id ? 'canceling' : 'cancelMine')}</button>` : ''}
      ${rate}
    </div>`;
}

function ordersHTML() {
  if (S.myOrders === null) return spinner();
  if (S.myOrders.error) return emptyBlock(icon.receipt, t('err'), S.myOrders.error, `<button class="btn" data-act="orders-reload">${t('retry')}</button>`);
  if (!S.myOrders.length) return emptyBlock(icon.receipt, t('noOrders'), t('noOrdersHint'));
  return S.myOrders.map(orderCard).join('');
}

V.profile = {
  html() {
    const u = TG.user();
    const contact = contactName();
    const name = u ? [u.first_name, u.last_name].filter(Boolean).join(' ') : '';
    let h = pageTitle(t('profile'));
    if (u) {
      h += `<div class="me"><div class="ava">${u.photo_url ? `<img src="${esc(u.photo_url)}" alt="">` : esc(initials(name) || '?')}</div>
        <div class="grow"><b>${esc(name)}</b><small>${u.username ? `@${esc(u.username)} · ` : ''}ID ${esc(u.id)}${S.role === 'manager' ? ` · ${t('roleManager')}` : ''}</small></div></div>`;
    } else if (!api.isDemo) {
      h += `<p class="pf-note">${t('openInTg')}</p>`;
    }
    const btns = [];
    if (S.admin) btns.push(`<button class="primary" data-act="admin">${icon.settings}${t('shopAdmin')}</button>`);
    if (contact) btns.push(`<button class="secondary" data-act="contact" data-v="${esc(contact)}">${icon.chat}${t('askQ')}</button>`);
    if (showroomOf(settings())) btns.push(`<button class="secondary" data-act="hall-map">${icon.pin}${t('howToGet')}</button>`);
    if (btns.length) h += `<div class="pf-actions">${btns.join('')}</div>`;
    if (!u && !api.isDemo) return h;
    if (S.news !== null) {
      h += `<div class="sec pf-news"><label class="tgl-row"><span><b>${t('newsLbl')}</b><small>${t('newsSub')}</small></span>
        <input type="checkbox" class="switch" data-act="news"${S.news ? ' checked' : ''}></label></div>`;
    }
    return `${h}<h2 class="sub-title">${t('myOrders')}</h2>${ordersHTML()}`;
  },
};
async function loadMyOrders() {
  if (!TG.user() && !api.isDemo) return;
  S.myOrders = null;
  try { S.myOrders = (await api.call('my_orders')).orders || []; } catch (e) { S.myOrders = { error: errText(e) }; }
  if (cur().name === 'profile') render();
}
// The buyer changes their mind before the shop has confirmed the order.
A['order-cancel'] = async (d) => {
  const id = Number(d.id);
  if (S.canceling || !(await TG.confirmBox(t('cancelMineConfirm', id), t('cancelYes'), t('cancelNo')))) return;
  S.canceling = id;
  render();
  try {
    const r = await api.call('cancel', { id });
    const o = Array.isArray(S.myOrders) && S.myOrders.find((x) => x.id === id);
    if (o) o.status = r.status;
    TG.haptic.ok();
    toast(t('canceledMine', id));
    loadCatalog().then(() => { if (cur().name === 'profile') render(); }).catch(() => {}); // the goods are back in stock
  } catch (e) {
    TG.haptic.err();
    toast(errText(e));
    if (['confirmed', 'paid_order', 'not_found'].includes(e.message)) loadMyOrders();
  }
  S.canceling = null;
  if (cur().name === 'profile') render();
};
A['orders-reload'] = () => { S.myOrders = null; render(); loadMyOrders(); };
A.news = async () => {
  const on = !S.news;
  S.news = on;
  TG.haptic.sel();
  render();
  try {
    if (on) await TG.ensureWriteAccess();
    S.news = (await api.call('news', { on, lang: lang() })).news;
  } catch (e) {
    S.news = !on;
    toast(errText(e));
  }
  render();
};
A['rate-star'] = (d) => {
  const id = Number(d.id);
  S.rate[id] = { ...(S.rate[id] || {}), n: Number(d.v) };
  TG.haptic.sel();
  render();
};
A['rate-send'] = async (d) => {
  const id = Number(d.id);
  const r = S.rate[id];
  if (!r?.n || r.busy) return;
  r.busy = true;
  render();
  try {
    const res = await api.call('rate', { id, rating: r.n, comment: r.text || '' });
    const o = Array.isArray(S.myOrders) && S.myOrders.find((x) => x.id === id);
    if (o) Object.assign(o, res);
    delete S.rate[id];
    TG.haptic.ok();
    toast(t('rateThanks'));
  } catch (e) {
    r.busy = false;
    TG.haptic.err();
    toast(errText(e));
    if (e.message === 'rated') loadMyOrders();
  }
  render();
};
A.contact = (d) => TG.openLink(`https://t.me/${d.v}`);

// ---------- events ----------
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = A[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el.dataset, el); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && S.sheet) closeSheet();
  if (e.key === 'Enter' && e.target.dataset?.bind === 'promoIn') { e.preventDefault(); A['promo-apply'](); }
  if (e.key === 'Enter' && e.target.dataset?.fprice) { e.preventDefault(); A['f-done'](); }
});

function setPath(obj, path, val) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = val;
}
const onInput = (e) => {
  const el = e.target;
  if (el.id === 'q') {
    S.q = el.value;
    document.getElementById('grid').innerHTML = gridHTML();
    return;
  }
  if (el.dataset.upload !== undefined && e.type === 'change') { A.upload?.(el); return; }
  if (el.dataset.receipt !== undefined) { if (e.type === 'change') A.receipt(el); return; }
  if (el.dataset.search !== undefined) { A.search?.(el); return; }
  if (el.dataset.stock !== undefined) { A.stockInput?.(el); return; }
  const path = el.dataset.bind;
  if (!path) return;
  setPath(S, path, el.type === 'checkbox' ? el.checked : el.value);
  if (el.closest('.field.bad')) el.closest('.field').classList.remove('bad');
  if (el.type === 'date') el.closest('.field.date')?.classList.toggle('none', !el.value);
  if (path.startsWith('form.') && S.bad) delete S.bad[path.slice(5)];
  if (path === 'form.consent') el.closest('.consent')?.classList.remove('bad');
  // A new date may close or open the time slots.
  if (path === 'form.date' && e.type === 'change') {
    if (!slotOpen(S.form.date, S.form.slot)) S.form.slot = openSlot(S.form.date);
    render();
    return;
  }
  if (el.dataset.live !== undefined) updateMain();
  A.bound?.(path, el, e);
};
// An empty date field shows words instead of the date until it is chosen. A class and not
// :focus-within, which WebKit does not match while the window is not the active one.
const dateOn = (e) => e.target.closest?.('.field.date')?.classList.toggle('on', e.type !== 'focusout');
for (const type of ['pointerdown', 'focusin', 'focusout']) root.addEventListener(type, dateOn);
// A mouse cannot swipe a row of buttons, so it drags the row; the click that ends a drag does not count.
let drag = null;
root.addEventListener('pointerdown', (e) => {
  const row = e.pointerType === 'mouse' && e.button === 0 ? e.target.closest?.('.chips, .rail') : null;
  drag = row && row.scrollWidth > row.clientWidth ? { row, x: e.clientX, from: row.scrollLeft, moved: false } : null;
});
window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!e.buttons) { drag = null; return; }
  const dx = e.clientX - drag.x;
  if (Math.abs(dx) > 5 && !drag.moved) { drag.moved = true; drag.row.style.scrollSnapType = 'none'; }
  if (drag.moved) drag.row.scrollLeft = drag.from - dx;
});
window.addEventListener('pointerup', () => {
  if (!drag) return;
  drag.row.style.scrollSnapType = '';
  setTimeout(() => { drag = null; });
});
root.addEventListener('click', (e) => { if (drag?.moved) { e.stopPropagation(); e.preventDefault(); } }, true);
root.addEventListener('input', onInput);
root.addEventListener('change', onInput);

// ---------- boot ----------
async function loadCatalog() {
  S.catalog = await api.loadCatalog();
}

const admin = installAdmin({
  S, V, A, render, go, back, reset, cur, toast, esc, errText, updateMain, spinner, emptyBlock, dateStr, itemsLine, openSheet, closeSheet,
  reloadCatalog: async () => { await loadCatalog(); },
});

async function boot() {
  S.loadErr = null;
  render();
  try {
    await loadCatalog();
  } catch (e) {
    S.loadErr = e;
    render();
    return;
  }
  document.title = settings().shop_name || t('shop');
  // Drop cart lines and favourites whose product no longer exists.
  S.cart = S.cart.filter((i) => prod(i.id));
  S.favs = S.favs.filter((id) => prod(id));
  localStorage.setItem(KEY.cart, JSON.stringify(S.cart)); // not a change by the buyer: no sync
  saveFavs();
  localStorage.removeItem('shop_cart_v1');
  localStorage.removeItem('shop_fav_v1');
  render();
  const sp = TG.startParam();
  if (/^p_\d+$/.test(sp) && S.stack.length === 1) {
    if (prod(sp.slice(2))?.visible) openProduct(sp.slice(2));
    else toast(t('noProduct'));
  }
  else if (sp === 'cart' && S.stack.length === 1) openTab('cart');
  else if (sp === 'my' && S.stack.length === 1) openTab('profile'); // from the bot: add a receipt to an order
  api.boughtTogether().then((bt) => { S.bt = bt; if (S.sheet) renderSheet(); }).catch(() => {});
  api.call('me', { lang: lang() }).then((r) => {
    S.admin = !!r.admin;
    S.role = r.role || (r.admin ? 'owner' : null);
    S.news = r.news ?? null;
    S.appLink = r.app_link || null;
    // Links from the team's Telegram messages: o_<id> opens the order, rs_<id> the stock of a product.
    if (S.admin && /^o_\d+$/.test(sp)) admin.openOrder(Number(sp.slice(2)));
    else if (S.admin && S.role === 'owner' && /^rs_\d+$/.test(sp)) admin.openStock(Number(sp.slice(3)));
    // From the morning summary: the orders, or the stock that is running out.
    else if (S.admin && S.role === 'owner' && sp === 'adm_stock') admin.openTab('stock', 'all');
    else if (S.admin && sp === 'adm') admin.openTab('orders');
    else if (cur().name === 'profile') render();
  }).catch(() => { /* outside Telegram or not an admin */ });
}

TG.init();
boot();
