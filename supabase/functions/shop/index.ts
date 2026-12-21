// Telegram shop — Supabase Edge Function "shop". One file, so it can be pasted into the dashboard editor.
//
// It does three jobs:
//   1. Telegram bot webhook: /start with the "open shop" button, order status buttons for admins,
//      buyer messages forwarded to admins (admins answer by replying to them).
//   2. Mini app API (POST {action, initData, …}): place an order, my orders, and admin actions.
//      Every call is checked with Telegram's initData signature; admin actions also need ADMIN_IDS.
//   3. GET ?action=setup — registers the webhook, the menu button and the bot commands.
//
// Secrets (Edge Functions → Secrets):
//   TELEGRAM_BOT_TOKEN  token from @BotFather
//   ADMIN_IDS           Telegram user ids of admins, comma separated (find yours with @userinfobot)
//   WEBAPP_URL          https address of the mini app (GitHub Pages)
//   APP_LINK            optional, e.g. https://t.me/MyShopBot/shop — default https://t.me/<bot> (Main Mini App)
// "Verify JWT" must be OFF for this function (Telegram does not send a JWT).

import { createClient } from 'npm:@supabase/supabase-js@2';

// Take the token out of whatever was pasted (spaces, a new line, the whole @BotFather message).
const RAW_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '';
const BOT_TOKEN = RAW_TOKEN.match(/\d{6,}:[\w-]{30,}/)?.[0] ?? RAW_TOKEN.trim();
const ADMIN_IDS = (Deno.env.get('ADMIN_IDS') ?? '').split(/[\s,;]+/).filter(Boolean).map(Number).filter(Boolean);
const WEBAPP_URL = Deno.env.get('WEBAPP_URL') ?? '';
const APP_LINK = (Deno.env.get('APP_LINK') ?? '').replace(/\/+$/, '');
const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_KEY =
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ??
  (() => {
    try {
      const k = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
      return k.default ?? Object.values(k)[0];
    } catch {
      return undefined;
    }
  })();

const db = createClient(SB_URL, SB_KEY ?? '', { auth: { persistSession: false, autoRefreshToken: false } });
const BUCKET = 'products';
const INIT_DATA_MAX_AGE = 24 * 3600; // seconds

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

class Fail extends Error {
  constructor(code: string, public status = 400) { super(code); }
}

