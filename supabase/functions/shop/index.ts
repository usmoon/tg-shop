// Telegram shop — Supabase Edge Function "shop". One file, so it can be pasted into the dashboard editor.
//
// It does three jobs:
//   1. Telegram bot webhook: /start with the "open shop" button, order status buttons for the shop team,
//      buyer messages forwarded to admins (admins answer by replying to them).
//   2. Mini app API (POST {action, initData, …}): place an order, my orders, and admin actions.
//      Every call is checked with Telegram's initData signature. Owners are ADMIN_IDS; managers are
//      added by an owner in the mini app (table staff) and may only work with orders.
//   3. GET ?action=setup — registers the webhook, the menu button and the bot commands.
//
// Secrets (Edge Functions → Secrets):
//   TELEGRAM_BOT_TOKEN  token from @BotFather
//   ADMIN_IDS           Telegram user ids of the owners, comma separated (find yours with @userinfobot)
//   WEBAPP_URL          https address of the mini app (GitHub Pages)
//   APP_LINK            optional, e.g. https://t.me/MyShopBot/shop — default https://t.me/<bot> (Main Mini App)
// "Verify JWT" must be OFF for this function (Telegram does not send a JWT).
// The database needs supabase/schema.sql (v2): stock, order functions and the staff table.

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

const db = createClient(SB_URL || 'http://localhost', SB_KEY ?? 'none', { auth: { persistSession: false, autoRefreshToken: false } });
const BUCKET = 'products';
const BUYER_SESSION = 24 * 3600; // seconds a buyer's mini app session stays valid
const ADMIN_SESSION = 3600; // admin actions need a session opened within the last hour

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

export class Fail extends Error {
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
    st: { new: 'Yangi', accepted: 'Qabul qilindi', shipping: 'Kuryerga topshirildi', done: 'Yetkazildi', canceled: 'Bekor qilindi' },
    courier: 'Kuryer', pickup: 'Olib ketish',
    pay: { cash: 'Naqd, qabul qilganda', card: 'Kartaga o‘tkazma', click: 'Click — kelishuv asosida, pul yechilmagan', payme: 'Payme — kelishuv asosida, pul yechilmagan' },
    paid: '💰 To‘langan', unpaid: 'To‘lanmagan',
    contact: { phone: 'Aloqa: qo‘ng‘iroq', telegram: 'Aloqa: Telegramda yozish' },
    when: 'Vaqt', map: 'Xaritada',
    goods: 'Mahsulotlar', delivery: 'Yetkazib berish', free: 'bepul', total: 'Jami',
    replyHint: 'Xaridorga yozish uchun shu xabarga javob (reply) qiling.',
    btn: { accepted: '✅ Qabul qilish', shipping: '🚚 Kuryerga topshirish', done: '📦 Yetkazildi', canceled: '✖️ Bekor qilish' },
    buyerNew: (id: number, total: string) =>
      `✅ Buyurtmangiz №${id} qabul qilindi!\nJami: <b>${total}</b>\n\nTez orada siz bilan bog‘lanamiz.`,
    buyerWhen: (when: string) => `\n🗓 Yetkazib berish: ${when} (taxminiy, menejer aniqlaydi)`,
    buyerCard: (card: string, owner: string) =>
      `\n\n💳 To‘lov uchun karta: <code>${card}</code>${owner ? ` (${owner})` : ''}\nO‘tkazmadan so‘ng chekni shu yerga yuboring.`,
    buyerAgree: (svc: string) => `\n\n💳 ${svc}: menejer siz bilan bog‘lanib, to‘lovni kelishadi. Hozircha pul yechilmagan.`,
    buyerStatus: {
      accepted: (id: number) => `👍 Buyurtma №${id} qabul qilindi va tayyorlanmoqda.`,
      shipping: (id: number) => `🚚 Buyurtma №${id} kuryerga topshirildi.`,
      done: (id: number) => `📦 Buyurtma №${id} yetkazildi. Xaridingiz uchun rahmat!`,
      canceled: (id: number) => `✖️ Buyurtma №${id} bekor qilindi. Savollar bo‘lsa, shu yerga yozing.`,
      new: (id: number) => `Buyurtma №${id}: yangi`,
    },
    buyerCourier: (name: string, phone: string) => `\nKuryer · ${name}\n📞 ${phone}`,
    buyerPaid: (id: number, total: string) => `✅ Buyurtma №${id} uchun to‘lov tasdiqlandi.\nQabul qilindi — ${total}. Rahmat!`,
    welcome: (shop: string) =>
      `Assalomu alaykum! 👋\n<b>${shop}</b> do‘koniga xush kelibsiz.\n\nKatalogni ochish uchun pastdagi tugmani bosing. Savollaringizni shu yerga yozishingiz mumkin.`,
    welcomeAdmin: '\n\n🔑 Siz adminsiz: buyurtmalar shu chatga keladi, boshqaruv — do‘kondagi ⚙️ tugmasi.',
    welcomeManager: '\n\n🔑 Siz menejersiz: buyurtmalar shu chatga keladi, boshqaruv — Profil → Do‘kon boshqaruvi.',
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
    stockHead: '📦 Qoldiq kamaydi',
    stockEdit: '📦 Qoldiqlar o‘zgardi',
    left: (n: number) => (n === 0 ? '🔴 Tugadi' : `🟠 ${n} dona qoldi`),
    restock: 'To‘ldirish',
  },
  ru: {
    cur: 'сум',
    newOrder: (id: number) => `🛍 <b>Новый заказ №${id}</b>`,
    order: (id: number) => `🛍 <b>Заказ №${id}</b>`,
    status: 'Статус',
    st: { new: 'Новый', accepted: 'Принят', shipping: 'Передан курьеру', done: 'Доставлен', canceled: 'Отменён' },
    courier: 'Курьер', pickup: 'Самовывоз',
    pay: { cash: 'Наличные при получении', card: 'Перевод на карту', click: 'Click — по согласованию, деньги не списаны', payme: 'Payme — по согласованию, деньги не списаны' },
    paid: '💰 Оплачен', unpaid: 'Не оплачен',
    contact: { phone: 'Связь: позвонить', telegram: 'Связь: написать в Telegram' },
    when: 'Время', map: 'На карте',
    goods: 'Товары', delivery: 'Доставка', free: 'бесплатно', total: 'Итого',
    replyHint: 'Чтобы написать покупателю, ответьте (reply) на это сообщение.',
    btn: { accepted: '✅ Принять', shipping: '🚚 Передать курьеру', done: '📦 Доставлен', canceled: '✖️ Отменить' },
    buyerNew: (id: number, total: string) =>
      `✅ Ваш заказ №${id} принят!\nИтого: <b>${total}</b>\n\nМы скоро свяжемся с вами.`,
    buyerWhen: (when: string) => `\n🗓 Доставка: ${when} (предварительно, менеджер уточнит)`,
    buyerCard: (card: string, owner: string) =>
      `\n\n💳 Карта для оплаты: <code>${card}</code>${owner ? ` (${owner})` : ''}\nПосле перевода отправьте чек сюда.`,
    buyerAgree: (svc: string) => `\n\n💳 ${svc}: менеджер свяжется с вами и согласует оплату. Деньги пока не списаны.`,
    buyerStatus: {
      accepted: (id: number) => `👍 Заказ №${id} принят и собирается.`,
      shipping: (id: number) => `🚚 Заказ №${id} передан курьеру.`,
      done: (id: number) => `📦 Заказ №${id} доставлен. Спасибо за покупку!`,
      canceled: (id: number) => `✖️ Заказ №${id} отменён. Если есть вопросы — напишите сюда.`,
      new: (id: number) => `Заказ №${id}: новый`,
    },
    buyerCourier: (name: string, phone: string) => `\nКурьер · ${name}\n📞 ${phone}`,
    buyerPaid: (id: number, total: string) => `✅ Оплата заказа №${id} подтверждена.\nПолучили ${total}. Спасибо!`,
    welcome: (shop: string) =>
      `Здравствуйте! 👋\nДобро пожаловать в <b>${shop}</b>.\n\nНажмите кнопку ниже, чтобы открыть каталог. Вопросы можно писать прямо сюда.`,
    welcomeAdmin: '\n\n🔑 Вы админ: заказы приходят в этот чат, управление — кнопка ⚙️ в магазине.',
    welcomeManager: '\n\n🔑 Вы менеджер: заказы приходят в этот чат, управление — Профиль → Управление магазином.',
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
    stockHead: '📦 Остаток уменьшился',
    stockEdit: '📦 Изменение остатков',
    left: (n: number) => (n === 0 ? '🔴 Закончился' : `🟠 Осталось ${n} шт.`),
    restock: 'Пополнить',
  },
};
const tx = (l?: string) => TX[l === 'ru' ? 'ru' : 'uz'];

