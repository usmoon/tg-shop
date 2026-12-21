// Admin screens inside the mini app. Only shown when the backend says the Telegram user is an admin
// (ADMIN_IDS on the server); every admin action is checked again on the server.
import { t, lang, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';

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

export function installAdmin(ctx) {
  const { S, V, A, render, go, back, cur, toast, esc, errText, spinner, emptyBlock, dateStr, itemsLine, reloadCatalog } = ctx;
  S.adm = { tab: 'orders', filter: 'new', data: null, orders: null, err: null };
  S.edit = null;
  S.cedit = null;
  S.sedit = null;
  S.saving = false;

  const adminScreens = ['admin', 'adm_order', 'adm_product', 'adm_cat'];
  const onAdmin = () => adminScreens.includes(cur().name);

  async function load() {
    S.adm.err = null;
    try {
      const [d, o] = await Promise.all([api.call('admin.data'), api.call('admin.orders')]);
      S.adm.data = d;
      S.adm.orders = o.orders || [];
      S.sedit = { ...d.settings };
    } catch (e) {
      S.adm.err = errText(e);
    }
    if (onAdmin()) render();
  }
  const fail = (e) => { TG.haptic.err(); TG.alertBox(errText(e)); };

  // ---------- main admin screen with tabs ----------
  const TABS = [['orders', 'tOrders'], ['products', 'tProducts'], ['cats', 'tCats'], ['settings', 'tSettings']];

  V.admin = {
    grouped: true,
    title: () => t('admin'),
    html() {
      const tabs = `<nav class="chips">${TABS.map(([k, label]) => {
        const n = k === 'orders' && S.adm.orders ? S.adm.orders.filter((o) => o.status === 'new').length : 0;
        return `<button class="chip${S.adm.tab === k ? ' on' : ''}" data-act="adm-tab" data-v="${k}">${t(label)}${n ? `<span class="cnt">${n}</span>` : ''}</button>`;
      }).join('')}</nav>`;
      const head = `<h1 class="page-title">${t('admin')}</h1>${api.isDemo ? `<div class="demo-bar">${t('demoAdmin')}</div>` : ''}`;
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
    TG.haptic.sel();
    render(0);
  };

  // ---------- orders ----------
  const FILTERS = [['new', 'fNew', ['new']], ['active', 'fActive', ['accepted', 'shipping']], ['all', 'fAll', null]];
  const TAB_HTML = {};

  TAB_HTML.orders = () => {
    const f = FILTERS.find((x) => x[0] === S.adm.filter) || FILTERS[2];
    const list = (S.adm.orders || []).filter((o) => !f[2] || f[2].includes(o.status));
    const chips = `<div class="chips" style="position:static;padding-top:0">${FILTERS.map(([k, label]) =>
      `<button class="chip${S.adm.filter === k ? ' on' : ''}" data-act="adm-filter" data-v="${k}">${t(label)}</button>`).join('')}</div>`;
    if (!list.length) return chips + emptyBlock(icon.receipt, t('noOrdersAdm'));
    return chips + `<div class="sec">${list.map((o) => `
      <button class="row" data-act="adm-order" data-id="${o.id}">
        <div class="row-main">
          <div class="row-title">№${o.id} · ${esc(o.customer_name)}</div>
          <div class="row-sub">${esc(dateStr(o.created_at))} · ${esc(itemsLine(o))}</div>
        </div>
        <div class="row-end"><b>${fmt(o.total)}</b><span class="pill st-${o.status}">${t(`st_${o.status}`)}</span></div>
      </button>`).join('')}</div>`;
  };
  A['adm-filter'] = (d) => { S.adm.filter = d.v; TG.haptic.sel(); render(); };
  A['adm-order'] = (d) => go('adm_order', { id: Number(d.id) });

  V.adm_order = {
    grouped: true,
    title: (r) => `№${r.id}`,
    html(r) {
      const o = S.adm.orders?.find((x) => x.id === r.id);
      if (!o) return emptyBlock(icon.receipt, t('noOrdersAdm'));
      const kv = (k, v) => (v ? `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>` : '');
      const tgLink = o.tg_username ? `https://t.me/${o.tg_username}` : `tg://user?id=${o.tg_user_id}`;
      const items = o.items.map((i) => {
        const meta = [i.size, i.color && L(i.color, 'name')].filter(Boolean).join(' · ');
        return `<div class="row" style="cursor:default">
          <div class="row-img">${i.photo ? `<img src="${esc(i.photo)}" alt="">` : ''}</div>
          <div class="row-main"><div class="row-title">${esc(L(i, 'name'))}</div><div class="row-sub">${esc(meta)}${meta ? ' · ' : ''}${i.qty} × ${fmt(i.price)}</div></div>
          <div class="row-end"><b>${fmt(i.price * i.qty)}</b></div></div>`;
      }).join('');
      const st = ['new', 'accepted', 'shipping', 'done', 'canceled'];
      return `<h1 class="page-title">№${o.id} <span class="pill st-${o.status}" style="vertical-align:middle">${t(`st_${o.status}`)}</span></h1>
        <div class="sec-h">${t('customer')}</div>
        <div class="sec">
          ${kv(t('name'), o.customer_name)}
          ${kv(t('phone'), o.phone)}
          ${kv('Telegram', o.tg_username ? `@${o.tg_username}` : `id ${o.tg_user_id}`)}
          <div class="acts">
            <a class="btn ghost" href="tel:${esc(o.phone.replace(/[^\d+]/g, ''))}">${icon.phone}${t('call')}</a>
            <button class="btn ghost" data-act="adm-open" data-url="${esc(tgLink)}">${icon.chat}${t('writeTg')}</button>
          </div>
        </div>
        <div class="sec-h">${t('receive')}</div>
        <div class="sec">
          ${kv(t('receive'), o.delivery === 'pickup' ? t('pickup') : t('courier'))}
          ${kv(t('address'), o.address)}
          ${kv(t('payment'), o.payment === 'card' ? t('card') : t('cash'))}
          ${kv(t('comment'), o.comment)}
          ${kv('', dateStr(o.created_at))}
        </div>
        <div class="sec-h">${t('items')}</div>
        <div class="sec">${items}
          <div style="padding:10px 14px">
            <div class="sum-row"><span>${t('goods')}</span><span>${money(o.subtotal)}</span></div>
            <div class="sum-row"><span>${t('delivery')}</span><span>${o.delivery_price ? money(o.delivery_price) : t('free')}</span></div>
            <div class="sum-row total"><span>${t('total')}</span><span>${money(o.total)}</span></div>
          </div>
        </div>
        <div class="sec-h">${t('setStatus')}</div>
        <div class="sec"><div class="st-btns">${st.map((s) =>
          `<button class="${s === o.status ? 'on' : ''}${s === 'canceled' ? ' cancel' : ''}" data-act="adm-status" data-id="${o.id}" data-v="${s}">${t(`st_${s}`)}</button>`).join('')}</div></div>`;
    },
  };
  A['adm-open'] = (d) => TG.openLink(d.url);
  A['adm-status'] = async (d) => {
    const o = S.adm.orders.find((x) => x.id === Number(d.id));
    if (!o || o.status === d.v) return;
    if (d.v === 'canceled' && !(await TG.confirmBox(t('cancelConfirm')))) return;
    try {
      const r = await api.call('admin.set_status', { id: o.id, status: d.v });
      Object.assign(o, r.order || { status: d.v });
      TG.haptic.ok();
      toast(t('statusSaved'));
      render();
    } catch (e) { fail(e); }
  };

  // ---------- products ----------
  TAB_HTML.products = () => {
    const ps = S.adm.data.products;
    if (!ps.length) return emptyBlock(icon.bag, t('noProducts'), t('noProductsHint'));
    const catName = (id) => L(S.adm.data.categories.find((c) => c.id === id), 'name') || t('noCat');
    return `<div class="sec">${ps.map((p) => `
      <button class="row" data-act="adm-product" data-id="${p.id}">
        <div class="row-img">${p.photos?.[0] ? `<img src="${esc(p.photos[0])}" alt="" loading="lazy">` : ''}</div>
        <div class="row-main">
          <div class="row-title">${esc(L(p, 'name') || '—')}</div>
          <div class="row-sub">${money(p.price)} · ${esc(catName(p.category_id))}</div>
        </div>
        <div class="row-end">
          ${!p.visible ? `<span class="pill">${t('hidden')}</span>` : ''}
          ${!p.in_stock ? `<span class="pill st-canceled">${t('out')}</span>` : ''}
        </div>${icon.chev}
      </button>`).join('')}</div>`;
  };
  A['adm-product'] = (d) => editProduct(S.adm.data.products.find((p) => p.id === Number(d.id)));

  function editProduct(p) {
    const src = p
      ? JSON.parse(JSON.stringify(p))
      : {
          name_uz: '', name_ru: '', desc_uz: '', desc_ru: '', price: '', old_price: '',
          category_id: S.adm.data.categories[0]?.id ?? '', sizes: [], colors: [], photos: [],
          in_stock: true, visible: true, is_new: true,
        };
    S.edit = { ...src, price: src.price ? String(src.price) : '', old_price: src.old_price ? String(src.old_price) : '', sizesText: (src.sizes || []).join(', '), uploading: 0 };
    go('adm_product', { id: p?.id ?? null });
  }

  const field = (label, bind, val, extra = '') =>
    `<label class="field"><span>${esc(label)}</span><input class="in" data-bind="${bind}" value="${esc(val)}" ${extra}></label>`;
  const area = (label, bind, val, ph = '') =>
    `<label class="field"><span>${esc(label)}</span><textarea rows="3" data-bind="${bind}" placeholder="${esc(ph)}" maxlength="2000">${esc(val)}</textarea></label>`;
  const toggle = (label, bind, on) =>
    `<label class="tgl-row"><span>${esc(label)}</span><input type="checkbox" class="switch" data-bind="${bind}" ${on ? 'checked' : ''}></label>`;

  V.adm_product = {
    grouped: true,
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
        <div class="color-row">
          <input type="color" value="${esc(c.hex)}" data-bind="edit.colors.${i}.hex" aria-label="${t('color')}">
          <input class="in" value="${esc(c.name_uz)}" data-bind="edit.colors.${i}.name_uz" placeholder="${t('colorNameUz')}" maxlength="30">
          <input class="in" value="${esc(c.name_ru)}" data-bind="edit.colors.${i}.name_ru" placeholder="${t('colorNameRu')}" maxlength="30">
          <button class="ibtn sm" data-act="col-del" data-i="${i}" aria-label="${t('del')}">${icon.x}</button>
        </div>`).join('');
      const unused = QUICK_COLORS.filter(([hex]) => !e.colors.some((c) => c.hex === hex));
      return `<h1 class="page-title">${r.id ? esc(L(e, 'name') || t('editProduct')) : t('newProduct')}</h1>
        <div class="sec-h">${t('photos')}</div>
        <div class="sec"><div class="ph-row">${photos}${busy}
          <label class="ph add">${icon.camera}<span>${t('addPhoto')}</span><input type="file" accept="image/*" multiple data-upload></label></div></div>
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
          ${field(t('sizes'), 'edit.sizesText', e.sizesText, `placeholder="${t('sizesPh')}" maxlength="200"`)}
          <div class="presets">${SIZE_PRESETS.map(([label, v]) => `<button data-act="size-preset" data-v="${v}">${label}</button>`).join('')}<button data-act="size-preset" data-v="">${t('oneSize')}</button></div>
        </div>
        <div class="sec-f">${t('sizesHint')}</div>

        <div class="sec-h">${t('colors')}</div>
        <div class="sec">${colors}
          <div class="quick">${unused.map(([hex, uz, ru]) => `<button class="qcol" data-act="col-add" data-hex="${hex}" data-uz="${uz}" data-ru="${ru}"><i style="background:${hex}"></i>${lang() === 'ru' ? ru : uz}</button>`).join('')}
            <button class="qcol" data-act="col-add" data-hex="#888888" data-uz="" data-ru="">${icon.plus.replace('class="ic"', 'class="ic" style="width:16px;height:16px"')}${t('addColor')}</button></div>
        </div>
        <div class="sec-f">${t('colorsHint')}</div>

        <div class="sec-h">${t('descUz').split(' (')[0]}</div>
        <div class="sec">
          ${area(t('descUz'), 'edit.desc_uz', e.desc_uz, t('descPh'))}
          ${area(t('descRu'), 'edit.desc_ru', e.desc_ru, t('descPh'))}
        </div>

        <div class="sec-h">${t('status')}</div>
        <div class="sec">
          ${toggle(t('inStock'), 'edit.in_stock', e.in_stock)}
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

  A['ph-cover'] = (d) => {
    const i = Number(d.i);
    if (!i) return;
    const [u] = S.edit.photos.splice(i, 1);
    S.edit.photos.unshift(u);
    TG.haptic.sel();
    render();
  };
  A['ph-del'] = (d) => { S.edit.photos.splice(Number(d.i), 1); TG.haptic.tap(); render(); };
  A['size-preset'] = (d) => { S.edit.sizesText = d.v; render(); };
  A['col-add'] = (d) => {
    S.edit.colors.push({ hex: d.hex, name_uz: d.uz, name_ru: d.ru });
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
    const files = [...input.files].slice(0, 10 - S.edit.photos.length);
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
    const price = Number(String(e.price).replace(/\D/g, ''));
    if (!(e.name_uz.trim() || e.name_ru.trim()) || !price) {
      TG.haptic.err();
      toast(t('needNamePrice'));
      return;
    }
    const product = {
      id: cur().id || undefined,
      name_uz: e.name_uz, name_ru: e.name_ru, desc_uz: e.desc_uz, desc_ru: e.desc_ru,
      category_id: e.category_id ? Number(e.category_id) : null,
      price, old_price: Number(String(e.old_price).replace(/\D/g, '')) || null,
      sizes: e.sizesText.split(/[,;]+/).map((s) => s.trim()).filter(Boolean),
      colors: e.colors.map((c) => ({ ...c, hex: c.hex.toLowerCase() })),
      photos: e.photos, in_stock: !!e.in_stock, visible: !!e.visible, is_new: !!e.is_new,
    };
    S.saving = true;
    ctx.updateMain();
    try {
      const { product: saved } = await api.call('admin.save_product', { product });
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
    grouped: true,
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

  // ---------- settings ----------
  TAB_HTML.settings = () => {
    const s = S.sedit || {};
    const radio = (key, opts) => opts.map(([v, label]) =>
      `<button class="opt${(s[key] || opts[0][0]) === v ? ' on' : ''}" data-act="set-opt" data-k="${key}" data-v="${v}"><div class="o-main">${label}</div><span class="o-check">${(s[key] || opts[0][0]) === v ? icon.check : ''}</span></button>`).join('');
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
      <div class="sec" style="margin-top:24px"><button class="opt-row-btn" data-act="post-shop">${icon.send}${t('postShop')}</button></div>`;
  };
  A['set-opt'] = (d) => { S.sedit[d.k] = d.v; TG.haptic.sel(); render(); };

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
}