// ---------------------------------------------------------------- texts
type Lang = 'uz' | 'ru';
const TX = {
  uz: {
    cur: 'so‘m',
    newOrder: (id: number) => `🛍 <b>Yangi buyurtma №${id}</b>`,
    order: (id: number) => `🛍 <b>Buyurtma №${id}</b>`,
    status: 'Holat',
    st: { new: 'Yangi', accepted: 'Qabul qilindi', shipping: 'Yo‘lda', done: 'Yetkazildi', canceled: 'Bekor qilindi' },
    courier: 'Kuryer', pickup: 'Olib ketish', cash: 'Naqd', card: 'Kartaga o‘tkazma',
    goods: 'Mahsulotlar', delivery: 'Yetkazib berish', free: 'bepul', total: 'Jami',
    replyHint: 'Xaridorga yozish uchun shu xabarga javob (reply) qiling.',
    btn: { accepted: '✅ Qabul qilish', shipping: '🚚 Yo‘lga chiqdi', done: '📦 Yetkazildi', canceled: '✖️ Bekor qilish' },
    buyerNew: (id: number, total: string) =>
      `✅ Buyurtmangiz №${id} qabul qilindi!\nJami: <b>${total}</b>\n\nTez orada siz bilan bog‘lanamiz.`,
    buyerCard: (card: string, owner: string) =>
      `\n\n💳 To‘lov uchun karta: <code>${card}</code>${owner ? ` (${owner})` : ''}\nO‘tkazmadan so‘ng chekni shu yerga yuboring.`,
    buyerStatus: {
      accepted: (id: number) => `👍 Buyurtma №${id} qabul qilindi va tayyorlanmoqda.`,
      shipping: (id: number) => `🚚 Buyurtma №${id} yo‘lga chiqdi.`,
      done: (id: number) => `📦 Buyurtma №${id} yetkazildi. Xaridingiz uchun rahmat!`,
      canceled: (id: number) => `✖️ Buyurtma №${id} bekor qilindi. Savollar bo‘lsa, shu yerga yozing.`,
      new: (id: number) => `Buyurtma №${id}: yangi`,
    },
    welcome: (shop: string) =>
      `Assalomu alaykum! 👋\n<b>${shop}</b> do‘koniga xush kelibsiz.\n\nKatalogni ochish uchun pastdagi tugmani bosing. Savollaringizni shu yerga yozishingiz mumkin.`,
    welcomeAdmin: '\n\n🔑 Siz adminsiz: buyurtmalar shu chatga keladi, boshqaruv — do‘kondagi ⚙️ tugmasi.',
    openShop: '🛍 Do‘konni ochish',
    menu: 'Do‘kon',
    fromBuyer: (who: string) => `💬 Xaridordan xabar: ${who}`,
    forwarded: 'Xabaringiz do‘konga yuborildi ✅',
    sent: '✅ Xaridorga yuborildi',
    notSent: '❌ Yuborilmadi: xaridor botni bloklagan yoki hali ishga tushirmagan.',
    orderBtn: '🛒 Buyurtma berish',
    sizes: 'O‘lchamlar', colors: 'Ranglar',
    shopPost: (shop: string, tag: string) => `🛍 <b>${shop}</b>${tag ? `\n${tag}` : ''}\n\nKatalog, narxlar va buyurtma — bitta tugmada 👇`,
    chatId: (id: number) => `Bu chat ID si: <code>${id}</code>`,
    cmdStart: 'Do‘konni ochish',
  },
  ru: {
    cur: 'сум',
    newOrder: (id: number) => `🛍 <b>Новый заказ №${id}</b>`,
    order: (id: number) => `🛍 <b>Заказ №${id}</b>`,
    status: 'Статус',
    st: { new: 'Новый', accepted: 'Принят', shipping: 'В пути', done: 'Доставлен', canceled: 'Отменён' },
    courier: 'Курьер', pickup: 'Самовывоз', cash: 'Наличные', card: 'Перевод на карту',
    goods: 'Товары', delivery: 'Доставка', free: 'бесплатно', total: 'Итого',
    replyHint: 'Чтобы написать покупателю, ответьте (reply) на это сообщение.',
    btn: { accepted: '✅ Принять', shipping: '🚚 Отправлен', done: '📦 Доставлен', canceled: '✖️ Отменить' },
    buyerNew: (id: number, total: string) =>
      `✅ Ваш заказ №${id} принят!\nИтого: <b>${total}</b>\n\nМы скоро свяжемся с вами.`,
    buyerCard: (card: string, owner: string) =>
      `\n\n💳 Карта для оплаты: <code>${card}</code>${owner ? ` (${owner})` : ''}\nПосле перевода отправьте чек сюда.`,
    buyerStatus: {
      accepted: (id: number) => `👍 Заказ №${id} принят и собирается.`,
      shipping: (id: number) => `🚚 Заказ №${id} передан в доставку.`,
      done: (id: number) => `📦 Заказ №${id} доставлен. Спасибо за покупку!`,
      canceled: (id: number) => `✖️ Заказ №${id} отменён. Если есть вопросы — напишите сюда.`,
      new: (id: number) => `Заказ №${id}: новый`,
    },
    welcome: (shop: string) =>
      `Здравствуйте! 👋\nДобро пожаловать в <b>${shop}</b>.\n\nНажмите кнопку ниже, чтобы открыть каталог. Вопросы можно писать прямо сюда.`,
    welcomeAdmin: '\n\n🔑 Вы админ: заказы приходят в этот чат, управление — кнопка ⚙️ в магазине.',
    openShop: '🛍 Открыть магазин',
    menu: 'Магазин',
    fromBuyer: (who: string) => `💬 Сообщение от покупателя: ${who}`,
    forwarded: 'Ваше сообщение отправлено в магазин ✅',
    sent: '✅ Отправлено покупателю',
    notSent: '❌ Не отправлено: покупатель заблокировал бота или ещё не запускал его.',
    orderBtn: '🛒 Заказать',
    sizes: 'Размеры', colors: 'Цвета',
    shopPost: (shop: string, tag: string) => `🛍 <b>${shop}</b>${tag ? `\n${tag}` : ''}\n\nКаталог, цены и заказ — в одной кнопке 👇`,
    chatId: (id: number) => `ID этого чата: <code>${id}</code>`,
    cmdStart: 'Открыть магазин',
  },
};
const tx = (l?: string) => TX[l === 'ru' ? 'ru' : 'uz'];

