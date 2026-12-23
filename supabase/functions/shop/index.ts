// Telegram shop — Supabase Edge Function "shop". One file, so it can be pasted into the dashboard editor.
//
// It does three jobs:
//   1. Telegram bot webhook: /start with the "open shop" button, order status buttons for the shop team,
//      buyer messages forwarded to admins (admins answer by replying to them).
//   2. Mini app API (POST {action, initData, …}): place an order, my orders, and admin actions.
//      Every call is checked with Telegram's initData signature. Owners are ADMIN_IDS; managers are
//      added by an owner in the mini app (table staff) and may only work with orders.
//   3. GET ?action=setup — registers the webhook, the menu button and the bot commands.
//   4. POST {action: 'cron', key} every few minutes from the database scheduler (supabase/cron.sql):
//      the owners' morning summary, orders that are not paid in time, posts in the channel, cart reminders and the news.
//
// Secrets (Edge Functions → Secrets):
//   TELEGRAM_BOT_TOKEN  token from @BotFather
//   ADMIN_IDS           Telegram user ids of the owners, comma separated (find yours with @userinfobot)
//   WEBAPP_URL          https address of the mini app (GitHub Pages)
//   APP_LINK            optional, e.g. https://t.me/MyShopBot/shop — default https://t.me/<bot> (Main Mini App)
// "Verify JWT" must be OFF for this function (Telegram does not send a JWT).
// The database needs supabase/schema.sql (v14): stock, order functions, staff, promo codes, buyers, news,
// favourites for lower prices, the morning summary, delivery zones, cancelling by the buyer, product views,
// sales in the shop itself, payment receipts, sales with an end, the time to pay, gifts, sets of one-time promo codes,
// changing an order, one action for many products, what each promo code brought, ready looks, posts by a schedule,
// news for a group of buyers.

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
const RECEIPTS = 'receipts'; // private bucket: a receipt shows bank details, so it opens only by a short-lived link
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
const span = (min: number, max: number) => (min === max ? `${min}` : `${min}–${max}`);
// 1 день, 2 дня, 5 дней, 21 день…
const ruDays = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'день'
  : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дня' : 'дней');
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
    goods: 'Mahsulotlar', delivery: 'Yetkazib berish', free: 'bepul', total: 'Jami', gift: 'Sovg‘a', look: 'Obraz',
    replyHint: 'Xaridorga yozish uchun shu xabarga javob (reply) qiling.',
    btn: { accepted: '✅ Qabul qilish', shipping: '🚚 Kuryerga topshirish', done: '📦 Yetkazildi', canceled: '❌ Bekor qilish' },
    buyerNew: (id: number, total: string) =>
      `✅ Buyurtmangiz №${id} qabul qilindi!\nJami: <b>${total}</b>\n\nTez orada siz bilan bog‘lanamiz.`,
    buyerWhen: (when: string, pickup: boolean) => `\n🗓 ${pickup ? 'Olib ketish' : 'Yetkazib berish'}: ${when} (taxminiy, menejer aniqlaydi)`,
    buyerTerm: (term: string) => `\n🗓 Yetkazib berish muddati: ${term} (jo‘natganimizda xabar beramiz)`,
    days: (min: number, max: number) => `${span(min, max)} kun`,
    term: 'Muddat',
    buyerCard: (card: string, owner: string) =>
      `\n\n💳 To‘lov uchun karta: <code>${card}</code>${owner ? ` (${owner})` : ''}\nO‘tkazmadan so‘ng chekni buyurtmaga biriktiring — pastdagi tugma.`,
    addReceipt: '🧾 Chekni biriktirish',
    receiptHint: 'Bu to‘lov cheki bo‘lsa, uni buyurtmaga biriktiring — to‘lovni tezroq tasdiqlaymiz.',
    receiptTeam: (id: number) => `🧾 <b>№${id} buyurtma uchun chek</b>`,
    receiptCheck: 'Pul tushganini tekshirib, buyurtmani to‘langan deb belgilang.',
    receiptOn: '🧾 Chek biriktirilgan',
    openOrder: 'Buyurtmani ochish',
    buyerAgree: (svc: string) => `\n\n💳 ${svc}: menejer siz bilan bog‘lanib, to‘lovni kelishadi. Hozircha pul yechilmagan.`,
    buyerStatus: {
      accepted: (id: number) => `👍 Buyurtma №${id} qabul qilindi va tayyorlanmoqda.`,
      shipping: (id: number) => `🚚 Buyurtma №${id} kuryerga topshirildi.`,
      done: (id: number) => `📦 Buyurtma №${id} yetkazildi. Xaridingiz uchun rahmat!`,
      canceled: (id: number) => `❌ Buyurtma №${id} bekor qilindi. Savollar bo‘lsa, shu yerga yozing.`,
      new: (id: number) => `Buyurtma №${id}: yangi`,
    },
    buyerCanceled: (id: number) => `❌ Siz №${id} buyurtmani bekor qildingiz. Fikringiz o‘zgarsa, do‘konda yangisini rasmiylashtiring.`,
    teamCanceled: (id: number) => `❌ <b>Xaridor №${id} buyurtmani bekor qildi</b>`,
    buyerEdited: (id: number) => `✏️ <b>№${id} buyurtmangiz o‘zgartirildi</b>`,
    editedHint: 'Biror narsa noto‘g‘ri bo‘lsa, shu yerga yozing.',
    teamEdited: (id: number) => `✏️ <b>№${id} buyurtma o‘zgartirildi</b>`,
    phone: 'Telefon', address: 'Manzil',
    paidWas: 'To‘langan',
    toPay: (sum: string) => `Qo‘shimcha to‘lov: <b>${sum}</b> — menejer qanday to‘lashni yozadi.`,
    toReturn: (sum: string) => `Qaytariladi: <b>${sum}</b> — menejer siz bilan bog‘lanadi.`,
    postFailed: (name: string, why: string) => `⚠️ Kanalga post chiqmadi: <b>${name}</b>\nSabab: ${why}`,
    postWhy: {
      out: 'mahsulot tugagan yoki yashirilgan', no_channel: 'sozlamalarda kanal ko‘rsatilmagan',
      rights: 'bot kanalda admin emas yoki post chiqarish huquqi yo‘q', lost: 'Telegram javob bermadi. Kanalni tekshiring: post chiqqan bo‘lishi mumkin',
    } as Record<string, string>,
    teamToPay: (paid: string, sum: string) => `⚠️ To‘langan: ${paid}, yana olish kerak: ${sum}`,
    teamToReturn: (paid: string, sum: string) => `⚠️ To‘langan: ${paid}, qaytarish kerak: ${sum}`,
    byBuyer: 'xaridor tomonidan',
    unpaidInTime: 'vaqtida to‘lanmagan',
    payTill: (d: string) => `⏳ To‘lovni ${d} gacha kutamiz, keyin bot o‘zi bekor qiladi`,
    payAsk: (d: string) =>
      `\n\n⏳ Iltimos, <b>${d}</b> gacha to‘lang va chekni biriktiring — pastdagi tugma. Aks holda buyurtma o‘zi bekor bo‘ladi va mahsulotlar sotuvga qaytadi.`,
    payHow: '\n\nMenejer qanday to‘lashni hali yozmagan bo‘lsa, shu yerga yozing.',
    payRemind: (id: number, total: string) => `⏳ <b>№${id} buyurtma hali to‘lanmagan</b>\nJami: <b>${total}</b>`,
    buyerUnpaid: (id: number) =>
      `❌ №${id} buyurtma bekor qilindi: to‘lov vaqtida kelmadi. Mahsulotlar yana sotuvda.\n\nKerak bo‘lsa, buyurtmani qaytadan bering. To‘lab bo‘lgan bo‘lsangiz, chekni shu yerga yuboring — hal qilamiz.`,
    teamUnpaid: (id: number) => `❌ <b>№${id} buyurtma bekor qilindi: vaqtida to‘lanmagan</b>`,
    teamHeld: (ids: string) => `⏸ Bu to‘lov cheki bo‘lishi mumkin, shuning uchun bot ${ids} buyurtmani o‘zi bekor qilmaydi. To‘lovni tekshiring.`,
    stockBack: '📦 Mahsulotlar omborga qaytdi',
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
    promo: 'Promokod',
    rateAsk: 'Buyurtmani baholang — bu bizga yaxshiroq bo‘lishga yordam beradi:',
    rated: (stars: string) => `Bahoingiz: ${stars}\nIstasangiz, fikringizni shu xabarga javob (reply) qilib yozing.`,
    rateDone: 'Rahmat!',
    rateAlready: 'Bu buyurtma allaqachon baholangan',
    reviewThanks: 'Fikringiz uchun rahmat! 🙏',
    teamRating: (id: number, stars: string, who: string) => `⭐ Buyurtma №${id} bahosi: ${stars}\n👤 ${who}`,
    teamReview: (id: number, who: string) => `💬 Buyurtma №${id} bo‘yicha fikr · ${who}`,
    backIn: (name: string) => `🔔 Yana sotuvda: <b>${name}</b>`,
    backInHint: 'Tez tugashi mumkin — ulguring 👇',
    openProduct: '🛍 Mahsulotni ochish',
    cartRemind: (lines: string) => `🛒 Savatingizda mahsulotlar qoldi:\n${lines}\n\nBuyurtmani bir necha bosishda rasmiylashtirish mumkin.`,
    openCart: '🛒 Savatni ochish',
    unsub: '🔕 Yangiliklarni olmaslik',
    unsubbed: 'Yangiliklar endi kelmaydi. Qayta yoqish: do‘kon → Profil.',
    exportCaption: (n: number, store: number, period: string) => `📊 Buyurtmalar: ${n} ta${store ? ` · do‘kondagi savdolar: ${store} ta` : ''} · ${period}`,
    inStore: 'Do‘konda sotildi', store: 'Do‘kon',
    saleUntil: (d: string) => `⏳ Chegirma ${d} kunining oxirigacha`,
    priceDrop: (name: string) => `📉 Arzonlashdi: <b>${name}</b>`,
    priceDropHint: 'Bu mahsulot sevimlilaringizda ♡',
    digestHead: (day: string) => `☀️ <b>Kechagi hisobot · ${day}</b>`,
    dOrders: (n: number, c: number) => `🛍 Buyurtmalar: ${n}${c ? ` (bekor qilingan: ${c})` : ''}`,
    dNoOrders: '🛍 Kecha buyurtma bo‘lmadi.',
    dRevenue: 'Tushum', dAvg: 'o‘rtacha chek',
    dItems: (n: number) => `📦 Sotildi: ${n} dona`,
    dStore: (n: number, sum: string) => `🏬 Shundan do‘konda: ${n} ta savdo · ${sum}`,
    dTop: (name: string, n: number) => `🏆 Eng ko‘p sotilgan: ${name} — ${n} dona`,
    dCustomers: (n: number) => `👥 Yangi xaridorlar: ${n}`,
    dWaiting: (n: number) => `⏳ Javob kutayotgan yangi buyurtmalar: ${n}`,
    dLow: (n: number) => `🟠 Tugab bormoqda (≤ ${n} dona):`,
    dOut: '🔴 Tugadi:',
    dMore: (n: number) => `…yana ${n} ta`,
    dStockOk: '✅ Qoldiqlar joyida',
    dOrdersBtn: '📋 Buyurtmalar', dStockBtn: '📦 Qoldiqlar',
    periods: { today: 'bugun', '7d': '7 kun', '30d': '30 kun', all: 'butun davr' } as Record<string, string>,
    yes: 'Ha', no: 'Yo‘q',
    payShort: { cash: 'Naqd', card: 'Karta', click: 'Click', payme: 'Payme' } as Record<string, string>,
    xHead: ['№', 'Sana', 'Holat', 'To‘langan', 'Xaridor', 'Telefon', 'Telegram', 'Olish usuli', 'Hudud', 'Manzil', 'Yetkazish kuni', 'Vaqt',
      'To‘lov', 'Mahsulotlar', 'Soni', 'Mahsulotlar summasi', 'Chegirma', 'Promokod', 'Yetkazib berish', 'Jami', 'Kuryer', 'Izoh', 'Baho', 'Fikr'],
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
    goods: 'Товары', delivery: 'Доставка', free: 'бесплатно', total: 'Итого', gift: 'Подарок', look: 'Образ',
    replyHint: 'Чтобы написать покупателю, ответьте (reply) на это сообщение.',
    btn: { accepted: '✅ Принять', shipping: '🚚 Передать курьеру', done: '📦 Доставлен', canceled: '❌ Отменить' },
    buyerNew: (id: number, total: string) =>
      `✅ Ваш заказ №${id} принят!\nИтого: <b>${total}</b>\n\nМы скоро свяжемся с вами.`,
    buyerWhen: (when: string, pickup: boolean) => `\n🗓 ${pickup ? 'Самовывоз' : 'Доставка'}: ${when} (предварительно, менеджер уточнит)`,
    buyerTerm: (term: string) => `\n🗓 Срок доставки: ${term} (сообщим, когда отправим заказ)`,
    days: (min: number, max: number) => `${span(min, max)} ${ruDays(max)}`,
    term: 'Срок',
    buyerCard: (card: string, owner: string) =>
      `\n\n💳 Карта для оплаты: <code>${card}</code>${owner ? ` (${owner})` : ''}\nПосле перевода приложите чек к заказу — кнопка ниже.`,
    addReceipt: '🧾 Приложить чек',
    receiptHint: 'Если это чек об оплате, приложите его к заказу — так мы быстрее подтвердим оплату.',
    receiptTeam: (id: number) => `🧾 <b>Чек к заказу №${id}</b>`,
    receiptCheck: 'Проверьте, что деньги пришли, и отметьте заказ оплаченным.',
    receiptOn: '🧾 Чек приложен',
    openOrder: 'Открыть заказ',
    buyerAgree: (svc: string) => `\n\n💳 ${svc}: менеджер свяжется с вами и согласует оплату. Деньги пока не списаны.`,
    buyerStatus: {
      accepted: (id: number) => `👍 Заказ №${id} принят и собирается.`,
      shipping: (id: number) => `🚚 Заказ №${id} передан курьеру.`,
      done: (id: number) => `📦 Заказ №${id} доставлен. Спасибо за покупку!`,
      canceled: (id: number) => `❌ Заказ №${id} отменён. Если есть вопросы — напишите сюда.`,
      new: (id: number) => `Заказ №${id}: новый`,
    },
    buyerCanceled: (id: number) => `❌ Вы отменили заказ №${id}. Если передумаете, оформите новый в магазине.`,
    teamCanceled: (id: number) => `❌ <b>Покупатель отменил заказ №${id}</b>`,
    buyerEdited: (id: number) => `✏️ <b>Ваш заказ №${id} изменён</b>`,
    editedHint: 'Если что-то не так, напишите сюда.',
    teamEdited: (id: number) => `✏️ <b>Заказ №${id} изменён</b>`,
    phone: 'Телефон', address: 'Адрес',
    paidWas: 'Оплачено',
    toPay: (sum: string) => `Нужно доплатить: <b>${sum}</b> — менеджер напишет, как это сделать.`,
    toReturn: (sum: string) => `Вернём: <b>${sum}</b> — менеджер свяжется с вами.`,
    postFailed: (name: string, why: string) => `⚠️ Пост не вышел в канале: <b>${name}</b>\nПричина: ${why}`,
    postWhy: {
      out: 'товар закончился или скрыт', no_channel: 'в настройках не указан канал',
      rights: 'бот не админ канала или не может публиковать', lost: 'Telegram не ответил. Проверьте канал: пост мог выйти',
    } as Record<string, string>,
    teamToPay: (paid: string, sum: string) => `⚠️ Оплачено: ${paid}, ещё взять: ${sum}`,
    teamToReturn: (paid: string, sum: string) => `⚠️ Оплачено: ${paid}, вернуть: ${sum}`,
    byBuyer: 'покупателем',
    unpaidInTime: 'не оплачен в срок',
    payTill: (d: string) => `⏳ Ждём оплату до ${d}, потом бот отменит заказ сам`,
    payAsk: (d: string) =>
      `\n\n⏳ Пожалуйста, оплатите до <b>${d}</b> и приложите чек — кнопка ниже. Иначе заказ отменится сам, а вещи вернутся в продажу.`,
    payHow: '\n\nЕсли менеджер ещё не написал, как оплатить, напишите сюда.',
    payRemind: (id: number, total: string) => `⏳ <b>Заказ №${id} ещё не оплачен</b>\nИтого: <b>${total}</b>`,
    buyerUnpaid: (id: number) =>
      `❌ Заказ №${id} отменён: оплата не пришла вовремя. Вещи снова в продаже.\n\nЕсли они ещё нужны, оформите заказ заново. Если вы уже оплатили, пришлите чек сюда — разберёмся.`,
    teamUnpaid: (id: number) => `❌ <b>Заказ №${id} отменён: не оплачен в срок</b>`,
    teamHeld: (ids: string) => `⏸ Это может быть чек, поэтому бот не будет сам отменять заказ ${ids}. Проверьте оплату.`,
    stockBack: '📦 Товары вернулись на склад',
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
    promo: 'Промокод',
    rateAsk: 'Оцените, пожалуйста, заказ — это помогает нам становиться лучше:',
    rated: (stars: string) => `Ваша оценка: ${stars}\nЕсли хотите, напишите пару слов ответом (reply) на это сообщение.`,
    rateDone: 'Спасибо!',
    rateAlready: 'Этот заказ уже оценён',
    reviewThanks: 'Спасибо за отзыв! 🙏',
    teamRating: (id: number, stars: string, who: string) => `⭐ Оценка заказа №${id}: ${stars}\n👤 ${who}`,
    teamReview: (id: number, who: string) => `💬 Отзыв о заказе №${id} · ${who}`,
    backIn: (name: string) => `🔔 Снова в наличии: <b>${name}</b>`,
    backInHint: 'Может быстро закончиться — успейте заказать 👇',
    openProduct: '🛍 Открыть товар',
    cartRemind: (lines: string) => `🛒 В корзине остались товары:\n${lines}\n\nОформить заказ можно в пару касаний.`,
    openCart: '🛒 Открыть корзину',
    unsub: '🔕 Не получать новости',
    unsubbed: 'Новости больше не придут. Включить снова: магазин → Профиль.',
    exportCaption: (n: number, store: number, period: string) => `📊 Заказы: ${n}${store ? ` · продажи в магазине: ${store}` : ''} · ${period}`,
    inStore: 'Продано в магазине', store: 'Магазин',
    saleUntil: (d: string) => `⏳ Скидка до ${d} включительно`,
    priceDrop: (name: string) => `📉 Подешевело: <b>${name}</b>`,
    priceDropHint: 'Этот товар у вас в избранном ♡',
    digestHead: (day: string) => `☀️ <b>Сводка за вчера · ${day}</b>`,
    dOrders: (n: number, c: number) => `🛍 Заказов: ${n}${c ? ` (отменено: ${c})` : ''}`,
    dNoOrders: '🛍 Вчера заказов не было.',
    dRevenue: 'Выручка', dAvg: 'средний чек',
    dItems: (n: number) => `📦 Продано: ${n} шт.`,
    dStore: (n: number, sum: string) => `🏬 Из них в магазине: продаж ${n} · ${sum}`,
    dTop: (name: string, n: number) => `🏆 Хит дня: ${name} — ${n} шт.`,
    dCustomers: (n: number) => `👥 Новых покупателей: ${n}`,
    dWaiting: (n: number) => `⏳ Новых заказов ждут ответа: ${n}`,
    dLow: (n: number) => `🟠 Заканчиваются (≤ ${n} шт.):`,
    dOut: '🔴 Закончились:',
    dMore: (n: number) => `…и ещё ${n}`,
    dStockOk: '✅ С остатками всё в порядке',
    dOrdersBtn: '📋 Заказы', dStockBtn: '📦 Остатки',
    periods: { today: 'сегодня', '7d': '7 дней', '30d': '30 дней', all: 'всё время' } as Record<string, string>,
    yes: 'Да', no: 'Нет',
    payShort: { cash: 'Наличные', card: 'Карта', click: 'Click', payme: 'Payme' } as Record<string, string>,
    xHead: ['№', 'Дата', 'Статус', 'Оплачен', 'Покупатель', 'Телефон', 'Telegram', 'Получение', 'Зона', 'Адрес', 'День доставки', 'Время',
      'Оплата', 'Товары', 'Кол-во', 'Сумма товаров', 'Скидка', 'Промокод', 'Доставка', 'Итого', 'Курьер', 'Комментарий', 'Оценка', 'Отзыв'],
  },
};
const tx = (l?: string) => TX[l === 'ru' ? 'ru' : 'uz'];

