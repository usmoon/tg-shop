// More of "Marketing", apart from admin.js: ready looks, posts in the channel by a schedule, and who gets the news;
// also the showroom from the settings.
// `adm` holds the helpers of admin.js.
import { t, L, money, fmt } from './i18n.js';
import * as TG from './tg.js';
import * as api from './api.js';
import { icon } from './icons.js';
import {
  photosFor, colorsFor, available, LIMITS, lookParts, deliveryClock, planPosts, POST_TIMES, IDLE_DAYS, shortTime,
  webLink, mapOf,
} from './shared.js';

export function installMarket(ctx, adm) {
  const { S, V, A, render, go, back, cur, toast, esc, errText, spinner, emptyBlock, reloadCatalog, closeSheet } = ctx;
  const { field, area, toggle, num, fail } = adm;
  const products = () => S.adm.data?.products || [];
  const prod = (id) => products().find((p) => p.id === Number(id));
  const nameOf = (id) => L(prod(id) || {}, 'name') || '—';
  const thumb = (src) => `<div class="row-img">${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : ''}</div>`;
  S.ledit = null;       // the look that is being edited
  S.hedit = null;       // the showroom that is being edited
  S.plan = null;        // new posts: { ids, start, times }
  S.adm.posts = null;   // { posts, log } of the plan

  // ---------- ready looks (saved at once, like the gifts) ----------
  const lookList = () => S.adm.data.settings.looks || [];
  // The first thing that keeps the look away from buyers, or null.
  const missing = (x) => x.items.find((i) => !lookParts({ items: [i] }, products()));
  const partPhoto = (i) => { const p = prod(i.id); return p ? photosFor(p, i.color || colorsFor(p)[0]?.hex || p.colors?.[0]?.hex)[0] || p.photos?.[0] : ''; };
  const sumOf = (x) => x.items.reduce((a, i) => a + (prod(i.id)?.price || 0), 0);
  const priceLine = (x, pct, was = true) => {
    const sum = sumOf(x);
    const off = Math.floor((sum * pct) / 100);
    return off ? `${was ? `<s>${fmt(sum)}</s> ` : ''}${money(sum - off)} · −${pct}%` : money(sum);
  };
  function lookRows() {
    const list = lookList();
    return `${list.length ? list.map((x) => {
      const gone = missing(x);
      return `<button class="row" data-act="adm-look" data-id="${esc(x.id)}">${thumb(x.photo || partPhoto(x.items[0]))}
        <div class="row-main"><div class="row-title">${esc(L(x, 'name'))}</div>
        <div class="row-sub">${!x.visible ? t('hidden') : gone ? `<span class="warn-in">${esc(t('lookOutOf', nameOf(gone.id)))}</span>` : `${t('lookItems', x.items.length)} · ${priceLine(x, x.pct, false)}`}</div></div>${icon.chev}</button>`;
    }).join('') : `<div class="kv"><span class="muted">${t('looksNone')}</span></div>`}
      ${list.length < LIMITS.looks ? `<button class="opt-row-btn" data-act="adm-look" data-id="">${icon.plus}${t('lookAdd')}</button>` : ''}`;
  }
  A['adm-look'] = (d) => {
    const x = lookList().find((y) => y.id === d.id);
    let n = lookList().length + 1;
    while (lookList().some((y) => y.id === `l${n}`)) n += 1;
    S.ledit = x ? { ...x, pct: x.pct ? String(x.pct) : '', items: x.items.map((i) => ({ ...i })), busy: false, q: '' }
      : { id: `l${n}`, name_uz: '', name_ru: '', photo: '', pct: '10', visible: true, items: [], busy: false, q: '' };
    go('adm_look', { id: x ? x.id : null });
  };
  const pctOf = () => Math.min(90, num(S.ledit.pct));
  const lookSum = () => `<div class="kv"><span>${t('lookTogether')}</span><span><b>${priceLine(S.ledit, pctOf())}</b></span></div>`;
  function lookLine(i, k) {
    const p = prod(i.id);
    const have = p ? colorsFor(p) : [];
    const gone = missing({ items: [i] });
    return `<div class="oe-line">${thumb(partPhoto(i))}<div class="row-main">
      <div class="row-title">${esc(nameOf(i.id))}</div>
      <div class="row-sub">${p ? money(p.price) : ''}${gone ? ` <span class="warn-in">${t('oeNone')}</span>` : ''}</div>
      ${p?.colors?.length > 1 ? `<div class="oe-sel"><select class="oe-s" data-bind="ledit.items.${k}.color" aria-label="${t('color')}">
        <option value="">${t('lookColorAny')}</option>
        ${p.colors.map((c) => `<option value="${esc(c.hex)}"${c.hex === i.color ? ' selected' : ''}>${esc(L(c, 'name') || c.hex)}${have.includes(c) ? '' : ` · ${t('oeNone')}`}</option>`).join('')}</select></div>` : ''}
      <div class="oe-foot"><span></span><button class="link-btn" data-act="look-drop" data-k="${k}">${t('oeRemove')}</button></div>
    </div></div>`;
  }
  V.adm_look = {
    title: (r) => t(r.id ? 'lookEdit' : 'lookNew'),
    html(r) {
      const e = S.ledit;
      if (!e) return '';
      return `<h1 class="page-title">${t(r.id ? 'lookEdit' : 'lookNew')}</h1>
        <div class="sec">
          ${field(t('lookNameUz'), 'ledit.name_uz', e.name_uz, 'maxlength="60" placeholder="Kuzgi obraz"')}
          ${field(t('lookNameRu'), 'ledit.name_ru', e.name_ru, 'maxlength="60" placeholder="Осенний образ"')}
        </div>
        <div class="sec-h">${t('lookThings')}</div>
        <div class="sec">${e.items.map(lookLine).join('')}
          ${e.items.length < LIMITS.lookItems ? `<button class="opt-row-btn" data-act="look-more">${icon.plus}${t('addProduct')}</button>` : ''}</div>
        <div class="sec-f">${t('lookThingsHint', LIMITS.lookItems)}</div>
        <div class="sec-h">${t('lookPct')}</div>
        <div class="sec">
          ${field(t('promoValuePct'), 'ledit.pct', e.pct, 'inputmode="numeric" maxlength="2" placeholder="0"')}
          ${e.items.length ? `<div id="look-sum">${lookSum()}</div>` : ''}
        </div>
        <div class="sec-f">${t('lookPctHint')}</div>
        <div class="sec-h">${t('lookPhoto')}</div>
        <div class="sec"><div class="ph-row">${e.photo
          ? `<div class="ph"><img src="${esc(e.photo)}" alt=""><button class="ph-x" data-act="look-photo-x" aria-label="${t('del')}">${icon.x}</button></div>`
          : e.busy ? '<div class="ph busy">…</div>'
          : `<label class="ph add">${icon.camera}<span>${t('addPhoto')}</span><input type="file" accept="image/*" data-upload></label>`}</div></div>
        <div class="sec-f">${t('lookPhotoHint')}</div>
        <div class="sec" style="margin-top:16px">${toggle(t('lookVisible'), 'ledit.visible', e.visible)}</div>
        ${r.id ? `<div class="sec" style="margin-top:24px"><button class="opt-row-btn" style="color:var(--destr)" data-act="look-del">${icon.trash}${t('del')}</button></div>` : ''}`;
    },
    main: () => ({ text: t('save'), onClick: saveLook, progress: S.saving }),
  };
  A['look-drop'] = (d) => { S.ledit.items.splice(Number(d.k), 1); TG.haptic.tap(); render(); };
  A['look-photo-x'] = () => { S.ledit.photo = ''; TG.haptic.tap(); render(); };
  A['look-more'] = () => { S.ledit.q = ''; go('adm_look_add'); };
  // One part of the settings, saved at once: { looks } or { showroom }.
  async function putPart(part) {
    const { settings } = await api.call('admin.save_settings', { settings: { ...S.adm.data.settings, ...part } });
    S.adm.data.settings = settings;
    if (S.sedit) for (const k of Object.keys(part)) S.sedit[k] = settings[k]; // keep the other unsaved settings as they are
    await reloadCatalog();
  }
  const putLooks = (looks) => putPart({ looks });
  async function saveLook() {
    const e = S.ledit;
    if (S.saving || e.busy) return;
    const bad = !String(e.name_uz).trim() && !String(e.name_ru).trim() ? 'lookNeedName' : e.items.length < 2 ? 'lookNeedTwo' : '';
    if (bad) { TG.haptic.err(); toast(t(bad)); return; }
    const item = {
      id: e.id, name_uz: e.name_uz, name_ru: e.name_ru, photo: e.photo, pct: pctOf(), visible: !!e.visible,
      items: e.items.map((i) => ({ id: i.id, color: i.color || null })),
    };
    S.saving = true;
    ctx.updateMain();
    try {
      const list = lookList();
      await putLooks(cur().id ? list.map((x) => (x.id === cur().id ? item : x)) : [...list, item]);
      S.saving = false;
      TG.haptic.ok();
      toast(t('saved'));
      back();
    } catch (err) { S.saving = false; ctx.updateMain(); fail(err); }
  }
  A['look-del'] = async () => {
    if (!(await TG.confirmBox(t('lookDelConfirm')))) return;
    const { id } = cur();
    try {
      await putLooks(lookList().filter((x) => x.id !== id));
      toast(t('saved'));
      back();
    } catch (err) { fail(err); }
  };

  // ---------- the showroom (opened from the settings, saved at once) ----------
  const hallNow = () => S.adm.data.settings.showroom || {};
  function hallRow() {
    const x = hallNow();
    return `<button class="row" data-act="adm-hall">${x.photos?.[0] ? thumb(x.photos[0]) : ''}<div class="row-main"><div class="row-title">${t('showroom')}</div>
      <div class="row-sub">${x.on ? esc(L(x, 'addr')) : t('hallOff')}</div></div>${icon.chev}</button>`;
  }
  A['adm-hall'] = () => {
    const x = hallNow();
    const addr = S.adm.data.settings.pickup_address || '';
    S.hedit = {
      on: x.on ?? true, addr_uz: x.addr_uz || addr, addr_ru: x.addr_ru || addr, hours: x.hours || '',
      text_uz: x.text_uz || '', text_ru: x.text_ru || '', map: x.map || '', photos: [...(x.photos || [])], busy: 0,
    };
    go('adm_hall');
  };
  V.adm_hall = {
    title: () => t('showroom'),
    html() {
      const e = S.hedit;
      if (!e) return '';
      return `<h1 class="page-title">${t('showroom')}</h1>
        <div class="sec">${toggle(t('lookVisible'), 'hedit.on', e.on)}</div>
        <div class="sec-f">${t('hallHint')}</div>
        <div class="sec-h">${t('hallWhere')}</div>
        <div class="sec">
          ${field(t('hallAddrUz'), 'hedit.addr_uz', e.addr_uz, 'maxlength="160"')}
          ${field(t('hallAddrRu'), 'hedit.addr_ru', e.addr_ru, 'maxlength="160"')}
          ${field(t('hallHours'), 'hedit.hours', e.hours, 'maxlength="60" placeholder="11:00–20:00"')}
        </div>
        <div class="sec-h">${t('hallMap')}</div>
        <div class="sec">
          ${field(t('hallLink'), 'hedit.map', e.map, 'maxlength="900" inputmode="url" autocapitalize="off" autocomplete="off" placeholder="https://yandex.uz/maps/…"')}
          <button class="opt-row-btn" data-act="hall-try">${icon.pin}${t('hallTry')}</button>
        </div>
        <div class="sec-f">${t('hallMapHint')}</div>
        <div class="sec-h">${t('hallPhotos')}</div>
        <div class="sec"><div class="ph-row">${e.photos.map((u, i) => `<div class="ph"><img src="${esc(u)}" alt=""><button class="ph-x" data-act="hall-photo-x" data-i="${i}" aria-label="${t('del')}">${icon.x}</button></div>`).join('')}${'<div class="ph busy">…</div>'.repeat(e.busy)}
          ${e.photos.length + e.busy < LIMITS.hall ? `<label class="ph add">${icon.camera}<span>${t('addPhoto')}</span><input type="file" accept="image/*" multiple data-upload></label>` : ''}</div></div>
        <div class="sec-f">${t('hallPhotosHint', LIMITS.hall)}</div>
        <div class="sec-h">${t('hallText')}</div>
        <div class="sec">
          ${area(t('hallTextUz'), 'hedit.text_uz', e.text_uz, '', 300)}
          ${area(t('hallTextRu'), 'hedit.text_ru', e.text_ru, '', 300)}
        </div>`;
    },
    main: () => ({ text: t('save'), onClick: saveHall, progress: S.saving || S.hedit?.busy > 0 }),
  };
  const hallBad = (e) => (e.on && !e.addr_uz.trim() && !e.addr_ru.trim() ? 'hallNeedAddr' : e.map.trim() && !webLink(e.map) ? 'hallBadLink' : '');
  const wrong = (key) => { TG.haptic.err(); toast(t(key)); };
  A['hall-photo-x'] = (d) => { S.hedit.photos.splice(Number(d.i), 1); TG.haptic.tap(); render(); };
  A['hall-try'] = () => {
    const e = S.hedit;
    const bad = e.map.trim() || e.addr_uz.trim() || e.addr_ru.trim() ? hallBad({ ...e, on: false }) : 'hallNeedAddr';
    if (bad) { wrong(bad); return; }
    TG.openLink(mapOf({ ...e, map: webLink(e.map) }));
  };
  async function saveHall() {
    const e = S.hedit;
    if (S.saving || e.busy) return;
    const bad = hallBad(e);
    if (bad) { wrong(bad); return; }
    const { busy: _busy, ...showroom } = e;
    S.saving = true;
    ctx.updateMain();
    try {
      await putPart({ showroom });
      S.saving = false;
      TG.haptic.ok();
      toast(t('saved'));
      back();
    } catch (err) { S.saving = false; ctx.updateMain(); fail(err); }
  }
  async function hallUpload(input) {
    const edit = S.hedit;
    const files = [...input.files].slice(0, Math.max(0, LIMITS.hall - edit.photos.length - edit.busy));
    input.value = '';
    if (!files.length) return;
    edit.busy += files.length;
    render();
    for (const f of files) {
      try {
        const { url } = await api.call('admin.upload', { data: await api.photoData(f), type: 'image/jpeg' });
        edit.photos.push(url);
      } catch (err) { fail(err); }
      edit.busy--;
      if (S.hedit === edit && cur().name === 'adm_hall') render();
    }
  }

  function goodsList() {
    const q = S.ledit.q.trim().toLowerCase();
    const ps = products().filter((p) => available(p) && !S.ledit.items.some((i) => i.id === p.id)
      && (!q || `${p.name_uz} ${p.name_ru}`.toLowerCase().includes(q)));
    if (!ps.length) return emptyBlock(icon.bag, t('nothing'));
    return `<div class="sec">${ps.map((p) => `<button class="row" data-act="look-put" data-id="${p.id}">${thumb(p.photos?.[0])}
      <div class="row-main"><div class="row-title">${esc(L(p, 'name') || '—')}</div><div class="row-sub">${money(p.price)}</div></div>${icon.plus}</button>`).join('')}</div>`;
  }
  V.adm_look_add = {
    title: () => t('addProduct'),
    html: () => (S.ledit ? `<h1 class="page-title">${t('addProduct')}</h1>
      <div class="search adm-search">${icon.search}<input type="search" data-search data-k="look" value="${esc(S.ledit.q)}" placeholder="${t('searchPh')}" autocomplete="off" aria-label="${t('search')}"></div>
      <div id="adm-list">${goodsList()}</div>` : ''),
  };
  A['look-put'] = (d) => {
    const p = prod(d.id);
    if (!p) return;
    S.ledit.items.push({ id: p.id, color: colorsFor(p)[0]?.hex || null });
    TG.haptic.ok();
    back();
  };

  // ---------- posts in the channel by a schedule ----------
  async function loadPosts() {
    try {
      S.adm.posts = await api.call('admin.posts');
    } catch (e) {
      S.adm.posts = { error: errText(e) };
    }
    if (cur().name === 'adm_posts') render();
  }
  function putPosts(r) {
    S.adm.posts = { posts: r.posts, log: r.log };
    const waiting = r.posts.filter((x) => x.status === 'waiting');
    if (S.adm.mkt) S.adm.mkt.posts = { n: waiting.length, next: waiting[0]?.due_at || null };
  }
  function postRows() {
    const p = S.adm.mkt.posts || { n: 0 };
    return `<button class="row" data-act="adm-posts">${icon.send}<div class="row-main"><div class="row-title">${t('postsOpen')}</div>
      <div class="row-sub">${p.n ? `${t('postsWaitN', p.n)} · ${t('postsNext', shortTime(p.next))}` : t('postsNone')}</div></div>${icon.chev}</button>`;
  }
  A['adm-posts'] = () => { S.adm.posts = null; go('adm_posts'); loadPosts(); };
  A['posts-reload'] = () => { S.adm.posts = null; render(); loadPosts(); };
  const postThumb = (x) => { const p = prod(x.product_id); return thumb(p?.photos?.[0]); };
  const why = (code) => (['out', 'no_channel', 'rights', 'lost'].includes(code) ? t(`postWhy_${code}`) : code);
  V.adm_posts = {
    title: () => t('posts'),
    html() {
      const head = `<h1 class="page-title">${t('posts')}</h1>`;
      const r = S.adm.posts;
      if (!r) return head + spinner();
      if (r.error) return head + emptyBlock(icon.x, t('err'), r.error, `<button class="btn" data-act="posts-reload">${t('retry')}</button>`);
      return `${head}
        ${S.adm.data.settings.channel || api.isDemo ? '' : `<div class="sec-f warn-text">${t('needChannel')}</div>`}
        <div class="sec-h">${t('postsWaitN', r.posts.length)}</div>
        <div class="sec">${r.posts.map((x) => `<div class="row" style="cursor:default">${postThumb(x)}
            <div class="row-main"><div class="row-title">${esc(nameOf(x.product_id))}</div><div class="row-sub">${esc(shortTime(x.due_at))}</div></div>
            ${x.status === 'waiting' ? `<button class="ibtn sm" data-act="post-drop" data-id="${x.id}" aria-label="${t('postDrop')}">${icon.x}</button>` : ''}</div>`).join('')
          || `<div class="kv"><span class="muted">${t('postsNone')}</span></div>`}
          <button class="opt-row-btn" data-act="posts-pick">${icon.plus}${t('postsPick')}</button></div>
        <div class="sec-f">${t('postsHint')}</div>
        ${r.posts.length > 1 ? `<div class="sec" style="margin-top:16px"><button class="opt-row-btn" style="color:var(--destr)" data-act="posts-clear">${icon.trash}${t('postsDropAll')}</button></div>` : ''}
        ${r.log.length ? `<div class="sec-h">${t('postsLog')}</div><div class="sec">${r.log.map((x) => {
          const ok = x.status === 'posted';
          return `<div class="row" style="cursor:default">${postThumb(x)}
            <div class="row-main"><div class="row-title">${esc(nameOf(x.product_id))}</div><div class="row-sub wrap">${esc(shortTime(x.posted_at || x.due_at))}${ok ? '' : ` · ${esc(why(x.error))}`}</div></div>
            <div class="row-end"><span class="pill ${ok ? 'st-done' : 'st-canceled'}">${t(ok ? 'postOk' : 'postBad')}</span>${ok ? '' : `<button class="link-btn" data-act="post-again" data-id="${x.id}">${t('postAgain')}</button>`}</div></div>`;
        }).join('')}</div>` : ''}`;
    },
  };
  // The products are marked in the product list, where one tap marks a whole category.
  A['posts-pick'] = () => {
    S.adm.tab = 'products';
    S.adm.pick = new Set();
    back();
    toast(t('postsPickHint'));
  };
  async function change(action, body, done) {
    try {
      putPosts(await api.call(action, body));
      TG.haptic.ok();
      if (done) toast(done);
    } catch (e) { fail(e); loadPosts(); }
    if (cur().name === 'adm_posts') render();
  }
  A['post-drop'] = (d) => change('admin.drop_posts', { id: Number(d.id) });
  A['post-again'] = (d) => change('admin.post_again', { id: Number(d.id) }, t('postAgainOk'));
  A['posts-clear'] = async () => {
    if (await TG.confirmBox(t('postsDropConfirm', S.adm.posts.posts.length))) await change('admin.drop_posts', { all: true });
  };
  // From the marked products to the plan.
  A['bulk-post'] = async () => {
    closeSheet(true);
    const ids = [...S.adm.pick].filter((id) => prod(id)?.visible);
    if (!ids.length) { toast(t('emptyShop')); return; }
    if (!S.adm.data.settings.channel && !api.isDemo) { TG.haptic.err(); TG.alertBox(t('needChannel')); return; }
    try {
      putPosts(await api.call('admin.posts'));
      S.plan = { ids, start: deliveryClock().today, times: S.plan?.times || ['11:00', '19:00'] };
      go('adm_plan');
    } catch (e) { fail(e); }
  };
  const planned = () => planPosts(S.plan.ids.length, S.plan.start, S.plan.times, S.adm.posts.posts.map((x) => x.due_at));
  V.adm_plan = {
    title: () => t('planTitle'),
    html() {
      const p = S.plan;
      if (!p) return '';
      const due = planned();
      return `<h1 class="page-title">${t('planTitle')}</h1>
        <div class="sec"><label class="field"><span>${t('planStart')}</span><input class="in" type="date" data-bind="plan.start" value="${esc(p.start)}" min="${deliveryClock().today}" max="${deliveryClock().last}"></label></div>
        <div class="sec-h">${t('planTimes')}</div>
        <div class="chips sub wrap">${POST_TIMES.map((x) => `<button class="chip${p.times.includes(x) ? ' on' : ''}" data-act="plan-time" data-v="${x}" aria-pressed="${p.times.includes(x)}">${x}</button>`).join('')}</div>
        <div class="sec-f">${t('planTimesHint')}</div>
        <div class="sec-h">${t('planList')}</div>
        <div class="sec">${p.ids.map((id, i) => `<div class="row" style="cursor:default">${postThumb({ product_id: id })}
          <div class="row-main"><div class="row-title">${esc(nameOf(id))}</div></div><div class="row-end"><b>${due[i] ? esc(shortTime(due[i])) : '—'}</b></div></div>`).join('')}</div>`;
    },
    main: () => (S.plan ? { text: t('planDo', S.plan.ids.length), onClick: savePlan, progress: S.saving } : null),
  };
  A['plan-time'] = (d) => {
    const ts = S.plan.times;
    S.plan.times = ts.includes(d.v) ? ts.filter((x) => x !== d.v) : [...ts, d.v];
    TG.haptic.sel();
    render();
  };
  async function savePlan() {
    if (S.saving) return;
    const p = S.plan;
    if (planned().length < p.ids.length) { TG.haptic.err(); toast(t('planErr')); return; }
    S.saving = true;
    ctx.updateMain();
    try {
      const r = await api.call('admin.plan_posts', p);
      S.saving = false;
      putPosts(r);
      S.adm.pick = null;
      S.adm.tab = 'marketing';
      TG.haptic.ok();
      toast(t('planDone', r.added));
      S.stack.pop(); // the plan screen gives its place to the list of posts
      go('adm_posts');
      if (!S.adm.mkt) adm.loadMarketing();
    } catch (e) { S.saving = false; ctx.updateMain(); fail(e); }
  }

  // ---------- who gets the news ----------
  const GROUPS = ['all', 'bought', 'never', 'idle', 'size'];
  // The group chosen in the news form, as the server understands it, and how many people are in it.
  const audience = () => {
    const n = S.adm.news;
    return n.kind === 'idle' ? { kind: 'idle', days: n.days } : n.kind === 'size' ? { kind: 'size', size: n.size } : { kind: n.kind };
  };
  function newsCount() {
    const n = S.adm.news;
    const g = S.adm.mkt.groups;
    return Number(n.kind === 'idle' ? g.idle[n.days] : n.kind === 'size' ? g.sizes.find((z) => z.size === n.size)?.n : g[n.kind]) || 0;
  }
  function newsWho() {
    const n = S.adm.news;
    const g = S.adm.mkt.groups;
    const chip = (act, v, on, label) => `<button class="chip${on ? ' on' : ''}" data-act="${act}" data-v="${esc(v)}" aria-pressed="${on}">${esc(label)}</button>`;
    const more = n.kind === 'idle' ? IDLE_DAYS.map((d) => chip('news-days', d, n.days === d, `${t('idleN', d)} · ${g.idle[d] || 0}`)).join('')
      : n.kind === 'size' ? g.sizes.map((z) => chip('news-size', z.size, n.size === z.size, `${z.size} · ${z.n}`)).join('') : '';
    return `<div class="sec-h">${t('newsTo')}</div>
      <div class="chips sub">${GROUPS.map((k) => chip('news-kind', k, n.kind === k, t(`grp_${k}`) + (typeof g[k] === 'number' ? ` · ${g[k]}` : ''))).join('')}</div>
      ${more ? `<div class="chips sub${n.kind === 'size' ? ' line' : ''}" style="margin-top:10px">${more}</div>` : n.kind === 'size' ? `<div class="sec-f">${t('newsNoSizes')}</div>` : ''}`;
  }
  A['news-kind'] = (d) => {
    const n = S.adm.news;
    n.kind = d.v;
    if (d.v === 'size' && !S.adm.mkt.groups.sizes.some((z) => z.size === n.size)) n.size = S.adm.mkt.groups.sizes[0]?.size || '';
    TG.haptic.sel();
    render();
  };
  A['news-days'] = (d) => { S.adm.news.days = Number(d.v); TG.haptic.sel(); render(); };
  A['news-size'] = (d) => { S.adm.news.size = d.v; TG.haptic.sel(); render(); };
  // "Давно не покупали, больше 60 дней" for the history; '' for a message to everyone.
  const groupName = (a) => (!a || a.kind === 'all' ? '' : a.kind === 'idle' ? `${t('grp_idle')}: ${t('idleN', a.days).toLowerCase()}`
    : a.kind === 'size' ? t('sizeN', a.size) : t(`grp_${a.kind}`));

  return {
    screens: ['adm_look', 'adm_look_add', 'adm_posts', 'adm_plan', 'adm_hall'],
    hallRow, lookRows, postRows, newsWho, newsCount, audience, groupName,
    // Inputs, searches and photos of these screens; true when handled here.
    bound(path, el, e) {
      if (path === 'plan.start') { if (e.type === 'change') render(); return true; }
      if (path.startsWith('hedit.')) return true;
      if (!path.startsWith('ledit.')) return false;
      if (path === 'ledit.pct') {
        const box = document.getElementById('look-sum');
        if (box) box.innerHTML = lookSum();
      } else if (path.endsWith('.color') && e.type === 'change') render();
      return true;
    },
    search(el) {
      if (el.dataset.k !== 'look') return false;
      S.ledit.q = el.value;
      const box = document.getElementById('adm-list');
      if (box) box.innerHTML = goodsList();
      return true;
    },
    upload(input) {
      if (cur().name === 'adm_hall') { hallUpload(input); return true; }
      if (cur().name !== 'adm_look') return false;
      const file = input.files[0];
      const edit = S.ledit;
      input.value = '';
      if (!file || edit.busy) return true;
      edit.busy = true;
      render();
      api.photoData(file).then((data) => api.call('admin.upload', { data, type: 'image/jpeg' }))
        .then(({ url }) => { edit.photo = url; }).catch(fail)
        .finally(() => { edit.busy = false; if (S.ledit === edit && cur().name === 'adm_look') render(); });
      return true;
    },
  };
}