// ---------------------------------------------------------------- shared rules (same as js/shared.js)
const STATUSES = ['new', 'accepted', 'shipping', 'done', 'canceled'];
const SETTINGS_KEYS = [
  'shop_name', 'tagline_uz', 'tagline_ru', 'delivery_price', 'free_from', 'pickup_address',
  'card_number', 'card_owner', 'channel', 'contact', 'orders_chat', 'post_lang', 'admin_lang',
];
const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const int = (v: unknown) => {
  const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, '')));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const HEX = /^#[0-9a-f]{6}$/i;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

function cleanProduct(p: Row) {
  const price = int(p.price);
  const old = int(p.old_price);
  return {
    category_id: p.category_id ? Number(p.category_id) : null,
    name_uz: str(p.name_uz, 120),
    name_ru: str(p.name_ru, 120),
    desc_uz: str(p.desc_uz, 2000),
    desc_ru: str(p.desc_ru, 2000),
    price,
    old_price: old > price ? old : null,
    sizes: (Array.isArray(p.sizes) ? p.sizes : [])
      .map((s: unknown) => str(s, 12)).filter(Boolean)
      .filter((s: string, i: number, a: string[]) => a.indexOf(s) === i).slice(0, 24),
    colors: (Array.isArray(p.colors) ? p.colors : [])
      .filter((c: Row) => c && HEX.test(c.hex))
      .map((c: Row) => ({ hex: String(c.hex).toLowerCase(), name_uz: str(c.name_uz, 30), name_ru: str(c.name_ru, 30) }))
      .filter((c: Row, i: number, a: Row[]) => a.findIndex((x) => x.hex === c.hex) === i)
      .slice(0, 12),
    photos: (Array.isArray(p.photos) ? p.photos : []).map(String).filter((u: string) => /^https:\/\//.test(u)).slice(0, 10),
    in_stock: p.in_stock !== false,
    visible: p.visible !== false,
    is_new: !!p.is_new,
  };
}
const cleanCategory = (c: Row) => ({ name_uz: str(c.name_uz, 60), name_ru: str(c.name_ru, 60), visible: c.visible !== false });
function cleanSettings(s: Row) {
  const out: Row = {};
  for (const k of SETTINGS_KEYS) {
    if (k === 'delivery_price' || k === 'free_from') out[k] = int(s[k]);
    else if (k === 'post_lang') out[k] = ['uz', 'ru', 'both'].includes(s[k]) ? s[k] : 'uz';
    else if (k === 'admin_lang') out[k] = s[k] === 'ru' ? 'ru' : 'uz';
    else out[k] = str(s[k], k.startsWith('tagline') ? 140 : 120);
  }
  return out;
}
function deliveryCost(s: Row, method: string, subtotal: number) {
  if (method === 'pickup') return 0;
  const price = int(s.delivery_price);
  const freeFrom = int(s.free_from);
  return freeFrom && subtotal >= freeFrom ? 0 : price;
}
function buildOrder(products: Row[], settings: Row, body: Row) {
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 50);
  if (!items.length) throw new Fail('empty');
  const lines = [];
  for (const it of items) {
    const p = products.find((x) => x.id === Number(it.id));
    if (!p || !p.visible || !p.in_stock) throw new Fail('unavailable');
    const qty = Math.max(1, Math.min(99, Math.floor(Number(it.qty) || 1)));
    let size = null;
    if (p.sizes?.length) {
      if (!p.sizes.includes(it.size)) throw new Fail('unavailable');
      size = it.size;
    }
    let color = null;
    if (p.colors?.length) color = p.colors.find((c: Row) => c.hex === it.color) || p.colors[0];
    const ci = color && p.colors.length > 1 && p.photos?.length === p.colors.length ? p.colors.indexOf(color) : 0;
    lines.push({
      id: p.id, name_uz: p.name_uz, name_ru: p.name_ru, size,
      color: color ? { hex: color.hex, name_uz: color.name_uz, name_ru: color.name_ru } : null,
      qty, price: p.price, photo: p.photos?.[ci] || null,
    });
  }
  const c = body.customer || {};
  const delivery = c.delivery === 'pickup' && settings.pickup_address ? 'pickup' : 'courier';
  const payment = c.payment === 'card' && settings.card_number ? 'card' : 'cash';
  const customer_name = str(c.name, 80);
  const phone = str(c.phone, 30);
  const address = delivery === 'courier' ? str(c.address, 300) : '';
  if (!customer_name) throw new Fail('name');
  if (phone.replace(/\D/g, '').length < 9) throw new Fail('phone');
  if (delivery === 'courier' && !address) throw new Fail('address');
  const subtotal = lines.reduce((a, l) => a + l.price * l.qty, 0);
  const delivery_price = deliveryCost(settings, delivery, subtotal);
  return {
    lang: body.lang === 'ru' ? 'ru' : 'uz',
    customer_name, phone, delivery, address, comment: str(c.comment, 500), payment,
    items: lines, subtotal, delivery_price, total: subtotal + delivery_price, status: 'new',
  };
}

