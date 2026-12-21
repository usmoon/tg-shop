// Storefront: four tabs (catalogue, favourites, cart, profile), a product sheet over them,
// and inner screens (checkout, done, admin) that hide the tabs and use Telegram's main button.
import { t, lang, setLang, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';
import { deliveryCost } from './shared.js';
import { installAdmin } from './admin.js';
import { CONFIG } from './config.js';

const root = document.getElementById('app');
const tabsEl = document.getElementById('tabs');
const sheetEl = document.getElementById('sheet');
const V = {}; // views
const A = {}; // click actions (data-act)

const S = {
  catalog: null,
  loadErr: null,
  cat: null,
  q: '',
  cart: readJSON('shop_cart_v1', []),
  favs: readJSON('shop_fav_v1', []),
  stack: [{ name: 'home' }],
  homeY: 0,
  admin: false,
  sheet: null, // { id, fresh } while the product sheet is open
  sel: {},
  form: {},
  sending: false,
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
  toastTimer = setTimeout(() => el.classList.remove('show'), 2000);
}

function errText(e) {
  const m = String(e?.message || e);
  if (m === 'auth') return TG.inTg ? t('sessionOld') : t('openInTg');
  if (m === 'forbidden') return t('noAccess');
  if (m === 'unavailable') return t('soldOut');
  if (m === 'too_many') return t('tooMany');
  if (m === 'name') return t('needName');
  if (m === 'phone') return t('needPhone');
  if (m === 'address') return t('needAddress');
  if (m === 'no_channel') return t('needChannel');
  if (m === 'demo_post') return t('demoPost');
  if (e instanceof TypeError) return t('errNet');
  return `${t('err')}: ${m}`;
}

const prod = (id) => S.catalog?.products.find((p) => p.id === Number(id));
const settings = () => S.catalog?.settings || {};
const colorOf = (p, hex) => p?.colors?.find((c) => c.hex === hex);
const discount = (p) => (p.old_price > p.price ? Math.round((1 - p.price / p.old_price) * 100) : 0);

// ---------- cart & favourites ----------
const saveCart = () => localStorage.setItem('shop_cart_v1', JSON.stringify(S.cart));
const saveFavs = () => localStorage.setItem('shop_fav_v1', JSON.stringify(S.favs));
function cartLines() {
  return S.cart.map((it) => {
    const p = prod(it.id);
    const ok = !!p && p.in_stock && (!p.sizes?.length || p.sizes.includes(it.size));
    return { ...it, p, ok, sum: ok ? p.price * it.qty : 0 };
  });
}
const cartCount = () => cartLines().reduce((a, l) => a + (l.ok ? l.qty : 0), 0);
const subtotal = () => cartLines().reduce((a, l) => a + l.sum, 0);

function putInCart(p, size, color) {
  const key = [p.id, size || '', color || ''].join('|');
  const ex = S.cart.find((i) => i.key === key);
  if (ex) ex.qty = Math.min(99, ex.qty + 1);
  else S.cart.push({ key, id: p.id, size, color, qty: 1 });
  saveCart();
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
  return [...ps].sort((a, b) => Number(b.in_stock) - Number(a.in_stock));
}

const heartBtn = (id) => {
  const on = S.favs.includes(id);
  return `<button class="round heart" data-act="fav" data-id="${id}" aria-pressed="${on}" aria-label="${t(on ? 'favRemove' : 'favAdd')}">${on ? icon.heartOn : icon.heart}</button>`;
};

function card(p) {
  const off = discount(p);
  const name = L(p, 'name');
  const img = p.photos?.[0]
    ? `<img src="${esc(p.photos[0])}" loading="lazy" alt="">`
    : `<div class="noimg">${icon.image}</div>`;
  const badge = off ? `<span class="badge sale">−${off}%</span>` : p.is_new ? `<span class="badge">${t('isNew')}</span>` : '';
  const tones = p.colors?.length > 1
    ? `<div class="tones">${p.colors.slice(0, 6).map((c) => `<i style="background:${esc(c.hex)}" title="${esc(L(c, 'name'))}"></i>`).join('')}</div>`
    : '';
  return `<article class="card${p.in_stock ? '' : ' is-out'}">
    <div class="photo-wrap"><button class="photo" data-act="open" data-id="${p.id}" aria-label="${esc(name)}">${img}</button>${badge}${heartBtn(p.id)}</div>
    <button class="title" data-act="open" data-id="${p.id}"><span>${esc(name)}</span></button>
    ${tones}
    <div class="price-row">
      <div class="price">${money(p.price)}${off ? `<s>${fmt(p.old_price)}</s>` : ''}</div>
      ${p.in_stock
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
  const withPhoto = all.filter((p) => p.in_stock && p.photos?.length);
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
  const img = first?.photos[0] || '';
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
  if (!p?.in_stock) return;
  if (p.sizes?.length > 1 || p.colors?.length > 1) { openProduct(p.id); return; }
  putInCart(p, p.sizes?.[0] ?? null, p.colors?.[0]?.hex ?? null);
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
// Photo i belongs to colour i when there is exactly one photo per colour.
const photoPerColor = (p) => p.colors?.length > 1 && p.photos?.length === p.colors.length;
const photoFor = (p, hex) => {
  const i = photoPerColor(p) ? p.colors.findIndex((c) => c.hex === hex) : 0;
  return p?.photos?.[Math.max(0, i)] || '';
};
function galleryIndex() {
  const g = sheetEl.querySelector('.gal');
  return g ? Math.round(g.scrollLeft / Math.max(1, g.clientWidth)) : 0;
}

function sheetHTML(p, descOpen) {
  const sel = S.sel;
  const photos = p.photos?.length ? p.photos : [null];
  const off = discount(p);
  const col = colorOf(p, sel.color);
  const s = settings();
  const needSize = p.sizes?.length && !sel.size;
  let btn;
  if (!p.in_stock) btn = `<button class="primary" disabled>${t('out')}</button>`;
  else if (sel.added) btn = `<button class="primary" data-act="sheet-cart">${t('goCart')} · ${cartCount()}</button>`;
  else if (needSize) btn = `<button class="primary dim" data-act="sheet-add">${t('chooseSize')}</button>`;
  else btn = `<button class="primary" data-act="sheet-add">${t('toCart')} · ${sel.size ? esc(sel.size) : money(p.price)}</button>`;
  const facts = [];
  if (s.delivery_price) facts.push(t('deliveryFact', money(s.delivery_price)) + (s.free_from ? `. ${t('freeFromFact', money(s.free_from))}` : ''));
  if (s.pickup_address) facts.push(`${t('pickupFact')}: ${esc(s.pickup_address)}`);
  return `
    <div class="gal-wrap">
      <div class="gal">${photos.map((u) => (u ? `<img src="${esc(u)}" alt="">` : `<div class="noimg-big">${icon.image}</div>`)).join('')}</div>
      ${photos.length > 1 ? `<div class="dots">${photos.map((_, i) => `<i class="${i === (sel.photo || 0) ? 'on' : ''}"></i>`).join('')}</div>` : ''}
      ${off ? `<span class="badge sale">−${off}%</span>` : p.is_new ? `<span class="badge">${t('isNew')}</span>` : ''}
      <button class="round close" data-act="sheet-close" aria-label="${t('close')}">${icon.x}</button>
    </div>
    <div class="ph-head">
      <h2>${esc(L(p, 'name'))}</h2>
      <div class="unit">${money(p.price)}${off ? `<s>${fmt(p.old_price)}</s>` : ''}</div>
    </div>
    ${p.in_stock ? '' : `<span class="p-out">${t('out')}</span>`}
    ${p.colors?.length ? `
      <div class="legend">${t('color')} · <span>${esc(L(col, 'name'))}</span></div>
      <div class="swatches">${p.colors.map((c) => {
        const on = c.hex === sel.color;
        return `<button class="swatch" style="--tone:${esc(c.hex)}" data-act="color" data-hex="${esc(c.hex)}" aria-pressed="${on}" aria-label="${esc(L(c, 'name'))}"><span>${on ? icon.check : ''}</span></button>`;
      }).join('')}</div>` : ''}
    ${p.sizes?.length ? `
      <div class="legend">${t('size')}</div>
      <div class="sizes">${p.sizes.map((z) => `<button class="size${z === sel.size ? ' on' : ''}" data-act="size" data-v="${esc(z)}" aria-pressed="${z === sel.size}">${esc(z)}</button>`).join('')}</div>` : ''}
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
  S.sel = {
    color: p.colors?.[0]?.hex ?? null,
    size: p.sizes?.length === 1 ? p.sizes[0] : null,
    added: false,
    photo: 0,
  };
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
  S.sel.photo = photoPerColor(p) ? p.colors.findIndex((c) => c.hex === d.hex) : galleryIndex();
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
  if (!p?.in_stock) return;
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
  putInCart(p, S.sel.size, S.sel.color);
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
      const ph = l.p ? photoFor(l.p, l.color) : '';
      return `<div class="cl">
        <button class="thumb" data-act="open" data-id="${l.id}" aria-label="${esc(l.p ? L(l.p, 'name') : '')}">${ph ? `<img src="${esc(ph)}" alt="">` : ''}</button>
        <div class="grow">
          <div class="cl-name">${esc(l.p ? L(l.p, 'name') : '—')}</div>
          ${meta ? `<div class="cl-meta">${esc(meta)}</div>` : ''}
          ${l.ok
            ? `<div class="cl-sum">${money(l.sum)}</div>`
            : `<div class="cl-na">${t('unavailable')}</div><button class="link-btn" data-act="rm" data-key="${esc(l.key)}">${t('remove')}</button>`}
        </div>
        ${l.ok ? `<div class="qty"><button data-act="qty" data-key="${esc(l.key)}" data-d="-1" aria-label="${l.qty > 1 ? t('less') : t('remove')}">−</button><span>${l.qty}</span><button data-act="qty" data-key="${esc(l.key)}" data-d="1" aria-label="${t('more')}">+</button></div>` : ''}
      </div>`;
    }).join('');
    const free = ff && s.delivery_price
      ? `<div class="freebar"><p>${sub >= ff ? t('freeReached') : t('leftForFree', money(ff - sub))}</p><div class="bar"><i style="width:${Math.min(100, Math.round((sub / ff) * 100))}%"></i></div></div>`
      : `<p>${s.delivery_price ? t('cartHint') : t('freeReached')}</p>`;
    return `${pageTitle(t('cart'))}${rows}
      <div class="cart-total"><div class="jami">${t('total')} · ${money(sub)}</div>${free}</div>
      <div class="cart-actions"><button class="primary" data-act="checkout"${cartCount() ? '' : ' disabled'}>${t('checkout')}</button></div>`;
  },
};