// ---------------------------------------------------------------- shared rules (same as js/shared.js)
export const STATUSES = ['new', 'accepted', 'shipping', 'done', 'canceled'];
export const PAYMENTS = ['cash', 'card', 'click', 'payme'];
export const LIMITS = {
  lines: 50, qty: 99, colors: 20, sizes: 40, photos: 30, colorPhotos: 5, stock: 100000, openOrders: 3,
  waits: 30, chart: 1500, news: 800, review: 1000, favs: 100, zones: 8, zoneDays: 60,
  receipts: 5, gifts: 5, promoBatch: 100, promos: 900, bulk: 300,
  looks: 30, lookItems: 6, posts: 100, hall: 4,
};
const SETTINGS_KEYS = [
  'shop_name', 'tagline_uz', 'tagline_ru', 'delivery_price', 'free_from', 'pickup_address',
  'card_number', 'card_owner', 'channel', 'contact', 'orders_chat', 'post_lang', 'admin_lang',
  'pay_click', 'pay_payme', 'seller_info', 'remind_hours', 'digest_hour', 'low_stock', 'zones',
  'pay_hours', 'gifts', 'looks', 'showroom',
];
export const REMIND_HOURS = [0, 1, 3, 6, 24];
export const DIGEST_HOURS = [0, 8, 9, 10, 12];
export const LOW_STOCK = [1, 2, 3, 5];
export const PAY_HOURS = [0, 3, 6, 12, 24, 48];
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