// ---------------------------------------------------------------- crypto
const enc = new TextEncoder();
const toHex = (b: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function hmac(key: BufferSource, msg: string) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function webhookSecret() {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode('shop-webhook:' + BOT_TOKEN))).slice(0, 48);
}

// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
export async function verifyInitData(raw: string, token = BOT_TOKEN, now = Date.now() / 1000) {
  if (!raw || !token) return null;
  const params = new URLSearchParams(raw);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const dcs = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = await hmac(enc.encode('WebAppData'), token);
  if (!safeEqual(toHex(await hmac(secret, dcs)), hash)) return null;
  const authDate = Number(params.get('auth_date'));
  if (!authDate || now - authDate > INIT_DATA_MAX_AGE) return null;
  try {
    const user = JSON.parse(params.get('user') ?? 'null');
    return user?.id ? (user as Row) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- telegram
async function tg(method: string, body: Row): Promise<Row> {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) console.warn(`tg ${method}:`, j.description);
  return j;
}
const send = (chat_id: number | string, text: string, extra: Row = {}) =>
  tg('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
const h = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n: number) => Math.round(n || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const isAdmin = (id: number) => ADMIN_IDS.includes(Number(id));

let botUsername = '';
async function getBotUsername() {
  if (!botUsername) botUsername = (await tg('getMe', {})).result?.username ?? '';
  return botUsername;
}
async function appLink(param: string) {
  const base = APP_LINK || `https://t.me/${await getBotUsername()}`;
  return `${base}?startapp=${encodeURIComponent(param)}`;
}

async function getSettings(): Promise<Row> {
  const { data } = await db.from('shop_settings').select('data').eq('id', 1).maybeSingle();
  return data?.data ?? {};
}
function adminTargets(s: Row): (number | string)[] {
  return s.orders_chat ? [s.orders_chat] : ADMIN_IDS;
}

// ---------------------------------------------------------------- order messages
const pick = (row: Row, field: string, l: Lang) => row?.[`${field}_${l}`] || row?.[`${field}_${l === 'uz' ? 'ru' : 'uz'}`] || '';

function orderText(o: Row, l: Lang, fresh = false) {
  const T = tx(l);
  const who = [h(o.customer_name), o.tg_username ? `@${h(o.tg_username)}` : '', `#u${o.tg_user_id}`].filter(Boolean).join(' · ');
  const items = (o.items as Row[]).map((i) => {
    const meta = [i.size, i.color && pick(i.color, 'name', l)].filter(Boolean).join(', ');
    return `• ${h(pick(i, 'name', l))}${meta ? ` — ${h(meta)}` : ''} × ${i.qty} = ${fmt(i.price * i.qty)}`;
  });
  return [
    fresh ? T.newOrder(o.id) : T.order(o.id),
    `<i>${T.status}: ${T.st[o.status as keyof typeof T.st] ?? o.status}</i>`,
    '',
    `👤 ${who}`,
    `📞 ${h(o.phone)}`,
    o.delivery === 'pickup' ? `🏬 ${T.pickup}` : `🚚 ${T.courier}: ${h(o.address)}`,
    `💳 ${o.payment === 'card' ? T.card : T.cash}`,
    o.comment ? `💬 ${h(o.comment)}` : '',
    '',
    ...items,
    '',
    `${T.goods}: ${fmt(o.subtotal)}`,
    `${T.delivery}: ${o.delivery_price ? fmt(o.delivery_price) : T.free}`,
    `<b>${T.total}: ${fmt(o.total)} ${T.cur}</b>`,
    '',
    `<i>${T.replyHint}</i>`,
  ].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}

function statusKeyboard(o: Row, l: Lang) {
  const B = tx(l).btn;
  const b = (s: keyof typeof B) => ({ text: B[s], callback_data: `st:${o.id}:${s}` });
  const rows: Row[][] =
    o.status === 'new' ? [[b('accepted'), b('canceled')]]
    : o.status === 'accepted' ? [[b('shipping'), b('done')], [b('canceled')]]
    : o.status === 'shipping' ? [[b('done')], [b('canceled')]]
    : [];
  return { inline_keyboard: rows };
}

async function notifyAdminsNew(o: Row, s: Row) {
  const l: Lang = s.admin_lang === 'ru' ? 'ru' : 'uz';
  const msgs: Row[] = [];
  for (const chat_id of adminTargets(s)) {
    const r = await send(chat_id, orderText(o, l, true), { reply_markup: statusKeyboard(o, l) });
    if (r.ok) msgs.push({ chat_id, message_id: r.result.message_id });
  }
  if (msgs.length) await db.from('orders').update({ admin_msgs: msgs }).eq('id', o.id);
}

async function setStatus(id: number, status: string) {
  if (!STATUSES.includes(status)) throw new Fail('bad_status');
  const { data: o, error } = await db.from('orders').update({ status }).eq('id', id).select('*').maybeSingle();
  if (error) throw error;
  if (!o) throw new Fail('not_found', 404);
  const s = await getSettings();
  const l: Lang = s.admin_lang === 'ru' ? 'ru' : 'uz';
  for (const m of (o.admin_msgs ?? []) as Row[]) {
    await tg('editMessageText', {
      chat_id: m.chat_id, message_id: m.message_id, text: orderText(o, l), parse_mode: 'HTML',
      reply_markup: statusKeyboard(o, l), link_preview_options: { is_disabled: true },
    });
  }
  const bs = tx(o.lang).buyerStatus[status as keyof ReturnType<typeof tx>['buyerStatus']];
  if (bs && status !== 'new') await send(o.tg_user_id, bs(o.id));
  return o;
}

// ---------------------------------------------------------------- storage helpers
function storagePath(url: string) {
  const m = url.match(new RegExp(`/storage/v1/object/public/${BUCKET}/(.+)$`));
  return m ? decodeURIComponent(m[1]) : null;
}
async function removePhotos(urls: string[]) {
  const paths = urls.map(storagePath).filter(Boolean) as string[];
  if (paths.length) await db.storage.from(BUCKET).remove(paths);
}

// ---------------------------------------------------------------- bot updates
async function onUpdate(u: Row) {
  if (u.callback_query) return onCallback(u.callback_query);
  const m = u.message;
  if (!m?.from || m.from.is_bot) return;
  const chat = m.chat;
  const text: string = m.text ?? '';
  const s = await getSettings();

  if (/^\/id(@\w+)?$/.test(text)) {
    await send(chat.id, tx(m.from.language_code === 'ru' ? 'ru' : s.admin_lang).chatId(chat.id));
    return;
  }

  const inOrdersChat = s.orders_chat && String(chat.id) === String(s.orders_chat);
  const adminHere = inOrdersChat || (chat.type === 'private' && isAdmin(m.from.id));

  // Admin replies to a buyer's message (or to an order) → send the reply to the buyer.
  if (adminHere && m.reply_to_message) {
    const r = m.reply_to_message;
    const buyer =
      r.forward_origin?.sender_user?.id ?? r.forward_from?.id ??
      Number((r.text ?? r.caption ?? '').match(/#u(\d+)/)?.[1] ?? 0);
    if (buyer) {
      const res = await tg('copyMessage', { chat_id: buyer, from_chat_id: chat.id, message_id: m.message_id });
      const T = tx(s.admin_lang);
      await send(chat.id, res.ok ? T.sent : T.notSent, { reply_parameters: { message_id: m.message_id } });
    }
    return;
  }
  if (chat.type !== 'private') return;

  const l: Lang = m.from.language_code === 'ru' ? 'ru' : 'uz';
  const T = tx(l);
  if (text.startsWith('/start')) {
    const shop = h(s.shop_name || 'Do‘kon');
    const kb = WEBAPP_URL ? { inline_keyboard: [[{ text: T.openShop, web_app: { url: WEBAPP_URL } }]] } : undefined;
    await send(chat.id, T.welcome(shop) + (isAdmin(m.from.id) ? T.welcomeAdmin : ''), kb ? { reply_markup: kb } : {});
    return;
  }
  if (isAdmin(m.from.id)) return;

  // A buyer wrote to the bot (question, payment receipt…) → forward to the shop.
  const A = tx(s.admin_lang);
  const who = [h([m.from.first_name, m.from.last_name].filter(Boolean).join(' ')), m.from.username ? `@${h(m.from.username)}` : '', `#u${m.from.id}`]
    .filter(Boolean).join(' · ');
  let delivered = false;
  for (const target of adminTargets(s)) {
    await send(target, `${A.fromBuyer(who)}\n<i>${A.replyHint}</i>`);
    const f = await tg('forwardMessage', { chat_id: target, from_chat_id: chat.id, message_id: m.message_id });
    delivered ||= !!f.ok;
  }
  if (delivered) await send(chat.id, T.forwarded);
}

async function onCallback(q: Row) {
  const [kind, id, status] = String(q.data ?? '').split(':');
  if (kind !== 'st') return tg('answerCallbackQuery', { callback_query_id: q.id });
  const s = await getSettings();
  const fromOrdersChat = s.orders_chat && String(q.message?.chat?.id) === String(s.orders_chat);
  if (!isAdmin(q.from.id) && !fromOrdersChat) {
    return tg('answerCallbackQuery', { callback_query_id: q.id, text: '⛔', show_alert: false });
  }
  try {
    const o = await setStatus(Number(id), status);
    const T = tx(s.admin_lang);
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: `№${o.id}: ${T.st[status as keyof typeof T.st]}` });
  } catch (e) {
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: String((e as Error).message) });
  }
}

