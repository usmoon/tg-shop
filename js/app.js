// Storefront screens: catalogue → product → cart → checkout → done, plus "my orders".
import { t, lang, setLang, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';
import { deliveryCost } from './shared.js';
import { installAdmin } from './admin.js';

const root = document.getElementById('app');
const V = {}; // views
const A = {}; // click actions (data-act)

const S = {
  catalog: null,
  loadErr: null,
  cat: null,
  q: '',
  searchOpen: false,
  cart: readJSON('shop_cart_v1', []),
  stack: [{ name: 'home' }],
  homeY: 0,
  admin: false,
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

// ---------- cart ----------
const saveCart = () => localStorage.setItem('shop_cart_v1', JSON.stringify(S.cart));
function cartLines() {
  return S.cart.map((it) => {
    const p = prod(it.id);
    const ok = !!p && p.in_stock && (!p.sizes?.length || p.sizes.includes(it.size));
    return { ...it, p, ok, sum: ok ? p.price * it.qty : 0 };
  });
}
const cartCount = () => cartLines().reduce((a, l) => a + (l.ok ? l.qty : 0), 0);
const subtotal = () => cartLines().reduce((a, l) => a + l.sum, 0);

// ---------- navigation ----------
const cur = () => S.stack[S.stack.length - 1];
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

// render(y): y = scroll position to jump to (navigation); undefined = keep position (refresh in place).
function render(y) {
  const r = cur();
  const v = V[r.name] || V.home;
  const keepY = y ?? window.scrollY;
  const chipsX = root.querySelector('.chips')?.scrollLeft || 0;
  document.body.classList.toggle('grouped', !!v.grouped);
  const nav = S.stack.length > 1 && !TG.hasNativeBack()
    ? `<div class="navbar"><button class="ibtn" data-act="back" aria-label="${t('back')}">${icon.back}</button><span class="nav-title">${esc(v.title ? v.title(r) : '')}</span></div>`
    : '';
  root.innerHTML = nav + v.html(r);
  TG.setColors(!!v.grouped);
  TG.setBack(S.stack.length > 1, back);
  updateMain();
  if (y === undefined) { const c = root.querySelector('.chips'); if (c) c.scrollLeft = chipsX; }
  v.after?.(r);
  window.scrollTo(0, keepY);
}
function updateMain() {
  const r = cur();
  TG.setMain((V[r.name] || V.home).main?.(r) || null);
}

const spinner = () => '<div class="spinner"><i></i></div>';
const emptyBlock = (ic, title, hint = '', btn = '') =>
  `<div class="empty">${ic}<h2>${esc(title)}</h2>${hint ? `<p>${esc(hint)}</p>` : ''}${btn}</div>`;

// ---------- home ----------
function filtered() {
  let ps = S.catalog.products;
  if (S.cat === 'sale') ps = ps.filter((p) => p.old_price > p.price);
  else if (S.cat) ps = ps.filter((p) => p.category_id === S.cat);
  const q = S.q.trim().toLowerCase();
  if (q) ps = ps.filter((p) => [p.name_uz, p.name_ru, p.desc_uz, p.desc_ru].join(' ').toLowerCase().includes(q));
  return [...ps].sort((a, b) => Number(b.in_stock) - Number(a.in_stock));
}

function card(p) {
  const off = p.old_price > p.price ? Math.round((1 - p.price / p.old_price) * 100) : 0;
  const img = p.photos?.[0]
    ? `<img src="${esc(p.photos[0])}" loading="lazy" alt="">`
    : `<div class="noimg">${icon.image}</div>`;
  const badge = off ? `<span class="badge sale">−${off}%</span>` : p.is_new ? `<span class="badge">${t('isNew')}</span>` : '';
  return `<button class="card${p.in_stock ? '' : ' is-out'}" data-act="open" data-id="${p.id}">
    <div class="card-img">${img}${badge}${p.in_stock ? '' : `<span class="out">${t('out')}</span>`}</div>
    <div class="card-name">${esc(L(p, 'name'))}</div>
    <div class="card-price">${money(p.price)}${off ? `<s>${fmt(p.old_price)}</s>` : ''}</div>
  </button>`;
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

V.home = {
  html() {
    if (S.loadErr) {
      return emptyBlock(icon.x, t('err'), errText(S.loadErr), `<button class="btn" data-act="reload">${t('retry')}</button>`);
    }
    if (!S.catalog) {
      const sk = Array.from({ length: 6 }, () => '<div><div class="skel" style="aspect-ratio:3/4"></div><div class="skel" style="height:14px;margin-top:10px;width:80%"></div><div class="skel" style="height:14px;margin-top:6px;width:45%"></div></div>').join('');
      return `<div class="hdr"><div class="skel" style="height:26px;width:150px"></div></div><div class="grid" style="margin-top:52px">${sk}</div>`;
    }
    const s = settings();
    const tagline = lang() === 'ru' ? s.tagline_ru || s.tagline_uz : s.tagline_uz || s.tagline_ru;
    const all = S.catalog.products;
    const cats = S.catalog.categories.filter((c) => all.some((p) => p.category_id === c.id));
    const hasSale = all.some((p) => p.old_price > p.price);
    const chip = (v, label) => `<button class="chip${S.cat === v ? ' on' : ''}" data-act="cat" data-v="${v ?? ''}">${esc(label)}</button>`;
    return `
      ${api.isDemo ? `<div class="demo-bar">${t('demo')}</div>` : ''}
      <header class="hdr">
        <div><h1>${esc(s.shop_name || t('shop'))}</h1>${tagline ? `<p>${esc(tagline)}</p>` : ''}</div>
        <div class="hdr-actions">
          <button class="ibtn" data-act="search" aria-label="${t('search')}">${icon.search}</button>
          <button class="ibtn" data-act="orders" aria-label="${t('myOrders')}">${icon.receipt}</button>
          ${S.admin ? `<button class="ibtn" data-act="admin" aria-label="${t('admin')}">${icon.settings}</button>` : ''}
          <button class="lang" data-act="lang" aria-label="Language">${t('otherLang')}</button>
        </div>
      </header>
      ${S.searchOpen ? `<div class="search">${icon.search}<input id="q" type="search" enterkeyhint="search" placeholder="${t('searchPh')}" value="${esc(S.q)}" autocomplete="off"><button class="ibtn sm" data-act="search-close" aria-label="${t('closeSearch')}">${icon.x}</button></div>` : ''}
      <nav class="chips">${chip(null, t('all'))}${hasSale ? chip('sale', t('sale')) : ''}${cats.map((c) => chip(c.id, L(c, 'name'))).join('')}</nav>
      <div id="grid">${gridHTML()}</div>`;
  },
  after() {
    if (S.focusSearch) { S.focusSearch = false; document.getElementById('q')?.focus(); }
  },
  main() {
    const n = cartCount();
    return n ? { text: `${t('cart')} · ${n} · ${money(subtotal())}`, onClick: () => go('cart') } : null;
  },
};

A.reload = () => boot();
A.cat = (d) => {
  S.cat = d.v === '' ? null : d.v === 'sale' ? 'sale' : Number(d.v);
  TG.haptic.sel();
  render();
};
A.search = () => { S.searchOpen = true; S.focusSearch = true; render(); };
A['search-close'] = () => { S.searchOpen = false; S.q = ''; render(); };
A.lang = () => { setLang(lang() === 'uz' ? 'ru' : 'uz'); render(); };
A.back = () => back();

// ---------- product ----------
function galleryIndex() {
  const g = root.querySelector('.gal');
  return g ? Math.round(g.scrollLeft / Math.max(1, g.clientWidth)) : 0;
}
// Photo i belongs to colour i when there is exactly one photo per colour.
const photoPerColor = (p) => p.colors?.length > 1 && p.photos?.length === p.colors.length;
const photoFor = (p, hex) => {
  const i = photoPerColor(p) ? p.colors.findIndex((c) => c.hex === hex) : 0;
  return p?.photos?.[Math.max(0, i)] || '';
};

V.product = {
  title: (r) => L(prod(r.id), 'name'),
  html(r) {
    const p = prod(r.id);
    if (!p) return emptyBlock(icon.search, t('notFound'));
    const sel = S.sel;
    const photos = p.photos?.length ? p.photos : [null];
    const off = p.old_price > p.price ? Math.round((1 - p.price / p.old_price) * 100) : 0;
    const col = colorOf(p, sel.color);
    const s = settings();
    const facts = [];
    if (s.delivery_price || s.free_from) {
      facts.push(`<div class="fact">${icon.truck}<div><b>${t('deliveryFact', s.delivery_price ? money(s.delivery_price) : t('free'))}</b>${s.free_from ? `<span class="muted">${t('freeFromFact', money(s.free_from))}</span>` : ''}</div></div>`);
    }
    if (s.pickup_address) facts.push(`<div class="fact">${icon.store}<div><b>${t('pickupFact')}</b><span class="muted">${esc(s.pickup_address)}</span></div></div>`);
    return `
      <div class="gal-wrap">
        <div class="gal">${photos.map((u) => (u ? `<img src="${esc(u)}" alt="">` : `<div class="noimg-big">${icon.image}</div>`)).join('')}</div>
        ${photos.length > 1 ? `<div class="dots">${photos.map((_, i) => `<i class="${i === (sel.photo || 0) ? 'on' : ''}"></i>`).join('')}</div>` : ''}
      </div>
      <div class="pinfo">
        <h1>${esc(L(p, 'name'))}</h1>
        <div class="p-price">${money(p.price)}${off ? `<s>${fmt(p.old_price)}</s><span class="off">−${off}%</span>` : ''}</div>
        ${p.in_stock ? '' : `<span class="p-out">${t('out')}</span>`}
        ${p.colors?.length ? `
          <div class="opt-label">${t('color')}: <b>${esc(L(col, 'name'))}</b></div>
          <div class="swatches">${p.colors.map((c) => `<button class="swatch${c.hex === sel.color ? ' on' : ''}" style="background:${esc(c.hex)}" data-act="color" data-hex="${esc(c.hex)}" aria-label="${esc(L(c, 'name'))}"></button>`).join('')}</div>` : ''}
        ${p.sizes?.length ? `
          <div class="opt-label">${t('size')}${sel.size ? `: <b>${esc(sel.size)}</b>` : ''}</div>
          <div class="sizes">${p.sizes.map((z) => `<button class="size${z === sel.size ? ' on' : ''}" data-act="size" data-v="${esc(z)}">${esc(z)}</button>`).join('')}</div>` : ''}
        ${L(p, 'desc') ? `<p class="p-desc">${esc(L(p, 'desc'))}</p>` : ''}
        ${facts.length ? `<div class="p-facts">${facts.join('')}</div>` : ''}
      </div>`;
  },
  after() {
    const g = root.querySelector('.gal');
    if (!g) return;
    if (S.sel.photo) g.scrollLeft = S.sel.photo * g.clientWidth;
    const dots = root.querySelectorAll('.dots i');
    g.addEventListener('scroll', () => {
      const i = galleryIndex();
      dots.forEach((d, k) => d.classList.toggle('on', k === i));
    }, { passive: true });
  },
  main(r) {
    const p = prod(r.id);
    if (!p) return null;
    if (!p.in_stock) return { text: t('out'), disabled: true };
    if (S.sel.added) return { text: `${t('goCart')} · ${cartCount()}`, onClick: () => go('cart') };
    return { text: `${t('toCart')} · ${money(p.price)}`, onClick: () => addToCart(p) };
  },
};

function openProduct(id) {
  const p = prod(id);
  S.sel = {
    color: p?.colors?.[0]?.hex ?? null,
    size: p?.sizes?.length === 1 ? p.sizes[0] : null,
    added: false,
    photo: 0,
  };
  go('product', { id: Number(id) });
}
A.open = (d) => { TG.haptic.tap(); openProduct(d.id); };
A.color = (d) => {
  const p = prod(cur().id);
  S.sel.color = d.hex;
  S.sel.added = false;
  S.sel.photo = photoPerColor(p) ? p.colors.findIndex((c) => c.hex === d.hex) : galleryIndex();
  TG.haptic.sel();
  render();
};
A.size = (d) => {
  S.sel.size = d.v;
  S.sel.added = false;
  S.sel.photo = galleryIndex();
  TG.haptic.sel();
  render();
};

function addToCart(p) {
  if (p.sizes?.length && !S.sel.size) {
    TG.haptic.err();
    toast(t('chooseSize'));
    const el = root.querySelector('.sizes');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
    }
    return;
  }
  const key = [p.id, S.sel.size || '', S.sel.color || ''].join('|');
  const ex = S.cart.find((i) => i.key === key);
  if (ex) ex.qty = Math.min(99, ex.qty + 1);
  else S.cart.push({ key, id: p.id, size: S.sel.size, color: S.sel.color, qty: 1 });
  saveCart();
  TG.haptic.ok();
  S.sel.added = true;
  toast(t('added'));
  updateMain();
}

// ---------- cart ----------
V.cart = {
  title: () => t('cart'),
  html() {
    const lines = cartLines();
    if (!lines.length) {
      return emptyBlock(icon.bag, t('cartEmpty'), t('cartEmptyHint'), `<button class="btn" data-act="home">${t('toCatalog')}</button>`);
    }
    const s = settings();
    const sub = subtotal();
    const ff = Number(s.free_from) || 0;
    const rows = lines.map((l) => {
      const c = colorOf(l.p, l.color);
      const meta = [l.size, c && L(c, 'name')].filter(Boolean).join(' · ');
      const ph = l.p ? photoFor(l.p, l.color) : '';
      const img = ph ? `<img src="${esc(ph)}" alt="">` : '';
      return `<div class="cl">
        <button class="cl-img" data-act="open" data-id="${l.id}">${img}</button>
        <div class="cl-body">
          <div class="cl-name">${esc(l.p ? L(l.p, 'name') : '—')}</div>
          ${meta ? `<div class="cl-meta">${esc(meta)}</div>` : ''}
          ${l.ok
            ? `<div class="cl-bottom"><div class="stepper"><button data-act="qty" data-key="${esc(l.key)}" data-d="-1" aria-label="${t('less')}">−</button><span>${l.qty}</span><button data-act="qty" data-key="${esc(l.key)}" data-d="1" aria-label="${t('more')}">+</button></div><b>${money(l.sum)}</b></div>`
            : `<div class="cl-na">${t('unavailable')}</div>`}
        </div>
        <button class="ibtn sm cl-del" data-act="rm" data-key="${esc(l.key)}" aria-label="${t('remove')}">${icon.trash}</button>
      </div>`;
    }).join('');
    const free = ff && s.delivery_price
      ? `<div class="freebar">${sub >= ff ? t('freeReached') : t('leftForFree', money(ff - sub))}<div class="bar"><i style="width:${Math.min(100, Math.round((sub / ff) * 100))}%"></i></div></div>`
      : '';
    return `<h1 class="page-title">${t('cart')}</h1>${rows}
      <div class="summary"><div class="sum-row total" style="border:0;margin:0;padding:0"><span>${t('goods')} · ${cartCount()}</span><span>${money(sub)}</span></div>${free}</div>`;
  },
  main() {
    const n = cartCount();
    return n ? { text: `${t('checkout')} · ${money(subtotal())}`, onClick: startCheckout } : null;
  },
};

A.home = () => reset();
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
  grouped: true,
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
      reset('cart');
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
      <p class="muted">${t('thanksHint')}</p>${card}</div>`;
  },
  main: () => ({ text: t('backShop'), onClick: () => reset() }),
};
A.copy = async (d) => { if (await TG.copyText(d.v)) { TG.haptic.ok(); toast(t('copied')); } };

// ---------- my orders ----------
const itemsLine = (o) => o.items.map((i) => `${L(i, 'name')}${i.size ? ` (${i.size})` : ''} × ${i.qty}`).join(', ');
const dateStr = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const two = (n) => String(n).padStart(2, '0');
  return `${two(d.getDate())}.${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

V.orders = {
  title: () => t('myOrders'),
  html() {
    const head = `<h1 class="page-title">${t('myOrders')}</h1>`;
    if (S.myOrders === null) return head + spinner();
    if (S.myOrders.error) return head + emptyBlock(icon.receipt, t('err'), S.myOrders.error, `<button class="btn" data-act="orders-reload">${t('retry')}</button>`);
    if (!S.myOrders.length) return head + emptyBlock(icon.receipt, t('noOrders'), t('noOrdersHint'));
    return head + '<div style="height:8px"></div>' + S.myOrders.map((o) => `
      <div class="ocard">
        <div class="ocard-top"><b>${t('orderNo', o.id)}</b><span class="pill st-${o.status}">${t(`st_${o.status}`)}</span></div>
        <div class="ocard-items">${esc(dateStr(o.created_at))} · ${esc(itemsLine(o))}</div>
        <div class="ocard-total">${money(o.total)}</div>
      </div>`).join('');
  },
};
async function loadMyOrders() {
  S.myOrders = null;
  try { S.myOrders = (await api.call('my_orders')).orders || []; } catch (e) { S.myOrders = { error: errText(e) }; }
  if (cur().name === 'orders') render();
}
A.orders = () => { go('orders'); loadMyOrders(); };
A['orders-reload'] = () => { render(); loadMyOrders(); };

// ---------- events ----------
root.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !root.contains(el)) return;
  const fn = A[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el.dataset, el); }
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
  // Drop cart lines whose product no longer exists.
  S.cart = S.cart.filter((i) => prod(i.id));
  saveCart();
  render();
  const sp = TG.startParam();
  if (/^p_\d+$/.test(sp) && prod(sp.slice(2)) && S.stack.length === 1) openProduct(sp.slice(2));
  api.call('me').then((r) => {
    S.admin = !!r.admin;
    if (cur().name === 'home') render();
  }).catch(() => { /* outside Telegram or not an admin */ });
}

installAdmin({
  S, V, A, render, go, back, reset, cur, toast, esc, errText, updateMain, spinner, emptyBlock, dateStr, itemsLine,
  reloadCatalog: async () => { await loadCatalog(); },
});

TG.init();
boot();