// A real calendar day as YYYY-MM-DD, otherwise null.
export function cleanDay(v: unknown) {
  const d = String(v ?? '');
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN;
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === d ? d : null;
}
export const FITS = ['', 'small', 'large']; // as usual, runs small, runs large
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
    sale_until: old > price ? cleanDay(p.sale_until) : null, // the last day of the lower price
    sizes, colors, photos,
    in_stock: p.in_stock !== false,
    visible: p.visible !== false,
    is_new: !!p.is_new,
    track_stock: !!p.track_stock,
    stock: {},
    fit: sizes.length && FITS.includes(p.fit) ? p.fit : '',
    model_photos: photos.filter((u) => Array.isArray(p.model_photos) && p.model_photos.includes(u)),
  };
  if (out.track_stock) {
    for (const k of variantKeys(out)) {
      const n = Math.floor(Number(p.stock?.[k]));
      out.stock[k] = Number.isFinite(n) ? Math.max(0, Math.min(LIMITS.stock, n)) : 0;
    }
  }
  return out;
}
export function cleanCategory(c: Row) {
  const chart = String(c.size_chart ?? '').replace(/\r\n?/g, '\n').split('\n').map((r) => r.trim()).filter(Boolean)
    .slice(0, 16).join('\n').slice(0, LIMITS.chart);
  return { name_uz: str(c.name_uz, 60), name_ru: str(c.name_ru, 60), visible: c.visible !== false, size_chart: chart };
}
export function cleanSettings(s: Row) {
  const out: Row = {};
  for (const k of SETTINGS_KEYS) {
    if (k === 'delivery_price' || k === 'free_from') out[k] = int(s[k]);
    else if (k === 'post_lang') out[k] = ['uz', 'ru', 'both'].includes(s[k]) ? s[k] : 'uz';
    else if (k === 'admin_lang') out[k] = s[k] === 'ru' ? 'ru' : 'uz';
    else if (k === 'pay_click' || k === 'pay_payme') out[k] = s[k] !== false;
    else if (k === 'remind_hours') out[k] = REMIND_HOURS.includes(Number(s[k])) ? Number(s[k]) : 0;
    else if (k === 'digest_hour') out[k] = DIGEST_HOURS.includes(Number(s[k])) ? Number(s[k]) : 0;
    else if (k === 'low_stock') out[k] = LOW_STOCK.includes(Number(s[k])) ? Number(s[k]) : 2;
    else if (k === 'zones') out[k] = cleanZones(s[k]);
    else if (k === 'gifts') out[k] = cleanGifts(s[k]);
    else if (k === 'looks') out[k] = cleanLooks(s[k]);
    else if (k === 'showroom') out[k] = cleanShowroom(s[k]);
    else if (k === 'pay_hours') out[k] = PAY_HOURS.includes(Number(s[k])) ? Number(s[k]) : 0;
    else out[k] = str(s[k], k === 'seller_info' ? 400 : k.startsWith('tagline') ? 140 : 120);
  }
  return out;
}
// The showroom (see js/shared.js): the address, the hours, a few words, a link to the map and photos.
export function webLink(v: unknown) {
  const s = String(v ?? '').trim();
  const found = s.match(/https?:\/\/[^\s<>"']+/i)?.[0] || (/^[a-z0-9-]+(\.[a-z0-9-]+)+\/[^\s<>"']*$/i.test(s) ? `https://${s}` : '');
  return found.length > 600 ? '' : found.replace(/^https?:/i, 'https:');
}
export function cleanShowroom(x: unknown) {
  const o = (x && typeof x === 'object' ? x : {}) as Row;
  const addr_uz = str(o.addr_uz, 160) || str(o.addr_ru, 160);
  const text_uz = str(o.text_uz, 300) || str(o.text_ru, 300);
  return {
    on: o.on === true && !!addr_uz, addr_uz, addr_ru: str(o.addr_ru, 160) || addr_uz, hours: str(o.hours, 60),
    text_uz, text_ru: str(o.text_ru, 300) || text_uz, map: webLink(o.map),
    photos: ((Array.isArray(o.photos) ? o.photos : []) as unknown[]).map(String).filter((u) => /^https:\/\//.test(u)).slice(0, LIMITS.hall),
  };
}
// Delivery zones (see js/shared.js): each has its own price, "free from" sum, and slots or a term in days.
export function cleanZones(list: unknown) {
  const out: Row[] = [];
  const ids = new Set<string>();
  for (const z of (Array.isArray(list) ? list : []).slice(0, LIMITS.zones) as Row[]) {
    if (!z || typeof z !== 'object') continue;
    const name_uz = str(z.name_uz, 60) || str(z.name_ru, 60);
    const name_ru = str(z.name_ru, 60) || name_uz;
    if (!name_uz) continue;
    let id = /^[a-z0-9]{1,12}$/.test(String(z.id ?? '')) ? String(z.id) : '';
    if (!id || ids.has(id)) {
      let n = out.length + 1;
      while (ids.has(`z${n}`)) n += 1;
      id = `z${n}`;
    }
    ids.add(id);
    const slots = z.slots === true;
    const min = slots ? 0 : Math.min(LIMITS.zoneDays, Math.max(1, int(z.days_min)));
    const max = slots ? 0 : Math.min(LIMITS.zoneDays, Math.max(min, int(z.days_max)));
    out.push({ id, name_uz, name_ru, price: int(z.price), free_from: int(z.free_from), slots, days_min: min, days_max: max });
  }
  return out;
}
export const zonesOf = (s: Row): Row[] => (Array.isArray(s?.zones) ? s.zones : []);
export function zoneFor(s: Row, id: unknown) {
  const zones = zonesOf(s);
  return zones.find((z) => z.id === id) || zones[0] || null;
}
export const needsSlot = (method: string, zone: Row | null) => method === 'pickup' || !zone || !!zone.slots;

export function deliveryCost(s: Row, method: string, subtotal: number, zoneId: unknown = null) {
  if (method === 'pickup') return 0;
  const zone = zoneFor(s, zoneId);
  const price = int(zone ? zone.price : s.delivery_price);
  const freeFrom = int(zone ? zone.free_from : s.free_from);
  return freeFrom && subtotal >= freeFrom ? 0 : price;
}
// Gifts for the sum of an order (see js/shared.js): a product without sizes or just a name; one gift per order,
// the highest level reached; a level whose product is sold out, hidden or deleted is left out.
export function cleanGifts(list: unknown) {
  const out: Row[] = [];
  for (const g of (Array.isArray(list) ? list : []).slice(0, LIMITS.gifts) as Row[]) {
    if (!g || typeof g !== 'object') continue;
    const from = int(g.from);
    const product_id = int(g.product_id) || null;
    const name_uz = product_id ? '' : str(g.name_uz, 60) || str(g.name_ru, 60);
    const name_ru = product_id ? '' : str(g.name_ru, 60) || name_uz;
    if (!from || (!product_id && !name_uz) || out.some((x) => x.from === from)) continue;
    let id = /^[a-z0-9]{1,12}$/.test(String(g.id ?? '')) ? String(g.id) : '';
    if (!id || out.some((x) => x.id === id)) {
      let n = out.length + 1;
      while (out.some((x) => x.id === `g${n}`)) n += 1;
      id = `g${n}`;
    }
    out.push({ id, from, product_id, name_uz, name_ru });
  }
  return out.sort((a, b) => a.from - b.from);
}
export const giftsOf = (s: Row): Row[] => (Array.isArray(s?.gifts) ? s.gifts : []);
export function giftItem(g: Row, products: Row[], lines: Row[] = []): Row | null {
  if (!g.product_id) {
    return { id: g.id, from: g.from, name_uz: g.name_uz, name_ru: g.name_ru, product_id: null, color: null, key: '|', tracked: false, photo: null };
  }
  const p = products.find((x) => x.id === g.product_id);
  if (!p || p.sizes?.length) return null;
  const left = (hex: string | null) => variantQty(p, hex, null)
    - lines.filter((l) => l.id === p.id && (l.color?.hex || '') === (hex || '')).reduce((a, l) => a + l.qty, 0);
  const color = p.colors?.length ? p.colors.find((c: Row) => left(c.hex) > 0) : null;
  if (p.colors?.length ? !color : left(null) < 1) return null;
  return {
    id: g.id, from: g.from, name_uz: p.name_uz, name_ru: p.name_ru, product_id: p.id,
    color: color ? { hex: color.hex, name_uz: color.name_uz, name_ru: color.name_ru } : null,
    key: vkey(color?.hex, null), tracked: !!p.track_stock, photo: photosFor(p, color?.hex)[0] || null,
  };
}
export function giftFor(s: Row, products: Row[], sum: number, lines: Row[] = []): Row | null {
  for (const g of [...giftsOf(s)].reverse()) {
    const item = sum >= g.from ? giftItem(g, products, lines) : null;
    if (item) return item;
  }
  return null;
}

// Ready looks (see js/shared.js): things that go together, with a discount for taking all of them.
export function cleanLooks(list: unknown) {
  const out: Row[] = [];
  for (const x of (Array.isArray(list) ? list : []).slice(0, LIMITS.looks) as Row[]) {
    if (!x || typeof x !== 'object') continue;
    const name_uz = str(x.name_uz, 60) || str(x.name_ru, 60);
    const name_ru = str(x.name_ru, 60) || name_uz;
    const items = ((Array.isArray(x.items) ? x.items : []) as Row[])
      .map((i) => ({ id: int(i?.id), color: HEX.test(String(i?.color ?? '')) ? String(i.color).toLowerCase() : null }))
      .filter((i, k, a) => i.id && a.findIndex((y) => y.id === i.id) === k).slice(0, LIMITS.lookItems);
    if (!name_uz || items.length < 2) continue;
    let id = /^[a-z0-9]{1,12}$/.test(String(x.id ?? '')) ? String(x.id) : '';
    if (!id || out.some((y) => y.id === id)) {
      let n = out.length + 1;
      while (out.some((y) => y.id === `l${n}`)) n += 1;
      id = `l${n}`;
    }
    out.push({ id, name_uz, name_ru, photo: /^https:\/\//.test(String(x.photo ?? '')) ? String(x.photo) : '', pct: Math.min(90, int(x.pct)), visible: x.visible !== false, items });
  }
  return out;
}
export const looksOf = (s: Row): Row[] => ((Array.isArray(s?.looks) ? s.looks : []) as Row[]).filter((x) => x.visible);
export function lookDeals(looks: Row[], lines: Row[]): Row[] {
  const left = new Map<number, number>();
  const price = new Map<number, number>();
  for (const l of lines) {
    const id = Number(l.id);
    left.set(id, (left.get(id) || 0) + l.qty);
    price.set(id, Math.min(price.get(id) ?? Infinity, l.price));
  }
  const out: Row[] = [];
  looks.filter((x) => x.pct > 0 && x.items.length && (x.items as Row[]).every((i) => left.has(i.id)))
    .map((x) => ({ x, off: Math.floor(((x.items as Row[]).reduce((a, i) => a + price.get(i.id)!, 0) * x.pct) / 100) }))
    .sort((a, b) => b.off - a.off || (a.x.id < b.x.id ? -1 : 1))
    .forEach(({ x, off }) => {
      const its = x.items as Row[];
      const n = Math.min(...its.map((i) => left.get(i.id)!));
      if (n < 1 || off < 1) return;
      its.forEach((i) => left.set(i.id, left.get(i.id)! - n));
      out.push({ id: x.id, name_uz: x.name_uz, name_ru: x.name_ru, pct: x.pct, items: its.map((i) => ({ id: i.id })), n, off: off * n });
    });
  return out;
}
export const lookOff = (deals: Row[] | null | undefined): number => (deals ?? []).reduce((a, x) => a + x.off, 0);

export function paymentsFor(s: Row) {
  return PAYMENTS.filter((m) => m === 'cash' || (m === 'card' && s.card_number)
    || (m === 'click' && s.pay_click !== false) || (m === 'payme' && s.pay_payme !== false));
}

export const PROMO_RE = /^[A-Z0-9_-]{3,20}$/;
export const cleanCode = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 20);
export function cleanPromo(p: Row) {
  const kind = p.kind === 'amount' ? 'amount' : 'percent';
  const value = int(p.value);
  return {
    code: cleanCode(p.code),
    kind,
    value: kind === 'percent' ? Math.min(90, value) : Math.min(100000000, value),
    min_total: int(p.min_total),
    max_uses: int(p.max_uses) || null,
    once_per_user: p.once_per_user !== false,
    until: /^\d{4}-\d{2}-\d{2}$/.test(String(p.until || '')) ? String(p.until) : null,
    active: p.active !== false,
  };
}
// A made-up code: the shop's letters and random characters. No vowels, so no accidental words, and none of the
// look-alikes 0/O and 1/I/L. A code for one person is longer, so it cannot be guessed.
const CODE_CHARS = 'BCDFGHJKMNPQRSTVWXYZ23456789';
export function newCode(shop: unknown, len = 4) {
  const words = String(shop ?? '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const pre = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 4) : (words[0] || '').slice(0, 3);
  const tail = Array.from(crypto.getRandomValues(new Uint32Array(len)), (x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
  return pre ? `${pre}-${tail}` : tail;
}
export function newCodes(shop: unknown, count: number) {
  const set = new Set<string>();
  while (set.size < count) set.add(newCode(shop, 6));
  return [...set];
}
export function promoProblem(promo: Row | null, subtotal: number, clock = deliveryClock()) {
  if (!promo || !promo.active) return 'promo';
  if (promo.until && promo.until < clock.today) return 'promo';
  if (promo.max_uses && promo.used >= promo.max_uses) return 'promo';
  if (subtotal < (Number(promo.min_total) || 0)) return 'promo_min';
  return '';
}
export function promoDiscount(promo: Row | null, subtotal: number) {
  if (!promo) return 0;
  return promo.kind === 'amount' ? Math.min(Number(promo.value), subtotal) : Math.floor((subtotal * Number(promo.value)) / 100);
}
export function cleanFavs(ids: unknown) {
  const out = (Array.isArray(ids) ? ids : []).map((n) => Math.floor(Number(n))).filter((n) => Number.isSafeInteger(n) && n > 0);
  return [...new Set(out)].slice(0, LIMITS.favs);
}
export function cleanCart(items: unknown) {
  return (Array.isArray(items) ? items : []).slice(0, LIMITS.lines).map((i: Row) => ({
    id: Math.floor(Number(i?.id)) || 0,
    size: i?.size ? str(i.size, 12) : null,
    color: HEX.test(String(i?.color || '')) ? String(i.color).toLowerCase() : null,
    qty: Math.max(1, Math.min(LIMITS.qty, Math.floor(Number(i?.qty)) || 1)),
  })).filter((i) => i.id > 0);
}

// Posts in the channel by a schedule and the groups of the news (see js/shared.js).
export const POST_TIMES = ['09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00'];
export function planPosts(count: number, start: unknown, times: unknown, taken: string[] = [], now = Date.now()): string[] {
  const day = cleanDay(start);
  const ts = POST_TIMES.filter((x) => Array.isArray(times) && times.includes(x));
  if (!day || !ts.length) return [];
  const minute = (ms: number) => Math.floor(ms / 60000);
  const busy = new Set(taken.map((x) => minute(Date.parse(x))));
  const out: string[] = [];
  for (let d = Date.parse(`${day}T00:00:00+05:00`), i = 0; i < 400 && out.length < count; i += 1, d += 86400000) {
    for (const x of ts) {
      const at = d + (Number(x.slice(0, 2)) * 60 + Number(x.slice(3))) * 60000;
      if (at > now && !busy.has(minute(at)) && out.length < count) out.push(new Date(at).toISOString());
    }
  }
  return out;
}
export const IDLE_DAYS = [30, 60, 90];
export function cleanAudience(a: Row | null | undefined): Row | null {
  const kind = String(a?.kind ?? 'all');
  if (['all', 'bought', 'never'].includes(kind)) return { kind };
  if (kind === 'idle' && IDLE_DAYS.includes(Number(a!.days))) return { kind, days: Number(a!.days) };
  if (kind === 'size' && str(a!.size, 12)) return { kind, size: str(a!.size, 12) };
  return null;
}

export function buildOrder(products: Row[], settings: Row, body: Row, clock = deliveryClock(), promo: Row | null = null) {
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
  let zone: Row | null = null;
  if (delivery === 'courier' && zonesOf(settings).length) {
    zone = zonesOf(settings).find((z) => z.id === c.zone) || null;
    if (!zone) throw new Fail('zone');
  }
  const withSlot = needsSlot(delivery, zone);
  const loc = c.location;
  const location = loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lon) && Math.abs(loc.lat) <= 90 && Math.abs(loc.lon) <= 180
    ? { lat: Math.round(loc.lat * 1e6) / 1e6, lon: Math.round(loc.lon * 1e6) / 1e6 } : null;
  if (!customer_name) throw new Fail('name');
  if (!phone) throw new Fail('phone');
  if (delivery === 'courier' && address.length < 3 && !location) throw new Fail('address');
  if (withSlot && !slotOpen(c.date, c.slot, clock)) throw new Fail('slot');
  const subtotal = lines.reduce((a, l) => a + l.price * l.qty, 0);
  // The sum of goods the buyer saw. A sale may have ended while the mini app was open.
  if (body.shown !== undefined && Number(body.shown) !== subtotal) throw new Fail('stale', 409);
  const looks = lookDeals(looksOf(settings), lines);
  const look_discount = lookOff(looks);
  // The discount for the looks that the buyer saw: the shop may have changed them.
  if (body.look !== undefined && Number(body.look) !== look_discount) throw new Fail('stale', 409);
  const goods = subtotal - look_discount; // everything below counts from this sum
  const code = cleanCode(c.promo);
  if (code) {
    const why = promoProblem(promo && promo.code === code ? promo : null, goods, clock);
    if (why) throw new Fail(why);
  }
  const discount = code ? promoDiscount(promo, goods) : 0;
  const delivery_price = deliveryCost(settings, delivery, goods - discount, zone?.id);
  const gift = giftFor(settings, products, goods - discount, lines);
  // The gift the buyer saw. It may have run out, or the shop may have changed the gifts.
  if (body.gift !== undefined && (body.gift || null) !== (gift?.id || null)) throw new Fail('stale', 409);
  return {
    lang: body.lang === 'ru' ? 'ru' : 'uz',
    nonce: /^[\w-]{8,64}$/.test(String(body.nonce || '')) ? String(body.nonce) : null,
    customer_name, phone, delivery, address, comment: str(c.comment, 500), payment,
    delivery_date: withSlot ? c.date : null, delivery_slot: withSlot ? c.slot : '',
    contact_method: c.contact === 'telegram' ? 'telegram' : 'phone', location,
    items: lines, subtotal, delivery_price, total: goods - discount + delivery_price, status: 'new',
    promo_code: code || null, discount, gift, looks: looks.length ? looks : null, look_discount,
    zone: zoneCopy(zone),
  };
}
const zoneCopy = (z: Row | null | undefined) =>
  (z ? { id: z.id, name_uz: z.name_uz, name_ru: z.name_ru, slots: z.slots, days_min: z.days_min, days_max: z.days_max } : null);

// The goods without this order: its own pieces and its gift are back on the shelf (see js/shared.js).
export function withoutOrder(products: Row[], o: Row): Row[] {
  const back = new Map<string, number>();
  const put = (id: number, key: string, qty: number) => back.set(`${id}/${key}`, (back.get(`${id}/${key}`) || 0) + qty);
  for (const i of o.items) if (i.tracked) put(i.id, i.key, i.qty);
  if (o.gift?.tracked) put(o.gift.product_id, o.gift.key, 1);
  return products.map((p) => {
    if (!p.track_stock) return p;
    const stock: Row = { ...p.stock };
    let hit = false;
    for (const k of Object.keys(stock)) {
      const n = back.get(`${p.id}/${k}`);
      if (n) { stock[k] = (Number(stock[k]) || 0) + n; hit = true; }
    }
    return hit ? { ...p, stock } : p;
  });
}
// The shop changes a placed order (the rules are told in js/shared.js): things of a product that is already in the
// order keep its price, and the promo code, the delivery and the gift are counted again only when the sum changes.
export function editOrder(o: Row, products: Row[], settings: Row, body: Row, promo: Row | null = null, clock = deliveryClock()) {
  const shelf = withoutOrder(products, o);
  const wanted = new Map<string, Row>();
  for (const it of (Array.isArray(body.items) ? body.items : []) as Row[]) {
    const id = Number(it.id);
    const key = vkey(it.color, it.size);
    const qty = Math.floor(Number(it.qty));
    if (!(qty >= 1)) throw new Fail('limit');
    const w = wanted.get(`${id}/${key}`);
    if (w) w.qty += qty; else wanted.set(`${id}/${key}`, { id, key, size: it.size || null, color: it.color || null, qty });
  }
  if (!wanted.size) throw new Fail('empty');
  if (wanted.size > LIMITS.lines) throw new Fail('limit');
  const items = [...wanted.values()].map((w): Row => {
    if (w.qty > LIMITS.qty) throw new Fail('limit');
    const mine = (o.items as Row[]).filter((i) => Number(i.id) === w.id);
    const same = mine.find((i) => i.key === w.key);
    if (same && w.qty <= same.qty) return { ...same, qty: w.qty };
    const p = shelf.find((x) => x.id === w.id);
    if (!p || (!mine.length && !p.visible)) throw new Fail('unavailable');
    if (p.sizes?.length ? !p.sizes.includes(w.size) : w.size) throw new Fail('unavailable');
    const color = p.colors?.length ? p.colors.find((c: Row) => c.hex === w.color) : null;
    if (p.colors?.length ? !color : w.color) throw new Fail('unavailable');
    if (variantQty({ ...p, visible: true }, w.color, w.size) < w.qty) throw new Fail('unavailable');
    return {
      id: p.id, name_uz: p.name_uz, name_ru: p.name_ru, size: w.size,
      color: color ? { hex: color.hex, name_uz: color.name_uz, name_ru: color.name_ru } : null,
      qty: w.qty, price: mine[0]?.price ?? p.price, photo: photosFor(p, w.color)[0] || null, key: w.key, tracked: !!p.track_stock,
    };
  });
  const c = body.customer || {};
  const customer_name = str(c.name, 80);
  const phone = normalizePhone(c.phone);
  if (!customer_name) throw new Fail('name');
  if (!phone) throw new Fail('phone');
  const delivery = c.delivery === 'pickup' && (settings.pickup_address || o.delivery === 'pickup') ? 'pickup' : 'courier';
  const old: Row | null = o.delivery === 'courier' ? o.zone || null : null;
  let zone: Row | null = null;
  if (delivery === 'courier') {
    const found = zonesOf(settings).find((z) => z.id === c.zone);
    if (old && old.id === c.zone) zone = old;
    else if (found) zone = zoneCopy(found);
    else if (zonesOf(settings).length && (c.zone || old || o.delivery !== 'courier')) throw new Fail('zone');
  }
  const address = delivery === 'courier' ? str(c.address, 300) : '';
  const location = delivery === 'courier' && c.location !== false ? o.location || null : null;
  if (delivery === 'courier' && address.length < 3 && !location) throw new Fail('address');
  const withSlot = needsSlot(delivery, zone);
  const sameTime = !!o.delivery_date && c.date === o.delivery_date && c.slot === o.delivery_slot;
  if (withSlot && !sameTime && !slotOpen(c.date, c.slot, clock)) throw new Fail('slot');

  const subtotal = items.reduce((a, l) => a + l.price * l.qty, 0);
  const count = (list: Row[]) => {
    const n: Record<string, number> = {};
    for (const i of list) n[i.id] = (n[i.id] || 0) + i.qty;
    return Object.entries(n).map((x) => x.join('×')).sort().join();
  };
  const own = (o.looks || []) as Row[];
  const looks = count(items) === count(o.items) ? own
    : lookDeals([...own, ...looksOf(settings).filter((x) => !own.some((y) => y.id === x.id))], items);
  const look_discount = lookOff(looks);
  const goods = subtotal - look_discount;
  const before = o.subtotal - (o.look_discount || 0);
  let discount = 0;
  if (o.promo_code && goods === before) discount = o.discount;
  else if (o.promo_code && promo) discount = goods < (Number(promo.min_total) || 0) ? 0 : promoDiscount(promo, goods);
  else if (o.promo_code) discount = Math.min(o.discount, Math.floor((o.discount * goods) / before));
  const sum = goods - discount;
  const sameSum = sum === before - o.discount;
  const samePlace = delivery === o.delivery && (zone?.id || null) === (old?.id || null);
  const priced = zone ? zonesOf(settings).some((z) => z.id === zone!.id) : !zonesOf(settings).length;
  const delivery_price = delivery === 'pickup' ? 0
    : samePlace && (sameSum || !priced) ? o.delivery_price : deliveryCost(settings, delivery, sum, zone?.id);
  let gift: Row | null = o.gift || null;
  if (!sameSum) {
    const g = giftFor(settings, shelf, sum, items);
    if (!g || g.id !== gift?.id) gift = g;
  }
  return {
    customer_name, phone, delivery, address, location, zone,
    delivery_date: withSlot ? c.date : null, delivery_slot: withSlot ? c.slot : '',
    items, subtotal, discount, looks: looks.length ? looks : null, look_discount, delivery_price, total: sum + delivery_price, gift,
  };
}
export function orderChanges(o: Row, n: Row) {
  const lines = (x: Row) => (x.items as Row[]).map((i) => `${i.id}/${i.key}×${i.qty}`).sort().join();
  const out: string[] = [];
  if (lines(o) !== lines(n)) out.push('items');
  if (o.customer_name !== n.customer_name || o.phone !== n.phone) out.push('contact');
  if (o.delivery !== n.delivery || (o.zone?.id || '') !== (n.zone?.id || '') || (o.address || '') !== n.address || !o.location !== !n.location) out.push('place');
  if ((o.delivery_date || '') !== (n.delivery_date || '') || (o.delivery_slot || '') !== n.delivery_slot) out.push('time');
  return out;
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
// Sends a file (multipart): used for the Excel export.
async function tgFile(method: string, fields: Row, field: string, bytes: Uint8Array<ArrayBuffer>, name: string, type: string): Promise<Row> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v));
  fd.append(field, new Blob([bytes], { type }), name);
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) });
    return await r.json().catch(() => ({ ok: false, error_code: r.status }));
  } catch (e) {
    return { ok: false, error_code: 0, description: String((e as Error)?.message ?? e) };
  }
}
// The person blocked the bot or never started it: stop writing to them.
const unreachable = (r: Row) => r.error_code === 403 || /chat not found|user is deactivated/i.test(String(r.description ?? ''));
async function markBlocked(id: number) {
  await db.from('customers').update({ blocked: true }).eq('tg_user_id', id);
}
// Work that may finish after the answer (Supabase keeps the function alive for it).
function later(job: Promise<unknown>) {
  const p = job.catch((e) => console.error('background', e));
  (globalThis as Row).EdgeRuntime?.waitUntil?.(p);
  return p;
}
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
const DB_CODES = ['unavailable', 'stale', 'too_many_open', 'closed', 'bad_status', 'not_found', 'bad_amount', 'promo', 'promo_used', 'promo_min', 'confirmed', 'paid_order',
  'bad_price', 'receipt_paid', 'receipt_limit', 'bad_pct', 'bad_op'];