// ---------------------------------------------------------------- mini app API
async function onAction(user: Row, b: Row) {
  const action = String(b.action ?? '');
  if (action === 'me') return { admin: isAdmin(user.id) };

  if (action === 'order') {
    // Light flood protection: at most 5 orders per 10 minutes per Telegram user.
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { count } = await db.from('orders').select('id', { count: 'exact', head: true })
      .eq('tg_user_id', user.id).gte('created_at', since);
    if ((count ?? 0) >= 5) throw new Fail('too_many', 429);

    const s = await getSettings();
    const ids = [...new Set(((b.items ?? []) as Row[]).map((i) => Number(i.id)).filter(Boolean))];
    const { data: products, error: pe } = await db.from('products').select('*').in('id', ids.length ? ids : [0]);
    if (pe) throw pe;
    const o = buildOrder(products ?? [], s, b);
    const { data: saved, error } = await db.from('orders')
      .insert({ ...o, tg_user_id: user.id, tg_username: user.username ?? null })
      .select('*').single();
    if (error) throw error;
    await notifyAdminsNew(saved, s);
    const T = tx(saved.lang);
    let msg = T.buyerNew(saved.id, `${fmt(saved.total)} ${T.cur}`);
    if (saved.payment === 'card' && s.card_number) msg += T.buyerCard(h(s.card_number), h(s.card_owner));
    await send(user.id, msg);
    return { id: saved.id, total: saved.total };
  }

  if (action === 'my_orders') {
    const { data, error } = await db.from('orders')
      .select('id, created_at, items, total, status, delivery, payment')
      .eq('tg_user_id', user.id).order('id', { ascending: false }).limit(50);
    if (error) throw error;
    return { orders: data };
  }

  if (!action.startsWith('admin.')) throw new Fail('unknown_action');
  if (!isAdmin(user.id)) throw new Fail('forbidden', 403);

  switch (action) {
    case 'admin.data': {
      const [c, p, s] = await Promise.all([
        db.from('categories').select('*').order('sort').order('id'),
        db.from('products').select('*').order('sort').order('id', { ascending: false }),
        getSettings(),
      ]);
      if (c.error) throw c.error;
      if (p.error) throw p.error;
      return { categories: c.data, products: p.data, settings: s };
    }
    case 'admin.orders': {
      const { data, error } = await db.from('orders').select('*').order('id', { ascending: false }).limit(300);
      if (error) throw error;
      return { orders: data };
    }
    case 'admin.set_status':
      return { order: await setStatus(Number(b.id), String(b.status)) };

    case 'admin.save_product': {
      const p = cleanProduct(b.product ?? {});
      const id = Number(b.product?.id) || 0;
      if (id) {
        const { data: old } = await db.from('products').select('photos').eq('id', id).maybeSingle();
        const { data, error } = await db.from('products')
          .update({ ...p, updated_at: new Date().toISOString() }).eq('id', id).select('*').single();
        if (error) throw error;
        await removePhotos(((old?.photos ?? []) as string[]).filter((u) => !p.photos.includes(u)));
        return { product: data };
      }
      const { data, error } = await db.from('products').insert(p).select('*').single();
      if (error) throw error;
      return { product: data };
    }
    case 'admin.delete_product': {
      const { data } = await db.from('products').delete().eq('id', Number(b.id)).select('photos').maybeSingle();
      await removePhotos((data?.photos ?? []) as string[]);
      return { ok: true };
    }
    case 'admin.save_category': {
      const c = cleanCategory(b.category ?? {});
      const id = Number(b.category?.id) || 0;
      if (id) {
        const { data, error } = await db.from('categories').update(c).eq('id', id).select('*').single();
        if (error) throw error;
        return { category: data };
      }
      const { count } = await db.from('categories').select('id', { count: 'exact', head: true });
      const { data, error } = await db.from('categories').insert({ ...c, sort: count ?? 0 }).select('*').single();
      if (error) throw error;
      return { category: data };
    }
    case 'admin.delete_category': {
      const { error } = await db.from('categories').delete().eq('id', Number(b.id));
      if (error) throw error;
      return { ok: true };
    }
    case 'admin.sort_categories': {
      const ids = ((b.ids ?? []) as unknown[]).map(Number).filter(Boolean).slice(0, 200);
      await Promise.all(ids.map((id, i) => db.from('categories').update({ sort: i }).eq('id', id)));
      return { ok: true };
    }
    case 'admin.save_settings': {
      const data = cleanSettings(b.settings ?? {});
      const { error } = await db.from('shop_settings').upsert({ id: 1, data });
      if (error) throw error;
      return { settings: data };
    }
    case 'admin.upload': {
      const type = ['image/jpeg', 'image/png', 'image/webp'].includes(b.type) ? b.type : 'image/jpeg';
      const bytes = Uint8Array.from(atob(String(b.data ?? '')), (ch) => ch.charCodeAt(0));
      if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw new Fail('image_size');
      const ext = type.split('/')[1].replace('jpeg', 'jpg');
      const path = `p/${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
      const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: type, cacheControl: '31536000' });
      if (error) throw error;
      return { url: db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl };
    }
    case 'admin.post_product': {
      const s = await getSettings();
      if (!s.channel) throw new Fail('no_channel');
      const { data: p } = await db.from('products').select('*').eq('id', Number(b.id)).maybeSingle();
      if (!p) throw new Fail('not_found', 404);
      const langs: Lang[] = s.post_lang === 'both' ? ['uz', 'ru'] : [s.post_lang === 'ru' ? 'ru' : 'uz'];
      const descMax = langs.length > 1 ? 220 : 450;
      const blocks = langs.map((l) => {
        const d = pick(p, 'desc', l);
        return `<b>${h(pick(p, 'name', l))}</b>${d ? `\n${h(d.length > descMax ? d.slice(0, descMax - 1) + '…' : d)}` : ''}`;
      });
      const T = tx(langs[0]);
      const facts = [
        `💰 <b>${fmt(p.price)} ${T.cur}</b>${p.old_price ? ` <s>${fmt(p.old_price)}</s>` : ''}`,
        p.sizes?.length ? `📏 ${h(p.sizes.join(' · '))}` : '',
        p.colors?.length ? `🎨 ${h(p.colors.map((c: Row) => pick(c, 'name', langs[0])).filter(Boolean).join(', '))}` : '',
      ].filter(Boolean);
      const caption = `${blocks.join('\n\n')}\n\n${facts.join('\n')}`;
      const btnText = langs.length > 1 ? `${tx('uz').orderBtn} / ${tx('ru').orderBtn.replace('🛒 ', '')}` : T.orderBtn;
      const reply_markup = { inline_keyboard: [[{ text: btnText, url: await appLink(`p_${p.id}`) }]] };
      const r = p.photos?.[0]
        ? await tg('sendPhoto', { chat_id: s.channel, photo: p.photos[0], caption, parse_mode: 'HTML', reply_markup })
        : await send(s.channel, caption, { reply_markup });
      if (!r.ok) throw new Fail(`telegram: ${r.description ?? 'error'}`);
      return { ok: true };
    }
    case 'admin.post_shop': {
      const s = await getSettings();
      if (!s.channel) throw new Fail('no_channel');
      const langs: Lang[] = s.post_lang === 'both' ? ['uz', 'ru'] : [s.post_lang === 'ru' ? 'ru' : 'uz'];
      const text = langs.map((l) => tx(l).shopPost(h(s.shop_name || 'Do‘kon'), h(l === 'ru' ? s.tagline_ru : s.tagline_uz))).join('\n\n');
      const btn = langs.map((l) => tx(l).openShop.replace('🛍 ', '')).join(' / ');
      const r = await send(s.channel, text, { reply_markup: { inline_keyboard: [[{ text: `🛍 ${btn}`, url: await appLink('shop') }]] } });
      if (!r.ok) throw new Fail(`telegram: ${r.description ?? 'error'}`);
      return { ok: true };
    }
    default:
      throw new Fail('unknown_action');
  }
}

// ---------------------------------------------------------------- setup
async function setup() {
  if (!BOT_TOKEN) throw new Fail('TELEGRAM_BOT_TOKEN is not set', 500);
  const me = await tg('getMe', {});
  if (!me.ok) throw new Fail(`TELEGRAM_BOT_TOKEN is not accepted by Telegram (${me.description ?? 'error'}): paste the token from @BotFather again`, 500);
  botUsername = me.result.username;
  const url = `${SB_URL}/functions/v1/shop`;
  const hook = await tg('setWebhook', {
    url, secret_token: await webhookSecret(), allowed_updates: ['message', 'callback_query'],
  });
  let menu: Row = { ok: false, description: 'WEBAPP_URL is not set' };
  if (WEBAPP_URL) {
    menu = await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: TX.uz.menu, web_app: { url: WEBAPP_URL } } });
  }
  await tg('setMyCommands', { commands: [{ command: 'start', description: TX.uz.cmdStart }] });
  await tg('setMyCommands', { commands: [{ command: 'start', description: TX.ru.cmdStart }], language_code: 'ru' });
  return {
    bot: await getBotUsername(),
    webhook: hook.ok ? url : hook.description,
    menu_button: menu.ok ? WEBAPP_URL : menu.description,
    admins: ADMIN_IDS,
    app_link: await appLink('shop'),
  };
}

// ---------------------------------------------------------------- entry
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const url = new URL(req.url);
  try {
    const hookHeader = req.headers.get('x-telegram-bot-api-secret-token');
    if (hookHeader !== null) {
      if (!safeEqual(hookHeader, await webhookSecret())) return json({ error: 'bad secret' }, 401);
      const update = await req.json();
      try { await onUpdate(update); } catch (e) { console.error('update', e); }
      return json({ ok: true }); // always 200, or Telegram retries the same update
    }
    if (req.method === 'GET') {
      if (url.searchParams.get('action') === 'setup') return json(await setup());
      return json({ ok: true, service: 'shop' });
    }
    const body = await req.json().catch(() => ({}));
    const user = await verifyInitData(String(body.initData ?? ''));
    if (!user) return json({ error: 'auth' }, 401);
    return json(await onAction(user, body));
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: (e as Error)?.message ?? 'error' }, 500);
  }
});