// ---------------------------------------------------------------- shared rules (same as js/shared.js)
export const STATUSES = ['new', 'accepted', 'shipping', 'done', 'canceled'];
export const PAYMENTS = ['cash', 'card', 'click', 'payme'];
export const LIMITS = { lines: 50, qty: 99, colors: 20, sizes: 40, photos: 30, colorPhotos: 5, stock: 100000, openOrders: 3 };
const SETTINGS_KEYS = [
  'shop_name', 'tagline_uz', 'tagline_ru', 'delivery_price', 'free_from', 'pickup_address',
  'card_number', 'card_owner', 'channel', 'contact', 'orders_chat', 'post_lang', 'admin_lang',
  'pay_click', 'pay_payme', 'seller_info',
];
const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const int = (v: unknown) => {
  const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, '')));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const HEX = /^#[0-9a-f]{6}$/i;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export const vkey = (hex?: string | null, size?: string | null) => `${hex || ''}|${size || ''}`;
export function variantQty(p: Row, hex?: string | null, size?: string | null) {
  if (!p || !p.visible) return 0;
  if (!p.track_stock) return p.in_stock ? Infinity : 0;
  return Math.max(0, Number(p.stock?.[vkey(hex, size)]) || 0);
}
export function photosFor(p: Row, hex?: string | null): string[] {
  const c = p?.colors?.find((x: Row) => x.hex === hex);
  if (c?.photos?.length) return c.photos;
  const all = p?.photos || [];
  if (c && p.colors.length > 1 && all.length === p.colors.length) return [all[p.colors.indexOf(c)]];
  return all;
}
export function variantKeys(p: Row) {
  const colors = p.colors?.length ? p.colors.map((c: Row) => c.hex) : [''];
  const sizes = p.sizes?.length ? p.sizes : [''];
  return colors.flatMap((h: string) => sizes.map((s: string) => vkey(h, s)));
}
export function stockAlerts(moves: Row[]) {
  return moves.filter((m) => (m.before > 0 && m.after === 0) || (m.before >= 3 && m.after >= 1 && m.after <= 2));
}