async function rpc(fn: string, args: Row): Promise<Row> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const code = DB_CODES.find((c) => error.message === c);
    if (code) throw new Fail(code, code === 'not_found' ? 404 : ['stale', 'closed', 'confirmed', 'paid_order', 'receipt_paid'].includes(code) ? 409 : 400);
    throw new Error(error.message);
  }
  return data as Row;
}

// ---------------------------------------------------------------- order messages
const pick = (row: Row, field: string, l: Lang) => row?.[`${field}_${l}`] || row?.[`${field}_${l === 'uz' ? 'ru' : 'uz'}`] || '';
// The term of a delivery zone without a day to choose ("2–4 дня"); '' for other orders.
const zoneTerm = (o: Row, l: Lang) =>
  (o.delivery === 'courier' && o.zone && !o.zone.slots && o.zone.days_max
    ? tx(l).days(Number(o.zone.days_min) || 1, Number(o.zone.days_max)) : '');
// "🎁 Подарок: Перчатки (Чёрный)"; '' for an order without a gift.
const giftName = (o: Row, l: Lang) => {
  const c = o.gift?.color ? pick(o.gift.color, 'name', l) : '';
  return o.gift ? `${pick(o.gift, 'name', l)}${c ? ` (${c})` : ''}` : '';
};
const giftLine = (o: Row, l: Lang) => (o.gift ? `🎁 ${tx(l).gift}: ${h(giftName(o, l))}` : '');
// Price, sizes and colours of a product, for a channel post or a shared card.
export function productFacts(p: Row, l: Lang) {
  const T = tx(l);
  return [
    `💰 <b>${fmt(p.price)} ${T.cur}</b>${p.old_price > p.price ? ` <s>${fmt(p.old_price)}</s>` : ''}`,
    p.old_price > p.price && p.sale_until ? T.saleUntil(dmy(p.sale_until).slice(0, 5)) : '',
    p.sizes?.length ? `📏 ${h(p.sizes.join(' · '))}` : '',
    p.colors?.length ? `🎨 ${h(p.colors.map((c: Row) => pick(c, 'name', l)).filter(Boolean).join(', '))}` : '',
  ].filter(Boolean);
}
// Telegram turns a name like NO.NAME into a link to a stranger's site (.name is a real domain).
// An invisible word joiner after the dot keeps it plain text.
export const shopLabel = (name: string) => h(name).replace(/\.(?=\S)/g, '.\u2060');
// The card a buyer sends to a friend: name, price, sizes, colours and the shop's name.
export function shareCaption(p: Row, l: Lang, shopName: string) {
  return `<b>${h(pick(p, 'name', l))}</b>\n${productFacts(p, l).join('\n')}${shopName ? `\n\n🛍 ${shopLabel(shopName)}` : ''}`;
}
const dmy = (d: string) => (d ? d.split('-').reverse().join('.') : '');
// "23.12, 14:37" in Tashkent (same as shortTime in js/shared.js).
export const shortTime = (iso: string) => {
  const d = new Date(Date.parse(iso) + 5 * 3600e3).toISOString();
  return `${d.slice(8, 10)}.${d.slice(5, 7)}, ${d.slice(11, 16)}`;
};
const mapLink = (p: Row) => `https://maps.google.com/?q=${p.lat},${p.lon}`;

// The order was changed after the payment: what is left to take or to give back. '' when nothing is.
const paidGap = (o: Row, l: Lang) => {
  if (!o.paid || o.paid_total == null || o.paid_total === o.total || o.status === 'canceled') return '';
  const T = tx(l);
  return o.total > o.paid_total ? T.teamToPay(fmt(o.paid_total), fmt(o.total - o.paid_total)) : T.teamToReturn(fmt(o.paid_total), fmt(o.paid_total - o.total));
};

const lookLines = (o: Row, l: Lang) => ((o.looks ?? []) as Row[]).map((x) =>
  `${tx(l).look} «${h(pick(x, 'name', l))}»${x.n > 1 ? ` × ${x.n}` : ''} −${x.pct}%: −${fmt(x.off)}`);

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
    `<i>${T.status}: ${st}${o.canceled_by === 'buyer' ? ` (${T.byBuyer})` : o.canceled_by === 'unpaid' ? ` (${T.unpaidInTime})` : ''}</i> · ${o.paid ? T.paid : T.unpaid}`,
    '',
    `👤 ${who}`,
    `📞 ${h(o.phone)}`,
    `💬 ${T.contact[o.contact_method === 'telegram' ? 'telegram' : 'phone']}`,
    o.delivery === 'pickup' ? `🏬 ${T.pickup}` : `🚚 ${T.courier}${o.zone ? ` (${h(pick(o.zone, 'name', l))})` : ''}: ${h(o.address || '—')}`,
    o.location ? `📍 <a href="${mapLink(o.location)}">${T.map}</a>` : '',
    o.delivery_date ? `🗓 ${dmy(o.delivery_date)} · ${h(o.delivery_slot)}` : zoneTerm(o, l) ? `🗓 ${T.term}: ${zoneTerm(o, l)}` : '',
    `💳 ${T.pay[o.payment as keyof typeof T.pay] ?? o.payment}`,
    o.receipt_at && !o.paid ? T.receiptOn : '',
    o.pay_due ? T.payTill(shortTime(o.pay_due)) : '',
    o.comment ? `💬 ${h(o.comment)}` : '',
    o.status === 'shipping' && o.courier ? `🛵 ${T.courier}: ${h(o.courier.name)} · ${h(o.courier.phone)}` : '',
    '',
    ...items,
    giftLine(o, l),
    '',
    `${T.goods}: ${fmt(o.subtotal)}`,
    ...lookLines(o, l),
    o.discount ? `${T.promo} ${h(o.promo_code)}: −${fmt(o.discount)}` : '',
    `${T.delivery}: ${o.delivery_price ? fmt(o.delivery_price) : T.free}`,
    `<b>${T.total}: ${fmt(o.total)} ${T.cur}</b>`,
    paidGap(o, l),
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

// The buyer cancelled the order, or it was not paid in time: a new message to the team, as a reply to the
// message about this order.
export function canceledText(o: Row, l: Lang) {
  const T = tx(l);
  const items = o.items as Row[];
  return [
    o.canceled_by === 'unpaid' ? T.teamUnpaid(o.id) : T.teamCanceled(o.id),
    `👤 ${whoOf(o)}`,
    ...items.map((i) => `• ${h(pick(i, 'name', l))}${i.size ? ` — ${h(i.size)}` : ''} × ${i.qty}`),
    giftLine(o, l),
    `<b>${T.total}: ${fmt(o.total)} ${T.cur}</b>`,
    items.some((i) => i.tracked) || o.gift?.tracked ? T.stockBack : '',
  ].filter(Boolean).join('\n');
}
async function notifyTeamCanceled(o: Row, s: Row) {
  const text = canceledText(o, s.admin_lang === 'ru' ? 'ru' : 'uz');
  for (const chat_id of await teamTargets(s)) {
    const m = ((o.admin_msgs ?? []) as Row[]).find((x) => String(x.chat_id) === String(chat_id));
    await send(chat_id, text, m ? { reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } } : {}, 3);
  }
}

// The shop has changed the order: the buyer gets the new contents, the team gets what is different.
const itemLine = (i: Row, l: Lang) => {
  const meta = [i.size, i.color && pick(i.color, 'name', l)].filter(Boolean).join(', ');
  return `${h(pick(i, 'name', l))}${meta ? ` — ${h(meta)}` : ''}`;
};
const placeText = (o: Row, l: Lang) => {
  const T = tx(l);
  return o.delivery === 'pickup' ? `🏬 ${T.pickup}` : `🚚 ${T.delivery}${o.zone ? ` (${h(pick(o.zone, 'name', l))})` : ''}: ${h(o.address || T.map)}`;
};
export function buyerEditText(o: Row, changes: string[]) {
  const l: Lang = o.lang === 'ru' ? 'ru' : 'uz';
  const T = tx(l);
  const money = (n: number) => `${fmt(n)} ${T.cur}`;
  return [
    T.buyerEdited(o.id),
    '',
    ...(o.items as Row[]).map((i) => `• ${itemLine(i, l)} × ${i.qty} = ${fmt(i.price * i.qty)}`),
    giftLine(o, l),
    '',
    changes.includes('contact') ? `👤 ${h(o.customer_name)} · ${h(o.phone)}` : '',
    placeText(o, l),
    o.delivery_date ? `🗓 ${dmy(o.delivery_date)} · ${h(o.delivery_slot)}` : zoneTerm(o, l) ? `🗓 ${T.term}: ${zoneTerm(o, l)}` : '',
    '',
    ...lookLines(o, l),
    o.discount ? `${T.promo} ${h(o.promo_code)}: −${fmt(o.discount)}` : '',
    `${T.delivery}: ${o.delivery_price ? fmt(o.delivery_price) : T.free}`,
    `<b>${T.total}: ${money(o.total)}</b>`,
    o.paid && o.paid_total != null ? `${T.paidWas}: ${money(o.paid_total)}` : '',
    o.paid && o.paid_total != null ? (o.total > o.paid_total ? T.toPay(money(o.total - o.paid_total)) : T.toReturn(money(o.paid_total - o.total))) : '',
    '',
    T.editedHint,
  ].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}
export function teamEditText(o: Row, was: Row, changes: string[], l: Lang) {
  const T = tx(l);
  const lines: string[] = [];
  const qty = (x: Row, i: Row) => Number((x.items as Row[]).find((v) => v.id === i.id && v.key === i.key)?.qty) || 0;
  for (const i of was.items as Row[]) if (qty(o, i) < i.qty) lines.push(`➖ ${itemLine(i, l)} × ${i.qty - qty(o, i)}`);
  for (const i of o.items as Row[]) if (qty(was, i) < i.qty) lines.push(`➕ ${itemLine(i, l)} × ${i.qty - qty(was, i)}`);
  if (giftName(o, l) !== giftName(was, l)) lines.push(o.gift ? giftLine(o, l) : `➖ ${giftLine(was, l)}`);
  if (changes.includes('contact')) lines.push(`👤 ${h(o.customer_name)} · ${h(o.phone)}`);
  if (changes.includes('place')) lines.push(placeText(o, l));
  if (changes.includes('time') && o.delivery_date) lines.push(`🗓 ${dmy(o.delivery_date)} · ${h(o.delivery_slot)}`);
  const sum = o.total === was.total ? `${T.total}: ${fmt(o.total)} ${T.cur}` : `${T.total}: ${fmt(was.total)} → ${fmt(o.total)} ${T.cur}`;
  return [T.teamEdited(o.id), ...lines, `<b>${sum}</b>`, paidGap(o, l)].filter(Boolean).join('\n');
}
async function notifyBuyerEdited(o: Row, changes: string[] = ['contact']) {
  const r = await send(o.tg_user_id, buyerEditText(o, changes), {}, 3);
  const edit_notice = r.ok ? 'sent' : 'failed';
  await db.from('orders').update({ edit_notice }).eq('id', o.id).eq('rev', o.rev);
  return edit_notice;
}
async function afterEdit(o: Row, was: Row, changes: string[], s: Row, by: number): Promise<Row> {
  await refreshTeamMessages(o, s);
  const text = teamEditText(o, was, changes, s.admin_lang === 'ru' ? 'ru' : 'uz');
  for (const chat_id of await teamTargets(s)) {
    if (Number(chat_id) === by) continue; // who made the change knows it
    const m = ((o.admin_msgs ?? []) as Row[]).find((x) => String(x.chat_id) === String(chat_id));
    await send(chat_id, text, m ? { reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } } : {}, 3);
  }
  return { ...o, edit_notice: await notifyBuyerEdited(o, changes) };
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

// "Pay by …": only while the time is running. Click and Payme are agreed with the manager first.
const payAsk = (o: Row) => {
  const T = tx(o.lang);
  return o.pay_due ? T.payAsk(shortTime(o.pay_due)) + (o.payment === 'card' ? '' : T.payHow) : '';
};
const receiptKeyboard = async (o: Row) => ({ inline_keyboard: [[await appButton(tx(o.lang).addReceipt, o.tg_user_id, 'my')]] });
export function buyerStatusText(o: Row) {
  const T = tx(o.lang);
  if (o.status === 'canceled' && o.canceled_by === 'buyer') return T.buyerCanceled(o.id);
  if (o.status === 'canceled' && o.canceled_by === 'unpaid') return T.buyerUnpaid(o.id);
  const fn = T.buyerStatus[o.status as keyof typeof T.buyerStatus];
  let text = fn ? fn(o.id) : '';
  if (o.status === 'shipping' && o.courier) text += T.buyerCourier(h(o.courier.name), h(o.courier.phone));
  if (o.status === 'accepted') text += payAsk(o);
  return text;
}
const stars = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);
const rateKeyboard = (o: Row) => ({ inline_keyboard: [[1, 2, 3, 4, 5].map((n) => ({ text: `${n} ⭐`, callback_data: `rate:${o.id}:${n}` }))] });
async function notifyBuyerStatus(o: Row) {
  if (o.status === 'new') return null;
  const ask = o.status === 'done' && !o.rating;
  const text = buyerStatusText(o) + (ask ? `\n\n${tx(o.lang).rateAsk}` : '');
  const reply_markup = ask ? rateKeyboard(o)
    : o.status === 'accepted' && o.pay_due ? await receiptKeyboard(o)
    : o.canceled_by === 'unpaid' ? { inline_keyboard: [[await appButton(tx(o.lang).openShop, o.tg_user_id, 'shop')]] } : null;
  const r = await send(o.tg_user_id, text, reply_markup ? { reply_markup } : {}, 3);
  const status_notice = r.ok ? 'sent' : 'failed';
  const patch: Row = { status_notice };
  if (ask && r.ok) patch.rating_msg = { chat_id: o.tg_user_id, message_id: r.result.message_id };
  await db.from('orders').update(patch).eq('id', o.id).eq('status', o.status);
  return status_notice;
}

