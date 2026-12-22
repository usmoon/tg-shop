// More admin tools, apart from admin.js: the product list with one action for many products, changing an order,
// and what each promo code brought. `adm` holds the helpers of admin.js.
import { t, lang, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';
import {
  totalStock, photosFor, LIMITS, SLOTS, slotOpen, deliveryClock, zonesOf, needsSlot, variantQty,
  editOrder, orderChanges, withoutOrder, salePrice, regularPrice,
} from './shared.js';

const dmy = (d) => (d ? String(d).split('-').reverse().join('.') : '');
const pcs = (n) => `${n} ${lang() === 'ru' ? 'шт.' : 'dona'}`;

export function installTools(ctx, adm) {
  const { S, V, A, render, go, back, cur, toast, esc, errText, emptyBlock, reloadCatalog, openSheet, closeSheet } = ctx;
  const { TAB_HTML, field, dateField, toggle, num, kv, fail, putOrder, orderById } = adm;
  const products = () => S.adm.data?.products || [];
  S.adm.pick = null; // ids of the marked products; null while nothing is being marked
  S.bsale = null;    // the discount for the marked products: { pct, until }
  S.oedit = null;    // an order that is being changed

  // ---------- the product list; several products can be marked ----------
  TAB_HTML.products = () => {
    const ps = products();
    if (!ps.length) return emptyBlock(icon.bag, t('noProducts'), t('noProductsHint'));
    const pick = S.adm.pick;
    const catName = (id) => L(S.adm.data.categories.find((c) => c.id === id), 'name') || t('noCat');
    const bar = `<div class="list-bar"><span aria-live="polite">${pick ? t('pickedN', pick.size) : t('productsN', ps.length)}</span>
      <button class="link-btn" data-act="pick-mode" data-v="${pick ? 0 : 1}">${t(pick ? 'pickOff' : 'pick')}</button></div>`;
    // While marking: one tap marks a whole category.
    const groups = [['all', t('all'), ps], ...S.adm.data.categories.map((c) => [String(c.id), L(c, 'name'), ps.filter((p) => p.category_id === c.id)])].filter(([, , list]) => list.length);
    const chips = pick ? `<div class="chips sub line">${groups.map(([k, label, list]) => {
      const on = list.every((p) => pick.has(p.id));
      return `<button class="chip${on ? ' on' : ''}" data-act="pick-group" data-v="${k}" aria-pressed="${on}">${esc(label)} · ${list.length}</button>`;
    }).join('')}</div>` : '';
    return `${bar}${chips}<div class="sec">${ps.map((p) => {
      const n = p.track_stock ? totalStock(p) : null;
      const out = p.track_stock ? n === 0 : !p.in_stock;
      const on = !!pick?.has(p.id);
      return `<button class="row${on ? ' marked' : ''}" data-act="${pick ? 'pick' : 'adm-product'}" data-id="${p.id}"${pick ? ` aria-pressed="${on}"` : ''}>
        ${pick ? `<span class="o-check${on ? ' on' : ''}">${on ? icon.check : ''}</span>` : ''}
        <div class="row-img">${p.photos?.[0] ? `<img src="${esc(p.photos[0])}" alt="" loading="lazy">` : ''}</div>
        <div class="row-main">
          <div class="row-title">${esc(L(p, 'name') || '—')}</div>
          <div class="row-sub">${p.old_price > p.price ? `<s>${fmt(p.old_price)}</s> ` : ''}${money(p.price)}${p.sale_until ? ` · ⏳ ${esc(dmy(p.sale_until).slice(0, 5))}` : ''} · ${esc(catName(p.category_id))}${n ? ` · ${pcs(n)}` : ''}</div>
        </div>
        <div class="row-end">
          ${!p.visible ? `<span class="pill">${t('hidden')}</span>` : ''}
          ${out ? `<span class="pill st-canceled">${t('out')}</span>` : ''}
        </div>${pick ? '' : icon.chev}
      </button>`;
    }).join('')}</div>`;
  };
  A['pick-mode'] = (d) => { S.adm.pick = d.v === '1' ? new Set() : null; TG.haptic.sel(); render(); };
  A.pick = (d) => {
    const id = Number(d.id);
    if (!S.adm.pick.delete(id)) S.adm.pick.add(id);
    TG.haptic.sel();
    render();
  };
  A['pick-group'] = (d) => {
    const list = products().filter((p) => d.v === 'all' || p.category_id === Number(d.v));
    const on = list.every((p) => S.adm.pick.has(p.id));
    list.forEach((p) => S.adm.pick[on ? 'delete' : 'add'](p.id));
    TG.haptic.sel();
    render();
  };
  const picked = () => products().filter((p) => S.adm.pick?.has(p.id));
  const pickMain = () => (S.adm.pick.size ? { text: t('bulkDo', S.adm.pick.size), onClick: bulkSheet } : null);
  function bulkSheet() {
    const ps = picked();
    const item = (act, v, ic, title, sub, bad = false) => `<button class="row" data-act="${act}" data-v="${v}"${bad ? ' style="color:var(--destr)"' : ''}>${icon[ic]}
      <div class="row-main"><div class="row-title">${title}</div><div class="row-sub">${sub}</div></div></button>`;
    TG.haptic.tap();
    openSheet(t('pickedN', ps.length), `<div class="more-list">
      ${item('bulk-sale', '', 'tag', t('bulkSale'), t('bulkSaleSub'))}
      ${ps.some((p) => p.visible) ? item('bulk-post', '', 'send', t('bulkPost'), t('bulkPostSub')) : ''}
      ${ps.some((p) => p.old_price > p.price) ? item('bulk', 'sale_off', 'refresh', t('bulkOff'), t('bulkOffSub')) : ''}
      ${ps.some((p) => p.visible) ? item('bulk', 'hide', 'eyeOff', t('bulkHide'), t('bulkHideSub')) : ''}
      ${ps.some((p) => !p.visible) ? item('bulk', 'show', 'eye', t('bulkShow'), t('bulkShowSub')) : ''}
      ${item('bulk', 'delete', 'trash', t('del'), t('bulkDelSub'), true)}</div>`);
  }
  async function runBulk(op, extra = {}) {
    const ids = picked().map((p) => p.id);
    if (!ids.length || S.saving) return false;
    S.saving = true;
    ctx.updateMain();
    try {
      let done = 0;
      for (let i = 0; i < ids.length; i += LIMITS.bulk) {
        const r = await api.call('admin.bulk_products', { ids: ids.slice(i, i + LIMITS.bulk), op, ...extra });
        if (r.deleted) S.adm.data.products = products().filter((p) => !r.deleted.includes(p.id));
        (r.products || []).forEach((p) => { const k = products().findIndex((x) => x.id === p.id); if (k >= 0) S.adm.data.products[k] = p; });
        done += (r.deleted || r.products).length;
      }
      S.saving = false;
      S.adm.pick = null;
      TG.haptic.ok();
      toast(t('bulkDone', done));
      reloadCatalog().catch(() => {});
      return true;
    } catch (e) {
      S.saving = false;
      ctx.updateMain();
      fail(e);
      return false;
    }
  }
  A.bulk = async (d) => {
    closeSheet(true);
    const n = S.adm.pick.size;
    if (d.v === 'delete' && !(await TG.confirmBox(t('bulkDelConfirm', n), t('del'), t('cancelNo')))) return;
    if (d.v === 'sale_off' && !(await TG.confirmBox(t('bulkOffConfirm', n)))) return;
    if (await runBulk(d.v)) render();
  };
  A['bulk-sale'] = () => {
    closeSheet(true);
    S.bsale = { pct: '20', until: '' };
    go('adm_bulk');
  };
  const pctOk = () => { const n = num(S.bsale.pct); return n >= 1 && n <= 90 ? n : 0; };
  const saleRows = () => {
    const pct = pctOk();
    return picked().map((p) => `<div class="row" style="cursor:default"><div class="row-main"><div class="row-title">${esc(L(p, 'name') || '—')}</div>
      <div class="row-sub">${p.old_price > p.price ? t('bulkNow', money(p.price)) : t('bulkRegular')}</div></div>
      <div class="row-end"><b>${pct ? fmt(salePrice(regularPrice(p), pct)) : '—'}</b><small><s>${fmt(regularPrice(p))}</s></small></div></div>`).join('');
  };
  V.adm_bulk = {
    title: () => t('bulkSale'),
    html() {
      const b = S.bsale;
      return `<h1 class="page-title">${t('bulkSale')}</h1>
        <div class="chips sub">${[10, 20, 30, 50].map((n) => `<button class="chip${num(b.pct) === n ? ' on' : ''}" data-act="bulk-pct" data-v="${n}">−${n}%</button>`).join('')}</div>
        <div class="sec" style="margin-top:12px">
          ${field(t('promoValuePct'), 'bsale.pct', b.pct, 'inputmode="numeric" maxlength="2" data-live')}
          ${dateField(t('saleUntilLbl'), 'bsale.until', b.until, `min="${deliveryClock().today}"`)}
        </div>
        <div class="sec-f">${t('bulkSaleHint')}</div>
        <div class="sec-h">${t('bulkPreview')}</div>
        <div class="sec" id="bulk-prev">${saleRows()}</div>`;
    },
    main: () => ({ text: `${t('bulkSale')} · ${S.adm.pick?.size || 0}`, onClick: saveBulkSale, progress: S.saving }),
  };
  A['bulk-pct'] = (d) => { S.bsale.pct = d.v; TG.haptic.sel(); render(); };
  async function saveBulkSale() {
    const pct = pctOk();
    if (!pct) { TG.haptic.err(); toast(t('promoValueErr')); return; }
    if (S.bsale.until && S.bsale.until < deliveryClock().today) { TG.haptic.err(); toast(t('salePast')); return; }
    if (await runBulk('sale', { pct, until: S.bsale.until || null })) back();
  }

  // ---------- a copy of a product ----------
  // The photos are not copied: a photo file belongs to one product and is deleted together with it.
  A['copy-product'] = () => {
    const e = S.edit;
    const old = num(e.old_price);
    const { id, version, sort, created_at, updated_at, ...rest } = e;
    S.edit = {
      ...rest, copy: true, price: old > num(e.price) ? String(old) : e.price, old_price: '', sale_until: '',
      photos: [], model_photos: [], colors: e.colors.map((c) => ({ ...c, photos: [] })),
      visible: true, is_new: true, in_stock: true, stock: {}, base: {}, uploading: 0,
    };
    cur().id = null; // "back" leads to the list, not to the product it was made from
    TG.haptic.ok();
    toast(t('copyMade'));
    render(0);
  };

  // ---------- changing an order ----------
  const canEdit = (o) => ['new', 'accepted', 'shipping'].includes(o.status);
  const whereOf = (o) => (o.delivery === 'pickup' ? 'pickup' : o.zone ? `z:${o.zone.id}` : 'courier');
  let uid = 0;
  function startEdit(o, promo) {
    const clock = deliveryClock();
    S.oedit = {
      id: o.id, rev: o.rev, was: o, promo: promo || null, name: o.customer_name, phone: o.phone, where: whereOf(o), address: o.address || '',
      date: o.delivery_date || clock.tomorrow, slot: o.delivery_slot || SLOTS[0], point: !!o.location, q: '',
      items: o.items.map((i) => ({ k: ++uid, id: Number(i.id), size: i.size || '', color: i.color?.hex || '', qty: i.qty })),
    };
  }
  // The order, the goods and the prices are read again first: the panel may have been open for an hour.
  async function freshOrder(id) {
    const [r, d] = await Promise.all([api.call('admin.order', { id }), api.call('admin.data')]);
    putOrder(r.order);
    S.adm.data = d;
    return r;
  }
  A['adm-edit'] = async (d, el) => {
    el.disabled = true;
    try {
      const { order, promo } = await freshOrder(Number(d.id));
      if (!canEdit(order)) { toast(t('staleOrder')); render(); return; }
      startEdit(order, promo);
      go('adm_edit', { id: order.id });
    } catch (e) { el.disabled = false; fail(e); }
  };
  const editBody = (e) => ({
    items: e.items.map((i) => ({ id: i.id, size: i.size || null, color: i.color || null, qty: i.qty })),
    customer: {
      name: e.name, phone: e.phone, delivery: e.where === 'pickup' ? 'pickup' : 'courier', zone: e.where.startsWith('z:') ? e.where.slice(2) : null,
      address: e.address, date: e.date, slot: e.slot, location: e.point,
    },
  });
  const goodOf = (i) => products().find((p) => p.id === i.id);
  const nameOf = (i) => L(goodOf(i) || S.oedit.was.items.find((x) => Number(x.id) === i.id) || {}, 'name') || '—';
  // The new order as the server will count it, or the reason why it cannot be saved.
  function calc() {
    const e = S.oedit;
    const open = e.items.find((i) => { const p = goodOf(i); return p && ((p.sizes?.length && !i.size) || (p.colors?.length && !i.color)); });
    if (open) return { bad: t('oeNeed', nameOf(open)) };
    try {
      const next = editOrder(e.was, products(), S.adm.data.settings, editBody(e), e.promo);
      return { next, changes: orderChanges(e.was, next) };
    } catch (err) {
      return { bad: err.message === 'unavailable' ? t('oeNoStock') : err.message === 'empty' ? t('oeEmpty') : errText(err) };
    }
  }
  function lineHTML(i, k, shelf) {
    const e = S.oedit;
    const p = shelf.find((x) => x.id === i.id);
    const was = e.was.items.filter((x) => Number(x.id) === i.id);
    const price = was[0]?.price ?? p?.price ?? 0;
    const photo = p ? photosFor(p, i.color)[0] : was[0]?.photo;
    const left = (hex, size) => variantQty({ ...p, visible: true }, hex, size);
    const mark = (n) => (n === Infinity ? '' : n ? ` (${n})` : ` · ${t('oeNone')}`);
    const pickOf = (what, list, value, empty) => `<select class="oe-s${value ? '' : ' none'}" data-bind="oedit.items.${k}.${what}" aria-label="${t(what)}">
      ${value ? '' : `<option value="" selected>${empty}</option>`}
      ${list.map(([v, label, n]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}${n === 0 && v !== value ? ' disabled' : ''}>${esc(label)}${n === undefined ? '' : mark(n)}</option>`).join('')}</select>`;
    const sizes = (p?.sizes || []).map((z) => [z, z, p.colors?.length && !i.color ? undefined : left(i.color, z)]);
    const colors = (p?.colors || []).map((c) => [c.hex, L(c, 'name') || c.hex, p.sizes?.length ? undefined : left(c.hex, '')]);
    const meta = [was[0]?.color && L(was[0].color, 'name'), was[0]?.size].filter(Boolean).join(' · ');
    return `<div class="oe-line">
      <div class="row-img">${photo ? `<img src="${esc(photo)}" alt="">` : ''}</div>
      <div class="row-main">
        <div class="row-title">${esc(nameOf(i))}</div>
        <div class="row-sub">${i.qty} × ${fmt(price)} = ${fmt(price * i.qty)}${p ? '' : ` · ${esc(meta)}`}</div>
        ${p ? '' : `<div class="row-sub why">${t('oeGone')}</div>`}
        ${colors.length || sizes.length ? `<div class="oe-sel">${colors.length ? pickOf('color', colors, i.color, t('oeColor')) : ''}${sizes.length ? pickOf('size', sizes, i.size, t('oeSize')) : ''}</div>` : ''}
        <div class="oe-foot"><div class="qty"><button data-act="oe-qty" data-k="${k}" data-d="-1" aria-label="${t('less')}"${i.qty <= 1 ? ' disabled' : ''}>−</button><span>${i.qty}</span><button data-act="oe-qty" data-k="${k}" data-d="1" aria-label="${t('more')}"${i.qty >= LIMITS.qty ? ' disabled' : ''}>+</button></div>
          <button class="link-btn" data-act="oe-del" data-k="${k}">${t('oeRemove')}</button></div>
      </div></div>`;
  }
  function sumHTML() {
    const e = S.oedit;
    const { next, bad, changes } = calc();
    if (bad) return `<div class="kv"><span class="warn-in">${esc(bad)}</span></div>`;
    const o = e.was;
    const paid = o.paid ? o.paid_total ?? o.total : null;
    const row = (label, value, before, cls = '') => `<div class="sum-row${cls}"><span>${label}</span><span>${before !== undefined && !value.startsWith(before) ? `<s>${before}</s> ` : ''}${value}</span></div>`;
    const del = (x, f) => (x.delivery_price ? f(x.delivery_price) : t('free'));
    const giftOf = (x) => (x.gift ? L(x.gift, 'name') : '');
    return `<div style="padding:10px 14px">
      ${row(t('goods'), money(next.subtotal), fmt(o.subtotal))}
      ${(next.looks || o.looks || []).map((x) => { const y = next.looks?.find((z) => z.id === x.id); return row(esc(t('lookLine', L(x, 'name'), x.pct)), y ? `−${money(y.off)}` : money(0), y && o.looks?.some((z) => z.id === x.id && z.off === y.off) ? undefined : `−${fmt(o.looks?.find((z) => z.id === x.id)?.off || 0)}`, ' disc'); }).join('')}
      ${o.promo_code && (next.discount || o.discount) ? row(`${t('discount')} · ${esc(o.promo_code)}`, `−${money(next.discount)}`, `−${fmt(o.discount)}`, ' disc') : ''}
      ${row(t('delivery'), del(next, money), del(o, fmt))}
      ${next.gift || o.gift ? `<div class="sum-row gift"><span>${icon.gift}${t('gift')}</span><span>${next.gift ? esc(giftOf(next)) : `<s>${esc(giftOf(o))}</s>`}</span></div>` : ''}
      ${row(t('total'), money(next.total), fmt(o.total), ' total')}
      ${paid !== null && paid !== next.total ? row(t(next.total > paid ? 'toTake' : 'toGive'), money(Math.abs(next.total - paid))) : ''}
    </div>${changes.length ? '' : `<div class="kv"><span class="muted">${t('oeSame')}</span></div>`}`;
  }
  V.adm_edit = {
    title: (r) => t('oeTitleN', r.id),
    html(r) {
      const e = S.oedit;
      if (!e || e.id !== r.id) return '';
      const o = e.was;
      const s = S.adm.data.settings;
      const zones = zonesOf(s);
      const shelf = withoutOrder(products(), o);
      const now = whereOf(o);
      const places = [
        ...(zones.length ? zones.map((z) => [`z:${z.id}`, t('zoneOpt', L(z, 'name'))]) : [['courier', t('courier')]]),
        ...(s.pickup_address || now === 'pickup' ? [['pickup', t('pickup')]] : []),
      ];
      if (!places.some(([v]) => v === now)) places.unshift([now, o.zone ? t('zoneOpt', L(o.zone, 'name')) : t('courier')]);
      const zone = e.where.startsWith('z:') ? zones.find((z) => `z:${z.id}` === e.where) || o.zone : null;
      const withSlot = needsSlot(e.where === 'pickup' ? 'pickup' : 'courier', zone);
      const clock = deliveryClock();
      const min = o.delivery_date && o.delivery_date < clock.today ? o.delivery_date : clock.today;
      const slots = SLOTS.map((x) => [x, slotOpen(e.date, x, clock) || (e.date === o.delivery_date && x === o.delivery_slot)]);
      return `<h1 class="page-title">${t('oeTitleN', o.id)}</h1>
        <div class="sec-h">${t('items')}</div>
        <div class="sec">${e.items.map((i, k) => lineHTML(i, k, shelf)).join('')}
          ${e.items.length < LIMITS.lines ? `<button class="opt-row-btn" data-act="oe-add">${icon.plus}${t('addProduct')}</button>` : ''}</div>
        <div class="sec-f">${t('oePriceHint')}</div>
        <div class="sec-h">${t('receive')}</div>
        <div class="sec">
          <label class="field"><span>${t('oeWhere')}</span><select class="in" data-bind="oedit.where">${places.map(([v, label]) => `<option value="${esc(v)}"${v === e.where ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
          ${e.where === 'pickup' ? '' : `<label class="field"><span>${t('address')}</span><textarea rows="2" data-bind="oedit.address" maxlength="300">${esc(e.address)}</textarea></label>
          ${o.location ? toggle(t('oePoint'), 'oedit.point', e.point) : ''}`}
          ${withSlot ? `<label class="field"><span>${t('date')}</span><input class="in" type="date" data-bind="oedit.date" value="${esc(e.date)}" min="${min}" max="${clock.last}"></label>
          <label class="field"><span>${t('oeSlot')}</span><select class="in" data-bind="oedit.slot">${slots.map(([x, ok]) => `<option value="${x}"${x === e.slot ? ' selected' : ''}${ok ? '' : ' disabled'}>${x}${ok ? '' : ` · ${t('slotPast')}`}</option>`).join('')}</select></label>` : ''}
        </div>
        ${o.location && e.where !== 'pickup' ? `<div class="sec-f">${t('oePointHint')}</div>` : ''}
        <div class="sec-h">${t('customer')}</div>
        <div class="sec">
          ${field(t('name'), 'oedit.name', e.name, 'maxlength="80" autocomplete="off"')}
          ${field(t('phone'), 'oedit.phone', e.phone, 'type="tel" inputmode="tel" maxlength="30" autocomplete="off"')}
        </div>
        <div class="sec-h">${t('total')}</div>
        <div class="sec" id="oe-sum" aria-live="polite">${sumHTML()}</div>
        <div class="sec-f">${t('oeHint')}</div>`;
    },
    main() {
      if (!S.oedit) return null;
      const { next, bad, changes } = calc();
      if (bad) return { text: t('save'), onClick: () => { TG.haptic.err(); toast(bad); } };
      if (!changes.length) return { text: t('save'), onClick: () => toast(t('oeSame')) };
      return { text: `${t('save')} · ${money(next.total)}`, onClick: () => saveEdit(next.total), progress: S.saving };
    },
  };
  A['oe-qty'] = (d) => {
    const i = S.oedit.items[Number(d.k)];
    i.qty = Math.min(LIMITS.qty, Math.max(1, i.qty + Number(d.d)));
    TG.haptic.sel();
    render();
  };
  A['oe-del'] = (d) => { S.oedit.items.splice(Number(d.k), 1); TG.haptic.tap(); render(); };
  A['oe-add'] = () => { S.oedit.q = ''; go('adm_edit_add'); };
  async function saveEdit(total) {
    if (S.saving) return;
    const e = S.oedit;
    S.saving = true;
    ctx.updateMain();
    try {
      const r = await api.call('admin.edit_order', { id: e.id, rev: e.rev, total, ...editBody(e) });
      putOrder(r.order);
      S.saving = false;
      TG.haptic.ok();
      toast(t(r.order.edit_notice === 'failed' ? 'editFailed' : 'oeSaved'));
      back();
      // The stock on the other screens.
      api.call('admin.data').then((d) => { S.adm.data = d; }).catch(() => {});
      reloadCatalog().catch(() => {});
    } catch (err) {
      S.saving = false;
      if (!['stale', 'unavailable', 'closed'].includes(err.message)) { ctx.updateMain(); fail(err); return; }
      TG.haptic.err();
      const r = await freshOrder(e.id).catch(() => null);
      if (r && (r.order.rev !== e.rev || !canEdit(r.order))) { toast(t('staleOrder')); if (cur().name === 'adm_edit') back(); return; }
      if (r) { e.was = r.order; e.promo = r.promo || null; }
      toast(t('oeStale'));
      if (cur().name === 'adm_edit') render();
    }
  }

  function goodsList() {
    const q = S.oedit.q.trim().toLowerCase();
    const ps = withoutOrder(products(), S.oedit.was).filter((p) => p.visible && (p.track_stock ? totalStock(p) > 0 : p.in_stock)
      && (!q || `${p.name_uz} ${p.name_ru}`.toLowerCase().includes(q)));
    if (!ps.length) return emptyBlock(icon.bag, t('nothing'));
    return `<div class="sec">${ps.map((p) => `<button class="row" data-act="oe-pick" data-id="${p.id}">
      <div class="row-img">${p.photos?.[0] ? `<img src="${esc(p.photos[0])}" alt="" loading="lazy">` : ''}</div>
      <div class="row-main"><div class="row-title">${esc(L(p, 'name') || '—')}</div><div class="row-sub">${money(p.price)}${p.track_stock ? ` · ${pcs(totalStock(p))}` : ''}</div></div>${icon.plus}</button>`).join('')}</div>`;
  }
  V.adm_edit_add = {
    title: () => t('addProduct'),
    html: () => (S.oedit ? `<h1 class="page-title">${t('addProduct')}</h1>
      <div class="search adm-search">${icon.search}<input type="search" data-search data-k="goods" value="${esc(S.oedit.q)}" placeholder="${t('searchPh')}" autocomplete="off" aria-label="${t('search')}"></div>
      <div id="adm-list">${goodsList()}</div>` : ''),
  };
  A['oe-pick'] = (d) => {
    const p = products().find((x) => x.id === Number(d.id));
    if (!p) return;
    const one = (list, get) => (list?.length === 1 ? get(list[0]) : ''); // a single size or colour needs no choice
    const line = { k: ++uid, id: p.id, size: one(p.sizes, (z) => z), color: one(p.colors, (c) => c.hex), qty: 1 };
    const same = S.oedit.items.find((i) => i.id === p.id && i.size === line.size && i.color === line.color);
    if (same) same.qty = Math.min(LIMITS.qty, same.qty + 1); else S.oedit.items.push(line);
    TG.haptic.ok();
    back();
  };

  // The buttons and notes of a changed order on its own screen (admin.js).
  const editButton = (o) => (canEdit(o) ? `<button class="opt-row-btn" data-act="adm-edit" data-id="${o.id}">${icon.edit}${t('oeTitle')}</button>` : '');
  function paidGap(o) {
    if (!o.paid || o.paid_total == null || o.paid_total === o.total || o.status === 'canceled') return '';
    const more = o.total > o.paid_total;
    return `${kv(t('paidWas'), money(o.paid_total))}
      <div class="kv"><span>${t(more ? 'toTake' : 'toGive')}</span><span class="warn-in"><b>${money(Math.abs(o.total - o.paid_total))}</b></span></div>
      ${S.role === 'owner' ? `<button class="opt-row-btn" data-act="adm-settle" data-id="${o.id}">${icon.check}${t(more ? 'settleTake' : 'settleGive')}</button>` : ''}`;
  }
  A['adm-settle'] = async (d, el) => {
    const o = orderById(Number(d.id));
    if (!o) return;
    el.disabled = true;
    try {
      const { order } = await api.call('admin.settle', { id: o.id, total: o.total });
      putOrder(order);
      TG.haptic.ok();
      toast(t('saved'));
      render();
    } catch (e) {
      el.disabled = false;
      if (e.message === 'stale') { toast(t('staleOrder')); adm.fetchOrder(o.id); } else fail(e);
    }
  };

  // ---------- what the promo codes brought ----------
  // One code or a set of one-time codes (a blogger) is one line.
  const promoLine = (r) => [t('prOrders', r.orders), r.new_buyers ? t('prNew', r.new_buyers) : '', r.discounts ? t('prDisc', money(r.discounts)) : ''].filter(Boolean).join(' · ');
  const promoStat = (key) => S.adm.mkt?.promo_stats?.find((r) => r.key === key);
  function promoReport() {
    const rows = S.adm.promoRep || [];
    if (!rows.length) return '';
    return `<div class="sec-h">${t('promos')}</div>
      <div class="sec">${rows.map((r) => `<div class="row" style="cursor:default"><div class="row-main">
        <div class="row-title">${esc(r.batch ? r.name || t('batchNoName') : r.code)}</div><div class="row-sub wrap">${esc(promoLine(r))}</div></div>
        <div class="row-end"><b>${fmt(r.revenue)}</b></div></div>`).join('')}</div>
      <div class="sec-f">${t('prHint')}</div>`;
  }
  function promoBrought(key) {
    const r = promoStat(key);
    return `<div class="sec-h">${t('prTitle')}</div>
      <div class="sec">${r ? `${kv(t('rOrders'), String(r.orders))}${kv(t('prNewLbl'), String(r.new_buyers))}${kv(t('rRevenue'), money(r.revenue))}${kv(t('rDiscounts'), money(r.discounts))}${r.canceled ? kv(t('rCanceled'), String(r.canceled)) : ''}`
        : `<div class="kv"><span class="muted">${t('prNone')}</span></div>`}</div>
      ${r ? `<div class="sec-f">${t('prHint')}</div>` : ''}`;
  }

  return {
    screens: ['adm_bulk', 'adm_edit', 'adm_edit_add'],
    productsMain: () => (S.adm.pick ? pickMain() : null),
    editButton, paidGap, promoReport, promoBrought, promoStat,
    // Inputs and searches of these screens; true when handled here.
    bound(path, el, e) {
      if (path === 'bsale.pct') {
        const box = document.getElementById('bulk-prev');
        if (box) box.innerHTML = saleRows();
        return true;
      }
      if (!path.startsWith('oedit.')) return false;
      if (/^oedit\.(name|phone|address)$/.test(path)) {
        const box = document.getElementById('oe-sum');
        if (box) box.innerHTML = sumHTML();
        ctx.updateMain();
        return true;
      }
      if (e.type !== 'change') return true;
      const x = S.oedit;
      const same = (slot) => x.date === x.was.delivery_date && slot === x.was.delivery_slot;
      if (path === 'oedit.date' && !slotOpen(x.date, x.slot) && !same(x.slot)) x.slot = SLOTS.find((z) => slotOpen(x.date, z)) || x.slot;
      render();
      return true;
    },
    search(el) {
      if (el.dataset.k !== 'goods') return false;
      S.oedit.q = el.value;
      const box = document.getElementById('adm-list');
      if (box) box.innerHTML = goodsList();
      return true;
    },
  };
}
