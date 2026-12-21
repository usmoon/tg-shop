// Admin screens inside the mini app. Only shown when the backend says the Telegram user is on the shop team:
// owners (ADMIN_IDS on the server) see everything, managers (added by an owner) only work with orders.
// Every admin action is checked again on the server.
import { t, lang, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';
import { cleanCourier, totalStock, variantKeys, vkey, photosFor, LIMITS, STATUSES } from './shared.js';

const QUICK_COLORS = [
  ['#1f1f22', 'Qora', 'Чёрный'], ['#f7f6f2', 'Oq', 'Белый'], ['#a7a9ac', 'Kulrang', 'Серый'],
  ['#d9c7ae', 'Bej', 'Бежевый'], ['#26324f', 'To‘q ko‘k', 'Тёмно-синий'], ['#4a6a94', 'Ko‘k', 'Синий'],
  ['#6f7552', 'Zaytun', 'Оливковый'], ['#9b2d30', 'Qizil', 'Красный'], ['#6b4a35', 'Jigarrang', 'Коричневый'],
  ['#e8b4b8', 'Pushti', 'Розовый'],
];
const SIZE_PRESETS = [
  ['XS–XXL', 'XS, S, M, L, XL, XXL'],
  ['S–XL', 'S, M, L, XL'],
  ['36–45', '36, 37, 38, 39, 40, 41, 42, 43, 44, 45'],
  ['28–36', '28, 29, 30, 31, 32, 33, 34, 36'],
];
const dmy = (d) => (d ? String(d).split('-').reverse().join('.') : '');
const num = (v) => Math.max(0, Math.floor(Number(String(v ?? '').replace(/\D/g, '')) || 0));

export function installAdmin(ctx) {
  const { S, V, A, render, go, back, cur, toast, esc, errText, spinner, emptyBlock, dateStr, itemsLine, reloadCatalog } = ctx;
  S.adm = {
    tab: 'orders', filter: 'new', q: '', data: null, orders: null, more: false, newCount: 0, err: null, listErr: null,
    cur: null, orderErr: null, stockFilter: 'all', stockQ: '', stockProduct: null, period: 'today', report: null,
    restockAmt: '', staff: { id: '', name: '' },
  };
  S.edit = null;
  S.cedit = null;
  S.sedit = null;
  S.cour = null;
  S.saving = false;

  const adminScreens = ['admin', 'adm_order', 'adm_courier', 'adm_product', 'adm_cat', 'adm_restock'];
  const onAdmin = () => adminScreens.includes(cur().name);
  const isOwner = () => S.role === 'owner';
  const fail = (e) => { TG.haptic.err(); TG.alertBox(errText(e)); };

  async function load() {
    S.adm.err = null;
    try {
      const [d] = await Promise.all([api.call('admin.data'), loadOrders()]);
      S.adm.data = d;
      if (d.role) S.role = d.role;
      if (!isOwner()) S.adm.tab = 'orders';
      S.sedit = { ...d.settings };
    } catch (e) {
      S.adm.err = errText(e);
    }
    if (onAdmin()) render();
  }

  let ordersSeq = 0;
  async function loadOrders(more = false) {
    const seq = ++ordersSeq;
    const before = more ? S.adm.orders?.[S.adm.orders.length - 1]?.id : undefined;
    const r = await api.call('admin.orders', { filter: S.adm.filter, q: S.adm.q, before });
    if (seq !== ordersSeq) return;
    S.adm.orders = more ? [...(S.adm.orders || []), ...r.orders] : r.orders || [];
    S.adm.more = !!r.more;
    S.adm.newCount = r.new_count ?? 0;
    S.adm.listErr = null;
  }
  async function refreshOrders() {
    try { await loadOrders(); } catch (e) { S.adm.listErr = errText(e); }
    const el = document.getElementById('adm-list');
    if (el && cur().name === 'admin' && S.adm.tab === 'orders') { el.innerHTML = ordersList(); updateBadge(); }
  }
  function updateBadge() {
    const b = document.querySelector('[data-act="adm-tab"][data-v="orders"] .cnt');
    if (b) b.textContent = S.adm.newCount || '';
  }

  // ---------- main admin screen with tabs ----------
  const OWNER_TABS = [['orders', 'tOrders'], ['stock', 'tStock'], ['products', 'tProducts'], ['cats', 'tCats'], ['report', 'tReport'], ['settings', 'tSettings']];
  const TAB_HTML = {};

  V.admin = {
    title: () => t('admin'),
    html() {
      const tabs = isOwner() ? `<nav class="chips adm-tabs">${OWNER_TABS.map(([k, label]) => {
        const n = k === 'orders' ? S.adm.newCount : 0;
        return `<button class="chip${S.adm.tab === k ? ' on' : ''}" data-act="adm-tab" data-v="${k}">${t(label)}${k === 'orders' ? `<span class="cnt">${n || ''}</span>` : ''}</button>`;
      }).join('')}</nav>` : '';
      const head = `<h1 class="page-title">${isOwner() ? t('admin') : t('tOrders')}</h1>${api.isDemo ? `<div class="demo-bar">${t('demoAdmin')}</div>` : ''}`;
      if (S.adm.err) return head + emptyBlock(icon.x, t('err'), S.adm.err, `<button class="btn" data-act="adm-reload">${t('retry')}</button>`);
      if (!S.adm.data) return head + spinner();
      return head + tabs + TAB_HTML[S.adm.tab]();
    },
    main() {
      if (!S.adm.data) return null;
      if (S.adm.tab === 'products') return { text: t('addProduct'), onClick: () => editProduct(null) };
      if (S.adm.tab === 'cats') return { text: t('addCat'), onClick: () => editCat(null) };
      if (S.adm.tab === 'settings') return { text: t('save'), onClick: saveSettings, progress: S.saving };
      return null;
    },
  };

  A.admin = () => { go('admin'); load(); };
  A['adm-reload'] = () => { S.adm.data = null; render(); load(); };
  A['adm-tab'] = (d) => {
    S.adm.tab = d.v;
    if (d.v === 'settings') S.sedit = { ...S.adm.data.settings };
    if (d.v === 'report') loadReport();
    if (d.v === 'orders') refreshOrders();
    TG.haptic.sel();
    render(0);
  };

  // Search fields: orders are searched on the server, stock in the loaded catalogue.
  let searchTimer;
  A.search = (el) => {
    if (el.dataset.k === 'stock') {
      S.adm.stockQ = el.value;
      const box = document.getElementById('adm-list');
      if (box) box.innerHTML = stockList();
      return;
    }
    S.adm.q = el.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(refreshOrders, 350);
  };

  // ---------- orders ----------
  const FILTERS = [['new', 'fNew'], ['active', 'fActive'], ['unpaid', 'fUnpaid'], ['done', 'fDone'], ['canceled', 'fCanceled'], ['all', 'fAll']];

  function ordersList() {
    if (S.adm.listErr) return emptyBlock(icon.x, t('err'), S.adm.listErr, `<button class="btn" data-act="adm-list-reload">${t('retry')}</button>`);
    if (S.adm.orders === null) return spinner();
    if (!S.adm.orders.length) return emptyBlock(icon.receipt, t('noOrdersAdm'));
    const rows = S.adm.orders.map((o) => {
      const warn = o.status_notice === 'failed' || o.admin_notice === 'failed' || o.payment_notice === 'failed';
      return `<button class="row" data-act="adm-order" data-id="${o.id}">
        <div class="row-main">
          <div class="row-title">№${o.id} · ${esc(o.customer_name)}</div>
          <div class="row-sub">${esc(dateStr(o.created_at))} · ${esc(itemsLine(o))}</div>
          ${o.delivery_date ? `<div class="row-sub">🗓 ${esc(dmy(o.delivery_date))} · ${esc(o.delivery_slot || '')}</div>` : ''}
        </div>
        <div class="row-end"><b>${fmt(o.total)}</b><span class="pill st-${o.status}">${t(`st_${o.status}`)}</span>
          ${o.paid ? `<span class="paid-tag on">${t('paid')}</span>` : ''}${warn ? `<span class="warn-tag" title="${t('noticeFailed')}">!</span>` : ''}</div>
      </button>`;
    }).join('');
    return `<div class="sec">${rows}</div>${S.adm.more ? `<div class="more-wrap"><button class="secondary" data-act="adm-more">${t('loadMore')}</button></div>` : ''}`;
  }

  TAB_HTML.orders = () => {
    const filters = FILTERS.filter(([k]) => isOwner() || k !== 'unpaid');
    const chips = `<div class="chips sub">${filters.map(([k, label]) =>
      `<button class="chip${S.adm.filter === k ? ' on' : ''}" data-act="adm-filter" data-v="${k}">${t(label)}</button>`).join('')}</div>`;
    const search = `<div class="search adm-search">${icon.search}<input type="search" data-search data-k="orders" enterkeyhint="search" value="${esc(S.adm.q)}" placeholder="${t('searchOrders')}" autocomplete="off" aria-label="${t('search')}"></div>`;
    return `${search}${chips}<div id="adm-list">${ordersList()}</div>`;
  };
  A['adm-filter'] = (d) => {
    S.adm.filter = d.v;
    S.adm.orders = null;
    TG.haptic.sel();
    render();
    refreshOrders();
  };
  A['adm-list-reload'] = () => { S.adm.listErr = null; S.adm.orders = null; render(); refreshOrders(); };
  A['adm-more'] = async (d, el) => {
    el.disabled = true;
    try { await loadOrders(true); } catch (e) { fail(e); }
    const box = document.getElementById('adm-list');
    if (box) box.innerHTML = ordersList();
  };

  const orderById = (id) => (S.adm.cur?.id === id ? S.adm.cur : S.adm.orders?.find((x) => x.id === id));
  function putOrder(o) {
    S.adm.cur = o;
    const i = S.adm.orders?.findIndex((x) => x.id === o.id) ?? -1;
    if (i >= 0) S.adm.orders[i] = o;
  }
  async function fetchOrder(id) {
    try {
      const { order } = await api.call('admin.order', { id });
      putOrder(order);
      S.adm.orderErr = null;
    } catch (e) {
      S.adm.orderErr = errText(e);
    }
    if (cur().name === 'adm_order' && cur().id === id) render();
  }
  function openOrder(id) {
    S.adm.orderErr = null;
    if (S.adm.cur?.id !== id) S.adm.cur = null;
    go('adm_order', { id });
    fetchOrder(id);
  }
  A['adm-order'] = (d) => openOrder(Number(d.id));

  const kv = (k, v, raw = false) => (v ? `<div class="kv"><span>${esc(k)}</span><span>${raw ? v : esc(v)}</span></div>` : '');
  const notice = (text, id, kind) =>
    `<div class="notice">${icon.x}<span>${esc(text)}</span><button class="btn ghost sm" data-act="adm-retry" data-id="${id}" data-k="${kind}">${icon.refresh}${t('resend')}</button></div>`;

  V.adm_order = {
    title: (r) => `№${r.id}`,
    html(r) {
      const o = orderById(r.id);
      if (!o) return S.adm.orderErr ? emptyBlock(icon.receipt, t('err'), S.adm.orderErr, `<button class="btn" data-act="adm-order" data-id="${r.id}">${t('retry')}</button>`) : spinner();
      const tgLink = o.tg_username ? `https://t.me/${o.tg_username}` : `tg://user?id=${o.tg_user_id}`;
      const items = o.items.map((i) => {
        const meta = [i.color && L(i.color, 'name'), i.size].filter(Boolean).join(' · ');
        return `<div class="row" style="cursor:default">
          <div class="row-img">${i.photo ? `<img src="${esc(i.photo)}" alt="">` : ''}</div>
          <div class="row-main"><div class="row-title">${esc(L(i, 'name'))}</div><div class="row-sub">${esc(meta)}${meta ? ' · ' : ''}${i.qty} × ${fmt(i.price)}</div></div>
          <div class="row-end"><b>${fmt(i.price * i.qty)}</b></div></div>`;
      }).join('');
      const canceled = o.status === 'canceled';
      const notices = [
        o.admin_notice === 'failed' ? notice(t('teamFailed'), o.id, 'admin') : '',
        o.status_notice === 'failed' ? notice(t('noticeFailed'), o.id, 'status') : '',
        o.payment_notice === 'failed' && isOwner() ? notice(`${t('noticeFailed')} · ${t('paid')}`, o.id, 'payment') : '',
      ].join('');
      const mapUrl = o.location ? `https://maps.google.com/?q=${o.location.lat},${o.location.lon}` : '';
      const courier = o.status === 'shipping' && o.courier
        ? `<div class="courier-box"><div><small>${t('courierLbl')}</small><b>${esc(o.courier.name)}</b></div><a class="btn ghost" href="tel:${esc(o.courier.phone)}">${icon.phone}${esc(o.courier.phone)}</a></div>
           <button class="opt-row-btn" data-act="adm-courier" data-id="${o.id}">${icon.truck}${t('courierEdit')}</button>`
        : '';
      const paidRow = canceled ? '' : `<div class="kv"><span>${t('status')}</span><span class="paid-tag${o.paid ? ' on' : ''}">${t(o.paid ? 'paid' : 'unpaid')}</span></div>
        ${isOwner() ? `<button class="opt-row-btn" data-act="adm-paid" data-id="${o.id}" data-v="${o.paid ? '0' : '1'}">${icon.money}${t(o.paid ? 'unmarkPaid' : 'markPaid')}</button>` : ''}`;
      return `<h1 class="page-title">№${o.id} <span class="pill st-${o.status}" style="vertical-align:middle">${t(`st_${o.status}`)}</span></h1>
        ${notices}
        <div class="sec-h">${t('customer')}</div>
        <div class="sec">
          ${kv(t('name'), o.customer_name)}
          ${kv(t('phone'), o.phone)}
          ${kv('Telegram', o.tg_username ? `@${o.tg_username}` : `id ${o.tg_user_id}`)}
          ${kv(t('contactLbl'), t(o.contact_method === 'telegram' ? 'byTg' : 'byPhone'))}
          <div class="acts">
            <a class="btn ghost" href="tel:${esc(o.phone.replace(/[^\d+]/g, ''))}">${icon.phone}${t('call')}</a>
            <button class="btn ghost" data-act="adm-open" data-url="${esc(tgLink)}">${icon.chat}${t('writeTg')}</button>
          </div>
        </div>
        <div class="sec-h">${t('receive')}</div>
        <div class="sec">
          ${kv(t('receive'), o.delivery === 'pickup' ? t('pickup') : t('courier'))}
          ${kv(t('address'), o.address)}
          ${o.delivery_date ? kv(t('deliveryWhen'), `${dmy(o.delivery_date)} · ${o.delivery_slot || ''}`) : ''}
          ${mapUrl ? `<button class="opt-row-btn" data-act="adm-open" data-url="${esc(mapUrl)}">${icon.pin}${t('openMap')}</button>` : ''}
          ${courier}
        </div>
        <div class="sec-h">${t('payment')}</div>
        <div class="sec">
          ${kv(t('payLbl'), t(`pay_${o.payment}`))}
          ${paidRow}
        </div>
        ${o.comment ? `<div class="sec-h">${t('comment')}</div><div class="sec"><div class="kv"><span>${esc(o.comment)}</span></div></div>` : ''}
        <div class="sec-h">${t('items')} · ${esc(dateStr(o.created_at))}</div>
        <div class="sec">${items}
          <div style="padding:10px 14px">
            <div class="sum-row"><span>${t('goods')}</span><span>${money(o.subtotal)}</span></div>
            <div class="sum-row"><span>${t('delivery')}</span><span>${o.delivery_price ? money(o.delivery_price) : t('free')}</span></div>
            <div class="sum-row total"><span>${t('total')}</span><span>${money(o.total)}</span></div>
          </div>
        </div>
        <div class="sec-h">${t('setStatus')}</div>
        ${canceled
          ? `<div class="sec"><div class="kv"><span>${t('closedHint')}</span></div></div>`
          : `<div class="sec"><div class="st-btns">${STATUSES.map((s) =>
              `<button class="${s === o.status ? 'on' : ''}${s === 'canceled' ? ' cancel' : ''}" data-act="adm-status" data-id="${o.id}" data-v="${s}">${t(`st_${s}`)}</button>`).join('')}</div></div>`}`;
    },
  };
  A['adm-open'] = (d) => TG.openLink(d.url);

  async function setStatus(o, to, courier) {
    try {
      const r = await api.call('admin.set_status', { id: o.id, from: o.status, status: to, courier });
      putOrder(r.order);
      TG.haptic.ok();
      toast(r.order.status_notice === 'failed' ? t('noticeFailed') : t('statusSaved'));
      refreshOrders();
      return true;
    } catch (e) {
      if (e.message === 'stale' || e.message === 'closed') {
        toast(t('staleOrder'));
        await fetchOrder(o.id);
        return false;
      }
      fail(e);
      return false;
    }
  }
  A['adm-status'] = async (d) => {
    const o = orderById(Number(d.id));
    if (!o || o.status === d.v) return;
    if (d.v === 'shipping') { openCourier(o); return; }
    if (d.v === 'canceled' && !(await TG.confirmBox(t('cancelConfirm')))) return;
    if (await setStatus(o, d.v, null)) render();
  };
  A['adm-paid'] = async (d) => {
    const o = orderById(Number(d.id));
    if (!o) return;
    const paid = d.v === '1';
    if (!(await TG.confirmBox(t(paid ? 'paidConfirm' : 'unpaidConfirm')))) return;
    try {
      const r = await api.call('admin.set_paid', { id: o.id, paid });
      putOrder(r.order);
      TG.haptic.ok();
      toast(r.order.payment_notice === 'failed' ? t('noticeFailed') : t('saved'));
      render();
    } catch (e) {
      if (e.message === 'stale') { toast(t('staleOrder')); fetchOrder(o.id); } else fail(e);
    }
  };
  A['adm-retry'] = async (d, el) => {
    el.disabled = true;
    try {
      const r = await api.call('admin.retry_notice', { id: Number(d.id), kind: d.k });
      TG.haptic[r.notice === 'sent' ? 'ok' : 'err']();
      toast(r.notice === 'sent' ? t('resent') : t('resendFailed'));
      await fetchOrder(Number(d.id));
    } catch (e) {
      el.disabled = false;
      fail(e);
    }
  };

  // ---------- courier (handing an order to a courier) ----------
  function openCourier(o) {
    S.cour = { id: o.id, name: o.courier?.name || '', phone: o.courier?.phone || '' };
    go('adm_courier', { id: o.id });
  }
  A['adm-courier'] = (d) => { const o = orderById(Number(d.id)); if (o) openCourier(o); };
  V.adm_courier = {
    title: () => t('courierTitle'),
    html(r) {
      const c = S.cour;
      if (!c || c.id !== r.id) return '';
      return `<h1 class="page-title">${t('courierTitle')} · №${r.id}</h1>
        <div class="sec-h">${t('courierTitle')}</div>
        <div class="sec">
          <label class="field${c.bad ? ' bad' : ''}"><span>${t('courierName')}</span><input class="in" data-bind="cour.name" value="${esc(c.name)}" maxlength="64" autocomplete="off"></label>
          <label class="field${c.bad ? ' bad' : ''}"><span>${t('courierPhone')}</span><input class="in" type="tel" inputmode="tel" data-bind="cour.phone" value="${esc(c.phone)}" placeholder="+998 90 123 45 67" maxlength="30"></label>
        </div>
        <div class="sec-f">${t('courierHint')}</div>`;
    },
    main: () => ({ text: t('courierSave'), onClick: saveCourier, progress: S.saving }),
  };
  async function saveCourier() {
    if (S.saving) return;
    const c = S.cour;
    const courier = cleanCourier(c);
    if (!courier) { c.bad = true; TG.haptic.err(); toast(t('needCourier')); render(); return; }
    const o = orderById(c.id);
    if (!o) return;
    S.saving = true;
    ctx.updateMain();
    const ok = await setStatus(o, 'shipping', courier);
    S.saving = false;
    if (ok) back(); else ctx.updateMain();
  }

  // ---------- stock ----------
  function variantRows() {
    const q = S.adm.stockQ.trim().toLowerCase();
    const rows = [];
    for (const p of S.adm.data.products) {
      if (!p.track_stock || (S.adm.stockProduct && p.id !== S.adm.stockProduct)) continue;
      for (const key of variantKeys(p)) {
        const [hex, size] = key.split('|');
        const c = p.colors?.find((x) => x.hex === hex);
        const qty = Number(p.stock?.[key]) || 0;
        if (S.adm.stockFilter === 'out' && qty !== 0) continue;
        if (S.adm.stockFilter === 'low' && !(qty >= 1 && qty <= 2)) continue;
        const text = [p.name_uz, p.name_ru, c?.name_uz, c?.name_ru, size].join(' ').toLowerCase();
        if (q && !text.includes(q)) continue;
        rows.push({ p, key, c, size, qty });
      }
    }
    return rows.sort((a, b) => a.qty - b.qty || L(a.p, 'name').localeCompare(L(b.p, 'name')));
  }
  function stockList() {
    const rows = variantRows();
    if (!rows.length) return emptyBlock(icon.box, t('nothing'));
    return `<div class="sec">${rows.slice(0, 300).map((x) => {
      const ph = photosFor(x.p, x.c?.hex)[0] || '';
      const meta = [x.c && L(x.c, 'name'), x.size].filter(Boolean).join(' · ');
      return `<button class="row" data-act="adm-restock" data-id="${x.p.id}" data-key="${esc(x.key)}">
        <div class="row-img">${ph ? `<img src="${esc(ph)}" alt="" loading="lazy">` : ''}</div>
        <div class="row-main"><div class="row-title">${esc(L(x.p, 'name'))}</div><div class="row-sub">${x.c ? `<i class="dot" style="background:${esc(x.c.hex)}"></i>` : ''}${esc(meta || '—')}</div></div>
        <div class="row-end"><b class="qty-n${x.qty === 0 ? ' out' : x.qty <= 2 ? ' low' : ''}">${x.qty}</b></div>${icon.plus}
      </button>`;
    }).join('')}</div>`;
  }
  TAB_HTML.stock = () => {
    const tracked = S.adm.data.products.filter((p) => p.track_stock);
    if (!tracked.length) return emptyBlock(icon.box, t('tStock'), t('stockOff'));
    const only = S.adm.stockProduct && S.adm.data.products.find((p) => p.id === S.adm.stockProduct);
    const chips = `<div class="chips sub">${only ? `<button class="chip on" data-act="stock-all">${esc(L(only, 'name'))} ✕</button>` : ''}${[['all', 'fAll'], ['out', 'fOut'], ['low', 'fLow']].map(([k, label]) =>
      `<button class="chip${S.adm.stockFilter === k ? ' on' : ''}" data-act="stock-filter" data-v="${k}">${t(label)}</button>`).join('')}</div>`;
    const search = `<div class="search adm-search">${icon.search}<input type="search" data-search data-k="stock" value="${esc(S.adm.stockQ)}" placeholder="${t('searchStock')}" autocomplete="off" aria-label="${t('search')}"></div>`;
    return `${search}${chips}<div id="adm-list">${stockList()}</div>`;
  };
  A['stock-filter'] = (d) => { S.adm.stockFilter = d.v; TG.haptic.sel(); render(); };
  A['stock-all'] = () => { S.adm.stockProduct = null; render(); };

  const variantName = (p, key) => {
    const [hex, size] = key.split('|');
    const c = p.colors?.find((x) => x.hex === hex);
    return [c && L(c, 'name'), size].filter(Boolean).join(' · ');
  };
  A['adm-restock'] = (d) => {
    S.adm.restockAmt = '';
    go('adm_restock', { id: Number(d.id), key: d.key });
  };
  V.adm_restock = {
    title: () => t('restockTitle'),
    html(r) {
      const p = S.adm.data?.products.find((x) => x.id === r.id);
      if (!p) return spinner();
      const now = Number(p.stock?.[r.key]) || 0;
      const photo = photosFor(p, r.key.split('|')[0])[0] || '';
      return `<h1 class="page-title">${t('restockTitle')}</h1>
        <div class="sec"><div class="row" style="cursor:default">
          <div class="row-img">${photo ? `<img src="${esc(photo)}" alt="">` : ''}</div>
          <div class="row-main"><div class="row-title">${esc(L(p, 'name'))}</div><div class="row-sub">${esc(variantName(p, r.key) || '—')}</div></div>
          <div class="row-end"><b class="qty-n${now === 0 ? ' out' : now <= 2 ? ' low' : ''}">${now}</b></div></div></div>
        <div class="sec-h">${t('restockAmount')}</div>
        <div class="sec"><label class="field"><input class="in" inputmode="numeric" data-bind="adm.restockAmt" data-live value="${esc(S.adm.restockAmt)}" placeholder="0" maxlength="6" aria-label="${t('restockAmount')}"></label></div>
        <div class="sec-f" id="rs-prev">${t('restockWas', now, now + num(S.adm.restockAmt))}</div>`;
    },
    main: () => ({ text: t('restockTitle'), onClick: saveRestock, progress: S.saving }),
  };
  async function saveRestock() {
    if (S.saving) return;
    const { id, key } = cur();
    const amount = num(S.adm.restockAmt);
    if (amount < 1 || amount > LIMITS.stock) { TG.haptic.err(); toast(t('restockAmount')); return; }
    S.saving = true;
    ctx.updateMain();
    try {
      const r = await api.call('admin.restock', { id, key, amount });
      const p = S.adm.data.products.find((x) => x.id === id);
      if (p) p.stock = { ...p.stock, [key]: r.qty };
      S.saving = false;
      TG.haptic.ok();
      toast(t('restockDone', r.qty));
      reloadCatalog().catch(() => {});
      back();
    } catch (e) {
      S.saving = false;
      ctx.updateMain();
      if (e.message === 'stale') { toast(t('stale')); load(); } else fail(e);
    }
  }

  // ---------- products ----------
  TAB_HTML.products = () => {
    const ps = S.adm.data.products;
    if (!ps.length) return emptyBlock(icon.bag, t('noProducts'), t('noProductsHint'));
    const catName = (id) => L(S.adm.data.categories.find((c) => c.id === id), 'name') || t('noCat');
    return `<div class="sec">${ps.map((p) => {
      const n = p.track_stock ? totalStock(p) : null;
      const out = p.track_stock ? n === 0 : !p.in_stock;
      return `<button class="row" data-act="adm-product" data-id="${p.id}">
        <div class="row-img">${p.photos?.[0] ? `<img src="${esc(p.photos[0])}" alt="" loading="lazy">` : ''}</div>
        <div class="row-main">
          <div class="row-title">${esc(L(p, 'name') || '—')}</div>
          <div class="row-sub">${money(p.price)} · ${esc(catName(p.category_id))}${n ? ` · ${n} ${lang() === 'ru' ? 'шт.' : 'dona'}` : ''}</div>
        </div>
        <div class="row-end">
          ${!p.visible ? `<span class="pill">${t('hidden')}</span>` : ''}
          ${out ? `<span class="pill st-canceled">${t('out')}</span>` : ''}
        </div>${icon.chev}
      </button>`;
    }).join('')}</div>`;
  };
  A['adm-product'] = (d) => editProduct(S.adm.data.products.find((p) => p.id === Number(d.id)));

  function editProduct(p) {
    const src = p
      ? JSON.parse(JSON.stringify(p))
      : {
          name_uz: '', name_ru: '', desc_uz: '', desc_ru: '', price: '', old_price: '',
          category_id: S.adm.data.categories[0]?.id ?? '', sizes: [], colors: [], photos: [],
          in_stock: true, visible: true, is_new: true, track_stock: false, stock: {},
        };
    S.edit = {
      ...src,
      colors: (src.colors || []).map((c) => ({ ...c, photos: c.photos || [] })),
      price: src.price ? String(src.price) : '',
      old_price: src.old_price ? String(src.old_price) : '',
      sizesText: (src.sizes || []).join(', '),
      stock: Object.fromEntries(Object.entries(src.stock || {}).map(([k, v]) => [k, String(v)])),
      base: { ...(src.stock || {}) }, // what the editor loaded: the server keeps sales made meanwhile
      uploading: 0,
    };
    go('adm_product', { id: p?.id ?? null });
  }

  const field = (label, bind, val, extra = '') =>
    `<label class="field"><span>${esc(label)}</span><input class="in" data-bind="${bind}" value="${esc(val)}" ${extra}></label>`;
  const area = (label, bind, val, ph = '', max = 2000) =>
    `<label class="field"><span>${esc(label)}</span><textarea rows="3" data-bind="${bind}" placeholder="${esc(ph)}" maxlength="${max}">${esc(val)}</textarea></label>`;
  const toggle = (label, bind, on) =>
    `<label class="tgl-row"><span>${esc(label)}</span><input type="checkbox" class="switch" data-bind="${bind}" ${on ? 'checked' : ''}></label>`;
  const editSizes = (e) => e.sizesText.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)
    .filter((s, i, a) => a.indexOf(s) === i).slice(0, LIMITS.sizes);

  function stockGrid(e) {
    const sizes = editSizes(e);
    const colors = e.colors.length ? e.colors : [null];
    const cols = sizes.length ? sizes : [''];
    const cell = (hex, size) => {
      const k = vkey(hex, size);
      return `<td><input class="in sg" inputmode="numeric" data-stock="${esc(k)}" value="${esc(e.stock[k] ?? '0')}" maxlength="6" aria-label="${esc([size, hex].filter(Boolean).join(' '))}"></td>`;
    };
    return `<div class="sgrid-wrap"><table class="sgrid">
      <thead><tr><th></th>${cols.map((s) => `<th>${esc(s || t('stockGrid'))}</th>`).join('')}</tr></thead>
      <tbody>${colors.map((c) => `<tr><th>${c ? `<i class="dot" style="background:${esc(c.hex)}"></i>${esc(L(c, 'name') || c.hex)}` : '—'}</th>${cols.map((s) => cell(c?.hex, s)).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  }

  V.adm_product = {
    title: (r) => (r.id ? t('editProduct') : t('newProduct')),
    html(r) {
      const e = S.edit;
      if (!e) return '';
      const cats = S.adm.data.categories;
      const photos = e.photos.map((u, i) => `
        <div class="ph"><img src="${esc(u)}" alt="" data-act="ph-cover" data-i="${i}">
          <button class="ph-x" data-act="ph-del" data-i="${i}" aria-label="${t('del')}">${icon.x}</button>
          ${i === 0 ? `<span class="ph-cover">${t('cover')}</span>` : ''}</div>`).join('');
      const busy = Array.from({ length: e.uploading }, () => `<div class="ph busy">${t('uploading')}</div>`).join('');
      const colors = e.colors.map((c, i) => `
        <div class="color-block">
          <div class="color-row">
            <input type="color" value="${esc(c.hex)}" data-bind="edit.colors.${i}.hex" data-prev="${esc(c.hex)}" aria-label="${t('color')}">
            <input class="in" value="${esc(c.name_uz)}" data-bind="edit.colors.${i}.name_uz" placeholder="${t('colorNameUz')}" maxlength="30">
            <input class="in" value="${esc(c.name_ru)}" data-bind="edit.colors.${i}.name_ru" placeholder="${t('colorNameRu')}" maxlength="30">
            <button class="ibtn sm" data-act="col-del" data-i="${i}" aria-label="${t('del')}">${icon.x}</button>
          </div>
          ${e.photos.length ? `<div class="cph" role="group" aria-label="${t('colorPhotos')}">${e.photos.map((u, k) => {
            const on = c.photos.includes(u);
            return `<button class="cph-i${on ? ' on' : ''}" data-act="col-ph" data-c="${i}" data-i="${k}" aria-pressed="${on}"><img src="${esc(u)}" alt=""></button>`;
          }).join('')}</div>` : ''}
        </div>`).join('');
      const unused = QUICK_COLORS.filter(([hex]) => !e.colors.some((c) => c.hex === hex));
      return `<h1 class="page-title">${r.id ? esc(L(e, 'name') || t('editProduct')) : t('newProduct')}</h1>
        <div class="sec-h">${t('photos')}</div>
        <div class="sec"><div class="ph-row">${photos}${busy}
          ${e.photos.length + e.uploading < LIMITS.photos ? `<label class="ph add">${icon.camera}<span>${t('addPhoto')}</span><input type="file" accept="image/*" multiple data-upload></label>` : ''}</div></div>
        <div class="sec-f">${t('photosHint')}</div>

        <div class="sec-h">${t('basics')}</div>
        <div class="sec">
          ${field(t('nameUz'), 'edit.name_uz', e.name_uz, 'maxlength="120"')}
          ${field(t('nameRu'), 'edit.name_ru', e.name_ru, 'maxlength="120"')}
          <label class="field"><span>${t('category')}</span><select data-bind="edit.category_id">
            <option value="">${t('noCat')}</option>
            ${cats.map((c) => `<option value="${c.id}" ${Number(e.category_id) === c.id ? 'selected' : ''}>${esc(L(c, 'name'))}</option>`).join('')}
          </select></label>
          ${field(`${t('price')}, ${t('cur')}`, 'edit.price', e.price, 'inputmode="numeric" placeholder="0"')}
          ${field(`${t('oldPrice')}, ${t('cur')}`, 'edit.old_price', e.old_price, 'inputmode="numeric" placeholder="—"')}
        </div>
        <div class="sec-f">${t('oldPriceHint')}</div>

        <div class="sec-h">${t('sizes')}</div>
        <div class="sec">
          ${field(t('sizes'), 'edit.sizesText', e.sizesText, `placeholder="${t('sizesPh')}" maxlength="300"`)}
          <div class="presets">${SIZE_PRESETS.map(([label, v]) => `<button data-act="size-preset" data-v="${v}">${label}</button>`).join('')}<button data-act="size-preset" data-v="">${t('oneSize')}</button></div>
        </div>
        <div class="sec-f">${t('sizesHint')}</div>

        <div class="sec-h">${t('colors')}</div>
        <div class="sec">${colors}
          ${e.colors.length < LIMITS.colors ? `<div class="quick">${unused.map(([hex, uz, ru]) => `<button class="qcol" data-act="col-add" data-hex="${hex}" data-uz="${uz}" data-ru="${ru}"><i style="background:${hex}"></i>${lang() === 'ru' ? ru : uz}</button>`).join('')}
            <button class="qcol" data-act="col-add" data-hex="#888888" data-uz="" data-ru="">${icon.plus.replace('class="ic"', 'class="ic" style="width:16px;height:16px"')}${t('addColor')}</button></div>` : ''}
        </div>
        <div class="sec-f">${e.colors.length && e.photos.length ? t('colorPhotosHint') : t('colorsHint')}</div>

        <div class="sec-h">${t('tStock')}</div>
        <div class="sec">
          ${toggle(t('trackStock'), 'edit.track_stock', e.track_stock)}
          ${e.track_stock ? stockGrid(e) : toggle(t('inStock'), 'edit.in_stock', e.in_stock)}
        </div>
        <div class="sec-f">${t('trackHint')}</div>

        <div class="sec-h">${t('descUz').split(' (')[0]}</div>
        <div class="sec">
          ${area(t('descUz'), 'edit.desc_uz', e.desc_uz, t('descPh'))}
          ${area(t('descRu'), 'edit.desc_ru', e.desc_ru, t('descPh'))}
        </div>

        <div class="sec-h">${t('status')}</div>
        <div class="sec">
          ${toggle(t('visible'), 'edit.visible', e.visible)}
          ${toggle(t('markNew'), 'edit.is_new', e.is_new)}
        </div>
        ${r.id ? `<div class="sec" style="margin-top:24px">
          <button class="opt-row-btn" data-act="post-product">${icon.send}${t('post')}</button>
          <button class="opt-row-btn" style="color:var(--destr)" data-act="del-product">${icon.trash}${t('del')}</button>
        </div>` : ''}`;
    },
    main: () => ({ text: t('save'), onClick: saveProduct, progress: S.saving || S.edit?.uploading > 0 }),
  };

  // Inputs that change the shape of the editor redraw it once the value is final.
  A.bound = (path, el, e) => {
    if (path === 'adm.restockAmt') {
      const r = cur();
      const p = S.adm.data?.products.find((x) => x.id === r.id);
      const now = Number(p?.stock?.[r.key]) || 0;
      const box = document.getElementById('rs-prev');
      if (box) box.textContent = t('restockWas', now, now + num(S.adm.restockAmt));
      return;
    }
    if (!S.edit || cur().name !== 'adm_product') return;
    if (path === 'edit.track_stock') { render(); return; }
    if (path === 'edit.sizesText' && e.type === 'change') { render(); return; }
    const m = path.match(/^edit\.colors\.(\d+)\.hex$/);
    if (m && e.type === 'change') {
      // Carry the stock of this colour over to its new shade.
      const prev = el.dataset.prev;
      const next = S.edit.colors[Number(m[1])].hex.toLowerCase();
      S.edit.colors[Number(m[1])].hex = next;
      if (prev && prev !== next) {
        for (const k of Object.keys(S.edit.stock)) {
          if (k.startsWith(`${prev}|`)) { S.edit.stock[`${next}|${k.slice(prev.length + 1)}`] = S.edit.stock[k]; delete S.edit.stock[k]; }
        }
      }
      render();
    }
    if (/^edit\.colors\.\d+\.name_/.test(path) && e.type === 'change' && S.edit.track_stock) render();
  };
  A.stockInput = (el) => {
    if (!S.edit) return;
    el.value = el.value.replace(/\D/g, '').slice(0, 6);
    S.edit.stock[el.dataset.stock] = el.value;
  };

  A['ph-cover'] = (d) => {
    const i = Number(d.i);
    if (!i) return;
    const [u] = S.edit.photos.splice(i, 1);
    S.edit.photos.unshift(u);
    TG.haptic.sel();
    render();
  };
  A['ph-del'] = (d) => {
    const [u] = S.edit.photos.splice(Number(d.i), 1);
    S.edit.colors.forEach((c) => { c.photos = c.photos.filter((x) => x !== u); });
    TG.haptic.tap();
    render();
  };
  A['col-ph'] = (d) => {
    const c = S.edit.colors[Number(d.c)];
    const u = S.edit.photos[Number(d.i)];
    if (!c || !u) return;
    if (c.photos.includes(u)) c.photos = c.photos.filter((x) => x !== u);
    else if (c.photos.length >= LIMITS.colorPhotos) { TG.haptic.err(); toast(t('colorPhotosHint')); return; }
    else c.photos = S.edit.photos.filter((x) => x === u || c.photos.includes(x));
    TG.haptic.sel();
    render();
  };
  A['size-preset'] = (d) => { S.edit.sizesText = d.v; render(); };
  A['col-add'] = (d) => {
    if (S.edit.colors.some((c) => c.hex === d.hex)) return;
    S.edit.colors.push({ hex: d.hex, name_uz: d.uz, name_ru: d.ru, photos: [] });
    TG.haptic.sel();
    render();
  };
  A['col-del'] = (d) => { S.edit.colors.splice(Number(d.i), 1); render(); };

  function downscale(file, max = 1280, q = 0.85) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k);
        c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', q).split(',')[1]);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
      img.src = url;
    });
  }

  A.upload = async (input) => {
    const files = [...input.files].slice(0, Math.max(0, LIMITS.photos - S.edit.photos.length - S.edit.uploading));
    input.value = '';
    if (!files.length) return;
    const edit = S.edit;
    edit.uploading += files.length;
    render();
    for (const f of files) {
      try {
        const data = await downscale(f);
        const { url } = await api.call('admin.upload', { data, type: 'image/jpeg' });
        edit.photos.push(url);
      } catch (e) {
        fail(e);
      }
      edit.uploading--;
      if (S.edit === edit && cur().name === 'adm_product') render();
    }
  };

  async function saveProduct() {
    const e = S.edit;
    if (S.saving || e.uploading) return;
    const price = num(e.price);
    if (!(e.name_uz.trim() || e.name_ru.trim()) || !price) {
      TG.haptic.err();
      toast(t('needNamePrice'));
      return;
    }
    const product = {
      id: cur().id || undefined,
      name_uz: e.name_uz, name_ru: e.name_ru, desc_uz: e.desc_uz, desc_ru: e.desc_ru,
      category_id: e.category_id ? Number(e.category_id) : null,
      price, old_price: num(e.old_price) || null,
      sizes: editSizes(e),
      colors: e.colors.map((c) => ({ ...c, hex: c.hex.toLowerCase() })),
      photos: e.photos, in_stock: !!e.in_stock, visible: !!e.visible, is_new: !!e.is_new,
      track_stock: !!e.track_stock,
      stock: {},
    };
    if (product.track_stock) {
      for (const k of variantKeys(product)) product.stock[k] = Math.min(LIMITS.stock, num(e.stock[k]));
    }
    S.saving = true;
    ctx.updateMain();
    try {
      const { product: saved } = await api.call('admin.save_product', { product, base: e.base });
      const list = S.adm.data.products;
      const i = list.findIndex((x) => x.id === saved.id);
      if (i >= 0) list[i] = saved; else list.unshift(saved);
      await reloadCatalog();
      S.saving = false;
      TG.haptic.ok();
      toast(t('saved'));
      back();
    } catch (err) {
      S.saving = false;
      ctx.updateMain();
      fail(err);
    }
  }

  A['del-product'] = async () => {
    if (!(await TG.confirmBox(t('delConfirm')))) return;
    const id = cur().id;
    try {
      await api.call('admin.delete_product', { id });
      S.adm.data.products = S.adm.data.products.filter((p) => p.id !== id);
      await reloadCatalog();
      toast(t('saved'));
      back();
    } catch (e) { fail(e); }
  };

  A['post-product'] = async () => {
    if (!S.adm.data.settings.channel) { toast(t('needChannel')); return; }
    if (!(await TG.confirmBox(t('postConfirm')))) return;
    try {
      await api.call('admin.post_product', { id: cur().id });
      TG.haptic.ok();
      toast(t('posted'));
    } catch (e) { fail(e); }
  };

  // ---------- categories ----------
  TAB_HTML.cats = () => {
    const cs = S.adm.data.categories;
    if (!cs.length) return emptyBlock(icon.bag, t('newCat'));
    const count = (id) => S.adm.data.products.filter((p) => p.category_id === id).length;
    return `<div class="sec">${cs.map((c, i) => `
      <div class="row">
        <button class="row-main" style="text-align:left" data-act="adm-cat" data-id="${c.id}">
          <div class="row-title">${esc(c.name_uz || '—')} / ${esc(c.name_ru || '—')}</div>
          <div class="row-sub">${t('catCount', count(c.id))}${c.visible ? '' : ` · ${t('hidden')}`}</div>
        </button>
        <div class="row-tools">
          <button class="ibtn sm" data-act="cat-move" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled style="opacity:.3"' : ''} aria-label="${t('moveUp')}">${icon.up}</button>
          <button class="ibtn sm" data-act="cat-move" data-i="${i}" data-d="1" ${i === cs.length - 1 ? 'disabled style="opacity:.3"' : ''} aria-label="${t('moveDown')}">${icon.down}</button>
        </div>
      </div>`).join('')}</div>`;
  };
  A['adm-cat'] = (d) => editCat(S.adm.data.categories.find((c) => c.id === Number(d.id)));
  A['cat-move'] = async (d) => {
    const cs = S.adm.data.categories;
    const i = Number(d.i);
    const j = i + Number(d.d);
    if (j < 0 || j >= cs.length) return;
    [cs[i], cs[j]] = [cs[j], cs[i]];
    TG.haptic.sel();
    render();
    try {
      await api.call('admin.sort_categories', { ids: cs.map((c) => c.id) });
      await reloadCatalog();
    } catch (e) { fail(e); }
  };

  function editCat(c) {
    S.cedit = c ? { ...c } : { name_uz: '', name_ru: '', visible: true };
    go('adm_cat', { id: c?.id ?? null });
  }
  V.adm_cat = {
    title: (r) => (r.id ? t('editCat') : t('newCat')),
    html(r) {
      const c = S.cedit;
      return `<h1 class="page-title">${r.id ? t('editCat') : t('newCat')}</h1>
        <div class="sec-h">${t('basics')}</div>
        <div class="sec">
          ${field(t('nameUz'), 'cedit.name_uz', c.name_uz, 'maxlength="60"')}
          ${field(t('nameRu'), 'cedit.name_ru', c.name_ru, 'maxlength="60"')}
          ${toggle(t('visible'), 'cedit.visible', c.visible)}
        </div>
        ${r.id ? `<div class="sec" style="margin-top:24px"><button class="opt-row-btn" style="color:var(--destr)" data-act="del-cat">${icon.trash}${t('del')}</button></div>` : ''}`;
    },
    main: () => ({ text: t('save'), onClick: saveCat, progress: S.saving }),
  };
  async function saveCat() {
    const c = S.cedit;
    if (S.saving) return;
    if (!c.name_uz.trim() && !c.name_ru.trim()) { TG.haptic.err(); toast(t('needCatName')); return; }
    S.saving = true;
    ctx.updateMain();
    try {
      const { category } = await api.call('admin.save_category', { category: { ...c, id: cur().id || undefined } });
      const list = S.adm.data.categories;
      const i = list.findIndex((x) => x.id === category.id);
      if (i >= 0) list[i] = category; else list.push(category);
      await reloadCatalog();
      S.saving = false;
      toast(t('saved'));
      back();
    } catch (e) { S.saving = false; ctx.updateMain(); fail(e); }
  }
  A['del-cat'] = async () => {
    if (!(await TG.confirmBox(t('delCatConfirm')))) return;
    const id = cur().id;
    try {
      await api.call('admin.delete_category', { id });
      S.adm.data.categories = S.adm.data.categories.filter((c) => c.id !== id);
      S.adm.data.products.forEach((p) => { if (p.category_id === id) p.category_id = null; });
      await reloadCatalog();
      back();
    } catch (e) { fail(e); }
  };

  // ---------- report ----------
  const PERIODS = [['today', 'pToday'], ['7d', 'p7d'], ['30d', 'p30d'], ['all', 'pAll']];
  let reportSeq = 0;
  async function loadReport() {
    const seq = ++reportSeq;
    S.adm.report = null;
    try {
      const { report } = await api.call('admin.report', { period: S.adm.period });
      if (seq === reportSeq) S.adm.report = report;
    } catch (e) {
      if (seq === reportSeq) S.adm.report = { error: errText(e) };
    }
    if (cur().name === 'admin' && S.adm.tab === 'report') render();
  }
  TAB_HTML.report = () => {
    const chips = `<div class="chips sub">${PERIODS.map(([k, label]) =>
      `<button class="chip${S.adm.period === k ? ' on' : ''}" data-act="report-period" data-v="${k}">${t(label)}</button>`).join('')}</div>`;
    const r = S.adm.report;
    if (!r) return chips + spinner();
    if (r.error) return chips + emptyBlock(icon.x, t('err'), r.error, `<button class="btn" data-act="report-period" data-v="${S.adm.period}">${t('retry')}</button>`);
    if (!r.orders) return chips + emptyBlock(icon.chart, t('rNone'));
    const live = r.orders - r.canceled;
    const tile = (label, value, sub = '') => `<div class="tile"><small>${esc(label)}</small><b>${value}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
    const top = (r.top || []).map((x, i) => `<div class="row" style="cursor:default"><div class="rank">${i + 1}</div>
      <div class="row-main"><div class="row-title">${esc(L(x, 'name'))}</div><div class="row-sub">${x.qty} ${lang() === 'ru' ? 'шт.' : 'dona'}</div></div>
      <div class="row-end"><b>${fmt(x.amount)}</b></div></div>`).join('');
    const bySt = STATUSES.filter((s) => r.by_status?.[s]).map((s) => `<span class="pill st-${s}">${t(`st_${s}`)} · ${r.by_status[s]}</span>`).join(' ');
    return `${chips}
      <div class="tiles">
        ${tile(t('rRevenue'), money(r.revenue))}
        ${tile(t('rOrders'), r.orders, r.canceled ? `${t('rCanceled')}: ${r.canceled}` : '')}
        ${tile(t('rAvg'), money(live ? Math.round(r.revenue / live) : 0))}
        ${tile(t('rItems'), r.items)}
        ${tile(t('rPaid'), money(r.paid))}
        ${tile(t('rDelivered'), money(r.delivered))}
      </div>
      <div class="sec-f">${t('rHint')}</div>
      ${bySt ? `<div class="st-pills">${bySt}</div>` : ''}
      ${top ? `<div class="sec-h">${t('rTop')}</div><div class="sec">${top}</div>` : ''}`;
  };
  A['report-period'] = (d) => { S.adm.period = d.v; TG.haptic.sel(); loadReport(); render(); };

  // ---------- settings ----------
  TAB_HTML.settings = () => {
    const s = S.sedit || {};
    const radio = (key, opts) => opts.map(([v, label]) =>
      `<button class="opt${(s[key] || opts[0][0]) === v ? ' on' : ''}" data-act="set-opt" data-k="${key}" data-v="${v}"><div class="o-main">${label}</div><span class="o-check">${(s[key] || opts[0][0]) === v ? icon.check : ''}</span></button>`).join('');
    const staff = S.adm.data.staff || [];
    const owners = S.adm.data.owners || [];
    return `
      <div class="sec-h">${t('sShop')}</div>
      <div class="sec">
        ${field(t('shopName'), 'sedit.shop_name', s.shop_name || '', 'maxlength="120"')}
        ${field(t('taglineUz'), 'sedit.tagline_uz', s.tagline_uz || '', 'maxlength="140"')}
        ${field(t('taglineRu'), 'sedit.tagline_ru', s.tagline_ru || '', 'maxlength="140"')}
      </div>
      <div class="sec-h">${t('sDelivery')}</div>
      <div class="sec">
        ${field(`${t('deliveryPrice')}, ${t('cur')}`, 'sedit.delivery_price', s.delivery_price || '', 'inputmode="numeric" placeholder="0"')}
        ${field(`${t('freeFrom')}, ${t('cur')}`, 'sedit.free_from', s.free_from || '', 'inputmode="numeric" placeholder="0"')}
        ${field(t('pickupAddr'), 'sedit.pickup_address', s.pickup_address || '', 'maxlength="120"')}
      </div>
      <div class="sec-f">${t('freeFromHint')}</div>
      <div class="sec-h">${t('sPayment')}</div>
      <div class="sec">
        ${field(t('cardNumber'), 'sedit.card_number', s.card_number || '', 'inputmode="numeric" placeholder="8600 …" maxlength="30"')}
        ${field(t('cardOwner'), 'sedit.card_owner', s.card_owner || '', 'maxlength="60"')}
      </div>
      <div class="sec-f">${t('cardHint')}</div>
      <div class="sec-h">${t('sAgree')}</div>
      <div class="sec">
        ${toggle(t('payClick'), 'sedit.pay_click', s.pay_click !== false)}
        ${toggle(t('payPayme'), 'sedit.pay_payme', s.pay_payme !== false)}
      </div>
      <div class="sec-f">${t('agreeHint')}</div>
      <div class="sec-h">${t('sSeller')}</div>
      <div class="sec">${area(t('sellerInfo'), 'sedit.seller_info', s.seller_info || '', t('sellerInfo'), 400)}</div>
      <div class="sec-f">${t('sellerHint')}</div>
      <div class="sec-h">${t('sTelegram')}</div>
      <div class="sec">
        ${field(t('channel'), 'sedit.channel', s.channel || '', `placeholder="${t('channelPh')}" autocapitalize="off"`)}
        ${field(t('contact'), 'sedit.contact', s.contact || '', `placeholder="${t('contactPh')}" autocapitalize="off"`)}
        ${field(t('ordersChat'), 'sedit.orders_chat', s.orders_chat || '', `placeholder="${t('ordersChatPh')}" inputmode="numeric"`)}
      </div>
      <div class="sec-f">${t('tgHint')}</div>
      <div class="sec-h">${t('postLang')}</div>
      <div class="sec">${radio('post_lang', [['uz', 'O‘zbekcha'], ['ru', 'Русский'], ['both', t('both')]])}</div>
      <div class="sec-h">${t('adminLang')}</div>
      <div class="sec">${radio('admin_lang', [['uz', 'O‘zbekcha'], ['ru', 'Русский']])}</div>
      <div class="sec" style="margin-top:24px"><button class="opt-row-btn" data-act="post-shop">${icon.send}${t('postShop')}</button></div>

      <div class="sec-h">${t('sStaff')}</div>
      <div class="sec">
        ${owners.length ? `<div class="kv"><span>${t('owners')}</span><span>${esc(owners.join(', '))}</span></div>` : ''}
        ${staff.map((m) => `<div class="row" style="cursor:default">${icon.user}<div class="row-main"><div class="row-title">${esc(m.name || t('roleManager'))}</div><div class="row-sub">ID ${esc(m.tg_user_id)}</div></div>
          <button class="ibtn sm" data-act="staff-del" data-id="${esc(m.tg_user_id)}" aria-label="${t('del')}">${icon.trash}</button></div>`).join('')}
        <label class="field"><span>${t('staffId')}</span><input class="in" inputmode="numeric" data-bind="adm.staff.id" value="${esc(S.adm.staff.id)}" placeholder="123456789" maxlength="14"></label>
        <label class="field"><span>${t('staffName')}</span><input class="in" data-bind="adm.staff.name" value="${esc(S.adm.staff.name)}" maxlength="60"></label>
        <button class="opt-row-btn" data-act="staff-add">${icon.plus}${t('staffAdd')}</button>
      </div>
      <div class="sec-f">${t('staffHint')}</div>`;
  };
  A['set-opt'] = (d) => { S.sedit[d.k] = d.v; TG.haptic.sel(); render(); };

  A['staff-add'] = async () => {
    const id = Number(String(S.adm.staff.id).replace(/\D/g, ''));
    if (!id) { TG.haptic.err(); toast(t('badId')); return; }
    try {
      const { member } = await api.call('admin.staff_add', { tg_user_id: id, name: S.adm.staff.name });
      S.adm.data.staff = [...(S.adm.data.staff || []).filter((m) => Number(m.tg_user_id) !== id), member];
      S.adm.staff = { id: '', name: '' };
      TG.haptic.ok();
      toast(t('saved'));
      render();
    } catch (e) { fail(e); }
  };
  A['staff-del'] = async (d) => {
    if (!(await TG.confirmBox(t('staffRemove')))) return;
    try {
      await api.call('admin.staff_remove', { tg_user_id: Number(d.id) });
      S.adm.data.staff = (S.adm.data.staff || []).filter((m) => String(m.tg_user_id) !== d.id);
      toast(t('saved'));
      render();
    } catch (e) { fail(e); }
  };

  async function saveSettings() {
    if (S.saving) return;
    S.saving = true;
    ctx.updateMain();
    try {
      const { settings } = await api.call('admin.save_settings', { settings: S.sedit });
      S.adm.data.settings = settings;
      S.sedit = { ...settings };
      await reloadCatalog();
      S.saving = false;
      TG.haptic.ok();
      toast(t('saved'));
      render();
    } catch (e) { S.saving = false; ctx.updateMain(); fail(e); }
  }
  A['post-shop'] = async () => {
    if (!S.adm.data.settings.channel) { toast(t('needChannel')); return; }
    if (!(await TG.confirmBox(t('postShopConfirm')))) return;
    try {
      await api.call('admin.post_shop');
      TG.haptic.ok();
      toast(t('posted'));
    } catch (e) { fail(e); }
  };

  // Links from Telegram: o_<id> opens an order, rs_<id> the stock of one product.
  return {
    openOrder(id) {
      S.stack = [{ name: 'profile' }];
      go('admin');
      load();
      openOrder(id);
    },
    openStock(id) {
      S.adm.tab = 'stock';
      S.adm.stockProduct = id;
      S.adm.stockFilter = 'all';
      S.stack = [{ name: 'profile' }];
      go('admin');
      load();
    },
  };
}