// ---------------------------------------------------------------- ratings and reviews
const whoOf = (o: Row) => [h(o.customer_name), o.tg_username ? `@${h(o.tg_username)}` : '', `#u${o.tg_user_id}`].filter(Boolean).join(' · ');
async function tellOwnersRating(o: Row, comment = '') {
  const s = await getSettings();
  const T = tx(s.admin_lang);
  const head = comment ? T.teamReview(o.id, whoOf(o)) : T.teamRating(o.id, `${stars(o.rating)} (${o.rating}/5)`, whoOf(o));
  const text = `${o.rating && o.rating <= 3 ? '⚠️ ' : ''}${head}${comment ? `\n${o.rating ? `${stars(o.rating)}\n` : ''}«${h(comment)}»` : ''}`;
  for (const id of ADMIN_IDS) await send(id, text, {}, 2);
}
// One rating per delivered order, only by its buyer (bot buttons or the mini app).
async function rateOrder(id: number, uid: number, rating: number, comment = '') {
  if (!(Number.isInteger(rating) && rating >= 1 && rating <= 5)) throw new Fail('bad_rating');
  const patch: Row = { rating, rated_at: new Date().toISOString() };
  const note = str(comment, LIMITS.review);
  if (note) patch.rating_comment = note;
  const { data: o } = await db.from('orders').update(patch)
    .eq('id', id).eq('tg_user_id', uid).eq('status', 'done').is('rating', null).select('*').maybeSingle();
  if (!o) throw new Fail('rated', 409);
  if (o.rating_msg) {
    await tg('editMessageText', {
      chat_id: o.rating_msg.chat_id, message_id: o.rating_msg.message_id, parse_mode: 'HTML',
      text: `${buyerStatusText(o)}\n\n${tx(o.lang).rated(stars(rating))}`,
    });
  }
  await tellOwnersRating(o, note);
  return o;
}

// ---------------------------------------------------------------- buyers, back in stock, reminders, news
async function touchCustomer(u: Row, lang?: string, extra: Row = {}) {
  const row: Row = {
    tg_user_id: u.id, first_name: str(u.first_name, 64), username: u.username ? str(u.username, 64) : null,
    last_seen: new Date().toISOString(), ...extra,
  };
  if (lang) row.lang = lang === 'ru' ? 'ru' : 'uz';
  const { data } = await db.from('customers').upsert(row, { onConflict: 'tg_user_id' }).select('news').maybeSingle();
  return data;
}

// Products that came back: tell everyone who asked, once.
async function notifyWaiters(productId: number): Promise<number[]> {
  const rows = (await rpc('shop_take_waits', { p_id: productId })) as unknown as Row[];
  if (!rows?.length) return [];
  const { data: p } = await db.from('products').select('*').eq('id', productId).maybeSingle();
  if (!p) return [];
  for (const w of rows) {
    const l: Lang = w.lang === 'ru' ? 'ru' : 'uz';
    const T = tx(l);
    const [hex, size] = String(w.vkey).split('|');
    const color = p.colors?.find((c: Row) => c.hex === hex);
    const variant = [color && pick(color, 'name', l), size].filter(Boolean).join(' · ');
    const text = `${T.backIn(h(pick(p, 'name', l)))}${variant ? `\n${h(variant)}` : ''}\n💰 ${fmt(p.price)} ${T.cur}\n\n${T.backInHint}`;
    const reply_markup = { inline_keyboard: [[await appButton(T.openProduct, w.tg_user_id, `p_${p.id}`)]] };
    const photo = photosFor(p, hex || null)[0];
    const r = photo && /^https:\/\//.test(photo)
      ? await tg('sendPhoto', { chat_id: w.tg_user_id, photo, caption: text, parse_mode: 'HTML', reply_markup }, 2)
      : await send(w.tg_user_id, text, { reply_markup }, 2);
    if (!r.ok && unreachable(r)) await markBlocked(w.tg_user_id);
    await sleep(40);
  }
  return rows.map((w) => Number(w.tg_user_id));
}

// A favourite got cheaper than the buyer has seen it: tell them once per drop (news subscribers only).
async function notifyPriceDrop(productId: number, skip: number[] = []) {
  const rows = (await rpc('shop_take_price_drops', { p_id: productId })) as unknown as Row[];
  if (!rows?.length) return 0;
  const { data: p } = await db.from('products').select('*').eq('id', productId).maybeSingle();
  if (!p) return 0;
  let n = 0;
  for (const w of rows) {
    if (skip.includes(Number(w.tg_user_id))) continue;
    const l: Lang = w.lang === 'ru' ? 'ru' : 'uz';
    const T = tx(l);
    const pct = Math.round((1 - p.price / Number(w.was)) * 100);
    const text = `${T.priceDrop(h(pick(p, 'name', l)))}\n<s>${fmt(w.was)}</s> → <b>${fmt(p.price)} ${T.cur}</b>${pct >= 1 ? ` (−${pct}%)` : ''}${p.old_price > p.price && p.sale_until ? `\n${T.saleUntil(dmy(p.sale_until).slice(0, 5))}` : ''}\n\n${T.priceDropHint}`;
    const reply_markup = { inline_keyboard: [[await appButton(T.openProduct, w.tg_user_id, `p_${p.id}`)], [{ text: T.unsub, callback_data: 'unsub' }]] };
    const photo = photosFor(p, p.colors?.[0]?.hex)[0] || p.photos?.[0];
    const r = photo && /^https:\/\//.test(photo)
      ? await tg('sendPhoto', { chat_id: w.tg_user_id, photo, caption: text, parse_mode: 'HTML', reply_markup }, 2)
      : await send(w.tg_user_id, text, { reply_markup }, 2);
    if (r.ok) n++;
    else if (unreachable(r)) await markBlocked(w.tg_user_id);
    await sleep(40);
  }
  return n;
}

// After a restock, an edit or a cancelled order: back-in-stock requests first, then lower prices
// (someone told it is back is not told about the price in a second message).
async function productChanged(id: number) {
  const told = await notifyWaiters(id);
  await notifyPriceDrop(id, told);
}

// Carts left for remind_hours (and not older than 3 days) get one reminder per change of the cart.
async function remindCarts() {
  const s = await getSettings();
  const hours = Number(s.remind_hours) || 0;
  if (!hours) return 0;
  const now = Date.now();
  const { data: rows } = await db.from('customers').select('*').eq('blocked', false)
    .lt('cart_at', new Date(now - hours * 3600e3).toISOString()).gt('cart_at', new Date(now - 72 * 3600e3).toISOString())
    .order('cart_at').limit(100);
  let n = 0;
  for (const c of rows ?? []) {
    if (c.reminded_at && Date.parse(c.reminded_at) >= Date.parse(c.cart_at)) continue;
    // Claim it first, so two runs never remind twice.
    const { data: claimed } = await db.from('customers').update({ reminded_at: new Date().toISOString() })
      .eq('tg_user_id', c.tg_user_id).eq('cart_at', c.cart_at).or(`reminded_at.is.null,reminded_at.lt."${c.cart_at}"`)
      .select('tg_user_id').maybeSingle();
    if (!claimed) continue;
    const { count } = await db.from('orders').select('id', { count: 'exact', head: true })
      .eq('tg_user_id', c.tg_user_id).gte('created_at', c.cart_at);
    if (count) continue;
    const cart = cleanCart(c.cart);
    const { data: ps } = await db.from('products').select('*').in('id', cart.length ? cart.map((i) => i.id) : [0]);
    const l: Lang = c.lang === 'ru' ? 'ru' : 'uz';
    const lines = cart.map((i) => {
      const p = (ps ?? []).find((x: Row) => x.id === i.id);
      if (!p || variantQty(p, i.color, i.size) < 1) return '';
      const color = p.colors?.find((x: Row) => x.hex === i.color);
      const meta = [color && pick(color, 'name', l), i.size].filter(Boolean).join(', ');
      return `• ${h(pick(p, 'name', l))}${meta ? ` — ${h(meta)}` : ''} × ${i.qty}`;
    }).filter(Boolean);
    if (!lines.length) continue;
    const T = tx(l);
    const r = await send(c.tg_user_id, T.cartRemind(lines.slice(0, 10).join('\n')), {
      reply_markup: { inline_keyboard: [[await appButton(T.openCart, c.tg_user_id, 'cart')]] },
    }, 2);
    if (r.ok) n++;
    else if (unreachable(r)) await markBlocked(c.tg_user_id);
    await sleep(40);
  }
  return n;
}

// Orders that wait for the buyer's money (js/shared.js payTimes has the times). First the ones whose time is
// over are cancelled, then the ones whose end is near get a reminder. The database hands out one order at a time.
export function payRemindText(o: Row, s: Row) {
  const l: Lang = o.lang === 'ru' ? 'ru' : 'uz';
  const T = tx(l);
  const items = (o.items as Row[]).slice(0, 10).map((i) => `• ${h(pick(i, 'name', l))}${i.size ? ` — ${h(i.size)}` : ''} × ${i.qty}`);
  const card = o.payment === 'card' && s.card_number
    ? `\n\n💳 <code>${h(s.card_number)}</code>${s.card_owner ? ` (${h(s.card_owner)})` : ''}` : '';
  return `${T.payRemind(o.id, `${fmt(o.total)} ${T.cur}`)}\n${items.join('\n')}${card}${payAsk(o)}`;
}
async function chasePayments() {
  const s = await getSettings();
  const done = { canceled: 0, asked: 0 };
  if (!Number(s.pay_hours)) return done;
  while (done.canceled < 20) {
    const o = await rpc('shop_cancel_unpaid', {});
    if (!o) break;
    done.canceled++;
    await notifyTeamCanceled(o, s);
    await afterStatus(o, s);
  }
  while (done.asked < 50) {
    const o = await rpc('shop_take_pay_reminder', {});
    if (!o) break;
    const r = await send(o.tg_user_id, payRemindText(o, s), { reply_markup: await receiptKeyboard(o) }, 3);
    if (!r.ok && unreachable(r)) await markBlocked(o.tg_user_id);
    else if (!r.ok) {
      // Telegram did not answer: the next run tries again, and nothing is cancelled without a reminder.
      await db.from('orders').update({ pay_reminded_at: null }).eq('id', o.id);
      break;
    }
    done.asked++;
    await sleep(40);
  }
  return done;
}

async function sendNews(text: string, product: Row | null, chatId: number, lang: string) {
  const l: Lang = lang === 'ru' ? 'ru' : 'uz';
  const T = tx(l);
  const open = product ? await appButton(T.openProduct, chatId, `p_${product.id}`) : await appButton(T.openShop, chatId, 'shop');
  const reply_markup = { inline_keyboard: [[open], [{ text: T.unsub, callback_data: 'unsub' }]] };
  const body = h(text) + (product ? `\n\n<b>${h(pick(product, 'name', l))}</b> · ${fmt(product.price)} ${T.cur}` : '');
  const photo = product ? photosFor(product, product.colors?.[0]?.hex)[0] || product.photos?.[0] : null;
  return photo && /^https:\/\//.test(photo)
    ? await tg('sendPhoto', { chat_id: chatId, photo, caption: body, parse_mode: 'HTML', reply_markup }, 2)
    : await send(chatId, body, { reply_markup }, 2);
}

// Sends the news that is going out, ~20 messages a second, until the time budget ends.
// A lease keeps a second run (the scheduler) from sending at the same time.
async function runBroadcasts(budgetMs = 90000) {
  const until = Date.now() + budgetMs;
  const lease = () => new Date(Date.now() + 150000).toISOString();
  for (;;) {
    const { data: next } = await db.from('broadcasts').select('id').eq('status', 'sending').order('id').limit(1).maybeSingle();
    if (!next) return;
    const { data: bc } = await db.from('broadcasts').update({ lease_until: lease() })
      .eq('id', next.id).eq('status', 'sending').or(`lease_until.is.null,lease_until.lt."${new Date().toISOString()}"`)
      .select('*').maybeSingle();
    if (!bc) return;
    const product = bc.product_id ? (await db.from('products').select('*').eq('id', bc.product_id).maybeSingle()).data : null;
    let { cursor, sent, failed } = bc;
    let finished = false;
    while (Date.now() < until) {
      const batch = await rpc('shop_news_batch', { p: bc.audience ?? {}, p_after: cursor, p_limit: 20 }) as unknown as Row[];
      if (!batch.length) { finished = true; break; }
      for (const c of batch) {
        const r = await sendNews(bc.text, product, c.tg_user_id, c.lang);
        if (r.ok) sent++;
        else {
          failed++;
          if (unreachable(r)) await markBlocked(c.tg_user_id);
        }
        cursor = c.tg_user_id;
        await sleep(45);
      }
      const { data: now } = await db.from('broadcasts').update({ cursor, sent, failed, lease_until: lease() })
        .eq('id', bc.id).select('status').single();
      if (now?.status !== 'sending') return; // stopped by the owner
    }
    await db.from('broadcasts').update({
      cursor, sent, failed, lease_until: null, ...(finished ? { status: 'done', finished_at: new Date().toISOString() } : {}),
    }).eq('id', bc.id).eq('status', 'sending');
    if (!finished) return;
  }
}

// ---------------------------------------------------------------- morning summary for the owners
const variantName = (r: Row, l: Lang) => {
  const [hex, size] = String(r.key).split('|');
  const c = (r.colors ?? []).find((x: Row) => x.hex === hex);
  return [c && pick(c, 'name', l), size].filter(Boolean).join(' ');
};
// Stock rows grouped by product: "• Sweater — Black M: 1, L: 2". Returns the lines and how many rows they show.
function stockLines(rows: Row[], l: Lang, withQty: boolean, maxProducts = 8) {
  const groups = new Map<number, { name: string; parts: string[] }>();
  for (const r of rows ?? []) {
    const g = groups.get(r.id) ?? { name: String(pick(r, 'name', l)), parts: [] as string[] };
    const v = variantName(r, l);
    g.parts.push(withQty ? (v ? `${v}: ${r.n}` : String(r.n)) : v);
    groups.set(r.id, g);
  }
  const shown = [...groups.values()].slice(0, maxProducts);
  return {
    lines: shown.map((g) => {
      const parts = g.parts.filter(Boolean);
      return `• ${h(g.name)}${parts.length ? ` — ${h(parts.join(', '))}` : ''}`;
    }),
    count: shown.reduce((a, g) => a + g.parts.length, 0),
  };
}
export function digestText(d: Row, l: Lang, day: string, low: number) {
  const T = tx(l);
  const out = [T.digestHead(day)];
  const store = Number(d.store_n) || 0; // sold in the shop itself; the average is for orders only
  if (d.orders || store) {
    const live = Number(d.orders) - Number(d.canceled);
    const fromOrders = d.revenue - (Number(d.store_revenue) || 0);
    out.push(d.orders ? T.dOrders(d.orders, d.canceled) : T.dNoOrders);
    out.push(`💰 ${T.dRevenue}: ${fmt(d.revenue)} ${T.cur}${live ? ` · ${T.dAvg} ${fmt(Math.round(fromOrders / live))}` : ''}`);
    if (d.items) out.push(T.dItems(d.items));
    if (store) out.push(T.dStore(store, `${fmt(d.store_revenue)} ${T.cur}`));
    if (d.top?.qty) out.push(T.dTop(h(pick(d.top, 'name', l)), d.top.qty));
  } else out.push(T.dNoOrders);
  if (d.customers) out.push(T.dCustomers(d.customers));
  if (d.waiting) out.push('', T.dWaiting(d.waiting));
  if (!d.low_n && !d.out_n) out.push('', T.dStockOk);
  for (const [rows, total, head, withQty] of [[d.low, d.low_n, T.dLow(low), true], [d.out, d.out_n, T.dOut, false]] as const) {
    if (!total) continue;
    const s = stockLines(rows as Row[], l, withQty);
    out.push('', head, ...s.lines);
    if (Number(total) > s.count) out.push(T.dMore(Number(total) - s.count));
  }
  return out.join('\n');
}
// Yesterday (Tashkent) to the given chats. Returns how many got it.
async function sendDigest(chatIds: number[], l: Lang, low: number) {
  const today = Date.parse(`${deliveryClock().today}T00:00:00+05:00`);
  const d = await rpc('shop_digest', {
    p_since: new Date(today - 86400e3).toISOString(), p_until: new Date(today).toISOString(), p_low: low,
  });
  const day = dmy(new Date(today - 86400e3 + 5 * 3600e3).toISOString().slice(0, 10)).slice(0, 5);
  const T = tx(l);
  const text = digestText(d, l, day, low);
  let n = 0;
  for (const chat_id of chatIds) {
    const buttons = [await appButton(T.dOrdersBtn, chat_id, 'adm')];
    if (d.low_n || d.out_n) buttons.push(await appButton(T.dStockBtn, chat_id, 'adm_stock'));
    const r = await send(chat_id, text, { reply_markup: { inline_keyboard: [buttons] } }, 2);
    if (r.ok) n++;
  }
  return n;
}
// Once a day, at digest_hour or the first run after it. The database lets only one run claim the day.
async function maybeDigest() {
  const s = await getSettings();
  const hour = Number(s.digest_hour) || 0;
  const clock = deliveryClock();
  if (!hour || clock.hour < hour || !ADMIN_IDS.length) return false;
  const { data: claimed, error } = await db.rpc('shop_claim_digest', { p_day: clock.today });
  if (error || !claimed) return false;
  await sendDigest(ADMIN_IDS, s.admin_lang === 'ru' ? 'ru' : 'uz', Number(s.low_stock) || 2);
  return true;
}