A.qty = (d) => {
  const it = S.cart.find((i) => i.key === d.key);
  if (!it) return;
  it.qty = Math.max(0, Math.min(99, it.qty + Number(d.d)));
  if (!it.qty) S.cart = S.cart.filter((i) => i !== it);
  saveCart();
  TG.haptic.sel();
  render();
};
A.rm = (d) => {
  S.cart = S.cart.filter((i) => i.key !== d.key);
  saveCart();
  TG.haptic.tap();
  render();
};
A.checkout = () => { if (cartCount()) startCheckout(); };

// ---------- checkout ----------
function startCheckout() {
  const saved = readJSON('shop_profile_v1', {});
  const u = TG.user();
  const s = settings();
  S.form = {
    name: S.form.name || saved.name || [u?.first_name, u?.last_name].filter(Boolean).join(' '),
    phone: S.form.phone || saved.phone || '',
    address: S.form.address || saved.address || '',
    comment: S.form.comment || '',
    delivery: S.form.delivery === 'pickup' && s.pickup_address ? 'pickup' : 'courier',
    payment: S.form.payment === 'card' && s.card_number ? 'card' : 'cash',
  };
  go('checkout');
}

const opt = (key, val, on, title, sub, ic = '') =>
  `<button class="opt${on ? ' on' : ''}" data-act="setf" data-k="${key}" data-v="${val}" role="radio" aria-checked="${on}">
    ${ic}<div class="o-main"><div>${esc(title)}</div>${sub ? `<div class="o-sub">${esc(sub)}</div>` : ''}</div>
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
        <label class="field${bad.address ? ' bad' : ''}"><span>${t('address')}</span><textarea rows="2" data-bind="form.address" placeholder="${t('addressPh')}" autocomplete="street-address" maxlength="300">${esc(f.address)}</textarea></label>
      </div>` : ''}
      <div class="sec-h">${t('payment')}</div>
      <div class="sec" role="radiogroup">
        ${opt('payment', 'cash', f.payment === 'cash', t('cash'), t('cashSub'))}
        ${s.card_number ? opt('payment', 'card', f.payment === 'card', t('card'), t('cardSub')) : ''}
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
      </div></div>`;
  },
  main() {
    const total = subtotal() + deliveryCost(settings(), S.form.delivery, subtotal());
    return { text: `${t('order')} · ${money(total)}`, onClick: submitOrder, progress: S.sending };
  },
};

A.setf = (d) => { S.form[d.k] = d.v; TG.haptic.sel(); render(); };
A['share-phone'] = async () => {
  const ph = await TG.requestPhone();
  if (ph) { S.form.phone = ph.startsWith('+') ? ph : `+${ph}`; render(); }
};

async function submitOrder() {
  if (S.sending) return;
  const f = S.form;
  const bad = {
    name: !f.name.trim(),
    phone: f.phone.replace(/\D/g, '').length < 9,
    address: f.delivery === 'courier' && !f.address.trim(),
  };
  if (bad.name || bad.phone || bad.address) {
    S.bad = bad;
    TG.haptic.err();
    render();
    toast(bad.name ? t('needName') : bad.phone ? t('needPhone') : t('needAddress'));
    return;
  }
  S.bad = {};
  localStorage.setItem('shop_profile_v1', JSON.stringify({ name: f.name.trim(), phone: f.phone.trim(), address: f.address.trim() }));
  S.sending = true;
  updateMain();
  try {
    await TG.ensureWriteAccess();
    const items = cartLines().filter((l) => l.ok).map((l) => ({ id: l.id, size: l.size, color: l.color, qty: l.qty }));
    const res = await api.call('order', {
      items,
      lang: lang(),
      customer: { name: f.name, phone: f.phone, delivery: f.delivery, address: f.address, comment: f.comment, payment: f.payment },
    });
    S.lastOrder = { ...res, payment: f.payment };
    S.cart = [];
    saveCart();
    S.form.comment = '';
    S.myOrders = null;
    S.sending = false;
    TG.haptic.ok();
    S.stack = [{ name: 'home' }, { name: 'done' }];
    render(0);
  } catch (e) {
    S.sending = false;
    updateMain();
    TG.haptic.err();
    if (e.message === 'unavailable') {
      S.catalog = await api.loadCatalog().catch(() => S.catalog);
      S.stack = [{ name: 'cart' }];
      render(0);
    }
    TG.alertBox(errText(e));
  }
}

// ---------- done ----------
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
      : '';
    return `<div class="done"><div class="done-ic">${icon.check}</div>
      <h2>${t('thanks')}</h2>
      <p class="muted">${t('orderNo', o.id)} · ${money(o.total)}</p>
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