export const SLOTS = ['10:00 – 14:00', '14:00 – 20:00'];
const SLOT_END = [14, 20];
export function deliveryClock(now = Date.now()) {
  const local = new Date(now + 5 * 3600 * 1000);
  return {
    today: local.toISOString().slice(0, 10),
    tomorrow: new Date(+local + 86400 * 1000).toISOString().slice(0, 10),
    last: new Date(+local + 30 * 86400 * 1000).toISOString().slice(0, 10),
    hour: local.getUTCHours(),
  };
}
export function slotOpen(date: unknown, slot: unknown, clock = deliveryClock()) {
  const i = SLOTS.indexOf(String(slot));
  const d = String(date);
  if (i < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(d) || d > clock.last) return false;
  return d > clock.today || (d === clock.today && clock.hour < SLOT_END[i]);
}

export function normalizePhone(v: unknown) {
  let p = String(v ?? '').replace(/[\s()\-.]/g, '');
  if (/^\d{9}$/.test(p)) p = '+998' + p;
  else if (/^998\d{9}$/.test(p)) p = '+' + p;
  if (!/^\+[1-9]\d{8,14}$/.test(p)) return '';
  if (p.startsWith('+998') && p.length !== 13) return '';
  return p;
}
export function cleanCourier(c: Row) {
  const name = str(c?.name, 64).replace(/\s+/g, ' ');
  const phone = normalizePhone(c?.phone);
  if (!name || !/^\p{L}/u.test(name) || !phone) return null;
  return { name, phone };
}