// ---------------------------------------------------------------- posts in the channel by a schedule
async function postProduct(p: Row, s: Row): Promise<Row> {
  const langs: Lang[] = s.post_lang === 'both' ? ['uz', 'ru'] : [s.post_lang === 'ru' ? 'ru' : 'uz'];
  const descMax = langs.length > 1 ? 220 : 450;
  const blocks = langs.map((l) => {
    const d = pick(p, 'desc', l);
    return `<b>${h(pick(p, 'name', l))}</b>${d ? `\n${h(d.length > descMax ? d.slice(0, descMax - 1) + '…' : d)}` : ''}`;
  });
  const caption = `${blocks.join('\n\n')}\n\n${productFacts(p, langs[0]).join('\n')}`;
  const btnText = langs.length > 1 ? `${tx('uz').orderBtn} / ${tx('ru').orderBtn.replace('🛒 ', '')}` : tx(langs[0]).orderBtn;
  const reply_markup = { inline_keyboard: [[{ text: btnText, url: await appLink(`p_${p.id}`) }]] };
  return p.photos?.[0]
    ? await tg('sendPhoto', { chat_id: s.channel, photo: p.photos[0], caption, parse_mode: 'HTML', reply_markup })
    : await send(s.channel, caption, { reply_markup });
}
// Why a post did not go out: a short code, or Telegram's own words.
export function postError(r: Row) {
  const text = String(r.description ?? '');
  if (!Number(r.error_code)) return 'lost'; // no answer: the post may be in the channel, so it is not sent again by itself
  return /not enough rights|administrator|not a member|chat not found|kicked|have no rights/i.test(text) ? 'rights' : text.slice(0, 200) || 'error';
}
// Can the bot write in the channel? Asked before a plan is made, so that it does not fail one post after another.
async function checkChannel(s: Row) {
  if (!s.channel) throw new Fail('no_channel');
  const r = await tg('getChatMember', { chat_id: s.channel, user_id: Number(BOT_TOKEN.split(':')[0]) }, 2);
  if (!r.ok && [0, 429, 500, 502, 503, 504].includes(Number(r.error_code ?? 0))) throw new Fail(`telegram: ${r.description ?? 'error'}`);
  if (!r.ok || !['creator', 'administrator', 'member'].includes(r.result?.status) || r.result?.can_post_messages === false) throw new Fail('channel_rights');
}
// One post at a time: the timer comes every 5 minutes, so posts that were held up do not flood the channel.
// The database hands a post out once; a post that Telegram refused for a while waits for the next run, 3 times at most.
async function runPosts() {
  const x = await rpc('shop_take_post', {}) as Row | null;
  if (!x) return false;
  const s = await getSettings();
  const { data: p } = await db.from('products').select('*').eq('id', x.product_id).maybeSingle();
  let error = !s.channel ? 'no_channel' : !p || !p.visible || !(p.track_stock ? variantKeys(p).some((k: string) => Number(p.stock?.[k]) > 0) : p.in_stock) ? 'out' : '';
  if (!error) {
    const r = await postProduct(p!, s);
    if (!r.ok) {
      if ([429, 500, 502, 503, 504].includes(Number(r.error_code)) && x.tries < 3) {
        await db.from('channel_posts').update({ status: 'waiting', taken_at: null }).eq('id', x.id);
        return false;
      }
      error = postError(r);
    }
  }
  await db.from('channel_posts').update(error ? { status: 'failed', error } : { status: 'posted', error: '', posted_at: new Date().toISOString() }).eq('id', x.id);
  if (error) {
    const l: Lang = s.admin_lang === 'ru' ? 'ru' : 'uz';
    const T = tx(l);
    for (const id of ADMIN_IDS) await send(id, T.postFailed(h(pick(p ?? {}, 'name', l) || '—'), h(T.postWhy[error] ?? error)), {}, 2);
  }
  return !error;
}
async function listPosts() {
  const [w, log] = await Promise.all([
    db.from('channel_posts').select('*').in('status', ['waiting', 'posting']).order('due_at').order('id').limit(LIMITS.posts),
    db.from('channel_posts').select('*').in('status', ['posted', 'failed']).order('due_at', { ascending: false }).order('id', { ascending: false }).limit(30),
  ]);
  if (w.error || log.error) throw w.error ?? log.error;
  return { posts: w.data as Row[], log: log.data as Row[] };
}

async function runCron() {
  await rpc('shop_end_sales', {}).catch((e) => console.error('sales', e)); // first: the messages below show prices
  const digest = await maybeDigest().catch((e) => { console.error('digest', e); return false; });
  const pay = await chasePayments().catch((e) => { console.error('payments', e); return null; });
  await runPosts().catch((e) => console.error('posts', e));
  const reminded = await remindCarts();
  // Product views are kept for 90 days.
  await db.from('product_views').delete().lt('day', new Date(Date.now() + 5 * 3600e3 - 90 * 86400e3).toISOString().slice(0, 10));
  await runBroadcasts(90000);
  return { reminded, digest, pay };
}

// ---------------------------------------------------------------- Excel export (a small .xlsx, no libraries)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// A zip archive without compression ("stored"), which is all an .xlsx needs.
export function zipStore(files: [string, string][]): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nb = enc.encode(name);
    const data = enc.encode(text);
    const crc = crc32(data);
    const loc = new Uint8Array(30 + nb.length);
    const v = new DataView(loc.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0800, true);
    v.setUint16(12, 0x21, true); v.setUint32(14, crc, true); v.setUint32(18, data.length, true); v.setUint32(22, data.length, true);
    v.setUint16(26, nb.length, true); loc.set(nb, 30);
    const cen = new Uint8Array(46 + nb.length);
    const w = new DataView(cen.buffer);
    w.setUint32(0, 0x02014b50, true); w.setUint16(4, 20, true); w.setUint16(6, 20, true); w.setUint16(8, 0x0800, true);
    w.setUint16(14, 0x21, true); w.setUint32(16, crc, true); w.setUint32(20, data.length, true); w.setUint32(24, data.length, true);
    w.setUint16(28, nb.length, true); w.setUint32(42, offset, true); cen.set(nb, 46);
    chunks.push(loc, data);
    central.push(cen);
    offset += loc.length + data.length;
  }
  const size = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  const all = [...chunks, ...central, end];
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let at = 0;
  for (const c of all) { out.set(c, at); at += c.length; }
  return out;
}
const xesc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  // deno-lint-ignore no-control-regex
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
// rows[0] is the header (bold, frozen). Numbers in moneyCols get a thousands separator.
export function xlsx(rows: unknown[][], widths: number[], moneyCols: number[], sheet = 'Orders'): Uint8Array<ArrayBuffer> {
  const NS = 'http://schemas.openxmlformats.org';
  const cells = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    if (v === null || v === undefined || v === '') return '';
    const ref = `${colName(ci)}${ri + 1}`;
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${moneyCols.includes(ci) ? ' s="2"' : ''}><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${ri === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${xesc(String(v))}</t></is></c>`;
  }).join('')}</row>`).join('');
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return zipStore([
    ['[Content_Types].xml', `${head}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `${head}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${head}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="${xesc(sheet.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${head}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${head}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((wd, i) => `<col min="${i + 1}" max="${i + 1}" width="${wd}" customWidth="1"/>`).join('')}</cols><sheetData>${cells}</sheetData></worksheet>`],
  ]);
}
const tashkentTime = (iso: string) => {
  const d = new Date(Date.parse(iso) + 5 * 3600e3).toISOString();
  return `${dmy(d.slice(0, 10))} ${d.slice(11, 16)}`;
};
// Orders and the sales made in the shop itself (M1, M2…), in one list by time.
export function ordersXlsx(os: Row[], l: Lang, sales: Row[] = []) {
  const T = tx(l);
  const rows: unknown[][] = [T.xHead];
  const at = (x: Row) => Date.parse(x.created_at);
  for (const o of [...os, ...sales.map((v): Row => ({ ...v, in_store: true }))].sort((a, b) => at(a) - at(b))) {
    if (o.in_store) {
      const meta = [o.color && pick(o.color, 'name', l), o.size].filter(Boolean).join(', ');
      const sum = Number(o.price) * Number(o.qty);
      rows.push([`M${o.id}`, tashkentTime(o.created_at), T.inStore, T.yes, '', '', '', T.store, '', '', '', '', '',
        `${pick(o, 'name', l)}${meta ? ` (${meta})` : ''} × ${o.qty}`, Number(o.qty), sum, 0, '', 0, sum]);
      continue;
    }
    const items = (o.items as Row[]).map((i) => {
      const meta = [i.color && pick(i.color, 'name', l), i.size].filter(Boolean).join(', ');
      return `${pick(i, 'name', l)}${meta ? ` (${meta})` : ''} × ${i.qty}`;
    }).concat(o.gift ? `${T.gift}: ${giftName(o, l)}` : []).join('; ');
    rows.push([
      o.id, tashkentTime(o.created_at), T.st[o.status as keyof typeof T.st] ?? o.status, o.paid ? T.yes : T.no,
      o.customer_name, o.phone, o.tg_username ? `@${o.tg_username}` : String(o.tg_user_id),
      o.delivery === 'pickup' ? T.pickup : T.courier, o.delivery === 'courier' && o.zone ? pick(o.zone, 'name', l) : '',
      o.address, o.delivery_date ? dmy(o.delivery_date) : zoneTerm(o, l), o.delivery_slot,
      T.payShort[o.payment] ?? o.payment, items, (o.items as Row[]).reduce((a, i) => a + Number(i.qty || 0), 0),
      o.subtotal, (o.discount || 0) + (o.look_discount || 0),
      [[o.promo_code, o.promo_name && `(${o.promo_name})`].filter(Boolean).join(' '), ...((o.looks ?? []) as Row[]).map((x) => `${T.look} «${pick(x, 'name', l)}»`)].filter(Boolean).join(', '),
      o.delivery_price, o.total,
      o.courier ? `${o.courier.name} ${o.courier.phone}` : '', o.comment, o.rating ?? '', o.rating_comment || '',
    ]);
  }
  return xlsx(rows, [7, 16, 14, 10, 20, 16, 16, 13, 16, 28, 13, 15, 11, 50, 8, 14, 11, 12, 12, 14, 24, 28, 8, 30], [15, 16, 18, 19],
    l === 'ru' ? 'Заказы' : 'Buyurtmalar');
}
const periodSince = (period: unknown) => {
  const clock = deliveryClock();
  const day = (n: number) => new Date(Date.parse(`${clock.today}T00:00:00+05:00`) - n * 86400 * 1000).toISOString();
  return period === 'today' ? day(0) : period === '7d' ? day(6) : period === '30d' ? day(29) : null;
};
async function notifyBuyerPaid(o: Row) {
  const T = tx(o.lang);
  const r = await send(o.tg_user_id, T.buyerPaid(o.id, `${fmt(o.total)} ${T.cur}`), {}, 3);
  const payment_notice = r.ok ? 'sent' : 'failed';
  await db.from('orders').update({ payment_notice }).eq('id', o.id).eq('paid', true);
  return payment_notice;
}
export function buyerNewText(o: Row, s: Row) {
  const T = tx(o.lang);
  let msg = T.buyerNew(o.id, `${fmt(o.total)} ${T.cur}`);
  if (o.gift) msg += `\n${giftLine(o, o.lang)}`;
  if (o.delivery_date) msg += T.buyerWhen(`${dmy(o.delivery_date)}, ${o.delivery_slot}`, o.delivery === 'pickup');
  else if (zoneTerm(o, o.lang)) msg += T.buyerTerm(`${h(pick(o.zone, 'name', o.lang))} · ${zoneTerm(o, o.lang)}`);
  if (o.payment === 'card' && s.card_number) msg += T.buyerCard(h(s.card_number), h(s.card_owner));
  if (o.payment === 'click' || o.payment === 'payme') msg += T.buyerAgree(o.payment === 'click' ? 'Click' : 'Payme');
  return msg + payAsk(o);
}
async function notifyBuyerNew(o: Row, s: Row) {
  const pay = o.payment === 'card' && s.card_number && !o.paid;
  const kb = pay ? { reply_markup: await receiptKeyboard(o) } : {};
  const r = await send(o.tg_user_id, buyerNewText(o, s), kb, 3);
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

// ---------------------------------------------------------------- payment receipts
// What the file really is, by its first bytes: the name and type sent by the app are not proof.
export function imageType(b: Uint8Array) {
  const at = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && at(1, 'PNG')) return 'image/png';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  return null;
}
export function receiptCaption(o: Row, l: Lang) {
  const T = tx(l);
  return [T.receiptTeam(o.id), `👤 ${whoOf(o)}`, `<b>${T.total}: ${fmt(o.total)} ${T.cur}</b>`, '', T.receiptCheck].join('\n');
}
// The buyer adds a photo of the receipt to their own unpaid order; a new photo replaces the old one.
async function addReceipt(id: number, uid: number, data: string) {
  const { data: o } = await db.from('orders').select('status, paid, receipt_n').eq('id', id).eq('tg_user_id', uid).maybeSingle();
  if (!o) throw new Fail('not_found', 404);
  if (o.status === 'canceled') throw new Fail('closed', 409);
  if (o.paid) throw new Fail('receipt_paid', 409);
  if (o.receipt_n >= LIMITS.receipts) throw new Fail('receipt_limit');
  let bytes = new Uint8Array();
  if (data.length < 6 * 1024 * 1024) {
    try { bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0)); } catch { /* not base64: refused below */ }
  }
  const type = imageType(bytes);
  if (!type || bytes.length > 4 * 1024 * 1024) throw new Fail('image_size');
  const name = `${crypto.randomUUID()}.${type.split('/')[1].replace('jpeg', 'jpg')}`;
  const path = `${id}/${name}`;
  const { error } = await db.storage.from(RECEIPTS).upload(path, bytes, { contentType: type });
  if (error) throw error;
  let r: Row;
  try {
    r = await rpc('shop_set_receipt', { p_id: id, p_user: uid, p_path: path });
  } catch (e) {
    await db.storage.from(RECEIPTS).remove([path]);
    throw e;
  }
  if (r.old) await db.storage.from(RECEIPTS).remove([r.old]);
  later(tellTeamReceipt(r.order, bytes, name, type));
  return { id, receipt_at: r.order.receipt_at };
}
// The photo goes to the team as a reply to the message about this order, with a button that opens it.
async function tellTeamReceipt(o: Row, bytes: Uint8Array<ArrayBuffer>, name: string, type: string) {
  const s = await getSettings();
  const l: Lang = s.admin_lang === 'ru' ? 'ru' : 'uz';
  for (const chat_id of await teamTargets(s)) {
    const m = ((o.admin_msgs ?? []) as Row[]).find((x) => String(x.chat_id) === String(chat_id));
    const r = await tgFile('sendPhoto', {
      chat_id: String(chat_id), caption: receiptCaption(o, l), parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[await appButton(tx(l).openOrder, chat_id, `o_${o.id}`)]] },
      ...(m ? { reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } } : {}),
    }, 'photo', bytes, name, type);
    if (!r.ok) console.error('receipt', r.description);
  }
  await refreshTeamMessages(o, s);
}
async function receiptUrl(path: string | null) {
  if (!path) return null;
  const { data } = await db.storage.from(RECEIPTS).createSignedUrl(path, 900);
  return data?.signedUrl ?? null;
}

