// Storefront: four tabs (catalogue, favourites, cart, profile), a product sheet over them,
// and inner screens (checkout, terms, done, admin) that hide the tabs and use Telegram's main button.
import { t, lang, setLang, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';
import {
  deliveryCost, variantQty, sizesFor, colorsFor, available, photosFor, SLOTS, deliveryClock, slotOpen,
  paymentsFor, normalizePhone, LIMITS,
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
const KEY = { cart: `shop_cart_v2_${UID}`, favs: `shop_fav_v2_${UID}`, nonce: `shop_nonce_${UID}`, profile: `shop_profile_v2_${UID}` };

const S = {
  catalog: null,
  loadErr: null,
  cat: null,
  q: '',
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
const cover = (p) => photosFor(p, colorsFor(p)[0]?.hex ?? p.colors?.[0]?.hex)[0] || p.photos?.[0] || '';

// ---------- cart & favourites ----------
const saveCart = () => localStorage.setItem(KEY.cart, JSON.stringify(S.cart));
const saveFavs = () => localStorage.setItem(KEY.favs, JSON.stringify(S.favs));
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
  const nav = !onTabs() && !TG.hasNativeBack()
    ? `<div class="navbar"><button class="ibtn" data-act="back" aria-label="${t('back')}">${icon.back}</button><span class="nav-title">${esc(v.title ? v.title(r) : '')}</span></div>`
    : '';
  root.innerHTML = nav + (onTabs() ? topBar() : '') + v.html(r);
  renderTabs();
  syncChrome();
  if (y === undefined) { const c = root.querySelector('.chips'); if (c) c.scrollLeft = chipsX; }
  v.after?.(r);
  window.scrollTo(0, keepY);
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
function filtered() {
  let ps = S.catalog.products;
  if (S.cat === 'sale') ps = ps.filter((p) => p.old_price > p.price);
  else if (S.cat) ps = ps.filter((p) => p.category_id === S.cat);
  const q = S.q.trim().toLowerCase();
  if (q) ps = ps.filter((p) => [p.name_uz, p.name_ru, p.desc_uz, p.desc_ru].join(' ').toLowerCase().includes(q));
  return [...ps].sort((a, b) => Number(available(b)) - Number(available(a)));
}

const heartBtn = (id) => {
  const on = S.favs.includes(id);
  return `<button class="round heart" data-act="fav" data-id="${id}" aria-pressed="${on}" aria-label="${t(on ? 'favRemove' : 'favAdd')}">${on ? icon.heartOn : icon.heart}</button>`;
};

function card(p) {
  const off = discount(p);
  const name = L(p, 'name');
  const ok = available(p);
  const src = cover(p);
  const img = src ? `<img src="${esc(src)}" loading="lazy" alt="">` : `<div class="noimg">${icon.image}</div>`;
  const badge = off ? `<span class="badge sale">−${off}%</span>` : p.is_new ? `<span class="badge">${t('isNew')}</span>` : '';
  const shades = p.track_stock ? colorsFor(p) : p.colors || [];
  const tones = shades.length > 1
    ? `<div class="tones">${shades.slice(0, 6).map((c) => `<i style="background:${esc(c.hex)}" title="${esc(L(c, 'name'))}"></i>`).join('')}</div>`
    : '';
  return `<article class="card${ok ? '' : ' is-out'}">
    <div class="photo-wrap"><button class="photo" data-act="open" data-id="${p.id}" aria-label="${esc(name)}">${img}</button>${badge}${heartBtn(p.id)}</div>
    <button class="title" data-act="open" data-id="${p.id}"><span>${esc(name)}</span></button>
    ${tones}
    <div class="price-row">
      <div class="price">${money(p.price)}${off ? `<s>${fmt(p.old_price)}</s>` : ''}</div>
      ${ok
        ? `<button class="plus" data-act="quick" data-id="${p.id}" aria-label="${t('addCart')}">${icon.plus}</button>`
        : `<span class="out-sm">${t('out')}</span>`}
    </div>
  </article>`;
}

function gridHTML() {
  const ps = filtered();
  if (!ps.length) {
    return S.q || S.cat
      ? emptyBlock(icon.search, t('nothing'), t('nothingHint'))
      : emptyBlock(icon.bag, t('emptyShop'), t('emptyShopHint'));
  }
  return `<div class="grid">${ps.map(card).join('')}</div>`;
}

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
      const sk = Array.from({ length: 4 }, () => '<div><div class="skel" style="aspect-ratio:.89"></div><div class="skel" style="height:14px;margin-top:10px;width:80%"></div><div class="skel" style="height:14px;margin-top:8px;width:50%"></div></div>').join('');
      return `<div class="skel" style="margin:0 var(--pad);height:200px"></div><div class="skel" style="margin:18px var(--pad);height:47px"></div><div class="grid">${sk}</div>`;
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

A.quick = (d) => {
  const p = prod(d.id);
  if (!available(p)) return;
  const colors = p.track_stock ? colorsFor(p) : p.colors || [];
  const hex = colors[0]?.hex ?? null;
  const sizes = sizesFor(p, hex);
  if (colors.length > 1 || sizes.length > 1 || (p.sizes?.length && !sizes.length)) { openProduct(p.id); return; }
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
    return pageTitle(t('favs')) + `<div class="grid">${ps.map(card).join('')}</div>`;
  },
};

// ---------- product sheet ----------
function galleryIndex() {
  const g = sheetEl.querySelector('.gal');
  return g ? Math.round(g.scrollLeft / Math.max(1, g.clientWidth)) : 0;
}

function sheetHTML(p, descOpen) {
  const sel = S.sel;
  const photos = photosFor(p, sel.color);
  const shown = photos.length ? photos : [null];
  const off = discount(p);
  const col = colorOf(p, sel.color);
  const s = settings();
  const colors = p.track_stock ? colorsFor(p) : p.colors || [];
  const sizes = sizesFor(p, sel.color);
  const ok = available(p) && (!p.colors?.length || colors.some((c) => c.hex === sel.color));
  const needSize = p.sizes?.length && !sel.size;
  const left = needSize ? null : variantQty(p, sel.color, sel.size);
  let btn;
  if (!ok) btn = `<button class="primary" disabled>${t('out')}</button>`;
  else if (sel.added) btn = `<button class="primary" data-act="sheet-cart">${t('goCart')} · ${cartCount()}</button>`;
  else if (needSize) btn = `<button class="primary dim" data-act="sheet-add">${t('chooseSize')}</button>`;
  else btn = `<button class="primary" data-act="sheet-add">${t('toCart')} · ${sel.size ? esc(sel.size) : money(p.price)}</button>`;
  const note = !ok || !p.track_stock ? '' : left === null ? t('sizesInStock') : left <= 2 ? t('leftN', left) : t('inStockN', left);
  const facts = [];
  if (s.delivery_price) facts.push(t('deliveryFact', money(s.delivery_price)) + (s.free_from ? `. ${t('freeFromFact', money(s.free_from))}` : ''));
  if (s.pickup_address) facts.push(`${t('pickupFact')}: ${esc(s.pickup_address)}`);
  return `
    <div class="gal-wrap">
      <div class="gal">${shown.map((u) => (u ? `<img src="${esc(u)}" alt="">` : `<div class="noimg-big">${icon.image}</div>`)).join('')}</div>
      ${shown.length > 1 ? `<div class="dots">${shown.map((_, i) => `<i class="${i === (sel.photo || 0) ? 'on' : ''}"></i>`).join('')}</div>` : ''}
      ${off ? `<span class="badge sale">−${off}%</span>` : p.is_new ? `<span class="badge">${t('isNew')}</span>` : ''}
      <button class="round close" data-act="sheet-close" aria-label="${t('close')}">${icon.x}</button>
    </div>
    <div class="ph-head">
      <h2>${esc(L(p, 'name'))}</h2>
      <div class="unit">${money(p.price)}${off ? `<s>${fmt(p.old_price)}</s>` : ''}</div>
    </div>
    ${ok ? '' : `<span class="p-out">${t('out')}</span>`}
    ${colors.length ? `
      <div class="legend">${t('color')} · <span>${esc(L(col, 'name'))}</span></div>
      <div class="swatches">${colors.map((c) => {
        const on = c.hex === sel.color;
        return `<button class="swatch" style="--tone:${esc(c.hex)}" data-act="color" data-hex="${esc(c.hex)}" aria-pressed="${on}" aria-label="${esc(L(c, 'name'))}"><span>${on ? icon.check : ''}</span></button>`;
      }).join('')}</div>` : ''}
    ${p.sizes?.length && ok ? `
      <div class="legend">${t('size')}</div>
      <div class="sizes">${sizes.map((z) => `<button class="size${z === sel.size ? ' on' : ''}" data-act="size" data-v="${esc(z)}" aria-pressed="${z === sel.size}">${esc(z)}</button>`).join('')}</div>` : ''}
    ${note ? `<div class="stock-note${left !== null && left <= 2 ? ' low' : ''}" aria-live="polite">${esc(note)}</div>` : ''}
    ${btn}
    ${facts.length ? `<div class="facts">${facts.join('<br>')}</div>` : ''}
    ${L(p, 'desc') ? `<details class="desc"${descOpen ? ' open' : ''}><summary>${t('descr')}</summary><p>${esc(L(p, 'desc'))}</p></details>` : ''}`;
}

function renderSheet() {
  const p = prod(S.sheet?.id);
  if (!p) { closeSheet(); return; }
  const old = sheetEl.querySelector('.sheet');
  const top = old?.scrollTop || 0;
  const descOpen = old?.querySelector('.desc')?.open;
  sheetEl.innerHTML = `<div class="backdrop" data-act="sheet-close"></div>
    <div class="sheet${S.sheet.fresh ? ' enter' : ''}" role="dialog" aria-modal="true" aria-label="${esc(L(p, 'name'))}">${sheetHTML(p, descOpen)}</div>`;
  S.sheet.fresh = false;
  sheetEl.hidden = false;
  document.body.classList.add('sheet-open');
  sheetEl.querySelector('.sheet').scrollTop = top;
  const g = sheetEl.querySelector('.gal');
  if (S.sel.photo) g.scrollLeft = S.sel.photo * g.clientWidth;
  const dots = sheetEl.querySelectorAll('.dots i');
  g.addEventListener('scroll', () => {
    const i = galleryIndex();
    dots.forEach((dot, k) => dot.classList.toggle('on', k === i));
  }, { passive: true });
}

function openProduct(id) {
  const p = prod(id);
  if (!p) return;
  const hex = (p.track_stock ? colorsFor(p) : p.colors || [])[0]?.hex ?? p.colors?.[0]?.hex ?? null;
  const sizes = sizesFor(p, hex);
  S.sel = { color: hex, size: sizes.length === 1 && p.sizes?.length ? sizes[0] : null, added: false, photo: 0 };
  S.sheet = { id: p.id, fresh: true };
  renderSheet();
  syncChrome();
}
function closeSheet(quiet) {
  if (!S.sheet) return;
  S.sheet = null;
  sheetEl.hidden = true;
  sheetEl.innerHTML = '';
  document.body.classList.remove('sheet-open');
  if (quiet) return;
  if (cur().name === 'cart') render(); else renderTabs();
  syncChrome();
}

A.open = (d) => { TG.haptic.tap(); openProduct(d.id); };
A['sheet-close'] = () => closeSheet();
A['sheet-cart'] = () => openTab('cart');
A['sheet-add'] = () => addToCart(prod(S.sheet?.id));
A.color = (d) => {
  const p = prod(S.sheet.id);
  S.sel.color = d.hex;
  S.sel.added = false;
  S.sel.photo = 0;
  const sizes = sizesFor(p, d.hex);
  if (S.sel.size && !sizes.includes(S.sel.size)) S.sel.size = null;
  if (!S.sel.size && sizes.length === 1 && p.sizes?.length) S.sel.size = sizes[0];
  TG.haptic.sel();
  renderSheet();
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

// ---------- cart ----------
V.cart = {
  html() {
    if (!S.catalog) return pageTitle(t('cart')) + spinner();
    const lines = cartLines();
    if (!lines.length) {
      return pageTitle(t('cart')) + emptyBlock(icon.bag, t('cartEmpty'), t('cartEmptyHint'), `<button class="secondary" data-act="home">${t('catalog')}</button>`);
    }
    const s = settings();
    const sub = subtotal();
    const ff = Number(s.free_from) || 0;
    const rows = lines.map((l) => {
      const c = colorOf(l.p, l.color);
      const meta = [c && L(c, 'name'), l.size].filter(Boolean).join(' · ');
      const ph = l.p ? photosFor(l.p, l.color)[0] || '' : '';
      const short = !l.ok && l.left > 0;
      return `<div class="cl">
        <button class="thumb" data-act="open" data-id="${l.id}" aria-label="${esc(l.p ? L(l.p, 'name') : '')}">${ph ? `<img src="${esc(ph)}" alt="">` : ''}</button>
        <div class="grow">
          <div class="cl-name">${esc(l.p ? L(l.p, 'name') : '—')}</div>
          ${meta ? `<div class="cl-meta">${esc(meta)}</div>` : ''}
          ${l.ok
            ? `<div class="cl-sum">${money(l.sum)}</div>${l.p.track_stock && l.left <= 2 ? `<div class="cl-left">${t('leftN', l.left)}</div>` : ''}`
            : `<div class="cl-na">${short ? t('onlyLeft', l.left) : t('unavailable')}</div>
               ${short ? `<button class="link-btn" data-act="keep" data-key="${esc(l.key)}" data-v="${l.left}">${t('keepN', l.left)}</button> · ` : ''}<button class="link-btn" data-act="rm" data-key="${esc(l.key)}">${t('remove')}</button>`}
        </div>
        ${l.ok ? `<div class="qty"><button data-act="qty" data-key="${esc(l.key)}" data-d="-1" aria-label="${l.qty > 1 ? t('less') : t('remove')}">−</button><span>${l.qty}</span><button data-act="qty" data-key="${esc(l.key)}" data-d="1" aria-label="${t('more')}"${l.qty >= Math.min(LIMITS.qty, l.left) ? ' disabled' : ''}>+</button></div>` : ''}
      </div>`;
    }).join('');
    const free = ff && s.delivery_price
      ? `<div class="freebar"><p>${sub >= ff ? t('freeReached') : t('leftForFree', money(ff - sub))}</p><div class="bar"><i style="width:${Math.min(100, Math.round((sub / ff) * 100))}%"></i></div></div>`
      : `<p>${s.delivery_price ? t('cartHint') : t('freeReached')}</p>`;
    const blocked = lines.some((l) => !l.ok);
    return `${pageTitle(t('cart'))}${rows}
      <div class="cart-total"><div class="jami">${t('total')} · ${money(sub)}</div>${free}</div>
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
  S.form = {
    name: f.name || saved.name || [u?.first_name, u?.last_name].filter(Boolean).join(' '),
    phone: f.phone || saved.phone || '',
    address: f.address || saved.address || '',
    comment: f.comment || '',
    delivery: f.delivery === 'pickup' && s.pickup_address ? 'pickup' : 'courier',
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

V.checkout = {
  title: () => t('checkout'),
  html() {
    const f = S.form;
    const s = settings();
    const sub = subtotal();
    const del = deliveryCost(s, f.delivery, sub);
    const courierPrice = deliveryCost(s, 'courier', sub);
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
      <div class="sec" role="radiogroup">
        ${opt('delivery', 'courier', f.delivery === 'courier', t('courier'), courierPrice ? money(courierPrice) : t('free'))}
        ${s.pickup_address ? opt('delivery', 'pickup', f.delivery === 'pickup', t('pickup'), `${s.pickup_address} · ${t('free')}`) : ''}
      </div>
      ${f.delivery === 'courier' ? `<div class="sec" style="margin-top:12px">
        <label class="field${bad.address ? ' bad' : ''}"><span>${f.location ? t('addressOptional') : t('address')}</span><textarea rows="2" data-bind="form.address" placeholder="${t('addressPh')}" autocomplete="street-address" maxlength="300">${esc(f.address)}</textarea></label>
        ${geo}
      </div>` : ''}
      <div class="sec-h">${f.delivery === 'pickup' ? t('whenPickup') : t('when')}</div>
      <div class="sec${bad.slot ? ' bad-sec' : ''}">
        <label class="field"><span>${t('date')}</span><input class="in" type="date" data-bind="form.date" value="${esc(f.date)}" min="${minDate}" max="${clock.last}"></label>
        <div role="radiogroup">${SLOTS.map((x, i) => {
          const open = slotOpen(f.date, x, clock);
          return opt('slot', x, f.slot === x && open, x, open ? t(`slot${i}`) : t('slotPast'), open ? '' : ' disabled');
        }).join('')}</div>
      </div>
      <div class="sec-f">${t('whenHint')}</div>
      <div class="sec-h">${t('contactWay')}</div>
      <div class="sec" role="radiogroup">
        ${opt('contact', 'phone', f.contact !== 'telegram', t('byPhone'), t('byPhoneSub'))}
        ${opt('contact', 'telegram', f.contact === 'telegram', t('byTg'), t('byTgSub'))}
      </div>
      <div class="sec-h">${t('payment')}</div>
      <div class="sec" role="radiogroup">
        ${paymentsFor(s).map((m) => opt('payment', m, f.payment === m, t(m === 'cash' ? 'cash' : m === 'card' ? 'card' : m), payNote[m])).join('')}
      </div>
      <div class="sec-h">${t('comment')}</div>
      <div class="sec">
        <label class="field"><textarea rows="2" data-bind="form.comment" placeholder="${t('commentPh')}" maxlength="500" aria-label="${t('comment')}">${esc(f.comment)}</textarea></label>
      </div>
      <div class="sec-h">${t('yourOrder')}</div>
      <div class="sec"><div style="padding:12px 14px">
        <div class="sum-row"><span>${t('goods')} · ${cartCount()}</span><span>${money(sub)}</span></div>
        <div class="sum-row"><span>${t('delivery')}</span><span>${del ? money(del) : t('free')}</span></div>
        <div class="sum-row total"><span>${t('total')}</span><span>${money(sub + del)}</span></div>
      </div></div>
      <label class="consent${bad.consent ? ' bad' : ''}"><input type="checkbox" data-bind="form.consent"${f.consent ? ' checked' : ''}>
        <span>${t('consent')} · <button class="link-btn" data-act="terms">${t('terms')}</button></span></label>`;
  },
  main() {
    const total = subtotal() + deliveryCost(settings(), S.form.delivery, subtotal());
    return { text: `${t('order')} · ${money(total)}`, onClick: submitOrder, progress: S.sending };
  },
};

A.setf = (d, el) => {
  if (el.disabled) return;
  S.form[d.k] = d.v;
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
      <div class="terms">${t('termsBody', s.shop_name || t('shop'), s.seller_info || '', shown).map((x) => `<p>${esc(x)}</p>`).join('')}</div>`;
  },
};

async function submitOrder() {
  if (S.sending) return;
  const f = S.form;
  const phone = normalizePhone(f.phone);
  const bad = {
    name: !f.name.trim(),
    phone: !phone,
    address: f.delivery === 'courier' && f.address.trim().length < 3 && !f.location,
    slot: !slotOpen(f.date, f.slot),
    consent: !f.consent,
  };
  const first = ['name', 'phone', 'address', 'slot', 'consent'].find((k) => bad[k]);
  if (first) {
    S.bad = bad;
    TG.haptic.err();
    render();
    toast(t({ name: 'needName', phone: 'needPhone', address: 'needAddress', slot: 'needSlot', consent: 'needConsent' }[first]));
    root.querySelector('.bad, .bad-sec')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  S.bad = {};
  f.phone = phone;
  localStorage.setItem(KEY.profile, JSON.stringify({ name: f.name.trim(), phone, address: f.address.trim(), contact: f.contact, consent: true }));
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
      lang: lang(),
      nonce,
      customer: {
        name: f.name, phone, delivery: f.delivery, address: f.address, comment: f.comment, payment: f.payment,
        date: f.date, slot: f.slot, contact: f.contact, location: f.delivery === 'courier' ? f.location : null,
      },
    });
    S.lastOrder = { ...res, payment: f.payment, date: f.date, slot: f.slot };
    S.cart = [];
    saveCart();
    dropNonce();
    S.form.comment = '';
    S.form.location = null;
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
    if (e.message === 'unavailable' || e.message === 'stale') {
      dropNonce();
      S.catalog = await api.loadCatalog().catch(() => S.catalog);
      S.stack = [{ name: 'cart' }];
      render(0);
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
          <p class="muted sm">${t('payHint')}</p></div>`
      : o.payment === 'click' || o.payment === 'payme'
        ? `<div class="paycard"><div class="muted sm">${t(`pay_${o.payment}`)}</div><p class="muted sm">${t('agreeDone')}</p></div>`
        : '';
    return `<div class="done"><div class="done-ic">${icon.check}</div>
      <h2>${t('thanks')}</h2>
      <p class="muted">${t('orderNo', o.id)} · ${money(o.total)}</p>
      ${o.date ? `<p class="muted">${t('deliveryWhen')}: ${esc(dmy(o.date))} · ${esc(o.slot)}</p>` : ''}
      <p class="muted">${t('thanksHint')}</p>${card}
      <button class="secondary" data-act="tab" data-v="profile">${t('myOrders')}</button></div>`;
  },
  main: () => ({ text: t('backShop'), onClick: () => openTab('home') }),
};
A.copy = async (d) => { if (await TG.copyText(d.v)) { TG.haptic.ok(); toast(t('copied')); } };

// ---------- profile & my orders ----------
const itemsLine = (o) => o.items.map((i) => `${L(i, 'name')}${i.size ? ` (${i.size})` : ''} × ${i.qty}`).join(', ');
const dateStr = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const two = (n) => String(n).padStart(2, '0');
  return `${two(d.getDate())}.${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

function orderCard(o) {
  const items = o.items.map((i) => {
    const meta = [i.color && L(i.color, 'name'), i.size].filter(Boolean).join(' · ');
    return `<div>${esc(L(i, 'name'))}${meta ? ` · ${esc(meta)}` : ''} × ${i.qty}</div>`;
  }).join('');
  const rows = [
    o.delivery_date ? `🗓 ${esc(dmy(o.delivery_date))} · ${esc(o.delivery_slot)}` : '',
    o.delivery === 'pickup' ? `🏬 ${t('pickup')}` : o.address ? `🚚 ${esc(o.address)}` : '',
    o.payment ? `💳 ${t(`pay_${o.payment}`)}` : '',
  ].filter(Boolean).map((x) => `<div>${x}</div>`).join('');
  const courier = o.status === 'shipping' && o.courier
    ? `<div class="courier-box"><div><small>${t('courierLbl')}</small><b>${esc(o.courier.name)}</b></div><a class="btn ghost" href="tel:${esc(o.courier.phone)}">${icon.phone}${esc(o.courier.phone)}</a></div>`
    : '';
  return `<div class="ocard">
      <div class="ocard-top"><b>${t('orderNo', o.id)}</b><span class="pill st-${o.status}">${t(`st_${o.status}`)}</span></div>
      <div class="ocard-items">${esc(dateStr(o.created_at))}${o.status !== 'canceled' ? ` · <span class="paid-tag${o.paid ? ' on' : ''}">${t(o.paid ? 'paid' : 'unpaid')}</span>` : ''}</div>
      <div class="ocard-lines">${items}</div>
      ${rows ? `<div class="ocard-meta">${rows}</div>` : ''}
      ${courier}
      <div class="ocard-total">${money(o.total)}</div>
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
    const s = settings();
    const contact = String(s.contact || '').trim().replace(/^@/, '').replace(/^https?:\/\/t\.me\//, '');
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
    if (btns.length) h += `<div class="pf-actions">${btns.join('')}</div>`;
    if (!u && !api.isDemo) return h;
    return `${h}<h2 class="sub-title">${t('myOrders')}</h2>${ordersHTML()}`;
  },
};
async function loadMyOrders() {
  if (!TG.user() && !api.isDemo) return;
  S.myOrders = null;
  try { S.myOrders = (await api.call('my_orders')).orders || []; } catch (e) { S.myOrders = { error: errText(e) }; }
  if (cur().name === 'profile') render();
}
A['orders-reload'] = () => { S.myOrders = null; render(); loadMyOrders(); };
A.contact = (d) => TG.openLink(`https://t.me/${d.v}`);

// ---------- events ----------
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = A[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el.dataset, el); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.sheet) closeSheet(); });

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
  if (el.dataset.search !== undefined) { A.search?.(el); return; }
  if (el.dataset.stock !== undefined) { A.stockInput?.(el); return; }
  const path = el.dataset.bind;
  if (!path) return;
  setPath(S, path, el.type === 'checkbox' ? el.checked : el.value);
  if (el.closest('.field.bad')) el.closest('.field').classList.remove('bad');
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
root.addEventListener('input', onInput);
root.addEventListener('change', onInput);

// ---------- boot ----------
async function loadCatalog() {
  S.catalog = await api.loadCatalog();
}

const admin = installAdmin({
  S, V, A, render, go, back, reset, cur, toast, esc, errText, updateMain, spinner, emptyBlock, dateStr, itemsLine,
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
  saveCart();
  saveFavs();
  localStorage.removeItem('shop_cart_v1');
  localStorage.removeItem('shop_fav_v1');
  render();
  const sp = TG.startParam();
  if (/^p_\d+$/.test(sp) && prod(sp.slice(2)) && S.stack.length === 1) openProduct(sp.slice(2));
  api.call('me').then((r) => {
    S.admin = !!r.admin;
    S.role = r.role || (r.admin ? 'owner' : null);
    // Links from the team's Telegram messages: o_<id> opens the order, rs_<id> the stock of a product.
    if (S.admin && /^o_\d+$/.test(sp)) admin.openOrder(Number(sp.slice(2)));
    else if (S.admin && S.role === 'owner' && /^rs_\d+$/.test(sp)) admin.openStock(Number(sp.slice(3)));
    else if (cur().name === 'profile') render();
  }).catch(() => { /* outside Telegram or not an admin */ });
}

TG.init();
boot();