function ordersHTML() {
  if (S.myOrders === null) return spinner();
  if (S.myOrders.error) return emptyBlock(icon.receipt, t('err'), S.myOrders.error, `<button class="btn" data-act="orders-reload">${t('retry')}</button>`);
  if (!S.myOrders.length) return emptyBlock(icon.receipt, t('noOrders'), t('noOrdersHint'));
  return S.myOrders.map((o) => `
    <div class="ocard">
      <div class="ocard-top"><b>${t('orderNo', o.id)}</b><span class="pill st-${o.status}">${t(`st_${o.status}`)}</span></div>
      <div class="ocard-items">${esc(dateStr(o.created_at))} · ${esc(itemsLine(o))}</div>
      <div class="ocard-total">${money(o.total)}</div>
    </div>`).join('');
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
        <div class="grow"><b>${esc(name)}</b><small>${u.username ? `@${esc(u.username)} · ` : ''}ID ${esc(u.id)}</small></div></div>`;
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
  const path = el.dataset.bind;
  if (!path) return;
  setPath(S, path, el.type === 'checkbox' ? el.checked : el.value);
  if (el.closest('.field.bad')) el.closest('.field').classList.remove('bad');
  if (path.startsWith('form.') && S.bad) delete S.bad[path.slice(5)];
  if (el.dataset.live !== undefined) updateMain();
};
root.addEventListener('input', onInput);
root.addEventListener('change', onInput);

// ---------- boot ----------
async function loadCatalog() {
  S.catalog = await api.loadCatalog();
}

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
  render();
  const sp = TG.startParam();
  if (/^p_\d+$/.test(sp) && prod(sp.slice(2)) && S.stack.length === 1) openProduct(sp.slice(2));
  api.call('me').then((r) => {
    S.admin = !!r.admin;
    if (cur().name === 'profile') render();
  }).catch(() => { /* outside Telegram or not an admin */ });
}

installAdmin({
  S, V, A, render, go, back, reset, cur, toast, esc, errText, updateMain, spinner, emptyBlock, dateStr, itemsLine,
  reloadCatalog: async () => { await loadCatalog(); },
});

TG.init();
boot();