// ---------------------------------------------------------------- status changes (bot buttons and mini app)
async function changeStatus(id: number, from: string | null, to: string, courier: Row | null) {
  if (!STATUSES.includes(to)) throw new Fail('bad_status');
  const r = await rpc('shop_set_status', { p_id: id, p_from: from, p_to: to, p_courier: courier });
  return { order: r.changed ? await afterStatus(r.order, await getSettings()) : r.order, changed: !!r.changed };
}
// The status has changed in the database: update the team's messages, tell the buyer, and look at the
// goods that came back (someone may be waiting for them).
async function afterStatus(o: Row, s: Row): Promise<Row> {
  await refreshTeamMessages(o, s);
  const notice = await notifyBuyerStatus(o);
  if (o.status === 'canceled') {
    const back = (o.items as Row[]).filter((i) => i.tracked).map((i) => Number(i.id));
    if (o.gift?.tracked) back.push(Number(o.gift.product_id));
    for (const pid of new Set(back)) later(productChanged(pid));
  }
  return notice ? { ...o, status_notice: notice } : o;
}
// The buyer cancels their own order while nobody has confirmed it (the database checks both).
async function cancelByBuyer(id: number, uid: number) {
  const r = await rpc('shop_cancel_by_buyer', { p_id: id, p_user: uid });
  if (r.changed) {
    const s = await getSettings();
    await notifyTeamCanceled(r.order, s);
    await afterStatus(r.order, s);
  }
  return { id: r.order.id, status: r.order.status };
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

  // A reply to the "rate the order" message is a review of that order.
  // (Checked first: the owner may also be a buyer of their own shop.)
  if (chat.type === 'private' && m.reply_to_message && (text || m.caption)) {
    const { data: rated } = await db.from('orders').select('*').eq('tg_user_id', m.from.id)
      .eq('rating_msg->>message_id', String(m.reply_to_message.message_id)).maybeSingle();
    if (rated) {
      const note = str(text || m.caption, LIMITS.review);
      const { data: o } = await db.from('orders').update({ rating_comment: note }).eq('id', rated.id).select('*').single();
      await tellOwnersRating(o ?? rated, note);
      await send(chat.id, tx(rated.lang).reviewThanks, { reply_parameters: { message_id: m.message_id } });
      return;
    }
  }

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
    await touchCustomer(m.from, l, { blocked: false });
    const shop = shopLabel(s.shop_name || 'Do‘kon');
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
  if (!delivered) return;
  // A photo from a buyer with an unpaid order is probably a receipt: show where to add it to the order.
  let hint = false;
  if (m.photo || m.document) {
    const { count } = await db.from('orders').select('id', { count: 'exact', head: true })
      .eq('tg_user_id', m.from.id).eq('paid', false).neq('payment', 'cash').neq('status', 'canceled');
    hint = !!count;
    // The money may be on its way: these orders are no longer cancelled by themselves, the team checks them.
    const { data: held } = await db.from('orders').update({ pay_hold: true })
      .eq('tg_user_id', m.from.id).not('pay_due', 'is', null).select('*');
    if (held?.length) {
      const ids = held.map((o: Row) => `№${o.id}`).join(', ');
      for (const target of await teamTargets(s)) {
        await send(target, A.teamHeld(ids), {
          reply_markup: { inline_keyboard: await Promise.all(held.slice(0, 3).map(async (o: Row) => [await appButton(`${A.openOrder} №${o.id}`, target, `o_${o.id}`)])) },
        });
      }
      for (const o of held) await refreshTeamMessages(o, s);
    }
  }
  await send(chat.id, hint ? `${T.forwarded}\n\n${T.receiptHint}` : T.forwarded,
    hint ? { reply_markup: { inline_keyboard: [[await appButton(T.addReceipt, chat.id, 'my')]] } } : {});
}

