// Admin screens inside the mini app. Only shown when the backend says the Telegram user is on the shop team:
// owners (ADMIN_IDS on the server) see everything, managers (added by an owner) only work with orders.
// Every admin action is checked again on the server.
import { t, lang, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';
import {
  cleanCourier, totalStock, variantKeys, vkey, photosFor, LIMITS, STATUSES, parseSizeChart, REMIND_HOURS, cleanCode, newCode, DIGEST_HOURS, LOW_STOCK, PAY_HOURS, shortTime,
  isWeak, weakReason, WEAK_VIEWERS, deliveryClock, fitHint, giftItem, FITS,
} from './shared.js';
import { installTools } from './admin-tools.js';
import { installMarket } from './admin-market.js';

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
// Size chart templates: "uz / ru" in a cell shows the buyer's language.
const CHART_PRESETS = [
  ['chartTops', [
    'O‘lcham / Размер | Ko‘krak, sm / Грудь, см | Bel, sm / Талия, см | Bo‘y, sm / Рост, см',
    'XS | 82–86 | 66–70 | 160–168', 'S | 86–90 | 70–74 | 165–172', 'M | 90–96 | 74–80 | 170–178',
    'L | 96–102 | 80–86 | 175–183', 'XL | 102–108 | 86–92 | 180–188', 'XXL | 108–114 | 92–98 | 185–193',
  ]],
  ['chartPants', [
    'O‘lcham / Размер | Bel, sm / Талия, см | Son, sm / Бёдра, см | Uzunlik, sm / Длина, см',
    '28 | 71–74 | 88–91 | 100', '29 | 74–76 | 91–93 | 101', '30 | 76–79 | 93–96 | 102', '31 | 79–81 | 96–98 | 103',
    '32 | 81–84 | 98–101 | 104', '33 | 84–86 | 101–103 | 105', '34 | 86–89 | 103–106 | 106', '36 | 91–94 | 108–111 | 107',
  ]],
  ['chartShoes', [
    'EU | RU | Oyoq uzunligi, sm / Длина стопы, см',
    '36 | 35 | 23', '37 | 36 | 23.5', '38 | 37 | 24', '39 | 38 | 25', '40 | 39 | 25.5',
    '41 | 40 | 26.5', '42 | 41 | 27', '43 | 42 | 27.5', '44 | 43 | 28.5', '45 | 44 | 29',
  ]],
];
const chartTable = (text) => {
  const rows = parseSizeChart(text, lang());
  if (!rows) return '';
  const e = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<div class="tbl-wrap"><table><thead><tr>${rows[0].map((c) => `<th>${e(c)}</th>`).join('')}</tr></thead><tbody>${
    rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${e(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
};
const dmy = (d) => (d ? String(d).split('-').reverse().join('.') : '');
const num = (v) => Math.max(0, Math.floor(Number(String(v ?? '').replace(/\D/g, '')) || 0));
// The term of an order's delivery zone without a day to choose ("2–4 дня"); '' for other orders.
const zoneTerm = (o) => (o.delivery === 'courier' && o.zone && !o.zone.slots && o.zone.days_max
  ? t('daysN', o.zone.days_min || 1, o.zone.days_max) : '');
const zoneSub = (z) => [
  z.price ? money(z.price) : t('free'),
  z.slots ? t('zoneSlots') : t('daysN', z.days_min, z.days_max),
  z.free_from ? t('zoneSubFree', money(z.free_from)) : '',
].filter(Boolean).join(' · ');

export function installAdmin(ctx) {
  const { S, V, A, render, go, back, cur, toast, esc, errText, spinner, emptyBlock, dateStr, itemsLine, reloadCatalog, openSheet, closeSheet } = ctx;
  S.adm = {
    tab: 'orders', filter: 'new', q: '', data: null, orders: null, more: false, newCount: 0, err: null, listErr: null,
    cur: null, orderErr: null, stockFilter: 'all', stockQ: '', stockProduct: null, period: 'today', report: null,
    restockAmt: '', staff: { id: '', name: '' },
    mkt: null, news: { text: '', product_id: '', kind: 'all', days: 60, size: '' }, newsBusy: false, exporting: false,
  };
  S.pedit = null;
  S.edit = null;
  S.cedit = null;
  S.sedit = null;
  S.zedit = null;
  S.gedit = null;
  S.cour = null;
  S.sell = null; // a sale made in the shop: { id, color, size, qty, price, nonce }
  S.saving = false;

  const adminScreens = ['admin', 'adm_order', 'adm_courier', 'adm_product', 'adm_cat', 'adm_restock', 'adm_sell', 'adm_promo', 'adm_batch', 'adm_zone', 'adm_gift'];
  let tools = null; // the screens of admin-tools.js and admin-market.js, installed at the end
  let market = null;
  const onAdmin = () => [...adminScreens, ...tools.screens, ...market.screens].includes(cur().name);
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
  // The everyday sections are always on screen, the rest open from "More".
  const MAIN_TABS = [['orders', 'tOrders', 'receipt'], ['stock', 'tStock', 'box'], ['products', 'tProducts', 'tag'], ['report', 'tReport', 'chart']];
  const MORE_TABS = [['cats', 'tCats', 'grid', 'moreCats'], ['marketing', 'tMarketing', 'send', 'moreMarketing'], ['settings', 'tSettings', 'settings', 'moreSettings']];
  const TAB_HTML = {};

  V.admin = {
    title: () => t('admin'),
    html() {
      const tab = S.adm.tab;
      const more = MORE_TABS.some(([k]) => k === tab);
      const btn = (on, attrs, ic, label, extra = '') =>
        `<button class="${on ? 'on' : ''}" ${attrs}${on ? ' aria-current="page"' : ''}>${icon[ic]}${extra}<span>${t(label)}</span></button>`;
      const tabs = isOwner() ? `<nav class="adm-tabs">${MAIN_TABS.map(([k, label, ic]) =>
        btn(tab === k, `data-act="adm-tab" data-v="${k}"`, ic, label, k === 'orders' ? `<sup class="cnt">${S.adm.newCount || ''}</sup>` : '')).join('')
      }${btn(more, 'data-act="adm-more-tabs" aria-haspopup="dialog"', 'more', 'moreTabs')}</nav>` : '';
      const head = `<h1 class="page-title">${t([...MAIN_TABS, ...MORE_TABS].find(([k]) => k === tab)[1])}</h1>${api.isDemo ? `<div class="demo-bar">${t('demoAdmin')}</div>` : ''}`;
      if (S.adm.err) return head + emptyBlock(icon.x, t('err'), S.adm.err, `<button class="btn" data-act="adm-reload">${t('retry')}</button>`);
      if (!S.adm.data) return head + spinner();
      return head + tabs + TAB_HTML[S.adm.tab]();
    },
    main() {
      if (!S.adm.data) return null;
      if (S.adm.tab === 'products' && S.adm.pick) return tools.productsMain();
      if (S.adm.tab === 'products') return { text: t('addProduct'), onClick: () => editProduct(null) };
      if (S.adm.tab === 'cats') return { text: t('addCat'), onClick: () => editCat(null) };
      if (S.adm.tab === 'marketing' && S.adm.mkt && !S.adm.mkt.error) return { text: t('promoNew'), onClick: () => editPromo(null) };
      if (S.adm.tab === 'settings') return { text: t('save'), onClick: saveSettings, progress: S.saving };
      return null;
    },
  };

  A.admin = () => { S.adm.pick = null; go('admin'); load(); };
  A['adm-reload'] = () => { S.adm.data = null; render(); load(); };
  A['adm-more-tabs'] = () => {
    TG.haptic.tap();
    openSheet(t('moreTabs'), `<div class="more-list">${MORE_TABS.map(([k, label, ic, sub]) =>
      `<button class="row${S.adm.tab === k ? ' on' : ''}" data-act="adm-tab" data-v="${k}">${icon[ic]}<div class="row-main"><div class="row-title">${t(label)}</div><div class="row-sub">${t(sub)}</div></div>${icon.chev}</button>`).join('')}</div>`);
  };
  A['adm-tab'] = (d) => {
    closeSheet(true);
    S.adm.tab = d.v;
    S.adm.pick = null;
    if (d.v === 'settings') S.sedit = { ...S.adm.data.settings };
    if (d.v === 'report') loadReport();
    if (d.v === 'marketing') loadMarketing();
    if (d.v === 'orders') refreshOrders();
    TG.haptic.sel();
    render(0);
  };

  // Search fields: orders are searched on the server, stock in the loaded catalogue.
  let searchTimer;
  A.search = (el) => {
    if (tools.search(el) || market.search(el)) return;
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
      const warn = o.status_notice === 'failed' || o.admin_notice === 'failed' || o.payment_notice === 'failed' || o.edit_notice === 'failed';
      return `<button class="row" data-act="adm-order" data-id="${o.id}">
        <div class="row-main">
          <div class="row-title">№${o.id} · ${esc(o.customer_name)}</div>
          <div class="row-sub">${esc(dateStr(o.created_at))} · ${esc(itemsLine(o))}</div>
          ${o.delivery_date ? `<div class="row-sub">🗓 ${esc(dmy(o.delivery_date))} · ${esc(o.delivery_slot || '')}</div>`
            : zoneTerm(o) ? `<div class="row-sub">🗓 ${esc(L(o.zone, 'name'))} · ${esc(zoneTerm(o))}</div>` : ''}
        </div>
        <div class="row-end"><b>${fmt(o.total)}</b><span class="pill st-${o.status}">${t(`st_${o.status}`)}</span>
          ${o.paid ? `<span class="paid-tag on">${t('paid')}</span>` : o.receipt_at && o.status !== 'canceled' ? `<span class="paid-tag rc">${t('receipt')}</span>` : ''}${warn ? `<span class="warn-tag" title="${t('noticeFailed')}">!</span>` : ''}</div>
      </button>`;
    }).join('');
    return `<div class="sec">${rows}</div>${S.adm.more ? `<div class="more-wrap"><button class="secondary" data-act="adm-more">${t('loadMore')}</button></div>` : ''}`;
  }

  TAB_HTML.orders = () => {
    const filters = FILTERS.filter(([k]) => isOwner() || k !== 'unpaid');
    const chips = `<div class="chips sub line">${filters.map(([k, label]) =>
      `<button class="chip${S.adm.filter === k ? ' on' : ''}" data-act="adm-filter" data-v="${k}">${t(label)}</button>`).join('')}</div>`;
    const search = `<div class="search adm-search">${icon.search}<input type="search" data-search data-k="orders" enterkeyhint="search" value="${esc(S.adm.q)}" placeholder="${t('searchOrders')}" autocomplete="off" aria-label="${t('search')}"></div>`;
    return `${search}${chips}<div id="adm-list">${ordersList()}</div>`;
  };
  A['clear-date'] = (d, el) => {
    const input = el.closest('.field').querySelector('input');
    input.value = '';
    el.closest('.field').classList.remove('on');
    input.dispatchEvent(new Event('input', { bubbles: true }));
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
    // Only admin.order sends the link to the receipt photo; keep it while the photo is the same.
    if (o.receipt && !o.receipt_url && S.adm.cur?.id === o.id && S.adm.cur.receipt === o.receipt) o.receipt_url = S.adm.cur.receipt_url;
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
    S.adm.receiptBig = false;
    if (S.adm.cur?.id !== id) S.adm.cur = null;
    go('adm_order', { id });
    fetchOrder(id);
  }
  A['adm-order'] = (d) => openOrder(Number(d.id));

  const kv = (k, v, raw = false) => (v ? `<div class="kv"><span>${esc(k)}</span><span>${raw ? v : esc(v)}</span></div>` : '');
  const notice = (text, id, kind) =>
    `<div class="notice">${icon.x}<span>${esc(text)}</span><button class="btn ghost sm" data-act="adm-retry" data-id="${id}" data-k="${kind}">${icon.refresh}${t('resend')}</button></div>`;

  // The receipt the buyer added, right above "mark as paid". A tap shows it in full.
  function receiptRow(o) {
    if (!o.receipt_at) return '';
    const photo = o.receipt_url
      ? `<button class="rcpt-img${S.adm.receiptBig ? ' big' : ''}" data-act="adm-receipt" aria-expanded="${!!S.adm.receiptBig}" aria-label="${t('receiptOpen')}"><img src="${esc(o.receipt_url)}" alt="${t('receipt')}"></button>`
      : o.receipt_url === null ? `<div class="sec-f">${t('receiptGone')}</div>` : spinner();
    return `${kv(t('receipt'), dateStr(o.receipt_at))}${photo}`;
  }
  A['adm-receipt'] = () => { S.adm.receiptBig = !S.adm.receiptBig; TG.haptic.sel(); render(); };

  // The time to pay: until when the bot waits, and "do not cancel by yourself" for this order.
  function payTermRow(o) {
    const hours = Number(S.adm.data?.settings?.pay_hours) || 0;
    if (!hours || o.paid || o.receipt_at || o.payment === 'cash' || !['new', 'accepted'].includes(o.status)) return '';
    const btn = (on) => `<button class="opt-row-btn" data-act="adm-hold" data-id="${o.id}" data-v="${on ? 1 : 0}">${icon.clock}${t(on ? 'holdOn' : 'holdOff')}</button>`;
    if (o.pay_hold) return `<div class="kv"><span>${t('heldNote')}</span></div>${btn(false)}`;
    if (o.pay_due) {
      return `${kv(t('payTillLbl'), shortTime(o.pay_due))}
        ${kv(t('payRemindLbl'), o.pay_reminded_at ? t('payReminded', shortTime(o.pay_reminded_at)) : shortTime(o.pay_remind_at))}${btn(true)}`;
    }
    return o.status === 'new' && o.payment !== 'card' ? `<div class="kv"><span>${t('payAfterAccept', hours)}</span></div>` : '';
  }
  A['adm-hold'] = async (d, el) => {
    el.disabled = true;
    try {
      const { order } = await api.call('admin.pay_hold', { id: Number(d.id), on: d.v === '1' });
      putOrder(order);
      TG.haptic.ok();
      toast(t(order.pay_hold ? 'heldDone' : 'saved'));
      render();
    } catch (e) {
      el.disabled = false;
      if (e.message === 'stale') { toast(t('staleOrder')); fetchOrder(Number(d.id)); } else fail(e);
    }
  };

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
        o.edit_notice === 'failed' && !canceled ? notice(t('editFailed'), o.id, 'edit') : '',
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
          ${kv(t('receive'), o.delivery === 'pickup' ? t('pickup') : o.zone ? t('zoneOpt', L(o.zone, 'name')) : t('courier'))}
          ${kv(t('address'), o.address)}
          ${o.delivery_date ? kv(t(o.delivery === 'pickup' ? 'pickupWhen' : 'deliveryWhen'), `${dmy(o.delivery_date)} · ${o.delivery_slot || ''}`) : zoneTerm(o) ? kv(t('zoneTerm'), zoneTerm(o)) : ''}
          ${mapUrl ? `<button class="opt-row-btn" data-act="adm-open" data-url="${esc(mapUrl)}">${icon.pin}${t('openMap')}</button>` : ''}
          ${courier}
        </div>
        <div class="sec-h">${t('payment')}</div>
        <div class="sec">
          ${kv(t('payLbl'), t(`pay_${o.payment}`))}
          ${receiptRow(o)}
          ${paidRow}
          ${tools.paidGap(o)}
          ${payTermRow(o)}
        </div>
        ${o.comment ? `<div class="sec-h">${t('comment')}</div><div class="sec"><div class="kv"><span>${esc(o.comment)}</span></div></div>` : ''}
        <div class="sec-h">${t('items')} · ${esc(dateStr(o.created_at))}</div>
        <div class="sec">${items}${o.gift ? `<div class="row gift-row" style="cursor:default">
          <div class="row-img gift-img">${o.gift.photo ? `<img src="${esc(o.gift.photo)}" alt="">` : icon.gift}</div>
          <div class="row-main"><div class="row-title">${esc([L(o.gift, 'name'), o.gift.color && L(o.gift.color, 'name')].filter(Boolean).join(' · '))}</div><div class="row-sub">${t('giftIn')}</div></div>
          <div class="row-end"><b>${t('free')}</b></div></div>` : ''}
          <div style="padding:10px 14px">
            <div class="sum-row"><span>${t('goods')}</span><span>${money(o.subtotal)}</span></div>
            ${(o.looks || []).map((x) => `<div class="sum-row disc"><span>${esc(t('lookLine', L(x, 'name'), x.pct))}${x.n > 1 ? ` × ${x.n}` : ''}</span><span>−${money(x.off)}</span></div>`).join('')}
            ${o.discount ? `<div class="sum-row disc"><span>${t('discount')} · ${esc(o.promo_code || '')}</span><span>−${money(o.discount)}</span></div>` : ''}
            <div class="sum-row"><span>${t('delivery')}</span><span>${o.delivery_price ? money(o.delivery_price) : t('free')}</span></div>
            <div class="sum-row total"><span>${t('total')}</span><span>${money(o.total)}</span></div>
          </div>
          ${tools.editButton(o)}
        </div>
        ${o.edited_at ? `<div class="sec-f">${t('editedAt', dateStr(o.edited_at))}</div>` : ''}
        ${o.rating ? `<div class="sec-h">${t('rating')}</div><div class="sec"><div class="rate-box adm">
          <span class="stars">${'★'.repeat(o.rating)}<i>${'★'.repeat(5 - o.rating)}</i></span>${o.rating_comment ? `<p>«${esc(o.rating_comment)}»</p>` : ''}</div></div>` : ''}
        <div class="sec-h">${t('setStatus')}</div>
        ${canceled
          ? `<div class="sec">${['buyer', 'unpaid'].includes(o.canceled_by) ? `<div class="kv"><span><b>${t(o.canceled_by === 'buyer' ? 'canceledByBuyer' : 'canceledUnpaid')}</b></span></div>` : ''}<div class="kv"><span>${t('closedHint')}</span></div></div>`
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
    if (d.v === 'canceled' && !(await TG.confirmBox(t('cancelConfirm'), t('cancelYes'), t('cancelNo')))) return;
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
        if (S.adm.stockFilter === 'low' && !(qty >= 1 && qty <= lowLimit())) continue;
        const text = [p.name_uz, p.name_ru, c?.name_uz, c?.name_ru, size].join(' ').toLowerCase();
        if (q && !text.includes(q)) continue;
        rows.push({ p, key, c, size, qty });
      }
    }
    return rows.sort((a, b) => a.qty - b.qty || L(a.p, 'name').localeCompare(L(b.p, 'name')));
  }
  // "Running out" is what the owner chose for the morning summary (2 by default).
  function lowLimit() { return Number(S.adm.data?.settings?.low_stock) || 2; }
  function stockList() {
    const rows = variantRows();
    if (!rows.length) return emptyBlock(icon.box, t('nothing'));
    return `<div class="sec">${rows.slice(0, 300).map((x) => {
      const ph = photosFor(x.p, x.c?.hex)[0] || '';
      const meta = [x.c && L(x.c, 'name'), x.size].filter(Boolean).join(' · ');
      return `<button class="row" data-act="adm-restock" data-id="${x.p.id}" data-key="${esc(x.key)}">
        <div class="row-img">${ph ? `<img src="${esc(ph)}" alt="" loading="lazy">` : ''}</div>
        <div class="row-main"><div class="row-title">${esc(L(x.p, 'name'))}</div><div class="row-sub">${x.c ? `<i class="dot" style="background:${esc(x.c.hex)}"></i>` : ''}${esc(meta || '—')}</div></div>
        <div class="row-end"><b class="qty-n${x.qty === 0 ? ' out' : x.qty <= lowLimit() ? ' low' : ''}">${x.qty}</b></div>${icon.chev}
      </button>`;
    }).join('')}</div>`;
  }
  TAB_HTML.stock = () => {
    const tracked = S.adm.data.products.filter((p) => p.track_stock);
    if (!tracked.length) return emptyBlock(icon.box, t('tStock'), t('stockOff'));
    const only = S.adm.stockProduct && S.adm.data.products.find((p) => p.id === S.adm.stockProduct);
    const chips = `<div class="chips sub line">${only ? `<button class="chip on" data-act="stock-all">${esc(L(only, 'name'))} ✕</button>` : ''}${[['all', 'fAll'], ['out', 'fOut'], ['low', 'fLow']].map(([k, label]) =>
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
  // One variant: sold in the shop, or new pieces came. From the "running out" message it opens on restocking.
  A['adm-restock'] = (d) => {
    const p = S.adm.data.products.find((x) => x.id === Number(d.id));
    const [hex, size] = d.key.split('|');
    S.adm.restockAmt = '';
    S.adm.stockMode = S.adm.stockProduct || !(Number(p?.stock?.[d.key]) > 0) ? 'add' : 'sell';
    if (p) startSale(p, hex || null, size || null);
    go('adm_restock', { id: Number(d.id), key: d.key });
  };
  A['stock-mode'] = (d) => { S.adm.stockMode = d.v; TG.haptic.sel(); render(); };
  V.adm_restock = {
    title: () => t(S.adm.stockMode === 'sell' ? 'soldInStore' : 'restockTitle'),
    html(r) {
      const p = S.adm.data?.products.find((x) => x.id === r.id);
      if (!p) return spinner();
      const now = Number(p.stock?.[r.key]) || 0;
      const photo = photosFor(p, r.key.split('|')[0])[0] || '';
      const selling = S.adm.stockMode === 'sell';
      const modes = `<div class="chips sub">${[['sell', 'soldBtn'], ['add', 'restockTitle']].map(([k, label]) =>
        `<button class="chip${S.adm.stockMode === k ? ' on' : ''}" data-act="stock-mode" data-v="${k}" aria-pressed="${S.adm.stockMode === k}">${t(label)}</button>`).join('')}</div>`;
      return `<h1 class="page-title">${t(selling ? 'soldInStore' : 'restockTitle')}</h1>${modes}
        <div class="sec"><div class="row" style="cursor:default">
          <div class="row-img">${photo ? `<img src="${esc(photo)}" alt="">` : ''}</div>
          <div class="row-main"><div class="row-title">${esc(L(p, 'name'))}</div><div class="row-sub">${esc(variantName(p, r.key) || '—')}</div></div>
          <div class="row-end"><b class="qty-n${now === 0 ? ' out' : now <= 2 ? ' low' : ''}">${now}</b></div></div></div>
        ${selling ? saleForm(p) : `<div class="sec-h">${t('restockAmount')}</div>
        <div class="sec"><label class="field"><input class="in" inputmode="numeric" data-bind="adm.restockAmt" data-live value="${esc(S.adm.restockAmt)}" placeholder="0" maxlength="6" aria-label="${t('restockAmount')}"></label></div>
        <div class="sec-f" id="rs-prev">${t('restockWas', now, now + num(S.adm.restockAmt))}</div>`}`;
    },
    main: () => (S.adm.stockMode === 'sell' ? saleMain() : { text: t('restockTitle'), onClick: saveRestock, progress: S.saving }),
  };

  // ---------- sold in the shop itself ----------
  function startSale(p, color, size) {
    S.sell = { id: p.id, color, size, qty: '1', price: p.price ? String(p.price) : '', nonce: crypto.randomUUID() };
  }
  const saleProduct = () => S.adm.data?.products.find((x) => x.id === S.sell?.id);
  const saleLeft = (p) => (p.track_stock ? Number(p.stock?.[vkey(S.sell.color, S.sell.size)]) || 0 : null);
  const saleSum = () => num(S.sell.qty) * num(S.sell.price);
  const saleReady = (p) => (!p.colors?.length || S.sell.color) && (!p.sizes?.length || S.sell.size);
  function salePreview(p) {
    const left = saleLeft(p);
    const qty = num(S.sell.qty);
    if (left === null || !saleReady(p)) return '';
    return left < qty ? t('saleNoStock', left) : t('saleWas', left, left - qty);
  }
  function saleForm(p) {
    return `<div class="sec-h">${t('saleHow')}</div>
      <div class="sec">
        ${field(t('saleQty'), 'sell.qty', S.sell.qty, 'inputmode="numeric" maxlength="3" data-live')}
        ${field(`${t('salePrice')}, ${t('cur')}`, 'sell.price', S.sell.price, 'inputmode="numeric" maxlength="10" data-live')}
      </div>
      <div class="sec-f" id="sale-prev" aria-live="polite">${salePreview(p)}</div>
      <div class="sec-f">${t(p.track_stock ? 'saleHint' : 'saleHintFree')}</div>`;
  }
  const saleMain = () => {
    const p = saleProduct();
    if (!p) return null;
    return { text: saleSum() ? `${t('soldBtn')} · ${money(saleSum())}` : t('soldBtn'), onClick: saveSale, progress: S.saving };
  };
  // From the product editor: choose the variant first (also for products without counted stock).
  A['adm-sell'] = () => {
    const p = S.adm.data.products.find((x) => x.id === cur().id);
    if (!p) return;
    startSale(p, p.colors?.length === 1 ? p.colors[0].hex : null, p.sizes?.length === 1 ? p.sizes[0] : null);
    go('adm_sell', { id: p.id });
  };
  A['sell-color'] = (d) => { S.sell.color = d.v; TG.haptic.sel(); render(); };
  A['sell-size'] = (d) => { S.sell.size = d.v; TG.haptic.sel(); render(); };
  V.adm_sell = {
    title: () => t('soldInStore'),
    html() {
      const p = saleProduct();
      if (!p) return spinner();
      const photo = photosFor(p, S.sell.color)[0] || '';
      const left = saleReady(p) ? saleLeft(p) : null;
      const chips = (act, list, on) => `<div class="chips sub">${list.map(([v, label]) =>
        `<button class="chip${v === on ? ' on' : ''}" data-act="${act}" data-v="${esc(v)}" aria-pressed="${v === on}">${label}</button>`).join('')}</div>`;
      return `<h1 class="page-title">${t('soldInStore')}</h1>
        <div class="sec"><div class="row" style="cursor:default">
          <div class="row-img">${photo ? `<img src="${esc(photo)}" alt="">` : ''}</div>
          <div class="row-main"><div class="row-title">${esc(L(p, 'name'))}</div><div class="row-sub">${money(p.price)}</div></div>
          ${left !== null ? `<div class="row-end"><b class="qty-n${left === 0 ? ' out' : left <= 2 ? ' low' : ''}">${left}</b></div>` : ''}</div></div>
        ${p.colors?.length ? `<div class="sec-h">${t('color')}</div>${chips('sell-color', p.colors.map((c) => [c.hex, `<i class="dot" style="background:${esc(c.hex)}"></i>${esc(L(c, 'name') || c.hex)}`]), S.sell.color)}` : ''}
        ${p.sizes?.length ? `<div class="sec-h">${t('size')}</div>${chips('sell-size', p.sizes.map((z) => [z, esc(z)]), S.sell.size)}` : ''}
        ${saleForm(p)}`;
    },
    main: () => saleMain(),
  };
  async function saveSale() {
    const p = saleProduct();
    if (S.saving || !p) return;
    const qty = num(S.sell.qty);
    const price = num(S.sell.price);
    const left = saleLeft(p);
    const bad = p.colors?.length && !S.sell.color ? t('saleNeedColor')
      : p.sizes?.length && !S.sell.size ? t('chooseSize')
      : qty < 1 ? t('saleQty')
      : price < 1 ? t('needSalePrice')
      : left !== null && left < qty ? t('saleNoStock', left) : '';
    if (bad) { TG.haptic.err(); toast(bad); return; }
    S.saving = true;
    ctx.updateMain();
    try {
      const r = await api.call('admin.store_sale', { id: p.id, key: vkey(S.sell.color, S.sell.size), qty, price, nonce: S.sell.nonce });
      putProduct(r.product);
      S.saving = false;
      TG.haptic.ok();
      toast(t('saleDone', r.sale.qty, money(r.sale.qty * r.sale.price)));
      reloadCatalog().catch(() => {});
      back();
    } catch (e) {
      S.saving = false;
      ctx.updateMain();
      if (e.message === 'stale' || e.message === 'unavailable') { TG.haptic.err(); toast(t('saleStale')); load(); } else fail(e);
    }
  }
  function putProduct(p) {
    const i = p ? S.adm.data.products.findIndex((x) => x.id === p.id) : -1;
    if (i >= 0) S.adm.data.products[i] = p;
    // The editor under this screen shows the new stock too; what the owner typed there stays as a change to it.
    if (i >= 0 && S.edit?.id === p.id) {
      for (const [k, n] of Object.entries(p.stock || {})) {
        if (S.edit.stock[k] === String(S.edit.base[k] ?? '')) S.edit.stock[k] = String(n);
        else if (S.edit.stock[k] !== undefined) S.edit.stock[k] = String(Math.max(0, num(S.edit.stock[k]) + n - (S.edit.base[k] || 0)));
        S.edit.base[k] = n;
      }
    }
  }
  A['sale-undo'] = async (d, el) => {
    const v = S.adm.report?.store?.find((x) => x.id === Number(d.id));
    if (!v || !(await TG.confirmBox(t(v.took_stock ? 'undoConfirm' : 'undoConfirmFree', L(v, 'name'), v.qty), t('undoYes'), t('cancelNo')))) return;
    el.disabled = true;
    try {
      const r = await api.call('admin.store_undo', { id: v.id });
      putProduct(r.product);
      TG.haptic.ok();
      toast(t(r.product ? 'undoDoneStock' : 'undoDone'));
      reloadCatalog().catch(() => {});
      loadReport();
      render();
    } catch (e) { el.disabled = false; fail(e); }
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

  // ---------- products (the list is in admin-tools.js) ----------
  A['adm-product'] = (d) => editProduct(S.adm.data.products.find((p) => p.id === Number(d.id)));

  function editProduct(p) {
    const src = p
      ? JSON.parse(JSON.stringify(p))
      : {
          name_uz: '', name_ru: '', desc_uz: '', desc_ru: '', price: '', old_price: '', sale_until: '',
          category_id: S.adm.data.categories[0]?.id ?? '', sizes: [], colors: [], photos: [],
          in_stock: true, visible: true, is_new: true, track_stock: false, stock: {}, fit: '', model_photos: [],
        };
    S.edit = {
      ...src,
      colors: (src.colors || []).map((c) => ({ ...c, photos: c.photos || [] })),
      price: src.price ? String(src.price) : '',
      old_price: src.old_price ? String(src.old_price) : '',
      sale_until: src.sale_until || '',
      fit: src.fit || '',
      model_photos: src.model_photos || [],
      sizesText: (src.sizes || []).join(', '),
      stock: Object.fromEntries(Object.entries(src.stock || {}).map(([k, v]) => [k, String(v)])),
      base: { ...(src.stock || {}) }, // what the editor loaded: the server keeps sales made meanwhile
      uploading: 0,
    };
    go('adm_product', { id: p?.id ?? null });
  }

  const field = (label, bind, val, extra = '') =>
    `<label class="field"><span>${esc(label)}</span><input class="in" data-bind="${bind}" value="${esc(val)}" ${extra}></label>`;
  // An empty date field: Telegram on a Mac draws today's date in it as if it were chosen,
  // so until a date is set the field says in words that there is none.
  const dateField = (label, bind, val, extra = '') =>
    `<label class="field date${val ? '' : ' none'}"><span>${esc(label)}</span><input class="in" type="date" data-bind="${bind}" value="${esc(val || '')}" ${extra}>
      <em aria-hidden="true">${t('noEndDate')}</em><button type="button" class="link-btn" data-act="clear-date">${t('noEndDateSet')}</button></label>`;
  const area = (label, bind, val, ph = '', max = 2000) =>
    `<label class="field"><span>${esc(label)}</span><textarea rows="3" data-bind="${bind}" placeholder="${esc(ph)}" maxlength="${max}">${esc(val)}</textarea></label>`;
  const toggle = (label, bind, on) =>
    `<label class="tgl-row"><span>${esc(label)}</span><input type="checkbox" class="switch" data-bind="${bind}" ${on ? 'checked' : ''}></label>`;
  const editSizes = (e) => e.sizesText.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)
    .filter((s, i, a) => a.indexOf(s) === i).slice(0, LIMITS.sizes);

  // The size hint in the words the buyer will read.
  const fitSeen = (e) => {
    const x = fitHint({ ...e, visible: true, in_stock: true, track_stock: false, sizes: editSizes(e) });
    return x ? t('fitSeen', t(`fit_${x.fit}${x.usual ? '' : '_any'}`, x.usual, x.take)) : t('fitNone');
  };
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
        ${e.copy && !r.id ? `<div class="sec-f" style="padding-top:0">${t('copyNote')}</div>` : ''}
        <div class="sec-h">${t('photos')}</div>
        <div class="sec"><div class="ph-row">${photos}${busy}
          ${e.photos.length + e.uploading < LIMITS.photos ? `<label class="ph add">${icon.camera}<span>${t('addPhoto')}</span><input type="file" accept="image/*" multiple data-upload></label>` : ''}</div></div>
        <div class="sec-f">${t('photosHint')}</div>
        ${e.photos.length > 1 ? `<div class="sec-h">${t('wornTitle')}</div>
        <div class="sec"><div class="cph worn-pick" role="group" aria-label="${t('wornTitle')}">${e.photos.map((u, k) => {
          const on = e.model_photos.includes(u);
          return `<button class="cph-i${on ? ' on' : ''}" data-act="ph-worn" data-i="${k}" aria-pressed="${on}" aria-label="${k + 1}"><img src="${esc(u)}" alt=""></button>`;
        }).join('')}</div></div>
        <div class="sec-f">${t('wornHint')}</div>` : ''}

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
          ${dateField(t('saleUntilLbl'), 'edit.sale_until', e.sale_until, `min="${deliveryClock().today}"`)}
        </div>
        <div class="sec-f">${t('oldPriceHint')} ${t('saleUntilHint')}</div>

        <div class="sec-h">${t('sizes')}</div>
        <div class="sec">
          ${field(t('sizes'), 'edit.sizesText', e.sizesText, `placeholder="${t('sizesPh')}" maxlength="300"`)}
          <div class="presets">${SIZE_PRESETS.map(([label, v]) => `<button data-act="size-preset" data-v="${v}">${label}</button>`).join('')}<button data-act="size-preset" data-v="">${t('oneSize')}</button></div>
        </div>
        <div class="sec-f">${t('sizesHint')}</div>
        ${editSizes(e).length ? `<div class="sec-h">${t('fitTitle')}</div>
        <div class="chips sub">${FITS.map((v) => `<button class="chip${e.fit === v ? ' on' : ''}" data-act="fit-set" data-v="${v}" aria-pressed="${e.fit === v}">${t(v === 'small' ? 'fitSmall' : v === 'large' ? 'fitLarge' : 'fitUsual')}</button>`).join('')}</div>
        <div class="sec-f">${esc(fitSeen(e))}</div>` : ''}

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
          <button class="opt-row-btn" data-act="adm-sell">${icon.store}${t('soldInStore')}</button>
          <button class="opt-row-btn" data-act="copy-product">${icon.copy}${t('copyProduct')}</button>
          <button class="opt-row-btn" data-act="post-product">${icon.send}${t('post')}</button>
          <button class="opt-row-btn" style="color:var(--destr)" data-act="del-product">${icon.trash}${t('del')}</button>
        </div>` : ''}`;
    },
    main: () => ({ text: t('save'), onClick: saveProduct, progress: S.saving || S.edit?.uploading > 0 }),
  };

  // Inputs that change the shape of the editor redraw it once the value is final.
  A.bound = (path, el, e) => {
    if (tools.bound(path, el, e) || market.bound(path, el, e)) return;
    if (path === 'cedit.size_chart') {
      const box = document.getElementById('chart-prev');
      if (box) box.innerHTML = chartTable(S.cedit.size_chart);
      return;
    }
    if (path === 'gedit.product_id') { render(); return; }
    if (path === 'adm.news.text') {
      const c = document.getElementById('news-count');
      if (c) c.textContent = `${S.adm.news.text.length} / ${LIMITS.news}`;
      return;
    }
    if (path === 'sell.qty' || path === 'sell.price') {
      const p = saleProduct();
      const box = document.getElementById('sale-prev');
      if (p && box) box.textContent = salePreview(p);
      return;
    }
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
    S.edit.model_photos = S.edit.model_photos.filter((x) => x !== u);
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
  A['ph-worn'] = (d) => {
    const u = S.edit.photos[Number(d.i)];
    const list = S.edit.model_photos;
    if (u) S.edit.model_photos = list.includes(u) ? list.filter((x) => x !== u) : [...list, u];
    TG.haptic.sel();
    render();
  };
  A['fit-set'] = (d) => { S.edit.fit = d.v; TG.haptic.sel(); render(); };
  A['size-preset'] = (d) => { S.edit.sizesText = d.v; render(); };
  A['col-add'] = (d) => {
    if (S.edit.colors.some((c) => c.hex === d.hex)) return;
    S.edit.colors.push({ hex: d.hex, name_uz: d.uz, name_ru: d.ru, photos: [] });
    TG.haptic.sel();
    render();
  };
  A['col-del'] = (d) => { S.edit.colors.splice(Number(d.i), 1); render(); };

  A.upload = async (input) => {
    if (market.upload(input)) return;
    const files = [...input.files].slice(0, Math.max(0, LIMITS.photos - S.edit.photos.length - S.edit.uploading));
    input.value = '';
    if (!files.length) return;
    const edit = S.edit;
    edit.uploading += files.length;
    render();
    for (const f of files) {
      try {
        const data = await api.photoData(f);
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
    const oldPrice = num(e.old_price);
    const saleBad = !e.sale_until ? '' : oldPrice <= price ? t('saleNeedsOld') : e.sale_until < deliveryClock().today ? t('salePast') : '';
    if (saleBad) { TG.haptic.err(); toast(saleBad); return; }
    const product = {
      id: cur().id || undefined,
      name_uz: e.name_uz, name_ru: e.name_ru, desc_uz: e.desc_uz, desc_ru: e.desc_ru,
      category_id: e.category_id ? Number(e.category_id) : null,
      price, old_price: oldPrice || null, sale_until: e.sale_until || null,
      sizes: editSizes(e),
      colors: e.colors.map((c) => ({ ...c, hex: c.hex.toLowerCase() })),
      photos: e.photos, in_stock: !!e.in_stock, visible: !!e.visible, is_new: !!e.is_new,
      track_stock: !!e.track_stock,
      stock: {}, fit: e.fit, model_photos: e.model_photos,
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
    S.cedit = c ? { size_chart: '', ...c } : { name_uz: '', name_ru: '', visible: true, size_chart: '' };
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
        <div class="sec-h">${t('sizeChart')}</div>
        <div class="chips sub">${CHART_PRESETS.map(([k], i) => `<button class="chip" data-act="chart-preset" data-i="${i}">${t(k)}</button>`).join('')}${
          c.size_chart ? `<button class="chip" data-act="chart-clear">${t('remove')}</button>` : ''}</div>
        <div class="sec">
          <label class="field"><textarea rows="7" class="mono-in" data-bind="cedit.size_chart" maxlength="${LIMITS.chart}" placeholder="${esc(t('chartPh'))}" aria-label="${t('sizeChart')}">${esc(c.size_chart || '')}</textarea></label>
          <div id="chart-prev">${chartTable(c.size_chart)}</div>
        </div>
        <div class="sec-f">${t('chartHint')}</div>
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
  A['chart-preset'] = async (d) => {
    if (S.cedit.size_chart?.trim() && !(await TG.confirmBox(t('chartReplace')))) return;
    S.cedit.size_chart = CHART_PRESETS[Number(d.i)][1].join('\n');
    TG.haptic.sel();
    render();
  };
  A['chart-clear'] = () => { S.cedit.size_chart = ''; render(); };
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
      const { report, views, promos } = await api.call('admin.report', { period: S.adm.period });
      if (seq === reportSeq) Object.assign(S.adm, { report, views, promoRep: promos });
    } catch (e) {
      if (seq === reportSeq) S.adm.report = { error: errText(e) };
    }
    if (cur().name === 'admin' && S.adm.tab === 'report') render();
  }
  TAB_HTML.report = () => reportBody() + viewsHTML() + digestHTML();
  function reportBody() {
    const chips = `<div class="chips sub line">${PERIODS.map(([k, label]) =>
      `<button class="chip${S.adm.period === k ? ' on' : ''}" data-act="report-period" data-v="${k}">${t(label)}</button>`).join('')}</div>`;
    const r = S.adm.report;
    if (!r) return chips + spinner();
    if (r.error) return chips + emptyBlock(icon.x, t('err'), r.error, `<button class="btn" data-act="report-period" data-v="${S.adm.period}">${t('retry')}</button>`);
    if (!r.orders && !r.store_n) return chips + emptyBlock(icon.chart, t('rNone'));
    const live = r.orders - r.canceled;
    const tile = (label, value, sub = '') => `<div class="tile"><small>${esc(label)}</small><b>${value}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
    const top = (r.top || []).map((x, i) => `<div class="row" style="cursor:default"><div class="rank">${i + 1}</div>
      <div class="row-main"><div class="row-title">${esc(L(x, 'name'))}</div><div class="row-sub">${x.qty} ${lang() === 'ru' ? 'шт.' : 'dona'}</div></div>
      <div class="row-end"><b>${fmt(x.amount)}</b></div></div>`).join('');
    const bySt = STATUSES.filter((s) => r.by_status?.[s]).map((s) => `<span class="pill st-${s}">${t(`st_${s}`)} · ${r.by_status[s]}</span>`).join(' ');
    const reviews = (r.reviews || []).map((x) => `<button class="row" data-act="adm-order" data-id="${x.id}">
      <div class="row-main"><div class="row-title"><span class="stars">${'★'.repeat(x.rating)}<i>${'★'.repeat(5 - x.rating)}</i></span> · №${x.id} · ${esc(x.customer_name)}</div>
      ${x.rating_comment ? `<div class="row-sub">«${esc(x.rating_comment)}»</div>` : ''}</div></button>`).join('');
    const store = (r.store || []).map((v) => `<div class="row" style="cursor:default">
      <div class="row-main"><div class="row-title">${esc(L(v, 'name'))}</div>
        <div class="row-sub">${esc([dateStr(v.created_at), v.color && L(v.color, 'name'), v.size, `${v.qty} × ${fmt(v.price)}`].filter(Boolean).join(' · '))}</div></div>
      <div class="row-end"><b>${fmt(v.amount)}</b><button class="link-btn sm-undo" data-act="sale-undo" data-id="${v.id}">${t('undo')}</button></div></div>`).join('');
    const exportBtn = `<div class="sec" style="margin-top:20px"><button class="opt-row-btn" data-act="report-export"${S.adm.exporting ? ' disabled' : ''}>${icon.receipt}${S.adm.exporting ? t('exporting') : t('exportXlsx')}</button></div>
      <div class="sec-f">${t('exportHint')}</div>`;
    return `${chips}
      <div class="tiles">
        ${tile(t('rRevenue'), money(r.revenue))}
        ${tile(t('rOrders'), r.orders, r.canceled ? `${t('rCanceled')}: ${r.canceled}` : '')}
        ${r.store_n ? tile(t('rStore'), money(r.store_revenue), t('rStoreN', r.store_n)) : ''}
        ${tile(t('rAvg'), money(live ? Math.round((r.revenue - (r.store_revenue || 0)) / live) : 0))}
        ${tile(t('rItems'), r.items)}
        ${tile(t('rPaid'), money(r.paid))}
        ${tile(t('rDelivered'), money(r.delivered))}
        ${r.discounts ? tile(t('rDiscounts'), money(r.discounts)) : ''}
        ${r.rating_n ? tile(t('rRating'), `★ ${Number(r.rating_avg).toFixed(1)}`, t('rRatingN', r.rating_n)) : ''}
      </div>
      <div class="sec-f">${t('rHint')}</div>
      ${bySt ? `<div class="st-pills">${bySt}</div>` : ''}
      ${top ? `<div class="sec-h">${t('rTop')}</div><div class="sec">${top}</div>` : ''}
      ${tools.promoReport()}
      ${store ? `<div class="sec-h">${t('rStoreList')}</div><div class="sec">${store}</div>${r.store_n > r.store.length ? `<div class="sec-f">${t('rStoreHint')}</div>` : ''}` : ''}
      ${reviews ? `<div class="sec-h">${t('rReviews')}</div><div class="sec">${reviews}</div>` : ''}
      ${exportBtn}`;
  }
  // Who looked, put in the cart and bought: totals, the products people look at but do not buy, the most viewed.
  function viewsHTML() {
    const v = S.adm.views;
    if (!S.adm.report || S.adm.report.error || !v) return ''; // the block above shows the spinner or the error
    const head = `<div class="sec-h" style="margin-top:26px">${t('vTitle')}</div>`;
    if (!v.viewers) return `${head}<div class="sec-f">${t('vNone')}</div>`;
    const pct = (n) => `${Math.round((n / v.viewers) * 100)}%`;
    const tile = (label, n, sub = '') => `<div class="tile"><small>${label}</small><b>${fmt(n)}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
    const items = v.items.map((x) => [x, S.adm.data.products.find((p) => p.id === x.id)]).filter(([, p]) => p);
    const row = ([x, p], why) => {
      const [code, detail] = why ? weakReason(p, x) : [];
      return `<button class="row" data-act="adm-product" data-id="${p.id}">
        <div class="row-img">${p.photos?.[0] ? `<img src="${esc(p.photos[0])}" alt="" loading="lazy">` : ''}</div>
        <div class="row-main"><div class="row-title">${esc(L(p, 'name') || '—')}</div>
          <div class="row-sub">${t('vLine', x.viewers, x.carted)}</div>
          ${why ? `<div class="row-sub why">${esc(t(`vWhy_${code}`, detail))}</div>` : ''}</div>
        <div class="row-end"><b>${x.buyers}</b><small>${t('vBuyers')}</small></div>${icon.chev}</button>`;
    };
    const weak = items.filter(([x]) => isWeak(x)).slice(0, 10);
    const top = S.adm.viewsAll ? items : items.slice(0, 5);
    return `${head}
      <div class="tiles three">
        ${tile(t('vLooked'), v.viewers)}${tile(t('vCarted'), v.carted, pct(v.carted))}${tile(t('vBought'), v.buyers, pct(v.buyers))}
      </div>
      <div class="sec-h">${t('vWeak')}</div>
      ${weak.length ? `<div class="sec">${weak.map((x) => row(x, true)).join('')}</div>` : `<div class="sec-f">${t('vWeakNone', WEAK_VIEWERS)}</div>`}
      <div class="sec-h">${t('vTop')}</div>
      <div class="sec">${top.map((x) => row(x)).join('')}</div>
      ${items.length > top.length ? `<div class="more-wrap"><button class="secondary" data-act="views-all">${t('vAll', items.length)}</button></div>` : ''}
      <div class="sec-f">${t('vHint', dmy(v.since))}</div>`;
  }
  A['views-all'] = () => { S.adm.viewsAll = true; render(); };
  // The morning summary in the bot: the hour (Tashkent), what counts as running out, and a test send.
  function digestHTML() {
    const st = S.adm.data.settings || {};
    const hour = Number(st.digest_hour) || 0;
    const low = Number(st.low_stock) || 2;
    const chip = (k, v, on, label) => `<button class="chip${on ? ' on' : ''}" data-act="digest-set" data-k="${k}" data-v="${v}">${label}</button>`;
    return `
      <div class="sec-h" style="margin-top:26px">${t('digestTitle')}</div>
      <div class="chips sub">${DIGEST_HOURS.map((h) => chip('digest_hour', h, hour === h, h ? `${h}:00` : t('off'))).join('')}</div>
      <div class="sec-f">${t('digestHint')}</div>
      <div class="sec-h">${t('lowStockLbl')}</div>
      <div class="chips sub">${LOW_STOCK.map((n) => chip('low_stock', n, low === n, t('lowN', n))).join('')}</div>
      <div class="sec" style="margin-top:12px"><button class="opt-row-btn" data-act="digest-now"${S.adm.digestBusy ? ' disabled' : ''}>${icon.send}${S.adm.digestBusy ? t('digestBusy') : t('digestNow')}</button></div>
      <div class="sec-f">${t('digestNowHint')}</div>`;
  }
  A['digest-set'] = async (d) => {
    if (d.k !== 'digest_hour' && d.k !== 'low_stock') return;
    try {
      const { settings } = await api.call('admin.save_settings', { settings: { ...S.adm.data.settings, [d.k]: Number(d.v) } });
      S.adm.data.settings = settings;
      S.sedit = { ...settings };
      TG.haptic.sel();
      toast(t('saved'));
      render();
    } catch (e) { fail(e); }
  };
  A['digest-now'] = async () => {
    if (S.adm.digestBusy) return;
    S.adm.digestBusy = true;
    render();
    try {
      await TG.ensureWriteAccess();
      await api.call('admin.digest', { lang: lang() });
      TG.haptic.ok();
      toast(t('digestSent'));
    } catch (e) { fail(e); }
    S.adm.digestBusy = false;
    if (cur().name === 'admin') render();
  };
  A['report-export'] = async () => {
    if (S.adm.exporting) return;
    S.adm.exporting = true;
    render();
    try {
      await TG.ensureWriteAccess();
      const r = await api.call('admin.export', { period: S.adm.period, lang: lang() });
      TG.haptic.ok();
      TG.alertBox(t('exportSent', r.count));
    } catch (e) { fail(e); }
    S.adm.exporting = false;
    if (cur().name === 'admin') render();
  };
  A['report-period'] = (d) => { S.adm.period = d.v; S.adm.viewsAll = false; TG.haptic.sel(); loadReport(); render(); };

  // ---------- marketing: promo codes, cart reminders, news ----------
  let mktSeq = 0;
  async function loadMarketing() {
    const seq = ++mktSeq;
    try {
      const r = await api.call('admin.marketing');
      if (seq === mktSeq) S.adm.mkt = r;
    } catch (e) {
      if (seq === mktSeq) S.adm.mkt = { error: errText(e) };
    }
    if (cur().name === 'admin' && S.adm.tab === 'marketing') render();
  }
  const promoWhat = (p) => (p.kind === 'percent' ? `−${p.value}%` : `−${money(p.value)}`);
  const made = (key) => { const r = tools.promoStat(key); return r?.orders ? t('prMade', r.orders, money(r.revenue)) : ''; };
  const promoSub = (p) => [
    made(p.code),
    p.min_total ? t('promoFrom', money(p.min_total)) : '',
    p.max_uses ? t('promoUsesOf', p.used, p.max_uses) : t('promoUses', p.used),
    p.until ? t('promoUntil', dmy(p.until)) : '',
    p.once_per_user ? t('promoOnce') : '',
  ].filter(Boolean).join(' · ');
  const promoDead = (p) => !p.active || (p.until && p.until < new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10)) ||
    (p.max_uses && p.used >= p.max_uses);

  // One-time codes made together are one line of the list: {batch, batch_name, codes, …the first code's terms}.
  const batchOf = (id) => {
    const codes = (S.adm.mkt?.promos || []).filter((p) => p.batch === id);
    return codes.length ? { ...codes[0], codes } : null;
  };
  const promoList = () => S.adm.mkt.promos
    .filter((p, i, a) => !p.batch || a.findIndex((x) => x.batch === p.batch) === i)
    .map((p) => (p.batch ? batchOf(p.batch) : p));
  const batchSub = (b) => [
    made(b.batch),
    t('batchUsed', b.codes.filter((p) => p.used).length, b.codes.length),
    b.min_total ? t('promoFrom', money(b.min_total)) : '',
    b.until ? t('promoUntil', dmy(b.until)) : '',
  ].filter(Boolean).join(' · ');

  TAB_HTML.marketing = () => {
    const m = S.adm.mkt;
    if (!m) return spinner();
    if (m.error) return emptyBlock(icon.x, t('err'), m.error, `<button class="btn" data-act="mkt-reload">${t('retry')}</button>`);
    const st = S.adm.data.settings;
    const promos = m.promos.length
      ? promoList().map((p) => p.codes ? `<button class="row" data-act="adm-batch" data-id="${esc(p.batch)}">
          <div class="row-main"><div class="row-title"><b>${esc(p.batch_name || t('batchNoName'))}</b> · ${promoWhat(p)}${p.codes.every(promoDead) ? ` · <span class="muted">${t('promoOff')}</span>` : ''}</div>
          <div class="row-sub">${esc(batchSub(p))}</div></div>${icon.chev}</button>`
        : `<button class="row" data-act="adm-promo" data-code="${esc(p.code)}">
          <div class="row-main"><div class="row-title"><b>${esc(p.code)}</b> · ${promoWhat(p)}${promoDead(p) ? ` · <span class="muted">${t('promoOff')}</span>` : ''}</div>
          <div class="row-sub">${esc(promoSub(p))}</div></div></button>`).join('')
      : `<div class="kv"><span class="muted">${t('promoNone')}</span></div>`;
    const hours = REMIND_HOURS.map((h) => `<button class="chip${(Number(st.remind_hours) || 0) === h ? ' on' : ''}" data-act="remind-set" data-v="${h}">${h ? t('hoursN', h) : t('off')}</button>`).join('');
    const ps = S.adm.data.products.filter((p) => p.visible);
    const n = S.adm.news;
    const stName = { sending: t('newsSending'), done: t('newsDone'), stopped: t('newsStopped') };
    const history = m.broadcasts.map((b) => `<div class="row" style="cursor:default">
      <div class="row-main"><div class="row-title">${esc(dateStr(b.created_at))} · <span class="pill bc-${b.status}">${stName[b.status] || b.status}</span></div>
      <div class="row-sub">${market.groupName(b.audience) ? `${esc(market.groupName(b.audience))} · ` : ''}${t('newsStats', b.sent, b.total, b.failed)} · ${esc(String(b.text).slice(0, 70))}${String(b.text).length > 70 ? '…' : ''}</div></div>
      ${b.status === 'sending' ? `<button class="btn ghost sm" data-act="news-stop" data-id="${b.id}">${t('stop')}</button>` : ''}</div>`).join('');
    return `
      <div class="sec-h">${t('promos')}</div>
      <div class="sec">${promos}</div>
      <div class="sec-f">${t('promoHint')}</div>

      <div class="sec-h">${t('gifts')}</div>
      <div class="sec">${giftRows()}</div>
      <div class="sec-f">${t('giftsHint')}</div>

      <div class="sec-h">${t('looks')}</div>
      <div class="sec">${market.lookRows()}</div>
      <div class="sec-f">${t('looksHint')}</div>

      <div class="sec-h">${t('posts')}</div>
      <div class="sec">${market.postRows()}</div>
      <div class="sec-f">${t('postsHint')}</div>

      <div class="sec-h">${t('remindTitle')}</div>
      <div class="chips sub">${hours}</div>
      <div class="sec-f">${t('remindHint', m.carts)}</div>

      <div class="sec-h">${t('newsTitle')}</div>
      <div class="sec">
        <label class="field"><span>${t('newsTextLbl')}</span><textarea rows="4" data-bind="adm.news.text" maxlength="${LIMITS.news}" placeholder="${esc(t('newsPh'))}">${esc(n.text)}</textarea></label>
        <div class="sec-f" id="news-count" style="margin:0 14px 6px;text-align:right">${n.text.length} / ${LIMITS.news}</div>
        <label class="field"><span>${t('newsProduct')}</span><select class="in" data-bind="adm.news.product_id">
          <option value="">${t('newsNoProduct')}</option>
          ${ps.map((p) => `<option value="${p.id}"${String(n.product_id) === String(p.id) ? ' selected' : ''}>${esc(L(p, 'name'))} · ${fmt(p.price)}</option>`).join('')}
        </select></label>
      </div>
      ${market.newsWho()}
      <div class="sec" style="margin-top:12px">
        <div class="acts">
          <button class="btn ghost" data-act="news-send" data-v="test"${S.adm.newsBusy ? ' disabled' : ''}>${icon.send}${t('newsTest')}</button>
          <button class="btn" data-act="news-send" data-v="all"${S.adm.newsBusy || !market.newsCount() ? ' disabled' : ''}>${t('newsSend', market.newsCount())}</button>
        </div>
      </div>
      <div class="sec-f">${t('newsHint')}</div>
      ${history ? `<div class="sec-h">${t('newsHistory')}</div><div class="sec">${history}</div>` : ''}
      ${m.waits ? `<div class="sec-f" style="margin-top:18px">🔔 ${t('waitsN', m.waits)}</div>` : ''}`;
  };
  A['mkt-reload'] = () => { S.adm.mkt = null; render(); loadMarketing(); };
  A['remind-set'] = async (d) => {
    const h = Number(d.v);
    try {
      const { settings } = await api.call('admin.save_settings', { settings: { ...S.adm.data.settings, remind_hours: h } });
      S.adm.data.settings = settings;
      S.sedit = { ...settings };
      TG.haptic.sel();
      toast(t('saved'));
      render();
    } catch (e) { fail(e); }
  };
  A['news-send'] = async (d) => {
    const n = S.adm.news;
    const test = d.v === 'test';
    if (n.text.trim().length < 2) { TG.haptic.err(); toast(t('newsText')); return; }
    if (!test && !(await TG.confirmBox(t('newsConfirm', market.newsCount())))) return;
    S.adm.newsBusy = true;
    render();
    try {
      if (test) await TG.ensureWriteAccess();
      await api.call('admin.broadcast', { text: n.text.trim(), product_id: n.product_id ? Number(n.product_id) : null, test, lang: lang(), audience: market.audience() });
      TG.haptic.ok();
      if (test) toast(t('newsTestSent'));
      else {
        toast(t('newsStarted'));
        S.adm.news = { ...n, text: '', product_id: '' };
        await loadMarketing();
      }
    } catch (e) { fail(e); }
    S.adm.newsBusy = false;
    if (cur().name === 'admin') render();
  };
  A['news-stop'] = async (d) => {
    if (!(await TG.confirmBox(t('newsStopConfirm')))) return;
    try {
      await api.call('admin.broadcast_stop', { id: Number(d.id) });
      await loadMarketing();
    } catch (e) { fail(e); loadMarketing(); }
  };

  function editPromo(p) {
    S.pedit = p
      ? { ...p, value: String(p.value), min_total: p.min_total ? String(p.min_total) : '', max_uses: p.max_uses ? String(p.max_uses) : '', until: p.until || '' }
      : { code: '', kind: 'percent', value: '10', min_total: '', max_uses: '', until: '', once_per_user: true, active: true, many: false, count: '20', name: '' };
    go('adm_promo', { code: p?.code ?? null });
  }
  A['adm-promo'] = (d) => editPromo(S.adm.mkt.promos.find((p) => p.code === d.code));
  V.adm_promo = {
    title: (r) => (r.code ? r.code : t('promoNew')),
    html(r) {
      const p = S.pedit;
      const many = (v, label, sub) => `<button class="opt${p.many === v ? ' on' : ''}" data-act="promo-many" data-v="${v ? 1 : 0}" role="radio" aria-checked="${p.many === v}"><div class="o-main">${label}<div class="o-sub">${sub}</div></div><span class="o-check">${p.many === v ? icon.check : ''}</span></button>`;
      const kind = (v, label) => `<button class="opt${p.kind === v ? ' on' : ''}" data-act="promo-kind" data-v="${v}" role="radio" aria-checked="${p.kind === v}"><div class="o-main">${label}</div><span class="o-check">${p.kind === v ? icon.check : ''}</span></button>`;
      return `<h1 class="page-title">${r.code ? esc(r.code) : t('promoNew')}</h1>
        ${r.code ? '' : `<div class="sec" role="radiogroup">${many(false, t('promoOne'), t('promoOneSub'))}${many(true, t('promoMany'), t('promoManySub'))}</div>`}
        <div class="sec"${r.code ? '' : ' style="margin-top:12px"'}>
          ${r.code ? `<div class="kv"><span>${t('promoCode')}</span><span><b>${esc(p.code)}</b></span></div>`
            : p.many ? field(t('batchCount', LIMITS.promoBatch), 'pedit.count', p.count, 'inputmode="numeric" maxlength="3"')
              + field(t('batchName'), 'pedit.name', p.name, `maxlength="40" autocomplete="off" placeholder="${esc(t('batchNamePh'))}"`)
              : `<label class="field gen"><span>${t('promoCode')}</span><input class="in" data-bind="pedit.code" value="${esc(p.code)}" maxlength="20" autocapitalize="characters" autocomplete="off" placeholder="NEWYEAR">
                <button type="button" class="link-btn" data-act="promo-gen">${t('promoGen')}</button></label>`}
        </div>
        <div class="sec-f">${r.code ? t('promoUsedN', p.used || 0) : p.many ? t('batchHint') : t('promoCodeHint')}</div>
        <div class="sec-h">${t('discount')}</div>
        <div class="sec" role="radiogroup">${kind('percent', t('promoPercent'))}${kind('amount', `${t('promoAmount')}, ${t('cur')}`)}</div>
        <div class="sec" style="margin-top:12px">
          ${field(p.kind === 'percent' ? t('promoValuePct') : `${t('promoValueSum')}, ${t('cur')}`, 'pedit.value', p.value, 'inputmode="numeric" maxlength="9"')}
          ${field(`${t('promoMinLbl')}, ${t('cur')}`, 'pedit.min_total', p.min_total, 'inputmode="numeric" placeholder="0" maxlength="9"')}
        </div>
        <div class="sec-h">${t('promoLimits')}</div>
        <div class="sec">
          ${p.many ? '' : field(t('promoMaxUses'), 'pedit.max_uses', p.max_uses, `inputmode="numeric" placeholder="${esc(t('unlimited'))}" maxlength="6"`)}
          ${dateField(t('promoUntilLbl'), 'pedit.until', p.until)}
          ${p.many ? '' : toggle(t('promoOnceLbl'), 'pedit.once_per_user', p.once_per_user) + toggle(t('promoActive'), 'pedit.active', p.active)}
        </div>
        <div class="sec-f">${t('promoLimitsHint')}</div>
        ${r.code ? tools.promoBrought(r.code) : ''}
        ${r.code ? `<div class="sec" style="margin-top:24px"><button class="opt-row-btn" style="color:var(--destr)" data-act="del-promo">${icon.trash}${t('del')}</button></div>` : ''}`;
    },
    main: () => (S.pedit.many ? { text: t('batchMake'), onClick: saveBatch, progress: S.saving } : { text: t('save'), onClick: savePromo, progress: S.saving }),
  };
  A['promo-many'] = (d) => { S.pedit.many = d.v === '1'; TG.haptic.sel(); render(); };
  A['promo-gen'] = () => { S.pedit.code = newCode(S.adm.data.settings.shop_name); TG.haptic.sel(); render(); };
  async function saveBatch() {
    if (S.saving) return;
    const p = S.pedit;
    const count = num(p.count);
    if (count < 1 || count > LIMITS.promoBatch) { TG.haptic.err(); toast(t('batchCountErr')); return; }
    const value = num(p.value);
    if (!value || (p.kind === 'percent' && value > 90)) { TG.haptic.err(); toast(t('promoValueErr')); return; }
    S.saving = true;
    ctx.updateMain();
    try {
      const { promos } = await api.call('admin.promo_batch', {
        count, name: p.name.trim(), promo: { kind: p.kind, value, min_total: num(p.min_total), until: p.until || null },
      });
      S.adm.mkt.promos.unshift(...promos);
      S.saving = false;
      TG.haptic.ok();
      toast(t('batchMade', promos.length));
      back();
      go('adm_batch', { id: promos[0].batch });
    } catch (e) { S.saving = false; ctx.updateMain(); fail(e); }
  }

  A['adm-batch'] = (d) => go('adm_batch', { id: d.id });
  V.adm_batch = {
    title: (r) => batchOf(r.id)?.batch_name || t('batchNoName'),
    html(r) {
      const b = batchOf(r.id);
      if (!b) return emptyBlock(icon.x, t('promoNone'), '');
      const free = b.codes.filter((p) => !promoDead(p));
      return `<h1 class="page-title">${esc(b.batch_name || t('batchNoName'))}</h1>
        <div class="sec">
          <div class="kv"><span>${t('discount')}</span><span><b>${promoWhat(b)}</b></span></div>
          <div class="kv"><span>${esc(batchSub(b))}</span></div>
          ${free.length ? `<button class="opt-row-btn" data-act="batch-copy">${icon.copy}${t('batchCopy', free.length)}</button>` : ''}
        </div>
        ${tools.promoBrought(b.batch)}
        <div class="sec-h">${t('promos')}</div>
        <div class="sec codes">${b.codes.map((p) => `<button class="row" data-act="code-copy" data-v="${esc(p.code)}">
          <span class="row-main code">${esc(p.code)}</span><span class="muted">${promoDead(p) ? t(p.used ? 'codeUsed' : 'promoOff') : t('codeFree')}</span></button>`).join('')}</div>
        <div class="sec-f">${t('batchCodeHint')}</div>
        <div class="sec" style="margin-top:24px"><button class="opt-row-btn" style="color:var(--destr)" data-act="del-batch">${icon.trash}${t('batchDel')}</button></div>`;
    },
  };
  // No clipboard: show the codes to copy by hand (a Telegram message box holds 256 characters).
  const copyCodes = async (text, done) => {
    if (await TG.copyText(text)) { TG.haptic.ok(); toast(done); } else TG.alertBox(text.slice(0, 250));
  };
  A['code-copy'] = (d) => copyCodes(d.v, t('codeCopied', d.v));
  A['batch-copy'] = () => copyCodes(batchOf(cur().id).codes.filter((p) => !promoDead(p)).map((p) => p.code).join('\n'), t('copied'));
  A['del-batch'] = async () => {
    const { id } = cur();
    const b = batchOf(id);
    if (!b || !(await TG.confirmBox(t('batchDelConfirm', b.codes.length)))) return;
    try {
      await api.call('admin.delete_batch', { batch: id });
      S.adm.mkt.promos = S.adm.mkt.promos.filter((p) => p.batch !== id);
      back();
    } catch (e) { fail(e); }
  };
  A['promo-kind'] = (d) => { S.pedit.kind = d.v; TG.haptic.sel(); render(); };
  async function savePromo() {
    if (S.saving) return;
    const p = S.pedit;
    const code = cleanCode(p.code);
    if (!/^[A-Z0-9_-]{3,20}$/.test(code)) { TG.haptic.err(); toast(t('promoCodeErr')); return; }
    const value = num(p.value);
    if (!value || (p.kind === 'percent' && value > 90)) { TG.haptic.err(); toast(t('promoValueErr')); return; }
    S.saving = true;
    ctx.updateMain();
    try {
      const { promo } = await api.call('admin.save_promo', {
        fresh: !cur().code,
        promo: { ...p, code, value, min_total: num(p.min_total), max_uses: num(p.max_uses) || null, until: p.until || null },
      });
      const list = S.adm.mkt.promos;
      const i = list.findIndex((x) => x.code === promo.code);
      if (i >= 0) list[i] = promo; else list.unshift(promo);
      S.saving = false;
      TG.haptic.ok();
      toast(t('saved'));
      back();
    } catch (e) { S.saving = false; ctx.updateMain(); fail(e); }
  }
  A['del-promo'] = async () => {
    if (!(await TG.confirmBox(t('promoDelConfirm')))) return;
    const code = cur().code;
    try {
      await api.call('admin.delete_promo', { code });
      S.adm.mkt.promos = S.adm.mkt.promos.filter((p) => p.code !== code);
      back();
    } catch (e) { fail(e); }
  };

  // ---------- settings ----------
  TAB_HTML.settings = () => {
    const s = S.sedit || {};
    const radio = (key, opts) => opts.map(([v, label]) =>
      `<button class="opt${(s[key] || opts[0][0]) === v ? ' on' : ''}" data-act="set-opt" data-k="${key}" data-v="${v}"><div class="o-main">${label}</div><span class="o-check">${(s[key] || opts[0][0]) === v ? icon.check : ''}</span></button>`).join('');
    const staff = S.adm.data.staff || [];
    const owners = S.adm.data.owners || [];
    const zones = S.adm.data.settings.zones || [];
    return `
      <div class="sec-h">${t('sShop')}</div>
      <div class="sec">
        ${field(t('shopName'), 'sedit.shop_name', s.shop_name || '', 'maxlength="120"')}
        ${field(t('taglineUz'), 'sedit.tagline_uz', s.tagline_uz || '', 'maxlength="140"')}
        ${field(t('taglineRu'), 'sedit.tagline_ru', s.tagline_ru || '', 'maxlength="140"')}
      </div>
      <div class="sec" style="margin-top:16px">${market.hallRow()}</div>
      <div class="sec-h">${t('sDelivery')}</div>
      <div class="sec">
        ${zones.length ? '' : `${field(`${t('deliveryPrice')}, ${t('cur')}`, 'sedit.delivery_price', s.delivery_price || '', 'inputmode="numeric" placeholder="0"')}
        ${field(`${t('freeFrom')}, ${t('cur')}`, 'sedit.free_from', s.free_from || '', 'inputmode="numeric" placeholder="0"')}`}
        ${field(t('pickupAddr'), 'sedit.pickup_address', s.pickup_address || '', 'maxlength="120"')}
      </div>
      <div class="sec-f">${zones.length ? t('pickupHint') : t('freeFromHint')}</div>
      <div class="sec-h">${t('zones')}</div>
      <div class="sec">
        ${zones.length ? zones.map((z, i) => `<button class="row" data-act="adm-zone" data-i="${i}"><div class="row-main">
          <div class="row-title">${esc(L(z, 'name'))}</div><div class="row-sub">${esc(zoneSub(z))}</div></div>${icon.chev}</button>`).join('')
          : `<div class="kv"><span class="muted">${t('zonesNone')}</span></div>`}
        ${zones.length < LIMITS.zones ? `<button class="opt-row-btn" data-act="adm-zone" data-i="-1">${icon.plus}${t('zoneAdd')}</button>` : ''}
      </div>
      <div class="sec-f">${t('zonesHint')}</div>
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
      <div class="sec-h">${t('sPayHours')}</div>
      <div class="chips sub">${PAY_HOURS.map((h) => `<button class="chip${(Number(s.pay_hours) || 0) === h ? ' on' : ''}" data-act="set-opt" data-k="pay_hours" data-v="${h}">${h ? t('hoursN', h) : t('off')}</button>`).join('')}</div>
      <div class="sec-f">${t('payHoursHint')}</div>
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

  // ---------- gifts for the sum of an order (saved at once, like the zones) ----------
  const giftList = () => S.adm.data.settings.gifts || [];
  // What the owner should know about a gift: how many are left, or that buyers do not see it.
  function giftSub(g) {
    const item = giftItem(g, S.adm.data.products);
    if (!item) return `<span class="warn-in">${t('giftGone')}</span>`;
    if (!item.tracked) return t('giftNoCount');
    const p = S.adm.data.products.find((x) => x.id === g.product_id);
    return t('giftLeft', totalStock(p));
  }
  function giftRows() {
    const list = giftList();
    return `${list.length ? list.map((g, i) => {
      const p = g.product_id && S.adm.data.products.find((x) => x.id === g.product_id);
      const photo = p ? photosFor(p, p.colors?.[0]?.hex)[0] : '';
      return `<button class="row" data-act="adm-gift" data-i="${i}"><div class="row-img gift-img">${photo ? `<img src="${esc(photo)}" alt="" loading="lazy">` : icon.gift}</div>
        <div class="row-main"><div class="row-title">${esc(L(p || g, 'name') || '—')}</div><div class="row-sub">${t('giftFromS', money(g.from))} · ${giftSub(g)}</div></div>${icon.chev}</button>`;
    }).join('') : `<div class="kv"><span class="muted">${t('giftsNone')}</span></div>`}
      ${list.length < LIMITS.gifts ? `<button class="opt-row-btn" data-act="adm-gift" data-i="-1">${icon.plus}${t('giftAdd')}</button>` : ''}`;
  }
  A['adm-gift'] = (d) => {
    const i = Number(d.i);
    const g = giftList()[i];
    let n = giftList().length + 1;
    while (giftList().some((x) => x.id === `g${n}`)) n += 1;
    S.gedit = g ? { ...g, from: String(g.from), product_id: String(g.product_id || '') } : { id: `g${n}`, from: '', product_id: '', name_uz: '', name_ru: '' };
    go('adm_gift', { i: g ? i : -1 });
  };
  V.adm_gift = {
    title: (r) => t(r.i >= 0 ? 'giftEdit' : 'giftNew'),
    html(r) {
      const g = S.gedit;
      // Only things without sizes: nobody could tell which size to put in.
      const ps = S.adm.data.products.filter((p) => String(p.id) === g.product_id || (p.visible && !p.sizes?.length));
      const left = (p) => (p.track_stock ? ` · ${t('giftLeft', totalStock(p))}` : p.in_stock ? '' : ` · ${t('out')}`);
      const own = Number(g.product_id) ? giftItem({ ...g, product_id: Number(g.product_id) }, S.adm.data.products) : true;
      return `<h1 class="page-title">${t(r.i >= 0 ? 'giftEdit' : 'giftNew')}</h1>
        <div class="sec">
          ${field(`${t('giftFrom')}, ${t('cur')}`, 'gedit.from', g.from, 'inputmode="numeric" placeholder="500000" maxlength="9"')}
          <label class="field"><span>${t('giftWhat')}</span><select class="in" data-bind="gedit.product_id">
            <option value="">${t('giftText')}</option>
            ${ps.map((p) => `<option value="${p.id}"${String(p.id) === g.product_id ? ' selected' : ''}>${esc(L(p, 'name'))} · ${fmt(p.price)}${left(p)}</option>`).join('')}
          </select></label>
          ${g.product_id ? '' : `${field(t('giftNameUz'), 'gedit.name_uz', g.name_uz, 'maxlength="60" placeholder="Paypoq, 1 juft"')}
          ${field(t('giftNameRu'), 'gedit.name_ru', g.name_ru, 'maxlength="60" placeholder="Носки, 1 пара"')}`}
        </div>
        ${own ? '' : `<div class="sec-f warn-text">${t('giftGone')}</div>`}
        <div class="sec-f">${t('giftWhatHint')}</div>
        ${r.i >= 0 ? `<div class="sec" style="margin-top:24px"><button class="opt-row-btn" style="color:var(--destr)" data-act="del-gift">${icon.trash}${t('del')}</button></div>` : ''}`;
    },
    main: () => ({ text: t('save'), onClick: saveGift, progress: S.saving }),
  };
  async function saveGifts(gifts) {
    const { settings } = await api.call('admin.save_settings', { settings: { ...S.adm.data.settings, gifts } });
    S.adm.data.settings = settings;
    if (S.sedit) S.sedit.gifts = settings.gifts; // keep the other unsaved settings as they are
    await reloadCatalog();
  }
  async function saveGift() {
    if (S.saving) return;
    const g = S.gedit;
    const item = { id: g.id, from: num(g.from), product_id: Number(g.product_id) || null, name_uz: g.name_uz, name_ru: g.name_ru };
    const others = giftList().filter((_, k) => k !== cur().i);
    const bad = !item.from ? 'giftFromErr' : others.some((x) => x.from === item.from) ? 'giftDupErr'
      : !item.product_id && !String(item.name_uz).trim() && !String(item.name_ru).trim() ? 'giftNameErr' : '';
    if (bad) { TG.haptic.err(); toast(t(bad)); return; }
    S.saving = true;
    ctx.updateMain();
    try {
      await saveGifts([...others, item]);
      S.saving = false;
      TG.haptic.ok();
      toast(t('saved'));
      back();
    } catch (e) { S.saving = false; ctx.updateMain(); fail(e); }
  }
  A['del-gift'] = async () => {
    if (!(await TG.confirmBox(t('giftDelConfirm')))) return;
    const i = cur().i;
    try {
      await saveGifts(giftList().filter((_, k) => k !== i));
      toast(t('saved'));
      back();
    } catch (e) { fail(e); }
  };

  // ---------- delivery zones (saved at once, apart from the other settings) ----------
  function editZone(i) {
    const zones = S.adm.data.settings.zones || [];
    const z = zones[i];
    let n = zones.length + 1;
    while (zones.some((x) => x.id === `z${n}`)) n += 1;
    S.zedit = z
      ? { ...z, price: z.price ? String(z.price) : '', free_from: z.free_from ? String(z.free_from) : '',
        days_min: String(z.days_min || 1), days_max: String(z.days_max || 1) }
      : { id: `z${n}`, name_uz: '', name_ru: '', price: '', free_from: '', slots: !zones.length, days_min: '2', days_max: '4' };
    go('adm_zone', { i: z ? i : -1 });
  }
  A['adm-zone'] = (d) => editZone(Number(d.i));
  V.adm_zone = {
    title: (r) => (r.i >= 0 ? L(S.zedit, 'name') || t('zones') : t('zoneNew')),
    html(r) {
      const z = S.zedit;
      const how = (v, label, sub) => `<button class="opt${z.slots === v ? ' on' : ''}" data-act="zone-how" data-v="${v ? 1 : 0}" role="radio" aria-checked="${z.slots === v}">
        <div class="o-main"><div>${label}</div><div class="o-sub">${sub}</div></div><span class="o-check">${z.slots === v ? icon.check : ''}</span></button>`;
      return `<h1 class="page-title">${r.i >= 0 ? esc(L(z, 'name') || t('zones')) : t('zoneNew')}</h1>
        <div class="sec">
          ${field(t('zoneNameUz'), 'zedit.name_uz', z.name_uz, 'maxlength="60" placeholder="Toshkent shahri"')}
          ${field(t('zoneNameRu'), 'zedit.name_ru', z.name_ru, 'maxlength="60" placeholder="Ташкент"')}
        </div>
        <div class="sec" style="margin-top:12px">
          ${field(`${t('zonePrice')}, ${t('cur')}`, 'zedit.price', z.price, 'inputmode="numeric" placeholder="0" maxlength="9"')}
          ${field(`${t('freeFrom')}, ${t('cur')}`, 'zedit.free_from', z.free_from, 'inputmode="numeric" placeholder="0" maxlength="9"')}
        </div>
        <div class="sec-f">${t('zoneFreeHint')}</div>
        <div class="sec-h">${t('zoneHow')}</div>
        <div class="sec" role="radiogroup">${how(true, t('zoneSlotsOpt'), t('zoneSlotsSub'))}${how(false, t('zoneDaysOpt'), t('zoneDaysSub'))}</div>
        ${z.slots ? '' : `<div class="sec" style="margin-top:12px">
          ${field(t('zoneDaysMin'), 'zedit.days_min', z.days_min, 'inputmode="numeric" maxlength="2"')}
          ${field(t('zoneDaysMax'), 'zedit.days_max', z.days_max, 'inputmode="numeric" maxlength="2"')}
        </div>`}
        ${r.i >= 0 ? `<div class="sec" style="margin-top:24px"><button class="opt-row-btn" style="color:var(--destr)" data-act="del-zone">${icon.trash}${t('del')}</button></div>` : ''}`;
    },
    main: () => ({ text: t('save'), onClick: saveZone, progress: S.saving }),
  };
  A['zone-how'] = (d) => { S.zedit.slots = d.v === '1'; TG.haptic.sel(); render(); };
  async function saveZones(zones) {
    const { settings } = await api.call('admin.save_settings', { settings: { ...S.adm.data.settings, zones } });
    S.adm.data.settings = settings;
    if (S.sedit) S.sedit.zones = settings.zones; // keep the other unsaved settings as they are
    await reloadCatalog();
  }
  async function saveZone() {
    if (S.saving) return;
    const z = S.zedit;
    if (!z.name_uz.trim() && !z.name_ru.trim()) { TG.haptic.err(); toast(t('zoneNameErr')); return; }
    const item = { ...z, price: num(z.price), free_from: num(z.free_from), days_min: num(z.days_min), days_max: num(z.days_max) };
    const list = [...(S.adm.data.settings.zones || [])];
    if (cur().i >= 0) list[cur().i] = item; else list.push(item);
    S.saving = true;
    ctx.updateMain();
    try {
      await saveZones(list);
      S.saving = false;
      TG.haptic.ok();
      toast(t('saved'));
      back();
    } catch (e) { S.saving = false; ctx.updateMain(); fail(e); }
  }
  A['del-zone'] = async () => {
    if (!(await TG.confirmBox(t('zoneDelConfirm')))) return;
    const i = cur().i;
    try {
      await saveZones((S.adm.data.settings.zones || []).filter((_, k) => k !== i));
      toast(t('saved'));
      back();
    } catch (e) { fail(e); }
  };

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

  tools = installTools(ctx, { TAB_HTML, field, dateField, toggle, num, kv, fail, putOrder, orderById, fetchOrder });
  market = installMarket(ctx, { field, area, toggle, num, fail, loadMarketing });

  // Links from Telegram: o_<id> opens an order, rs_<id> the stock of one product.
  return {
    openOrder(id) {
      S.stack = [{ name: 'profile' }];
      go('admin');
      load();
      openOrder(id);
    },
    openTab(tab, stockFilter) {
      S.adm.tab = tab;
      if (stockFilter) S.adm.stockFilter = stockFilter;
      S.adm.stockProduct = null;
      S.stack = [{ name: 'profile' }];
      go('admin');
      load();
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