export function cleanProduct(p: Row) {
  const price = int(p.price);
  const old = int(p.old_price);
  const photos: string[] = (Array.isArray(p.photos) ? p.photos : []).map(String).filter((u: string) => /^https:\/\//.test(u))
    .filter((u: string, i: number, a: string[]) => a.indexOf(u) === i).slice(0, LIMITS.photos);
  const sizes: string[] = (Array.isArray(p.sizes) ? p.sizes : [])
    .map((s: unknown) => str(s, 12)).filter(Boolean)
    .filter((s: string, i: number, a: string[]) => a.indexOf(s) === i).slice(0, LIMITS.sizes);
  const colors = (Array.isArray(p.colors) ? p.colors : [])
    .filter((c: Row) => c && HEX.test(c.hex))
    .map((c: Row) => ({
      hex: String(c.hex).toLowerCase(), name_uz: str(c.name_uz, 30), name_ru: str(c.name_ru, 30),
      photos: (Array.isArray(c.photos) ? c.photos : []).map(String).filter((u: string) => photos.includes(u))
        .filter((u: string, i: number, a: string[]) => a.indexOf(u) === i).slice(0, LIMITS.colorPhotos),
    }))
    .filter((c: Row, i: number, a: Row[]) => a.findIndex((x) => x.hex === c.hex) === i)
    .slice(0, LIMITS.colors);
  const out: Row = {
    category_id: p.category_id ? Number(p.category_id) : null,
    name_uz: str(p.name_uz, 120),
    name_ru: str(p.name_ru, 120),
    desc_uz: str(p.desc_uz, 2000),
    desc_ru: str(p.desc_ru, 2000),
    price,
    old_price: old > price ? old : null,
    sizes, colors, photos,
    in_stock: p.in_stock !== false,
    visible: p.visible !== false,
    is_new: !!p.is_new,
    track_stock: !!p.track_stock,
    stock: {},
  };
  if (out.track_stock) {
    for (const k of variantKeys(out)) {
      const n = Math.floor(Number(p.stock?.[k]));
      out.stock[k] = Number.isFinite(n) ? Math.max(0, Math.min(LIMITS.stock, n)) : 0;
    }
  }
  return out;
}
const cleanCategory = (c: Row) => ({ name_uz: str(c.name_uz, 60), name_ru: str(c.name_ru, 60), visible: c.visible !== false });
export function cleanSettings(s: Row) {
  const out: Row = {};
  for (const k of SETTINGS_KEYS) {
    if (k === 'delivery_price' || k === 'free_from') out[k] = int(s[k]);
    else if (k === 'post_lang') out[k] = ['uz', 'ru', 'both'].includes(s[k]) ? s[k] : 'uz';
    else if (k === 'admin_lang') out[k] = s[k] === 'ru' ? 'ru' : 'uz';
    else if (k === 'pay_click' || k === 'pay_payme') out[k] = s[k] !== false;
    else out[k] = str(s[k], k === 'seller_info' ? 400 : k.startsWith('tagline') ? 140 : 120);
  }
  return out;
}
export function deliveryCost(s: Row, method: string, subtotal: number) {
  if (method === 'pickup') return 0;
  const price = int(s.delivery_price);
  const freeFrom = int(s.free_from);
  return freeFrom && subtotal >= freeFrom ? 0 : price;
}
export function paymentsFor(s: Row) {
  return PAYMENTS.filter((m) => m === 'cash' || (m === 'card' && s.card_number)
    || (m === 'click' && s.pay_click !== false) || (m === 'payme' && s.pay_payme !== false));
}

export function buildOrder(products: Row[], settings: Row, body: Row, clock = deliveryClock()) {
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) throw new Fail('empty');
  if (items.length > LIMITS.lines) throw new Fail('limit');
  const lines = [];
  const seen = new Set<string>();
  for (const it of items) {
    const p = products.find((x) => x.id === Number(it.id));
    if (!p || !p.visible) throw new Fail('unavailable');
    const qty = Math.floor(Number(it.qty));
    if (!(qty >= 1 && qty <= LIMITS.qty)) throw new Fail('limit');
    let size = null;
    if (p.sizes?.length) {
      if (!p.sizes.includes(it.size)) throw new Fail('unavailable');
      size = it.size;
    }
    let color = null;
    if (p.colors?.length) {
      color = p.colors.find((c: Row) => c.hex === it.color);
      if (!color) throw new Fail('unavailable');
    }
    const key = vkey(color?.hex, size);
    if (seen.has(`${p.id}/${key}`)) throw new Fail('unavailable');
    seen.add(`${p.id}/${key}`);
    if (variantQty(p, color?.hex, size) < qty) throw new Fail('unavailable');
    lines.push({
      id: p.id, name_uz: p.name_uz, name_ru: p.name_ru, size,
      color: color ? { hex: color.hex, name_uz: color.name_uz, name_ru: color.name_ru } : null,
      qty, price: p.price, photo: photosFor(p, color?.hex)[0] || null, key, tracked: !!p.track_stock,
    });
  }
  const c = body.customer || {};
  const delivery = c.delivery === 'pickup' && settings.pickup_address ? 'pickup' : 'courier';
  const payment = paymentsFor(settings).includes(c.payment) ? c.payment : 'cash';
  const customer_name = str(c.name, 80);
  const phone = normalizePhone(c.phone);
  const address = delivery === 'courier' ? str(c.address, 300) : '';
  const loc = c.location;
  const location = loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lon) && Math.abs(loc.lat) <= 90 && Math.abs(loc.lon) <= 180
    ? { lat: Math.round(loc.lat * 1e6) / 1e6, lon: Math.round(loc.lon * 1e6) / 1e6 } : null;
  if (!customer_name) throw new Fail('name');
  if (!phone) throw new Fail('phone');
  if (delivery === 'courier' && address.length < 3 && !location) throw new Fail('address');
  if (!slotOpen(c.date, c.slot, clock)) throw new Fail('slot');
  const subtotal = lines.reduce((a, l) => a + l.price * l.qty, 0);
  const delivery_price = deliveryCost(settings, delivery, subtotal);
  return {
    lang: body.lang === 'ru' ? 'ru' : 'uz',
    nonce: /^[\w-]{8,64}$/.test(String(body.nonce || '')) ? String(body.nonce) : null,
    customer_name, phone, delivery, address, comment: str(c.comment, 500), payment,
    delivery_date: c.date, delivery_slot: c.slot, contact_method: c.contact === 'telegram' ? 'telegram' : 'phone', location,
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
// Returns the user and the session age in seconds, or null.
export async function verifyInitData(raw: string, token = BOT_TOKEN, now = Date.now() / 1000) {
  if (!raw || !token || raw.length > 8192) return null;
  const params = new URLSearchParams(raw);
  const hash = params.get('hash');
  if (!hash || new Set(params.keys()).size !== [...params.keys()].length) return null;
  params.delete('hash');
  const dcs = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = await hmac(enc.encode('WebAppData'), token);
  if (!safeEqual(toHex(await hmac(secret, dcs)), hash)) return null;
  const age = now - Number(params.get('auth_date'));
  if (!Number.isFinite(age) || age < -60 || age > BUYER_SESSION) return null;
  try {
    const user = JSON.parse(params.get('user') ?? 'null');
    return Number.isSafeInteger(user?.id) && user.id > 0 ? { user: user as Row, age } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- telegram
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// tries > 1: retry when Telegram is busy (429), down (5xx) or unreachable; never on 400/403.
async function tg(method: string, body: Row, tries = 1): Promise<Row> {
  for (let i = 0; ; i++) {
    let j: Row;
    try {
      const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      j = await r.json().catch(() => ({ ok: false, error_code: r.status }));
    } catch (e) {
      j = { ok: false, error_code: 0, description: String((e as Error)?.message ?? e) };
    }
    if (j.ok) return j;
    const again = [0, 429, 500, 502, 503, 504].includes(Number(j.error_code ?? 0));
    if (!again || i + 1 >= tries) {
      console.warn(`tg ${method}:`, j.error_code, j.description);
      return j;
    }
    await sleep(Math.min(3000, (Number(j.parameters?.retry_after) || 0.6 * (i + 1)) * 1000));
  }
}
const send = (chat_id: number | string, text: string, extra: Row = {}, tries = 1) =>
  tg('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra }, tries);
const h = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n: number) => Math.round(n || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const isOwner = (id: number) => ADMIN_IDS.includes(Number(id));

async function managerIds(): Promise<number[]> {
  const { data } = await db.from('staff').select('tg_user_id');
  return (data ?? []).map((r: Row) => Number(r.tg_user_id));
}
async function roleOf(id: number): Promise<'owner' | 'manager' | null> {
  if (isOwner(id)) return 'owner';
  const { data } = await db.from('staff').select('tg_user_id').eq('tg_user_id', id).maybeSingle();
  return data ? 'manager' : null;
}

let botUsername = '';
async function getBotUsername() {
  if (!botUsername) botUsername = (await tg('getMe', {})).result?.username ?? '';
  return botUsername;
}
async function appLink(param: string) {
  const base = APP_LINK || `https://t.me/${await getBotUsername()}`;
  return `${base}?startapp=${encodeURIComponent(param)}`;
}
// A button that opens the mini app on a screen: web_app in private chats, a t.me link in groups.
async function appButton(text: string, chatId: number | string, param: string) {
  if (Number(chatId) > 0 && WEBAPP_URL) {
    const url = `${WEBAPP_URL}${WEBAPP_URL.includes('?') ? '&' : '?'}startapp=${encodeURIComponent(param)}`;
    return { text, web_app: { url } };
  }
  return { text, url: await appLink(param) };
}

async function getSettings(): Promise<Row> {
  const { data } = await db.from('shop_settings').select('data').eq('id', 1).maybeSingle();
  return data?.data ?? {};
}
async function teamTargets(s: Row): Promise<(number | string)[]> {
  if (s.orders_chat) return [s.orders_chat];
  return [...new Set([...ADMIN_IDS, ...(await managerIds())])];
}

// Database functions raise short codes (unavailable, stale, closed…) — pass them to the mini app.
const DB_CODES = ['unavailable', 'stale', 'too_many_open', 'closed', 'bad_status', 'not_found', 'bad_amount'];
async function rpc(fn: string, args: Row): Promise<Row> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const code = DB_CODES.find((c) => error.message === c);
    if (code) throw new Fail(code, code === 'not_found' ? 404 : code === 'stale' || code === 'closed' ? 409 : 400);
    throw new Error(error.message);
  }
  return data as Row;
}

// ---------------------------------------------------------------- order messages
const pick = (row: Row, field: string, l: Lang) => row?.[`${field}_${l}`] || row?.[`${field}_${l === 'uz' ? 'ru' : 'uz'}`] || '';
const dmy = (d: string) => (d ? d.split('-').reverse().join('.') : '');
const mapLink = (p: Row) => `https://maps.google.com/?q=${p.lat},${p.lon}`;

export function orderText(o: Row, l: Lang, fresh = false) {
  const T = tx(l);
  const who = [h(o.customer_name), o.tg_username ? `@${h(o.tg_username)}` : '', `#u${o.tg_user_id}`].filter(Boolean).join(' · ');
  const items = (o.items as Row[]).map((i) => {
    const meta = [i.size, i.color && pick(i.color, 'name', l)].filter(Boolean).join(', ');
    return `• ${h(pick(i, 'name', l))}${meta ? ` — ${h(meta)}` : ''} × ${i.qty} = ${fmt(i.price * i.qty)}`;
  });
  const st = T.st[o.status as keyof typeof T.st] ?? o.status;
  return [
    fresh ? T.newOrder(o.id) : T.order(o.id),
    `<i>${T.status}: ${st}</i> · ${o.paid ? T.paid : T.unpaid}`,
    '',
    `👤 ${who}`,
    `📞 ${h(o.phone)}`,
    `💬 ${T.contact[o.contact_method === 'telegram' ? 'telegram' : 'phone']}`,
    o.delivery === 'pickup' ? `🏬 ${T.pickup}` : `🚚 ${T.courier}: ${h(o.address || '—')}`,
    o.location ? `📍 <a href="${mapLink(o.location)}">${T.map}</a>` : '',
    o.delivery_date ? `🗓 ${dmy(o.delivery_date)} · ${h(o.delivery_slot)}` : '',
    `💳 ${T.pay[o.payment as keyof typeof T.pay] ?? o.payment}`,
    o.comment ? `💬 ${h(o.comment)}` : '',
    o.status === 'shipping' && o.courier ? `🛵 ${T.courier}: ${h(o.courier.name)} · ${h(o.courier.phone)}` : '',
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

// Status buttons under the order message. Each button carries the status it expects to change, so a button
// pressed on an old message cannot undo newer work. Handing to a courier opens the order in the mini app.
async function statusKeyboard(o: Row, l: Lang, chatId: number | string) {
  const B = tx(l).btn;
  const b = (s: keyof typeof B) => ({ text: B[s], callback_data: `st:${o.id}:${s}:${o.status}` });
  const courier = await appButton(B.shipping, chatId, `o_${o.id}`);
  const rows: Row[][] =
    o.status === 'new' ? [[b('accepted'), b('canceled')]]
    : o.status === 'accepted' ? [[courier, b('done')], [b('canceled')]]
    : o.status === 'shipping' ? [[b('done')], [b('canceled')]]
    : [];
  return { inline_keyboard: rows };
}

async function notifyTeamNew(o: Row, s: Row) {
  const l: Lang = s.admin_lang === 'ru' ? 'ru' : 'uz';
  const msgs: Row[] = [];
  for (const chat_id of await teamTargets(s)) {
    const r = await send(chat_id, orderText(o, l, true), { reply_markup: await statusKeyboard(o, l, chat_id) }, 3);
    if (r.ok) msgs.push({ chat_id, message_id: r.result.message_id });
  }
  const admin_notice = msgs.length ? 'sent' : 'failed';
  await db.from('orders').update({ admin_msgs: msgs, admin_notice }).eq('id', o.id);
  return admin_notice;
}

async function refreshTeamMessages(o: Row, s: Row) {
  const l: Lang = s.admin_lang === 'ru' ? 'ru' : 'uz';
  for (const m of (o.admin_msgs ?? []) as Row[]) {
    await tg('editMessageText', {
      chat_id: m.chat_id, message_id: m.message_id, text: orderText(o, l), parse_mode: 'HTML',
      reply_markup: await statusKeyboard(o, l, m.chat_id), link_preview_options: { is_disabled: true },
    });
  }
}

function buyerStatusText(o: Row) {
  const T = tx(o.lang);
  const fn = T.buyerStatus[o.status as keyof typeof T.buyerStatus];
  let text = fn ? fn(o.id) : '';
  if (o.status === 'shipping' && o.courier) text += T.buyerCourier(h(o.courier.name), h(o.courier.phone));
  return text;
}
async function notifyBuyerStatus(o: Row) {
  if (o.status === 'new') return null;
  const r = await send(o.tg_user_id, buyerStatusText(o), {}, 3);
  const status_notice = r.ok ? 'sent' : 'failed';
  await db.from('orders').update({ status_notice }).eq('id', o.id).eq('status', o.status);
  return status_notice;
}
async function notifyBuyerPaid(o: Row) {
  const T = tx(o.lang);
  const r = await send(o.tg_user_id, T.buyerPaid(o.id, `${fmt(o.total)} ${T.cur}`), {}, 3);
  const payment_notice = r.ok ? 'sent' : 'failed';
  await db.from('orders').update({ payment_notice }).eq('id', o.id).eq('paid', true);
  return payment_notice;
}
async function notifyBuyerNew(o: Row, s: Row) {
  const T = tx(o.lang);
  let msg = T.buyerNew(o.id, `${fmt(o.total)} ${T.cur}`);
  if (o.delivery_date) msg += T.buyerWhen(`${dmy(o.delivery_date)}, ${o.delivery_slot}`);
  if (o.payment === 'card' && s.card_number) msg += T.buyerCard(h(s.card_number), h(s.card_owner));
  if (o.payment === 'click' || o.payment === 'payme') msg += T.buyerAgree(o.payment === 'click' ? 'Click' : 'Payme');
  const r = await send(o.tg_user_id, msg, {}, 3);
  const status_notice = r.ok ? 'sent' : 'failed';
  await db.from('orders').update({ status_notice }).eq('id', o.id).eq('status', 'new');
  return status_notice;
}

// Low stock goes to the owners with a button that opens this product in the stock screen.
async function sendStockAlerts(moves: Row[], products: Row[], s: Row, edited = false) {
  const due = stockAlerts(moves);
  if (!due.length || !ADMIN_IDS.length) return;
  const l: Lang = s.admin_lang === 'ru' ? 'ru' : 'uz';
  const T = tx(l);
  const lines = due.map((m) => {
    const p = products.find((x) => x.id === m.id) ?? {};
    const [hex, size] = String(m.key).split('|');
    const color = p.colors?.find((c: Row) => c.hex === hex);
    return `${T.left(m.after)} · ${h(pick(p, 'name', l))}${color ? ` · ${h(pick(color, 'name', l))}` : ''}${size ? ` · ${h(size)}` : ''}`;
  });
  const ids = [...new Set(due.map((m) => m.id))].slice(0, 6);
  for (const chat_id of ADMIN_IDS) {
    const buttons = await Promise.all(ids.map(async (id) => {
      const name = pick(products.find((x) => x.id === id) ?? {}, 'name', l);
      return [await appButton(`${T.restock}${ids.length > 1 ? ` · ${name.slice(0, 24)}` : ''}`, chat_id, `rs_${id}`)];
    }));
    await send(chat_id, [edited ? T.stockEdit : T.stockHead, ...lines].join('\n'), { reply_markup: { inline_keyboard: buttons } }, 2);
  }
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

// ---------------------------------------------------------------- status changes (bot buttons and mini app)
async function changeStatus(id: number, from: string | null, to: string, courier: Row | null) {
  if (!STATUSES.includes(to)) throw new Fail('bad_status');
  const r = await rpc('shop_set_status', { p_id: id, p_from: from, p_to: to, p_courier: courier });
  let o = r.order as Row;
  if (r.changed) {
    const s = await getSettings();
    await refreshTeamMessages(o, s);
    const notice = await notifyBuyerStatus(o);
    if (notice) o = { ...o, status_notice: notice };
  }
  return { order: o, changed: !!r.changed };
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
  const role = chat.type === 'private' ? await roleOf(m.from.id) : null;
  const teamHere = inOrdersChat || !!role;

  // The team replies to a buyer's message (or to an order) → send the reply to the buyer.
  if (teamHere && m.reply_to_message) {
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
  // A contact shared from the checkout form arrives here too: nothing to forward.
  if (m.contact && m.contact.user_id === m.from.id) return;

  const l: Lang = m.from.language_code === 'ru' ? 'ru' : 'uz';
  const T = tx(l);
  if (text.startsWith('/start')) {
    const shop = h(s.shop_name || 'Do‘kon');
    const kb = WEBAPP_URL ? { inline_keyboard: [[{ text: T.openShop, web_app: { url: WEBAPP_URL } }]] } : undefined;
    const note = role === 'owner' ? T.welcomeAdmin : role === 'manager' ? T.welcomeManager : '';
    await send(chat.id, T.welcome(shop) + note, kb ? { reply_markup: kb } : {});
    return;
  }
  if (role) return;

  // A buyer wrote to the bot (question, payment receipt…) → forward to the shop.
  const A = tx(s.admin_lang);
  const who = [h([m.from.first_name, m.from.last_name].filter(Boolean).join(' ')), m.from.username ? `@${h(m.from.username)}` : '', `#u${m.from.id}`]
    .filter(Boolean).join(' · ');
  let delivered = false;
  for (const target of await teamTargets(s)) {
    await send(target, `${A.fromBuyer(who)}\n<i>${A.replyHint}</i>`);
    const f = await tg('forwardMessage', { chat_id: target, from_chat_id: chat.id, message_id: m.message_id });
    delivered ||= !!f.ok;
  }
  if (delivered) await send(chat.id, T.forwarded);
}

async function onCallback(q: Row) {
  const [kind, id, status, from] = String(q.data ?? '').split(':');
  if (kind !== 'st') return tg('answerCallbackQuery', { callback_query_id: q.id });
  const s = await getSettings();
  const fromOrdersChat = s.orders_chat && String(q.message?.chat?.id) === String(s.orders_chat);
  if (!fromOrdersChat && !(await roleOf(q.from.id))) {
    return tg('answerCallbackQuery', { callback_query_id: q.id, text: '⛔', show_alert: false });
  }
  const T = tx(s.admin_lang);
  try {
    const { order } = await changeStatus(Number(id), STATUSES.includes(from) ? from : null, status, null);
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: `№${order.id}: ${T.st[order.status as keyof typeof T.st]}` });
  } catch (e) {
    const code = String((e as Error).message);
    const text = code === 'stale' || code === 'closed' ? (s.admin_lang === 'ru' ? 'Заказ уже изменился' : 'Buyurtma allaqachon o‘zgargan') : code;
    await tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: true });
  }
}

// ---------------------------------------------------------------- mini app API
const ORDER_FIELDS_BUYER =
  'id, created_at, items, subtotal, delivery_price, total, status, delivery, address, payment, paid, courier, delivery_date, delivery_slot, contact_method';
const MANAGER_ACTIONS = ['admin.data', 'admin.orders', 'admin.order', 'admin.set_status', 'admin.retry_notice'];

async function onAction(user: Row, age: number, b: Row) {
  const action = String(b.action ?? '');
  const role = await roleOf(user.id);
  if (action === 'me') return { admin: !!role, role };

  if (action === 'order') {
    if (!role) {
      // Flood protection: at most 5 orders per 10 minutes; at most 3 unprocessed orders (checked by the database).
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { count } = await db.from('orders').select('id', { count: 'exact', head: true })
        .eq('tg_user_id', user.id).gte('created_at', since);
      if ((count ?? 0) >= 5) throw new Fail('too_many', 429);
    }
    const s = await getSettings();
    const ids = [...new Set(((b.items ?? []) as Row[]).map((i) => Number(i?.id)).filter(Boolean))].slice(0, LIMITS.lines);
    const { data: products, error: pe } = await db.from('products').select('*').in('id', ids.length ? ids : [0]);
    if (pe) throw pe;
    const o = buildOrder(products ?? [], s, b);
    const r = await rpc('shop_place_order', {
      o: { ...o, tg_user_id: user.id, tg_username: user.username ?? null, open_limit: role ? 0 : LIMITS.openOrders },
    });
    const saved = r.order as Row;
    if (r.duplicate) return { id: saved.id, total: saved.total };
    await notifyTeamNew(saved, s);
    await sendStockAlerts(r.stock ?? [], products ?? [], s);
    await notifyBuyerNew(saved, s);
    return { id: saved.id, total: saved.total };
  }

  if (action === 'my_orders') {
    const { data, error } = await db.from('orders').select(ORDER_FIELDS_BUYER)
      .eq('tg_user_id', user.id).order('id', { ascending: false }).limit(50);
    if (error) throw error;
    return { orders: data };
  }

  if (!action.startsWith('admin.')) throw new Fail('unknown_action');
  if (!role) throw new Fail('forbidden', 403);
  if (age > ADMIN_SESSION) throw new Fail('auth', 401);
  if (role !== 'owner' && !MANAGER_ACTIONS.includes(action)) throw new Fail('forbidden', 403);

  switch (action) {
    case 'admin.data': {
      const [c, p, s, st] = await Promise.all([
        db.from('categories').select('*').order('sort').order('id'),
        db.from('products').select('*').order('sort').order('id', { ascending: false }),
        getSettings(),
        role === 'owner' ? db.from('staff').select('*').order('created_at') : Promise.resolve({ data: [], error: null }),
      ]);
      if (c.error) throw c.error;
      if (p.error) throw p.error;
      return { categories: c.data, products: p.data, settings: s, staff: st.data ?? [], role, owners: role === 'owner' ? ADMIN_IDS : [] };
    }
    case 'admin.orders': {
      const filter = String(b.filter ?? 'all');
      const before = Number(b.before) || 0;
      let q = db.from('orders').select('*').order('id', { ascending: false }).limit(51);
      if (filter === 'new') q = q.eq('status', 'new');
      else if (filter === 'active') q = q.in('status', ['accepted', 'shipping']);
      else if (filter === 'done') q = q.eq('status', 'done');
      else if (filter === 'canceled') q = q.eq('status', 'canceled');
      else if (filter === 'unpaid') q = q.eq('paid', false).neq('status', 'canceled');
      if (before) q = q.lt('id', before);
      const text = str(b.q, 60).replace(/[,()"\\*%]/g, ' ').trim();
      if (text) {
        const ors = [`customer_name.ilike."*${text}*"`, `tg_username.ilike."*${text.replace(/^@/, '')}*"`];
        const digits = text.replace(/\D/g, '');
        if (digits.length >= 3) ors.push(`phone.ilike."*${digits}*"`);
        if (/^№?\s*\d{1,12}$/.test(text)) ors.push(`id.eq.${digits}`);
        q = q.or(ors.join(','));
      }
      const [{ data, error }, fresh] = await Promise.all([
        q, db.from('orders').select('id', { count: 'exact', head: true }).eq('status', 'new'),
      ]);
      if (error) throw error;
      return { orders: (data ?? []).slice(0, 50), more: (data ?? []).length > 50, new_count: fresh.count ?? 0 };
    }
    case 'admin.order': {
      const { data } = await db.from('orders').select('*').eq('id', Number(b.id)).maybeSingle();
      if (!data) throw new Fail('not_found', 404);
      return { order: data };
    }
    case 'admin.set_status': {
      const to = String(b.status);
      let courier = null;
      if (to === 'shipping' && b.courier) {
        courier = cleanCourier(b.courier);
        if (!courier) throw new Fail('courier');
      }
      return await changeStatus(Number(b.id), STATUSES.includes(b.from) ? b.from : null, to, courier);
    }
    case 'admin.retry_notice': {
      const { data: o } = await db.from('orders').select('*').eq('id', Number(b.id)).maybeSingle();
      if (!o) throw new Fail('not_found', 404);
      const s = await getSettings();
      if (b.kind === 'admin') return { notice: await notifyTeamNew(o, s) };
      if (b.kind === 'payment') {
        if (role !== 'owner') throw new Fail('forbidden', 403);
        if (!o.paid) throw new Fail('stale', 409);
        return { notice: await notifyBuyerPaid(o) };
      }
      return { notice: o.status === 'new' ? await notifyBuyerNew(o, s) : await notifyBuyerStatus(o) };
    }
    case 'admin.set_paid': {
      const paid = b.paid === true;
      const { data: o, error } = await db.from('orders')
        .update({ paid, paid_at: paid ? new Date().toISOString() : null, payment_notice: null })
        .eq('id', Number(b.id)).eq('paid', !paid).neq('status', paid ? 'canceled' : '_')
        .select('*').maybeSingle();
      if (error) throw error;
      if (!o) throw new Fail('stale', 409);
      await refreshTeamMessages(o, await getSettings());
      if (paid) o.payment_notice = await notifyBuyerPaid(o);
      return { order: o };
    }
    case 'admin.restock': {
      const r = await rpc('shop_restock', { p_id: Number(b.id), p_key: String(b.key ?? ''), p_amount: Math.floor(Number(b.amount)) });
      return r;
    }
    case 'admin.save_product': {
      const p = cleanProduct(b.product ?? {});
      const id = Number(b.product?.id) || null;
      const { data: old } = id ? await db.from('products').select('photos').eq('id', id).maybeSingle() : { data: null };
      if (id && !old) throw new Fail('not_found', 404);
      const base = b.base && typeof b.base === 'object' ? b.base : {};
      const r = await rpc('shop_save_product', { p_id: id, p, p_base: base });
      const saved = r.product as Row;
      if (old) await removePhotos(((old.photos ?? []) as string[]).filter((u) => !saved.photos.includes(u)));
      if (id && saved.track_stock) {
        const moves = Object.keys(saved.stock).map((key) => ({ id: saved.id, key, before: Number(r.before?.[key] ?? 0), after: saved.stock[key] }));
        await sendStockAlerts(moves, [saved], await getSettings(), true);
      }
      return { product: saved };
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
    case 'admin.staff_add': {
      const id = Number(b.tg_user_id);
      if (!Number.isSafeInteger(id) || id <= 0 || id > 1e13) throw new Fail('bad_id');
      if (isOwner(id)) throw new Fail('is_owner');
      const { data, error } = await db.from('staff').upsert({ tg_user_id: id, name: str(b.name, 60) }).select('*').single();
      if (error) throw error;
      return { member: data };
    }
    case 'admin.staff_remove': {
      const { error } = await db.from('staff').delete().eq('tg_user_id', Number(b.tg_user_id));
      if (error) throw error;
      return { ok: true };
    }
    case 'admin.report': {
      const clock = deliveryClock();
      const day = (n: number) => new Date(Date.parse(`${clock.today}T00:00:00+05:00`) - n * 86400 * 1000).toISOString();
      const since = b.period === 'today' ? day(0) : b.period === '7d' ? day(6) : b.period === '30d' ? day(29) : null;
      return { report: await rpc('shop_report', { p_since: since }) };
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
export async function handle(req: Request) {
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
    const auth = await verifyInitData(String(body.initData ?? ''));
    if (!auth) return json({ error: 'auth' }, 401);
    return json(await onAction(auth.user, auth.age, body));
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'server' }, 500);
  }
}

if (!Deno.env.get('SHOP_TEST')) Deno.serve(handle);