async function onCallback(q: Row) {
  const [kind, id, status, from] = String(q.data ?? '').split(':');
  if (kind === 'rate') {
    const l = q.from.language_code === 'ru' ? 'ru' : 'uz';
    try {
      const o = await rateOrder(Number(id), Number(q.from.id), Number(status));
      return tg('answerCallbackQuery', { callback_query_id: q.id, text: tx(o.lang).rateDone });
    } catch {
      return tg('answerCallbackQuery', { callback_query_id: q.id, text: tx(l).rateAlready, show_alert: true });
    }
  }
  if (kind === 'unsub') {
    await db.from('customers').update({ news: false }).eq('tg_user_id', q.from.id);
    const { data: c } = await db.from('customers').select('lang').eq('tg_user_id', q.from.id).maybeSingle();
    return tg('answerCallbackQuery', { callback_query_id: q.id, text: tx(c?.lang).unsubbed, show_alert: true });
  }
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
  'id, created_at, items, subtotal, delivery_price, total, status, delivery, address, payment, paid, courier, delivery_date, delivery_slot, ' +
  'contact_method, promo_code, discount, rating, rating_comment, zone, receipt_at, canceled_by, pay_due, pay_hold, gift, edited_at, paid_total, looks, look_discount';
const MANAGER_ACTIONS = ['admin.data', 'admin.orders', 'admin.order', 'admin.set_status', 'admin.retry_notice', 'admin.pay_hold', 'admin.edit_order'];

async function onAction(user: Row, age: number, b: Row) {
  const action = String(b.action ?? '');
  const role = await roleOf(user.id);
  if (action === 'me') {
    const c = await touchCustomer(user, b.lang);
    const bot = APP_LINK ? '' : await getBotUsername();
    return { admin: !!role, role, news: c?.news !== false, app_link: APP_LINK || (bot ? `https://t.me/${bot}` : null) };
  }

  // Share a product with a friend: a prepared message (photo, price, a button that opens the product)
  // that the mini app hands to Telegram's chat picker (WebApp.shareMessage). link is for older apps.
  if (action === 'share') {
    const { data: p } = await db.from('products').select('*').eq('id', Number(b.id)).maybeSingle();
    if (!p || !p.visible) throw new Fail('not_found', 404);
    const l: Lang = b.lang === 'ru' ? 'ru' : 'uz';
    const s = await getSettings();
    const link = await appLink(`p_${p.id}`);
    const caption = shareCaption(p, l, s.shop_name || '');
    const reply_markup = { inline_keyboard: [[{ text: tx(l).openProduct, url: link }]] };
    const id = `p${p.id}-${Date.now().toString(36)}`;
    const photo = String(p.photos?.[0] ?? '');
    const result = /^https:\/\/.+\.jpe?g(\?.*)?$/i.test(photo) // an inline photo must be a JPEG
      ? { type: 'photo', id, photo_url: photo, thumbnail_url: photo, caption, parse_mode: 'HTML', reply_markup }
      : {
        type: 'article', id, title: pick(p, 'name', l), description: `${fmt(p.price)} ${tx(l).cur}`, reply_markup,
        input_message_content: { message_text: caption, parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
      };
    const r = await tg('savePreparedInlineMessage', {
      user_id: user.id, result, allow_user_chats: true, allow_group_chats: true, allow_channel_chats: true,
    });
    if (!r.ok) console.error('share', r.description);
    return { prepared: r.ok ? r.result.id : null, link };
  }

  // The cart is kept on the server only to remind about it later.
  if (action === 'cart') {
    const items = cleanCart(b.items);
    await touchCustomer(user, b.lang, { cart: items, cart_at: items.length ? new Date().toISOString() : null });
    return { ok: true };
  }

  // Favourites: kept to tell the buyer when one of them gets cheaper.
  if (action === 'favs') {
    const ids = cleanFavs(b.ids);
    await touchCustomer(user, b.lang);
    await rpc('shop_set_favs', { p_user: user.id, p_ids: ids });
    return { ok: true, count: ids.length };
  }

  if (action === 'news') {
    await touchCustomer(user, b.lang, b.on === true ? { news: true, blocked: false } : { news: false });
    return { news: b.on === true };
  }

  // "Tell me when it is back" for one variant that is sold out now.
  if (action === 'wait_stock') {
    const id = Number(b.id);
    const key = String(b.key ?? '');
    const { data: p } = await db.from('products').select('*').eq('id', id).maybeSingle();
    if (!p || !p.visible) throw new Fail('unavailable');
    const keys = p.track_stock ? variantKeys(p) : ['|'];
    if (!keys.includes(key)) throw new Fail('stale', 409);
    const [hex, size] = key.split('|');
    if (p.track_stock ? variantQty(p, hex || null, size || null) > 0 : p.in_stock) throw new Fail('in_stock', 409);
    const { count } = await db.from('stock_waits').select('product_id', { count: 'exact', head: true }).eq('tg_user_id', user.id);
    if ((count ?? 0) >= LIMITS.waits) throw new Fail('limit');
    const { error } = await db.from('stock_waits')
      .upsert({ product_id: id, vkey: key, tg_user_id: user.id, lang: b.lang === 'ru' ? 'ru' : 'uz' });
    if (error) throw error;
    return { ok: true };
  }

  // Check a promo code in the checkout. The order checks it again in the database.
  if (action === 'promo') {
    const code = cleanCode(b.code);
    if (!PROMO_RE.test(code)) throw new Fail('promo');
    const { data: pr } = await db.from('promos').select('*').eq('code', code).maybeSingle();
    const why = promoProblem(pr, Math.max(0, Math.floor(Number(b.subtotal)) || 0));
    if (!pr || why === 'promo') throw new Fail('promo');
    if (pr.once_per_user) {
      const { count } = await db.from('orders').select('id', { count: 'exact', head: true })
        .eq('tg_user_id', user.id).eq('promo_code', code).neq('status', 'canceled');
      if (count) throw new Fail('promo_used');
    }
    return { promo: { code: pr.code, kind: pr.kind, value: pr.value, min_total: pr.min_total, active: true }, problem: why || null };
  }

  if (action === 'rate') {
    const o = await rateOrder(Number(b.id), user.id, Math.floor(Number(b.rating)), String(b.comment ?? ''));
    return { rating: o.rating, rating_comment: o.rating_comment };
  }

  if (action === 'order') {
    if (!role) {
      // Flood protection: at most 5 orders per 10 minutes; at most 3 unprocessed orders (checked by the database).
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { count } = await db.from('orders').select('id', { count: 'exact', head: true })
        .eq('tg_user_id', user.id).gte('created_at', since);
      if ((count ?? 0) >= 5) throw new Fail('too_many', 429);
    }
    await rpc('shop_end_sales', {});
    const s = await getSettings();
    const ids = [...new Set(((b.items ?? []) as Row[]).map((i) => Number(i?.id)).filter(Boolean))].slice(0, LIMITS.lines);
    const giftIds = giftsOf(s).map((g) => Number(g.product_id)).filter(Boolean);
    const { data: products, error: pe } = await db.from('products').select('*').in('id', ids.length ? [...new Set([...ids, ...giftIds])] : [0]);
    if (pe) throw pe;
    const code = cleanCode(b.customer?.promo);
    const promo = code ? (await db.from('promos').select('*').eq('code', code).maybeSingle()).data : null;
    const o = buildOrder(products ?? [], s, b, deliveryClock(), promo);
    const r = await rpc('shop_place_order', {
      o: { ...o, tg_user_id: user.id, tg_username: user.username ?? null, open_limit: role ? 0 : LIMITS.openOrders },
    });
    const saved = r.order as Row;
    if (r.duplicate) return { id: saved.id, total: saved.total, pay_due: saved.pay_due, gift: saved.gift };
    await touchCustomer(user, saved.lang, { cart: [], cart_at: null, blocked: false });
    await notifyTeamNew(saved, s);
    await sendStockAlerts(r.stock ?? [], products ?? [], s);
    await notifyBuyerNew(saved, s);
    return { id: saved.id, total: saved.total, pay_due: saved.pay_due, gift: saved.gift };
  }

  if (action === 'my_orders') {
    const { data, error } = await db.from('orders').select(ORDER_FIELDS_BUYER)
      .eq('tg_user_id', user.id).order('id', { ascending: false }).limit(50);
    if (error) throw error;
    return { orders: data };
  }

  if (action === 'cancel') return await cancelByBuyer(Math.floor(Number(b.id)) || 0, user.id);
  if (action === 'receipt') return await addReceipt(Math.floor(Number(b.id)) || 0, user.id, String(b.data ?? ''));

  // Products the buyer opened or put in the cart, for the owner's report. The team's own visits do not count.
  if (action === 'seen') {
    const views = cleanFavs(b.views);
    const carts = cleanFavs(b.carts);
    if (role || !(views.length + carts.length)) return { counted: 0 };
    return { counted: await rpc('shop_add_views', { p_user: user.id, p_views: views, p_carts: carts }) };
  }

  if (!action.startsWith('admin.')) throw new Fail('unknown_action');
  if (!role) throw new Fail('forbidden', 403);
  if (age > ADMIN_SESSION) throw new Fail('auth', 401);
  if (role !== 'owner' && !MANAGER_ACTIONS.includes(action)) throw new Fail('forbidden', 403);

  switch (action) {
    case 'admin.data': {
      if (role === 'owner') await rpc('shop_end_sales', {});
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
      // The terms of its promo code: the change screen counts the discount again.
      const promo = data.promo_code ? (await db.from('promos').select('code, kind, value, min_total').eq('code', data.promo_code).maybeSingle()).data : null;
      return { order: { ...data, receipt_url: await receiptUrl(data.receipt) }, promo };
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
      if (b.kind === 'edit') {
        if (!o.edited_at || o.status === 'canceled') throw new Fail('stale', 409);
        return { notice: await notifyBuyerEdited(o) };
      }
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
        .update({ paid, paid_at: paid ? new Date().toISOString() : null, payment_notice: null, paid_total: null })
        .eq('id', Number(b.id)).eq('paid', !paid).neq('status', paid ? 'canceled' : '_')
        .select('*').maybeSingle();
      if (error) throw error;
      if (!o) throw new Fail('stale', 409);
      await refreshTeamMessages(o, await getSettings());
      if (paid) o.payment_notice = await notifyBuyerPaid(o);
      return { order: o };
    }
    // The order was changed after the payment, and the difference is settled: taken from the buyer or given back.
    case 'admin.settle': {
      const { data: o, error } = await db.from('orders').update({ paid_total: null })
        .eq('id', Number(b.id)).eq('paid', true).eq('total', Number(b.total)).not('paid_total', 'is', null).select('*').maybeSingle();
      if (error) throw error;
      if (!o) throw new Fail('stale', 409);
      await refreshTeamMessages(o, await getSettings());
      return { order: o };
    }
    // Another size, one thing more or less, another address — on the buyer's word. rev and total are what the person
    // saw: if they do not match, nothing is changed.
    case 'admin.edit_order': {
      const { data: o } = await db.from('orders').select('*').eq('id', Number(b.id)).maybeSingle();
      if (!o) throw new Fail('not_found', 404);
      if (['done', 'canceled'].includes(o.status)) throw new Fail('closed', 409);
      if (o.rev !== Number(b.rev)) throw new Fail('stale', 409);
      const s = await getSettings();
      const ids = [...new Set([...(Array.isArray(b.items) ? b.items : []).map((i: Row) => Number(i.id)), ...(o.items as Row[]).map((i) => Number(i.id)),
        Number(o.gift?.product_id), ...((s.gifts ?? []) as Row[]).map((g) => Number(g.product_id))].filter(Boolean))].slice(0, 200);
      const [{ data: products, error: pe }, { data: promo }] = await Promise.all([
        db.from('products').select('*').in('id', ids),
        o.promo_code ? db.from('promos').select('*').eq('code', o.promo_code).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      if (pe) throw pe;
      const next = editOrder(o, products ?? [], s, b, promo);
      if (next.total !== Number(b.total)) throw new Fail('stale', 409);
      const changes = orderChanges(o, next);
      if (!changes.length) return { order: o, changed: false };
      const r = await rpc('shop_edit_order', { p_id: o.id, p_rev: o.rev, p: next });
      const moves = (r.stock ?? []) as Row[];
      await sendStockAlerts(moves, products ?? [], s);
      for (const pid of new Set(moves.filter((m) => m.after > m.before).map((m) => Number(m.id)))) later(productChanged(pid));
      return { order: await afterEdit(r.order, r.was, changes, s, user.id), changed: true };
    }
    // "Do not cancel this order by yourself", and back: then the buyer gets the whole time to pay again.
    case 'admin.pay_hold': {
      const pay_hold = b.on === true;
      const { data: o, error } = await db.from('orders').update({ pay_hold })
        .eq('id', Number(b.id)).eq('pay_hold', !pay_hold).eq('paid', false).in('status', ['new', 'accepted'])
        .select('*').maybeSingle();
      if (error) throw error;
      if (!o) throw new Fail('stale', 409);
      await refreshTeamMessages(o, await getSettings());
      return { order: o };
    }
    case 'admin.restock': {
      const r = await rpc('shop_restock', { p_id: Number(b.id), p_key: String(b.key ?? ''), p_amount: Math.floor(Number(b.amount)) });
      later(productChanged(Number(b.id)));
      return r;
    }
    // Sold in the shop itself: the pieces leave the stock and the sale goes to the report.
    case 'admin.store_sale': {
      const nonce = String(b.nonce ?? '');
      if (!/^[\w-]{8,64}$/.test(nonce)) throw new Fail('stale', 409);
      const key = String(b.key ?? '|');
      const qty = Math.floor(Number(b.qty));
      const price = Math.round(Number(b.price));
      if (!(qty >= 1 && qty <= 999)) throw new Fail('bad_amount');
      if (!(price >= 1 && price <= 1e9)) throw new Fail('bad_price');
      const r = await rpc('shop_store_sale', { s: { id: Number(b.id), key, qty, price, nonce, sold_by: user.id } });
      if (!r.duplicate && r.sale.took_stock) {
        await sendStockAlerts([{ id: r.product.id, key, before: r.before, after: r.after }], [r.product], await getSettings());
      }
      return { sale: r.sale, product: r.product };
    }
    case 'admin.store_undo': {
      const r = await rpc('shop_store_undo', { p_id: Number(b.id) });
      if (r.returned) later(productChanged(Number(r.sale.product_id)));
      return { sale: r.sale, product: r.product ?? null };
    }
    case 'admin.save_product': {
      const p = cleanProduct(b.product ?? {});
      // An editor opened before v11 does not know these fields: keep what is saved.
      for (const k of ['fit', 'model_photos']) if (b.product?.[k] === undefined) delete p[k];
      // An editor opened before the sale ended must not bring the lower price back for good.
      if (p.sale_until && p.sale_until < deliveryClock().today) throw new Fail('sale_date');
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
      if (id) later(productChanged(saved.id));
      return { product: saved };
    }
    case 'admin.delete_product': {
      const { data } = await db.from('products').delete().eq('id', Number(b.id)).select('photos').maybeSingle();
      await removePhotos((data?.photos ?? []) as string[]);
      return { ok: true };
    }
    // One action for the products that are marked in the list.
    case 'admin.bulk_products': {
      const ids = [...new Set(((Array.isArray(b.ids) ? b.ids : []) as unknown[]).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
      if (!ids.length || ids.length > LIMITS.bulk) throw new Fail('bad_op');
      const op = String(b.op);
      const until = op === 'sale' ? cleanDay(b.until) : null;
      if (until && until < deliveryClock().today) throw new Fail('sale_date');
      const rows = await rpc('shop_bulk', { p_ids: ids, p_op: op, p_pct: op === 'sale' ? Math.round(Number(b.pct)) || 0 : null, p_until: until }) as unknown as Row[];
      if (op === 'delete') {
        await removePhotos(rows.flatMap((p) => (p.photos ?? []) as string[]));
        return { deleted: rows.map((p) => p.id) };
      }
      if (op === 'show' || op === 'sale') {
        later((async () => { for (const p of rows) await productChanged(p.id); })());
      }
      return { products: rows };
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
      const was = await getSettings();
      const { error } = await db.from('shop_settings').upsert({ id: 1, data });
      if (error) throw error;
      const photosOf = (s: Row) => [...((s.looks ?? []) as Row[]).map((x) => String(x.photo ?? '')), ...((s.showroom?.photos ?? []) as string[])].filter(Boolean);
      const kept = photosOf(data);
      await removePhotos(photosOf(was).filter((u) => !kept.includes(u)));
      // Switched off: orders that were waiting are not cancelled later, when it is switched on again.
      if (!data.pay_hours) {
        const { error: pe } = await db.from('orders').update({ pay_due: null, pay_remind_at: null, pay_reminded_at: null }).not('pay_due', 'is', null);
        if (pe) throw pe;
      }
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
      const p_since = periodSince(b.period);
      const p_team = [...ADMIN_IDS.map(Number), ...(await managerIds())];
      const [report, views, promos] = await Promise.all([
        rpc('shop_report', { p_since }), rpc('shop_view_stats', { p_since, p_team }), rpc('shop_promo_report', { p_since }),
      ]);
      return { report, views, promos };
    }
    case 'admin.export': {
      const l: Lang = b.lang === 'ru' ? 'ru' : 'uz';
      const period = ['today', '7d', '30d'].includes(b.period) ? b.period : 'all';
      const since = periodSince(period);
      let q = db.from('orders').select('*').order('id').limit(5000);
      if (since) q = q.gte('created_at', since);
      let sq = db.from('store_sales').select('*').is('canceled_at', null).order('id').limit(5000);
      if (since) sq = sq.gte('created_at', since);
      const [{ data: os, error }, { data: sales, error: se }] = await Promise.all([q, sq]);
      if (error || se) throw error ?? se;
      const T = tx(l);
      const name = `${l === 'ru' ? 'zakazy' : 'buyurtmalar'}-${deliveryClock().today}.xlsx`;
      const r = await tgFile('sendDocument', { chat_id: String(user.id), caption: T.exportCaption((os ?? []).length, (sales ?? []).length, T.periods[period]) },
        'document', ordersXlsx(os ?? [], l, sales ?? []), name, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      if (!r.ok) throw new Fail('export_send');
      return { count: (os ?? []).length + (sales ?? []).length };
    }
    case 'admin.digest': {
      const s = await getSettings();
      const n = await sendDigest([user.id], b.lang === 'ru' ? 'ru' : 'uz', Number(s.low_stock) || 2);
      if (!n) throw new Fail('digest_send');
      return { ok: true };
    }
    case 'admin.marketing': {
      const [promos, news, waits, carts, promo_stats, groups, posts] = await Promise.all([
        db.from('promos').select('*').order('created_at', { ascending: false }),
        db.from('broadcasts').select('*').order('id', { ascending: false }).limit(10),
        db.from('stock_waits').select('product_id', { count: 'exact', head: true }),
        db.from('customers').select('tg_user_id', { count: 'exact', head: true }).not('cart_at', 'is', null),
        rpc('shop_promo_report', { p_since: null }),
        rpc('shop_news_groups', { p_days: IDLE_DAYS }),
        db.from('channel_posts').select('due_at', { count: 'exact' }).eq('status', 'waiting').order('due_at').limit(1),
      ]);
      if (promos.error) throw promos.error;
      return {
        promos: promos.data, broadcasts: news.data ?? [], subscribers: groups.all ?? 0, groups, waits: waits.count ?? 0, carts: carts.count ?? 0, promo_stats,
        posts: { n: posts.count ?? 0, next: posts.data?.[0]?.due_at ?? null },
      };
    }
    case 'admin.save_promo': {
      const pr = cleanPromo(b.promo ?? {});
      if (!PROMO_RE.test(pr.code)) throw new Fail('promo_code');
      if (!pr.value) throw new Fail('promo_value');
      if (b.fresh) {
        const { data: ex } = await db.from('promos').select('code').eq('code', pr.code).maybeSingle();
        if (ex) throw new Fail('promo_exists');
      }
      const { data, error } = await db.from('promos').upsert(pr, { onConflict: 'code' }).select('*').single();
      if (error) throw error;
      return { promo: data };
    }
    // Many codes at once, each works for one order: for a blogger, for regular buyers.
    case 'admin.promo_batch': {
      const pr = cleanPromo({ ...(b.promo ?? {}), max_uses: 1, once_per_user: true, active: true });
      if (!pr.value) throw new Fail('promo_value');
      const n = int(b.count);
      if (n < 1 || n > LIMITS.promoBatch) throw new Fail('batch_count');
      // The marketing screen reads all codes at once, and the database gives at most 1000 rows.
      const { count, error: ce } = await db.from('promos').select('code', { count: 'exact', head: true });
      if (ce) throw ce;
      if ((count ?? 0) + n > LIMITS.promos) throw new Fail('promo_limit');
      const s = await getSettings();
      const batch = crypto.randomUUID(), batch_name = str(b.name, 40);
      for (let i = 0; ; i++) {
        const { data, error } = await db.from('promos')
          .insert(newCodes(s.shop_name, n).map((code) => ({ ...pr, code, batch, batch_name }))).select('*');
        if (!error) return { promos: data };
        if (error.code !== '23505' || i >= 2) throw error; // a code that already exists: make the set again
      }
    }
    case 'admin.delete_batch': {
      const batch = str(b.batch, 40);
      if (!batch) throw new Fail('not_found', 404);
      const { error } = await db.from('promos').delete().eq('batch', batch);
      if (error) throw error;
      return { ok: true };
    }
    case 'admin.delete_promo': {
      const { error } = await db.from('promos').delete().eq('code', cleanCode(b.code));
      if (error) throw error;
      return { ok: true };
    }
    case 'admin.broadcast': {
      const text = str(b.text, LIMITS.news);
      if (text.length < 2) throw new Fail('news_text');
      const pid = Number(b.product_id) || null;
      const product = pid ? (await db.from('products').select('*').eq('id', pid).maybeSingle()).data : null;
      if (pid && !product) throw new Fail('not_found', 404);
      if (b.test) {
        const r = await sendNews(text, product, user.id, b.lang);
        if (!r.ok) throw new Fail('news_test');
        return { test: true };
      }
      const { count: busy } = await db.from('broadcasts').select('id', { count: 'exact', head: true }).eq('status', 'sending');
      if (busy) throw new Fail('news_busy');
      const audience = cleanAudience(b.audience);
      if (!audience) throw new Fail('bad_audience');
      // Nobody likes a shop that writes all day: 4 a day, and not more than 2 of them to everyone.
      const { data: recent } = await db.from('broadcasts').select('audience').gte('created_at', new Date(Date.now() - 24 * 3600e3).toISOString());
      const toAll = (recent ?? []).filter((x: Row) => (x.audience?.kind ?? 'all') === 'all').length;
      if ((recent ?? []).length >= 4 || (audience.kind === 'all' && toAll >= 2)) throw new Fail('news_limit');
      const total = Number(await rpc('shop_news_count', { p: audience })) || 0;
      if (!total) throw new Fail('news_empty');
      const { data: bc, error } = await db.from('broadcasts')
        .insert({ text, product_id: pid, created_by: user.id, total, audience }).select('*').single();
      if (error) throw error;
      later(runBroadcasts(100000));
      return { broadcast: bc };
    }
    case 'admin.broadcast_stop': {
      const { data } = await db.from('broadcasts').update({ status: 'stopped', finished_at: new Date().toISOString(), lease_until: null })
        .eq('id', Number(b.id)).eq('status', 'sending').select('*').maybeSingle();
      if (!data) throw new Fail('stale', 409);
      return { broadcast: data };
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
      const r = await postProduct(p, s);
      if (!r.ok) throw new Fail(postError(r) === 'rights' ? 'channel_rights' : `telegram: ${r.description ?? 'error'}`);
      return { ok: true };
    }
    // Posts by a schedule: `ids` in this order, from the day `start`, at the chosen times.
    case 'admin.posts': return await listPosts();
    case 'admin.plan_posts': {
      await checkChannel(await getSettings());
      const ids = [...new Set(((Array.isArray(b.ids) ? b.ids : []) as unknown[]).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
      const { data: found, error: fe } = await db.from('products').select('id').in('id', ids.length ? ids : [0]).eq('visible', true);
      if (fe) throw fe;
      const list = ids.filter((id) => (found ?? []).some((p: Row) => Number(p.id) === id));
      const { posts } = await listPosts();
      if (!list.length) throw new Fail('not_found', 404);
      if (posts.length + list.length > LIMITS.posts) throw new Fail('post_limit');
      const start = cleanDay(b.start);
      const due = start && start >= deliveryClock().today ? planPosts(list.length, start, b.times, posts.map((x) => String(x.due_at))) : [];
      if (due.length < list.length) throw new Fail('post_plan');
      const { error } = await db.from('channel_posts').insert(list.map((product_id, i) => ({ product_id, due_at: due[i], created_by: user.id })));
      if (error) throw error;
      return { ...(await listPosts()), added: list.length };
    }
    // Take posts out of the plan (all of them, or one), or clear a failed one from the list.
    case 'admin.drop_posts': {
      const q = db.from('channel_posts').delete();
      const { error } = b.all === true ? await q.eq('status', 'waiting') : await q.eq('id', Number(b.id)).in('status', ['waiting', 'failed']);
      if (error) throw error;
      return await listPosts();
    }
    case 'admin.post_again': {
      await checkChannel(await getSettings());
      const { data, error } = await db.from('channel_posts').update({ status: 'waiting', error: '', tries: 0, taken_at: null, due_at: new Date().toISOString() })
        .eq('id', Number(b.id)).eq('status', 'failed').select('id').maybeSingle();
      if (error) throw error;
      if (!data) throw new Fail('stale', 409);
      later(runPosts());
      return await listPosts();
    }
    case 'admin.post_shop': {
      const s = await getSettings();
      if (!s.channel) throw new Fail('no_channel');
      const langs: Lang[] = s.post_lang === 'both' ? ['uz', 'ru'] : [s.post_lang === 'ru' ? 'ru' : 'uz'];
      const text = langs.map((l) => tx(l).shopPost(shopLabel(s.shop_name || 'Do‘kon'), h(l === 'ru' ? s.tagline_ru : s.tagline_uz))).join('\n\n');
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
    if (body.action === 'cron') {
      const { data } = await db.from('shop_kv').select('value').eq('key', 'cron_key').maybeSingle();
      if (!data?.value || !safeEqual(String(body.key ?? ''), String(data.value))) return json({ error: 'auth' }, 401);
      later(runCron());
      return json({ ok: true });
    }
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
