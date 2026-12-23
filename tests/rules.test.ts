// The storefront (js/shared.js) and the server (Edge Function) must apply the same rules.
// Run: deno test -A tests/
import { assert, assertEquals, assertThrows } from 'jsr:@std/assert@1';
import * as web from '../js/shared.js';

Deno.env.set('SHOP_TEST', '1');
Deno.env.set('TELEGRAM_BOT_TOKEN', '123456:TEST_TOKEN_abcdefghijklmnopqrstuvwxyz');
const srv = await import('../supabase/functions/shop/index.ts');

const sides = [['shared.js', web], ['server', srv]] as const;
// deno-lint-ignore no-explicit-any
type Any = any;

const shirt = {
  id: 1, visible: true, in_stock: true, track_stock: true, price: 100000, name_uz: 'Ko‘ylak', name_ru: 'Рубашка',
  sizes: ['M', 'L'],
  colors: [
    { hex: '#111111', name_uz: 'Qora', name_ru: 'Чёрный', photos: ['https://x/b1.jpg', 'https://x/b2.jpg'] },
    { hex: '#eeeeee', name_uz: 'Oq', name_ru: 'Белый', photos: [] },
  ],
  photos: ['https://x/b1.jpg', 'https://x/b2.jpg', 'https://x/w.jpg'],
  stock: { '#111111|M': 2, '#111111|L': 0, '#eeeeee|M': 0, '#eeeeee|L': 0 },
};
const bag = { id: 2, visible: true, in_stock: true, track_stock: false, price: 50000, name_uz: 'Sumka', name_ru: 'Сумка', sizes: [], colors: [], photos: [], stock: {} };
const settings = { delivery_price: 30000, free_from: 500000, pickup_address: 'Chilonzor', card_number: '8600', pay_click: true, pay_payme: false };
const clock = { today: '2026-12-22', tomorrow: '2026-12-23', last: '2027-01-21', hour: 15 };
const body = (over: Any = {}, customer: Any = {}) => ({
  lang: 'ru', nonce: 'abcdef12-3456', items: [{ id: 1, size: 'M', color: '#111111', qty: 2 }, { id: 2, qty: 1 }],
  customer: { name: ' Ali ', phone: '90 123 45 67', delivery: 'courier', address: 'Tashkent, Amir Temur 1', payment: 'click',
    date: '2026-12-23', slot: '10:00 – 14:00', contact: 'telegram', location: { lat: 41.3111119, lon: 69.2797779 }, ...customer },
  ...over,
});
const code = (fn: () => unknown) => {
  try { fn(); } catch (e) { return (e as Error).message; }
  return 'ok';
};

Deno.test('the same order comes out of both sides', () => {
  const [a, b] = sides.map(([, m]) => (m as Any).buildOrder([shirt, bag], settings, body(), clock));
  assertEquals(a, b);
  assertEquals(a.phone, '+998901234567');
  assertEquals(a.customer_name, 'Ali');
  assertEquals(a.items[0].key, '#111111|M');
  assertEquals(a.items[0].tracked, true);
  assertEquals(a.items[0].photo, 'https://x/b1.jpg');
  assertEquals(a.items[1].key, '|');
  assertEquals(a.items[1].tracked, false);
  assertEquals([a.subtotal, a.delivery_price, a.total], [250000, 30000, 280000]);
  assertEquals(a.payment, 'click');
  assertEquals(a.contact_method, 'telegram');
  assertEquals(a.location, { lat: 41.311112, lon: 69.279778 });
  assertEquals(a.nonce, 'abcdef12-3456');
});

Deno.test('both sides refuse the same bad orders', () => {
  const cases: [Any, string][] = [
    [body({ items: [] }), 'empty'],
    [body({ items: [{ id: 1, size: 'L', color: '#111111', qty: 1 }] }), 'unavailable'], // sold out
    [body({ items: [{ id: 1, size: 'M', color: '#111111', qty: 3 }] }), 'unavailable'], // only 2 left
    [body({ items: [{ id: 1, size: 'M', color: '#123456', qty: 1 }] }), 'unavailable'], // no such colour
    [body({ items: [{ id: 1, size: 'M', color: '#111111', qty: 1 }, { id: 1, size: 'M', color: '#111111', qty: 1 }] }), 'unavailable'],
    [body({ items: [{ id: 2, qty: 100 }] }), 'limit'],
    [body({ items: Array.from({ length: 51 }, () => ({ id: 2, qty: 1 })) }), 'limit'],
    [body({}, { name: '  ' }), 'name'],
    [body({}, { phone: '12345' }), 'phone'],
    [body({}, { phone: '+998 90 123 45' }), 'phone'],
    [body({}, { address: '', location: null }), 'address'],
    [body({}, { date: '2026-12-22', slot: '10:00 – 14:00' }), 'slot'], // today's morning slot is over at 15:00
    [body({}, { date: '2026-12-21' }), 'slot'],
    [body({}, { date: '2027-02-01' }), 'slot'], // more than 30 days ahead
    [body({}, { slot: '09:00 – 10:00' }), 'slot'],
  ];
  for (const [b, want] of cases) {
    for (const [name, m] of sides) assertEquals(code(() => (m as Any).buildOrder([shirt, bag], settings, b, clock)), want, `${name}: ${want}`);
  }
});

Deno.test('fallbacks: payment, pickup, location instead of address, bad nonce', () => {
  for (const [, m] of sides) {
    const M = m as Any;
    assertEquals(M.buildOrder([shirt, bag], settings, body({}, { payment: 'payme' }), clock).payment, 'cash'); // Payme is off
    assertEquals(M.buildOrder([shirt, bag], { ...settings, card_number: '' }, body({}, { payment: 'card' }), clock).payment, 'cash');
    const p = M.buildOrder([shirt, bag], settings, body({}, { delivery: 'pickup', address: 'x' }), clock);
    assertEquals([p.delivery, p.address, p.delivery_price], ['pickup', '', 0]);
    assertEquals(M.buildOrder([shirt, bag], settings, body({}, { address: '' }), clock).address, '');
    assertEquals(M.buildOrder([shirt, bag], settings, body({ nonce: 'x y' }), clock).nonce, null);
    assertEquals(M.buildOrder([shirt, bag], settings, body({}, { date: '2026-12-22', slot: '14:00 – 20:00' }), clock).delivery_slot, '14:00 – 20:00');
  }
});

Deno.test('phones and couriers', () => {
  const phones: [string, string][] = [
    ['901234567', '+998901234567'], ['+998 (90) 123-45-67', '+998901234567'], ['998901234567', '+998901234567'],
    ['+7 916 123 45 67', '+79161234567'], ['+99890123456', ''], ['12345', ''], ['', ''], ['+0123456789', ''],
  ];
  for (const [, m] of sides) {
    for (const [inp, out] of phones) assertEquals((m as Any).normalizePhone(inp), out, inp);
    assertEquals((m as Any).cleanCourier({ name: ' Aziz  Karimov ', phone: '90 000 00 00' }), { name: 'Aziz Karimov', phone: '+998900000000' });
    assertEquals((m as Any).cleanCourier({ name: '123', phone: '900000000' }), null);
    assertEquals((m as Any).cleanCourier({ name: 'Aziz', phone: '1' }), null);
  }
});

Deno.test('product cleaning keeps stock only for real variants and colour photos from the product', () => {
  const input = {
    ...shirt, track_stock: true, price: '120 000', old_price: '100000', photos: [...shirt.photos, 'http://insecure/x.jpg'],
    colors: [...shirt.colors, { hex: '#111111', name_uz: 'dup' }, { hex: 'red' }],
    stock: { '#111111|M': 5, '#111111|L': -3, '#eeeeee|M': 2.7, '#eeeeee|XXL': 9, 'junk': 1 },
  };
  const [a, b] = sides.map(([, m]) => (m as Any).cleanProduct(input));
  assertEquals(a, b);
  assertEquals(a.price, 120000);
  assertEquals(a.old_price, null); // not higher than the price
  assertEquals(a.colors.length, 2);
  assertEquals(a.photos.length, 3);
  assertEquals(a.stock, { '#111111|M': 5, '#111111|L': 0, '#eeeeee|M': 2, '#eeeeee|L': 0 });
  assertEquals(sides.map(([, m]) => (m as Any).cleanProduct({ ...input, track_stock: false }).stock), [{}, {}]);
});

Deno.test('variant availability and photos', () => {
  assertEquals(web.sizesFor(shirt, '#111111'), ['M']);
  assertEquals(web.colorsFor(shirt).map((c: Any) => c.hex), ['#111111']);
  assertEquals(web.totalStock(shirt), 2);
  assertEquals(web.variantQty(bag, '', ''), Infinity);
  assertEquals(web.variantQty({ ...bag, in_stock: false }, '', ''), 0);
  for (const [, m] of sides) {
    assertEquals((m as Any).photosFor(shirt, '#111111'), ['https://x/b1.jpg', 'https://x/b2.jpg']);
    assertEquals((m as Any).photosFor(shirt, '#eeeeee'), shirt.photos);
    const old = { colors: [{ hex: '#1' }, { hex: '#2' }], photos: ['a', 'b'] };
    assertEquals((m as Any).photosFor(old, '#2'), ['b']);
  }
});

Deno.test('low-stock warnings: 3+ → 1–2 and → 0, once', () => {
  const moves = [
    { before: 5, after: 2 }, { before: 3, after: 1 }, { before: 2, after: 1 }, { before: 1, after: 0 },
    { before: 4, after: 3 }, { before: 0, after: 0 }, { before: 9, after: 0 },
  ];
  for (const [, m] of sides) {
    assertEquals((m as Any).stockAlerts(moves), [moves[0], moves[1], moves[3], moves[6]]);
  }
});

Deno.test('Tashkent delivery clock and slots', () => {
  for (const [, m] of sides) {
    const M = m as Any;
    const c = M.deliveryClock(Date.parse('2026-12-22T14:30:00Z')); // 19:30 in Tashkent
    assertEquals([c.today, c.tomorrow, c.hour], ['2026-12-22', '2026-12-23', 19]);
    assert(M.slotOpen('2026-12-22', '14:00 – 20:00', c));
    assert(!M.slotOpen('2026-12-22', '10:00 – 14:00', c));
    const late = M.deliveryClock(Date.parse('2026-12-22T15:30:00Z')); // 20:30 → today is over
    assert(!M.slotOpen('2026-12-22', '14:00 – 20:00', late));
    assertEquals(late.today, '2026-12-22');
  }
  assertEquals(web.firstDate({ today: 'T', tomorrow: 'M', last: 'Z', hour: 21 }), 'M');
  assertEquals(web.firstDate({ today: 'T', tomorrow: 'M', last: 'Z', hour: 19 }), 'T');
});

Deno.test('settings: Click and Payme are on unless switched off; payments follow the settings', () => {
  for (const [, m] of sides) {
    const M = m as Any;
    const s = M.cleanSettings({ delivery_price: '25 000', pay_payme: false, seller_info: 'x'.repeat(500) });
    assertEquals([s.delivery_price, s.pay_click, s.pay_payme, s.seller_info.length], [25000, true, false, 400]);
    assertEquals(M.paymentsFor(s), ['cash', 'click']);
    assertEquals(M.paymentsFor({ ...s, card_number: '8600' }), ['cash', 'card', 'click']);
  }
});

Deno.test('Telegram signature: valid, forged, expired; admin sessions are checked by age', async () => {
  const token = '123456:TEST_TOKEN_abcdefghijklmnopqrstuvwxyz';
  const enc = new TextEncoder();
  const hmac = async (key: BufferSource, msg: string) => {
    const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
  };
  const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  async function sign(id: number, ageSec: number) {
    const auth_date = String(Math.floor(Date.now() / 1000) - ageSec);
    const user = JSON.stringify({ id, first_name: 'T' });
    const secret = await hmac(enc.encode('WebAppData'), token);
    const hash = hex(await hmac(secret, `auth_date=${auth_date}\nuser=${user}`));
    return new URLSearchParams({ auth_date, user, hash }).toString();
  }
  const ok = await srv.verifyInitData(await sign(42, 10), token);
  assertEquals(ok?.user.id, 42);
  assert(ok!.age >= 10 && ok!.age < 3600);
  const old = await srv.verifyInitData(await sign(42, 7200), token); // fine for a buyer, too old for admin actions
  assert(old && old.age > 3600);
  assertEquals(await srv.verifyInitData(await sign(42, 90000), token), null);
  const forged = (await sign(43, 10)).replace('43', '42');
  assertEquals(await srv.verifyInitData(forged, token), null);
  assertEquals(await srv.verifyInitData((await sign(42, 10)) + '&user=1', token), null);
  assertEquals(await srv.verifyInitData('', token), null);
});

Deno.test('the team message has the time, map, contact way and payment', () => {
  const o = {
    id: 1001, status: 'shipping', paid: true, customer_name: 'Ali <b>', tg_username: 'ali', tg_user_id: 7, phone: '+998901234567',
    contact_method: 'telegram', delivery: 'courier', address: 'Amir Temur 1', location: { lat: 41.3, lon: 69.2 },
    delivery_date: '2026-12-23', delivery_slot: '10:00 – 14:00', payment: 'click', comment: '',
    courier: { name: 'Aziz', phone: '+998900000000' },
    items: [{ name_ru: 'Рубашка', name_uz: 'Ko‘ylak', size: 'M', color: { name_ru: 'Чёрный' }, qty: 2, price: 100000 }],
    subtotal: 200000, delivery_price: 30000, total: 230000,
  };
  const ru = srv.orderText(o, 'ru');
  for (const part of ['Передан курьеру', '💰 Оплачен', 'Связь: написать в Telegram', '23.12.2026 · 10:00 – 14:00',
    'maps.google.com/?q=41.3,69.2', 'Click — по согласованию', 'Aziz · +998900000000', 'Ali &lt;b&gt;', '230 000 сум']) {
    assert(ru.includes(part), part);
  }
  assert(srv.orderText({ ...o, status: 'new', paid: false, location: null, courier: null }, 'uz').includes('To‘lanmagan'));
});

// ---------- v3 ----------
const promoRow = { code: 'SALE10', kind: 'percent', value: 10, min_total: 0, max_uses: null, used: 0, once_per_user: true, until: null, active: true };

Deno.test('promo codes: same discount on both sides, free delivery counts the sum after the discount', () => {
  // 2 shirts (200 000) + bag (50 000) = 250 000; −10% = 225 000; free delivery from 230 000 is not reached.
  const s2 = { ...settings, free_from: 230000 };
  const b = body({}, { promo: ' sale10 ' });
  const [a, c] = sides.map(([, m]) => (m as Any).buildOrder([shirt, bag], s2, b, clock, promoRow));
  assertEquals(a, c);
  assertEquals([a.promo_code, a.discount, a.delivery_price, a.total], ['SALE10', 25000, 30000, 255000]);
  const amount = { ...promoRow, code: 'MINUS', kind: 'amount', value: 300000 };
  for (const [, m] of sides) {
    const o = (m as Any).buildOrder([shirt, bag], settings, body({}, { promo: 'minus' }), clock, amount);
    assertEquals([o.discount, o.total], [250000, 30000]); // never below zero for the goods
    const plain = (m as Any).buildOrder([shirt, bag], settings, body(), clock, null);
    assertEquals([plain.promo_code, plain.discount], [null, 0]);
  }
});

Deno.test('promo codes: both sides refuse the same codes', () => {
  const cases: [Any, string][] = [
    [null, 'promo'],
    [{ ...promoRow, code: 'OTHER' }, 'promo'],
    [{ ...promoRow, active: false }, 'promo'],
    [{ ...promoRow, until: '2026-12-21' }, 'promo'],
    [{ ...promoRow, max_uses: 5, used: 5 }, 'promo'],
    [{ ...promoRow, min_total: 300000 }, 'promo_min'],
    [{ ...promoRow, until: '2026-12-22' }, 'ok'], // the last day still works
  ];
  for (const [row, want] of cases) {
    for (const [name, m] of sides) {
      assertEquals(code(() => (m as Any).buildOrder([shirt, bag], settings, body({}, { promo: 'SALE10' }), clock, row)), want, `${name} ${JSON.stringify(row)}`);
    }
  }
});

Deno.test('made-up promo codes: the letters of the shop, valid, all different', () => {
  for (const [name, m] of sides) {
    const { newCode, newCodes, PROMO_RE, cleanCode } = m as Any;
    assert(/^NN-[BCDFGHJKMNPQRSTVWXYZ2-9]{4}$/.test(newCode('NO.NAME')), name);
    assert(/^LIB-.{4}$/.test(newCode('Libos')), name);
    assert(/^[A-Z2-9]{4}$/.test(newCode('Магазин')), `${name}: no Latin letters in the name`);
    for (const shop of ['NO.NAME', '', null, 'A B C D E F G', 'Do‘kon']) {
      const set = newCodes(shop, 100);
      assertEquals(new Set(set).size, 100, name);
      assert(set.every((c: string) => PROMO_RE.test(c) && cleanCode(c) === c), `${name} ${shop}`);
    }
  }
});

Deno.test('cleaning: promo codes, carts, categories with size charts, reminder hours', () => {
  const raw = { code: ' new year-2027 ', kind: 'percent', value: '150', min_total: '200 000', max_uses: '0', until: 'soon', active: true };
  const p = { name_uz: 'Futbolka', name_ru: 'Футболки', size_chart: '  O‘lcham / Размер | Ko‘krak / Грудь \r\n\r\n S | 90 \n M | 96 ' };
  for (const [name, m] of sides) {
    assertEquals((m as Any).cleanPromo(raw), {
      code: 'NEWYEAR-2027', kind: 'percent', value: 90, min_total: 200000, max_uses: null, once_per_user: true, until: null, active: true,
    }, name);
    assertEquals((m as Any).cleanCart([{ id: '3', size: 'M', color: '#ABCDEF', qty: 500 }, { id: 0 }, { id: 4, color: 'red' }]),
      [{ id: 3, size: 'M', color: '#abcdef', qty: 99 }, { id: 4, size: null, color: null, qty: 1 }], name);
    assertEquals((m as Any).cleanCategory(p).size_chart, 'O‘lcham / Размер | Ko‘krak / Грудь\nS | 90\nM | 96', name);
    assertEquals([3, 5, 'x', 24].map((h) => (m as Any).cleanSettings({ remind_hours: h }).remind_hours), [3, 0, 0, 24], name);
  }
  assertEquals(web.parseSizeChart(web.cleanCategory(p).size_chart, 'ru'), [['Размер', 'Грудь'], ['S', '90'], ['M', '96']]);
  assertEquals(web.parseSizeChart('S | 90', 'uz'), null);
});

Deno.test('the Excel file is a valid .xlsx with the orders', async () => {
  const { unzipSync, strFromU8 } = await import('npm:fflate@0.8.2');
  const o = {
    id: 1001, created_at: '2026-12-22T22:48:00Z', status: 'done', paid: true, customer_name: 'Ali <&> "Valiyev"', phone: '+998901234567',
    tg_username: 'ali', tg_user_id: 5, delivery: 'courier', address: 'Tashkent', delivery_date: '2026-12-23', delivery_slot: '10:00 – 14:00',
    payment: 'click', items: [{ name_uz: 'Ko‘ylak', name_ru: 'Рубашка', size: 'M', color: { name_uz: 'Qora', name_ru: 'Чёрный' }, qty: 2, price: 100000 }],
    subtotal: 200000, discount: 20000, promo_code: 'SALE10', delivery_price: 0, total: 180000, courier: null, comment: '', rating: 5, rating_comment: 'Super',
  };
  const zoned = {
    ...o, id: 1002, delivery_date: null, delivery_slot: '', address: 'Chirchiq',
    zone: { id: 'z2', name_uz: 'Toshkent viloyati', name_ru: 'Ташкентская область', slots: false, days_min: 1, days_max: 2 },
  };
  const file = (srv as Any).ordersXlsx([o, zoned], 'ru');
  const files = unzipSync(file);
  assertEquals(Object.keys(files).sort(), ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  assert(sheet.includes('<t xml:space="preserve">Ali &lt;&amp;&gt; &quot;Valiyev&quot;</t>'));
  assert(sheet.includes('<t xml:space="preserve">23.12.2026 03:48</t>'), 'Tashkent time');
  assert(sheet.includes('Рубашка (Чёрный, M) × 2'));
  assert(sheet.includes('<c r="T2" s="2"><v>180000</v></c>'), 'the total is a number with a thousands separator');
  assert(sheet.includes('<t xml:space="preserve">Ташкентская область</t>'), 'zone column');
  assert(sheet.includes('<t xml:space="preserve">1–2 дня</t>'), 'the zone term instead of a delivery day');
  assert(strFromU8(files['xl/workbook.xml']).includes('name="Заказы"'));
});

Deno.test('both sides use the same limits and reminder choices', () => {
  assertEquals(web.LIMITS, (srv as Any).LIMITS);
  assertEquals(web.REMIND_HOURS, (srv as Any).REMIND_HOURS);
  assertEquals(String(web.PROMO_RE), String((srv as Any).PROMO_RE));
});

Deno.test('summary settings and favourites are cleaned the same way on both sides', () => {
  assertEquals(web.DIGEST_HOURS, (srv as Any).DIGEST_HOURS);
  assertEquals(web.LOW_STOCK, (srv as Any).LOW_STOCK);
  for (const [name, m] of sides) {
    assertEquals([9, '10', 7, 'x'].map((h) => (m as Any).cleanSettings({ digest_hour: h }).digest_hour), [9, 10, 0, 0], name);
    assertEquals([1, '5', 4, undefined].map((n) => (m as Any).cleanSettings({ low_stock: n }).low_stock), [1, 5, 2, 2], name);
    assertEquals((m as Any).cleanFavs(['3', 3, 0, -1, 2.7, 'x', 5]), [3, 2, 5], name);
    assertEquals((m as Any).cleanFavs(Array.from({ length: 150 }, (_, i) => i + 1)).length, 100, name);
    assertEquals((m as Any).cleanFavs(null), [], name);
  }
});

Deno.test('catalogue filters: sizes and colours that can be bought, price range, sorting', () => {
  const jeans = {
    id: 3, visible: true, in_stock: true, track_stock: true, price: 300000, old_price: 400000, is_new: false, sizes: ['30', '28', '32'],
    colors: [{ hex: '#26324f', name_uz: 'Ko‘k', name_ru: 'Синий' }], photos: [], stock: { '#26324f|28': 1, '#26324f|30': 0, '#26324f|32': 4 },
  };
  const tee = {
    id: 4, visible: true, in_stock: true, track_stock: false, price: 80000, is_new: true, sizes: ['XL', 'S'],
    colors: [{ hex: '#111111', name_uz: 'Qora', name_ru: 'Чёрный' }], photos: [], stock: {},
  };
  const gone = { ...bag, id: 5, price: 20000, in_stock: false };
  const ps = [shirt, bag, jeans, tee, gone];
  const f = (over: Any = {}) => ({ ...web.emptyFilter(), ...over });
  const ids = (list: Any[]) => list.map((p) => p.id);

  const fc = web.facets(ps);
  assertEquals(fc.sizes, ['S', 'M', 'XL', '28', '32'], 'letter sizes first, sold-out sizes left out');
  assertEquals(fc.colors.map((c: Any) => c.hex), ['#111111', '#26324f'], 'white shirt is sold out');
  assertEquals([fc.min, fc.max], [20000, 300000]);

  assertEquals(ids(web.applyFilter(ps, f())), [1, 2, 3, 4, 5], 'shop order, sold out last');
  assertEquals(ids(web.applyFilter(ps, f({ inStock: true }))), [1, 2, 3, 4]);
  assertEquals(ids(web.applyFilter(ps, f({ sizes: ['M'] }))), [1], 'only the black shirt has M');
  assertEquals(ids(web.applyFilter(ps, f({ sizes: ['30'] }))), [], '30 is sold out');
  assertEquals(ids(web.applyFilter(ps, f({ colors: ['#eeeeee'] }))), [], 'white shirt has nothing left');
  assertEquals(ids(web.applyFilter(ps, f({ colors: ['#111111'], sizes: ['L'] }))), [], 'black L is sold out');
  assertEquals(ids(web.applyFilter(ps, f({ colors: ['#111111'] }))), [1, 4]);
  assertEquals(ids(web.applyFilter(ps, f({ min: 60000, max: 150000 }))), [1, 4]);
  assertEquals(ids(web.applyFilter(ps, f({ min: 150000, max: 60000 }))), [1, 4], 'a reversed range still works');
  assertEquals(ids(web.applyFilter(ps, f({ sort: 'cheap' }))), [2, 4, 1, 3, 5]);
  assertEquals(ids(web.applyFilter(ps, f({ sort: 'dear' }))), [3, 1, 4, 2, 5]);
  assertEquals(ids(web.applyFilter(ps, f({ sort: 'new' })))[0], 4);
  assertEquals(ids(web.applyFilter(ps, f({ sort: 'sale' })))[0], 3);
  assertEquals(web.filterCount(f({ sort: 'cheap', sizes: ['M', 'L'], max: 5 })), 4);
  assertEquals(['XL', '42', 'M', 'one', '36', 'S'].sort(web.compareSizes), ['S', 'M', 'XL', '36', '42', 'one']);
});

Deno.test('the morning summary text: orders, waiting orders, stock grouped by product', () => {
  const d = {
    orders: 3, canceled: 1, revenue: 760000, items: 4, customers: 2, waiting: 1,
    top: { id: 1, name_uz: 'Sviter', name_ru: 'Свитер <b>', qty: 2 },
    low: [
      { id: 1, name_uz: 'Sviter', name_ru: 'Свитер', colors: [], key: '|M', n: 1 },
      { id: 1, name_uz: 'Sviter', name_ru: 'Свитер', colors: [], key: '|L', n: 2 },
      { id: 2, name_uz: 'Sumka', name_ru: 'Сумка', colors: [], key: '|', n: 1 },
    ],
    low_n: 3,
    out: [{ id: 3, name_uz: 'Ko‘ylak', name_ru: 'Рубашка', colors: [{ hex: '#111111', name_uz: 'Qora', name_ru: 'Чёрный' }], key: '#111111|L', n: 0 }],
    out_n: 5,
  };
  const ru = (srv as Any).digestText(d, 'ru', '21.12', 2);
  assert(ru.startsWith('☀️ <b>Сводка за вчера · 21.12</b>'));
  assert(ru.includes('🛍 Заказов: 3 (отменено: 1)'));
  assert(ru.includes('💰 Выручка: 760 000 сум · средний чек 380 000'));
  assert(ru.includes('🏆 Хит дня: Свитер &lt;b&gt; — 2 шт.'), 'names are escaped');
  assert(ru.includes('⏳ Новых заказов ждут ответа: 1'));
  assert(ru.includes('🟠 Заканчиваются (≤ 2 шт.):\n• Свитер — M: 1, L: 2\n• Сумка — 1'));
  assert(ru.includes('🔴 Закончились:\n• Рубашка — Чёрный L\n…и ещё 4'));
  const quiet = (srv as Any).digestText({ orders: 0, canceled: 0, revenue: 0, items: 0, customers: 0, waiting: 0, low_n: 0, out_n: 0 }, 'uz', '21.12', 2);
  assertEquals(quiet, '☀️ <b>Kechagi hisobot · 21.12</b>\n🛍 Kecha buyurtma bo‘lmadi.\n\n✅ Qoldiqlar joyida');
});

// ---------------------------------------------------------------- v5: delivery zones, sharing
const zones = [
  { id: 'z1', name_uz: 'Toshkent', name_ru: 'Ташкент', price: 30000, free_from: 500000, slots: true },
  { id: 'z2', name_uz: 'Viloyat', name_ru: 'Область', price: 40000, free_from: 0, slots: false, days_min: 1, days_max: 2 },
  { id: 'z3', name_uz: 'Viloyatlar', name_ru: '', price: '55 000', free_from: 1000000, slots: false, days_min: 5, days_max: 2 },
];

Deno.test('delivery zones are cleaned the same way on both sides', () => {
  const messy = [
    ...zones,
    { id: 'z1', name_uz: 'Dup', price: 1 }, // same id: gets a free one
    { id: 'BAD ID', name_ru: 'Только рус', price: -5, days_min: 0, days_max: 99 },
    { name_uz: '', name_ru: '' }, // no name: dropped
    null,
    'text',
  ];
  const [a, b] = sides.map(([, m]) => (m as Any).cleanSettings({ ...settings, zones: messy }).zones);
  assertEquals(a, b);
  assertEquals(a.map((z: Any) => z.id), ['z1', 'z2', 'z3', 'z4', 'z5']);
  assertEquals(a[0], { id: 'z1', name_uz: 'Toshkent', name_ru: 'Ташкент', price: 30000, free_from: 500000, slots: true, days_min: 0, days_max: 0 });
  assertEquals([a[2].name_ru, a[2].price, a[2].days_min, a[2].days_max], ['Viloyatlar', 55000, 5, 5], 'name copied, max ≥ min');
  assertEquals([a[4].name_uz, a[4].price, a[4].days_min, a[4].days_max], ['Только рус', 0, 1, 60], 'term limits');
  assertEquals(sides.map(([, m]) => (m as Any).cleanSettings({}).zones), [[], []]);
  const many = Array.from({ length: 12 }, (_, i) => ({ name_uz: `Z${i}` }));
  assertEquals(sides.map(([, m]) => (m as Any).cleanSettings({ zones: many }).zones.length), [8, 8]);
});

Deno.test('delivery zones: the price, free delivery and the day to choose follow the zone', () => {
  const s = { ...settings, zones: web.cleanZones(zones) };
  for (const [, m] of sides as Any) {
    assertEquals(m.deliveryCost(s, 'courier', 100000, 'z2'), 40000);
    assertEquals(m.deliveryCost(s, 'courier', 600000, 'z1'), 0, 'free from the zone sum');
    assertEquals(m.deliveryCost(s, 'courier', 600000, 'z3'), 55000, 'another zone has its own sum');
    assertEquals(m.deliveryCost(s, 'courier', 100000, null), 30000, 'before a choice: the first zone');
    assertEquals(m.deliveryCost(s, 'pickup', 100000, 'z2'), 0);
    assertEquals(m.deliveryCost(settings, 'courier', 100000, 'z2'), 30000, 'no zones: one price');
  }
  const run = (c: Any) => sides.map(([, m]) => code(() => (m as Any).buildOrder([shirt, bag], s, body({}, c), clock)));
  assertEquals(run({}), ['zone', 'zone'], 'zones but none chosen');
  assertEquals(run({ zone: 'nope' }), ['zone', 'zone']);
  assertEquals(run({ zone: 'z1', slot: 'bad' }), ['slot', 'slot'], 'a zone with slots needs the day and time');
  assertEquals(run({ zone: 'z2', date: '', slot: '' }), ['ok', 'ok'], 'a zone with a term needs no day');
  assertEquals(run({ delivery: 'pickup', zone: '' }), ['ok', 'ok'], 'pickup needs no zone');

  const [a, b] = sides.map(([, m]) => (m as Any).buildOrder([shirt, bag], s, body({}, { zone: 'z2' }), clock));
  assertEquals(a, b);
  assertEquals([a.delivery_price, a.total, a.delivery_date, a.delivery_slot], [40000, 290000, null, '']);
  assertEquals(a.zone, { id: 'z2', name_uz: 'Viloyat', name_ru: 'Область', slots: false, days_min: 1, days_max: 2 });
  const town = web.buildOrder([shirt, bag], s, body({}, { zone: 'z1' }), clock);
  assertEquals([town.delivery_price, town.delivery_date, town.delivery_slot, town.zone?.slots], [30000, '2026-12-23', '10:00 – 14:00', true]);
  const pick = web.buildOrder([shirt, bag], s, body({}, { delivery: 'pickup', zone: 'z2' }), clock);
  assertEquals([pick.zone, pick.delivery_price], [null, 0]);
  const old = web.buildOrder([shirt, bag], settings, body({}, { zone: 'z2' }), clock);
  assertEquals([old.zone, old.delivery_price, old.delivery_date], [null, 30000, '2026-12-23'], 'without zones nothing changes');
});

Deno.test('the team message, the buyer card and the share card show the zone', () => {
  const base = {
    id: 1003, status: 'new', paid: false, customer_name: 'Ali', phone: '+998901234567', contact_method: 'phone', delivery: 'courier',
    address: 'Chirchiq', location: null, payment: 'cash', comment: '', courier: null, subtotal: 100000, discount: 0, delivery_price: 40000,
    total: 140000, items: [{ name_uz: 'Ko‘ylak', name_ru: 'Рубашка', size: 'M', qty: 1, price: 100000 }],
  };
  const zoned = { ...base, delivery_date: null, delivery_slot: '', zone: { id: 'z2', name_uz: 'Viloyat', name_ru: 'Область', slots: false, days_min: 2, days_max: 4 } };
  const ru = srv.orderText(zoned, 'ru');
  assert(ru.includes('🚚 Курьер (Область): Chirchiq'), ru);
  assert(ru.includes('🗓 Срок: 2–4 дня'), ru);
  assert(srv.orderText(zoned, 'uz').includes('🗓 Muddat: 2–4 kun'));
  const one = srv.orderText({ ...zoned, zone: { ...zoned.zone, days_min: 1, days_max: 1 } }, 'ru');
  assert(one.includes('Срок: 1 день'), one);
  const five = srv.orderText({ ...zoned, zone: { ...zoned.zone, days_min: 5, days_max: 5 } }, 'ru');
  assert(five.includes('Срок: 5 дней'), five);
  const town = srv.orderText({ ...base, delivery_date: '2026-12-23', delivery_slot: '10:00 – 14:00', zone: { ...zoned.zone, slots: true } }, 'ru');
  assert(town.includes('🗓 23.12.2026 · 10:00 – 14:00') && !town.includes('Срок'), town);

  const card = (srv as Any).shareCaption({ ...shirt, old_price: 120000 }, 'ru', 'NO.NAME');
  assertEquals(card, '<b>Рубашка</b>\n💰 <b>100 000 сум</b> <s>120 000</s>\n📏 M · L\n🎨 Чёрный, Белый\n\n🛍 NO.\u2060NAME');
  // Telegram must not see a web address in the shop's name; other names stay as they are.
  const label = (srv as Any).shopLabel;
  assertEquals([label('NO.NAME'), label('A.B.C'), label('Shop & Co.'), label('MOSA')], ['NO.\u2060NAME', 'A.\u2060B.\u2060C', 'Shop &amp; Co.', 'MOSA']);
  assert(!(srv as Any).shareCaption({ ...bag, old_price: 40000 }, 'uz', '').includes('<s>'), 'an old price below the price is not shown');
});

Deno.test('an order cancelled by the buyer: the message to the team and the order text', () => {
  const o = {
    id: 1004, status: 'canceled', canceled_by: 'buyer', paid: false, customer_name: 'Ali <b>', tg_username: 'ali', tg_user_id: 7,
    phone: '+998901234567', contact_method: 'phone', delivery: 'pickup', address: '', location: null, payment: 'cash', comment: '',
    courier: null, subtotal: 200000, discount: 0, delivery_price: 0, total: 200000,
    items: [{ name_uz: 'Ko‘ylak', name_ru: 'Рубашка', size: 'M', qty: 2, price: 100000, tracked: true }],
  };
  assertEquals((srv as Any).canceledText(o, 'ru'),
    '❌ <b>Покупатель отменил заказ №1004</b>\n👤 Ali &lt;b&gt; · @ali · #u7\n• Рубашка — M × 2\n<b>Итого: 200 000 сум</b>\n📦 Товары вернулись на склад');
  assert(!(srv as Any).canceledText({ ...o, items: [{ ...o.items[0], tracked: false }] }, 'uz').includes('omborga'), 'nothing to return without stock');
  assert(srv.orderText(o, 'ru').includes('Отменён (покупателем)'));
  assert(!srv.orderText({ ...o, canceled_by: null }, 'ru').includes('покупателем'), 'cancelled by the shop');
});

Deno.test('products people look at but do not buy, and the first thing to check', () => {
  const x = (viewers: number, carted: number, buyers: number) => ({ viewers, carted, buyers });
  assertEquals([x(9, 0, 0), x(10, 0, 0), x(40, 5, 1), x(60, 5, 1)].map(web.isWeak), [false, true, false, true]);
  const full = { ...shirt, stock: { '#111111|M': 2, '#111111|L': 0, '#eeeeee|M': 0, '#eeeeee|L': 1 } };
  assertEquals(web.weakReason({ ...shirt, stock: {} }, x(10, 0, 0)), ['out']);
  assertEquals(web.weakReason(shirt, x(10, 0, 0)), ['sizes', 'L']);
  assertEquals(web.weakReason(full, x(10, 2, 0)), ['cart']);
  assertEquals(web.weakReason({ ...full, photos: ['https://x/1.jpg'] }, x(10, 1, 0)), ['photos']);
  assertEquals(web.weakReason(full, x(10, 1, 0)), ['price']);
  assertEquals(web.weakReason({ ...bag, photos: ['a', 'b'] }, x(10, 0, 0)), ['price'], 'a product without sizes');
});

Deno.test('the first message to the buyer says pickup or delivery', () => {
  const o = { id: 5, lang: 'ru', total: 1000, delivery: 'pickup', delivery_date: '2026-12-23', delivery_slot: '10:00 – 14:00', payment: 'cash' };
  assert((srv as Any).buyerNewText(o, {}).includes('Самовывоз: 23.12.2026, 10:00 – 14:00'));
  assert((srv as Any).buyerNewText({ ...o, delivery: 'delivery' }, {}).includes('Доставка: 23.12.2026'));
  assert((srv as Any).buyerNewText({ ...o, lang: 'uz' }, {}).includes('Olib ketish: 23.12.2026'));
});

// ---------------------------------------------------------------- v7: shop sales, receipts, a sale with an end
Deno.test('the last day of a sale is kept only with a lower price and only as a real day', () => {
  const base = { ...shirt, price: 80000, old_price: 100000 };
  const until = (x: Any) => sides.map(([, m]) => (m as Any).cleanProduct({ ...base, ...x }).sale_until);
  assertEquals(until({ sale_until: '2026-12-28' }), ['2026-12-28', '2026-12-28']);
  assertEquals(until({ sale_until: '2026-12-28', old_price: null }), [null, null]);
  assertEquals(until({ sale_until: '2026-12-28', old_price: 80000 }), [null, null]);
  for (const bad of ['2026-02-31', '28.12.2026', '', null, undefined, 5]) assertEquals(until({ sale_until: bad }), [null, null]);
});

Deno.test('the storefront brings the regular price back when the last day has passed', () => {
  const p = { id: 1, price: 80000, old_price: 100000, sale_until: '2026-12-22' };
  assertEquals(web.endSale(p, '2026-12-22'), p);
  assertEquals(web.endSale(p, '2026-12-23'), { id: 1, price: 100000, old_price: null, sale_until: null });
  const open = { id: 2, price: 80000, old_price: 100000, sale_until: null };
  assertEquals(web.endSale(open, '2030-01-01'), open);
});

Deno.test('an order made at a price that is no longer valid is refused on both sides', () => {
  for (const [name, m] of sides) {
    const build = (shown: unknown) => code(() => (m as Any).buildOrder([shirt, bag], settings, body(shown === undefined ? {} : { shown }), clock));
    assertEquals(build(250000), 'ok', name);
    assertEquals(build(undefined), 'ok', `${name}: an older mini app does not send the sum`);
    assertEquals(build(200000), 'stale', name);
  }
});

Deno.test('the end of the sale is in the channel post and the shared card', () => {
  const p = { ...shirt, price: 80000, old_price: 100000, sale_until: '2026-12-28' };
  assert((srv as Any).shareCaption(p, 'ru', '').includes('⏳ Скидка до 28.12 включительно'));
  assert((srv as Any).shareCaption(p, 'uz', '').includes('⏳ Chegirma 28.12 kunining oxirigacha'));
  assert(!(srv as Any).shareCaption({ ...p, sale_until: null }, 'ru', '').includes('⏳'));
});

Deno.test('a receipt must really be a photo; the team sees which order it is for', () => {
  const type = (...b: number[]) => (srv as Any).imageType(Uint8Array.from(b));
  assertEquals(type(0xff, 0xd8, 0xff, 0xe0), 'image/jpeg');
  assertEquals(type(0x89, 0x50, 0x4e, 0x47, 0x0d), 'image/png');
  assertEquals(type(...[...'RIFF0000WEBP'].map((c) => c.charCodeAt(0))), 'image/webp');
  assertEquals([type(), type(0x25, 0x50, 0x44, 0x46), type(...[...'<html>'].map((c) => c.charCodeAt(0)))], [null, null, null]);
  const o = { id: 7, customer_name: 'Ali <b>', tg_user_id: 55, tg_username: 'ali', total: 350000 };
  const ru = (srv as Any).receiptCaption(o, 'ru');
  assert(ru.startsWith('🧾 <b>Чек к заказу №7</b>\n👤 Ali &lt;b&gt; · @ali · #u55\n<b>Итого: 350 000 сум</b>'));
  assert((srv as Any).receiptCaption(o, 'uz').startsWith('🧾 <b>№7 buyurtma uchun chek</b>'));
  const full = { ...o, status: 'new', phone: '+998', payment: 'card', delivery: 'pickup', items: [], subtotal: 1, delivery_price: 0 };
  assert((srv as Any).orderText({ ...full, receipt_at: '2026-12-22' }, 'ru').includes('🧾 Чек приложен'));
  assert(!(srv as Any).orderText({ ...full, receipt_at: '2026-12-22', paid: true }, 'ru').includes('🧾'));
});

Deno.test('shop sales in the summary and in the Excel file', async () => {
  const d = { orders: 2, canceled: 0, revenue: 500000, items: 4, store_n: 1, store_revenue: 180000, low_n: 0, out_n: 0 };
  const ru = (srv as Any).digestText(d, 'ru', '21.12', 2);
  assert(ru.includes('💰 Выручка: 500 000 сум · средний чек 160 000'), 'the average is for orders only');
  assert(ru.includes('📦 Продано: 4 шт.\n🏬 Из них в магазине: продаж 1 · 180 000 сум'));
  const only = (srv as Any).digestText({ ...d, orders: 0, revenue: 180000 }, 'uz', '21.12', 2);
  assert(only.includes('Kecha buyurtma bo‘lmadi') && only.includes('💰 Tushum: 180 000 so‘m\n') && only.includes('🏬 Shundan do‘konda: 1 ta savdo'));

  const { unzipSync, strFromU8 } = await import('npm:fflate@0.8.2');
  const o = {
    id: 1001, created_at: '2026-12-22T10:00:00Z', status: 'new', paid: false, customer_name: 'Ali', phone: '+998', tg_user_id: 5, delivery: 'pickup',
    address: '', payment: 'cash', items: [], subtotal: 1, delivery_price: 0, total: 1, comment: '',
  };
  const v = { id: 3, created_at: '2026-12-22T09:00:00Z', name_uz: 'Sumka', name_ru: 'Сумка', color: { name_uz: 'Qora', name_ru: 'Чёрный' }, size: null, qty: 2, price: 90000 };
  const sheet = strFromU8(unzipSync((srv as Any).ordersXlsx([o], 'ru', [v]))['xl/worksheets/sheet1.xml']);
  const at = (x: string) => sheet.indexOf(x);
  assert(at('>M3<') > 0 && at('>M3<') < at('<v>1001</v>'), 'one list by time');
  assert(sheet.includes('Продано в магазине') && sheet.includes('Сумка (Чёрный) × 2'));
  assert(sheet.includes('<c r="P2" s="2"><v>180000</v></c>') && sheet.includes('<c r="T2" s="2"><v>180000</v></c>'), 'sums in the same columns as orders');
});

Deno.test('the time to pay: the setting, the deadline in the messages, the reminder', () => {
  assertEquals(web.PAY_HOURS, (srv as Any).PAY_HOURS);
  for (const [name, m] of sides) {
    const hours = (v: unknown) => (m as Any).cleanSettings({ pay_hours: v }).pay_hours;
    assertEquals([hours('24'), hours(6), hours(0), hours(5), hours(undefined), hours('x')], [24, 6, 0, 0, 0, 0], name);
    assertEquals((m as Any).shortTime('2026-12-23T20:07:00.123456+00:00'), '24.12, 01:07', name);
  }
  const s = { card_number: '8600 1111', card_owner: 'ALI', pay_hours: 24 };
  const o: Any = {
    id: 12, lang: 'ru', status: 'new', payment: 'card', total: 280000, subtotal: 280000, delivery: 'pickup', customer_name: 'Ali', tg_user_id: 5,
    items: [{ id: 1, name_uz: 'Ko‘ylak', name_ru: 'Рубашка <b>', size: 'M', qty: 1, price: 280000, tracked: true }], pay_due: '2026-12-24T09:00:00Z',
  };
  const till = '24.12, 14:00';
  assert(srv.buyerNewText(o, s).includes(till));
  assert(!srv.buyerNewText({ ...o, pay_due: null }, s).includes('отменится'));
  assert(srv.orderText(o, 'ru').includes(`Ждём оплату до ${till}`));
  assert(!srv.orderText({ ...o, pay_due: null }, 'ru').includes('Ждём оплату'));

  const ask = srv.payRemindText(o, s);
  for (const x of ['№12', '280 000 сум', 'Рубашка &lt;b&gt; — M × 1', '8600 1111', till]) assert(ask.includes(x), x);
  assert(!ask.includes('менеджер'), 'a transfer needs no manager');
  const click = srv.payRemindText({ ...o, payment: 'click', lang: 'uz' }, s);
  assert(click.includes('Menejer') && !click.includes('8600'), 'Click is agreed with the manager');

  // Accepting an order says until when to pay, but only if the time is running.
  assert(srv.buyerStatusText({ ...o, status: 'accepted' }).includes(till));
  assert(!srv.buyerStatusText({ ...o, status: 'accepted', pay_due: null }).includes('⏳'));
  const gone = { ...o, status: 'canceled', canceled_by: 'unpaid', pay_due: null };
  assert(srv.buyerStatusText(gone).includes('оплата не пришла вовремя'));
  assert(srv.canceledText(gone, 'ru').includes('не оплачен в срок') && srv.canceledText(gone, 'ru').includes('вернулись на склад'));
  assert(srv.orderText(gone, 'ru').includes('Отменён (не оплачен в срок)'));
  assert(srv.canceledText({ ...gone, canceled_by: 'buyer' }, 'ru').includes('Покупатель отменил'));
});

// ---------------------------------------------------------------- v11: gifts, size hint, card photos, additions
const scarf = { ...bag, id: 3, name_ru: 'Шарф', name_uz: 'Sharf', track_stock: true, stock: { '#111111|': 0, '#eeeeee|': 1 }, colors: shirt.colors.map((c) => ({ ...c, photos: [] })), photos: ['https://x/s.jpg'] };
const gifts = [{ id: 'g2', from: 200000, product_id: 3 }, { id: 'g1', from: 100000, name_ru: 'Носки' }];

Deno.test('gifts are cleaned the same way on both sides', () => {
  const messy = [...gifts, { id: 'g1', from: '300 000', name_uz: 'Kepka' }, { from: 100000, name_ru: 'Та же сумма' }, { from: 0, name_ru: 'Без суммы' }];
  const [a, b] = sides.map(([, m]) => (m as Any).cleanSettings({ gifts: messy }).gifts);
  assertEquals(a, b);
  assertEquals(a, [
    { id: 'g1', from: 100000, product_id: null, name_uz: 'Носки', name_ru: 'Носки' },
    { id: 'g2', from: 200000, product_id: 3, name_uz: '', name_ru: '' },
    { id: 'g3', from: 300000, product_id: null, name_uz: 'Kepka', name_ru: 'Kepka' },
  ]);
  assertEquals(sides.map(([, m]) => (m as Any).cleanSettings({ gifts: [null, 'x', { from: 5 }] }).gifts), [[], []]);
  assertEquals(sides.map(([, m]) => (m as Any).cleanSettings({}).gifts), [[], []]);
});

Deno.test('the order gets the highest gift it has reached and the shop still has', () => {
  for (const [name, m] of sides) {
    const s = { ...settings, gifts: (m as Any).cleanGifts(gifts) };
    const make = (products: Any[], over: Any = {}, promo: Any = null, customer: Any = {}) => (m as Any).buildOrder(products, s, body(over, customer), clock, promo);
    // 2 × 100 000 + 50 000
    const o = make([shirt, bag, scarf], { gift: 'g2' });
    assertEquals([o.gift.id, o.gift.name_ru, o.gift.color.hex, o.gift.key, o.gift.tracked, o.gift.photo], ['g2', 'Шарф', '#eeeeee', '#eeeeee|', true, 'https://x/s.jpg'], name);
    assertEquals([o.items.length, o.subtotal, o.total], [2, 250000, 280000], name);
    // The scarf has run out, is hidden, or got sizes: the lower gift goes instead, and the buyer is told first.
    for (const gone of [{ ...scarf, stock: {} }, { ...scarf, visible: false }, { ...scarf, sizes: ['M'] }]) {
      assertEquals(make([shirt, bag, gone]).gift.name_ru, 'Носки', name);
      assertEquals(code(() => make([shirt, bag, gone], { gift: 'g2' })), 'stale', name);
    }
    // The buyer takes the last scarf: there is none left to give.
    const last = make([shirt, bag, scarf], { items: [...body().items, { id: 3, color: '#eeeeee', qty: 1 }] });
    assertEquals(last.gift.id, 'g1', name);
    // The promo code counts, as for free delivery.
    const promo = { code: 'MINUS', kind: 'amount', value: 60000, min_total: 0, max_uses: null, used: 0, until: null, active: true };
    assertEquals(make([shirt, bag, scarf], { gift: 'g1' }, promo, { promo: 'MINUS' }).gift.id, 'g1', name);
    // Below the first level.
    const small = { items: [{ id: 2, qty: 1 }] };
    assertEquals([make([bag, scarf], { ...small, gift: null }).gift, code(() => make([bag, scarf], { ...small, gift: 'g1' }))], [null, 'stale'], name);
  }
  assertEquals(web.buildOrder([shirt, bag, scarf], { ...settings, gifts }, body(), clock).gift, (srv as Any).buildOrder([shirt, bag, scarf], { ...settings, gifts }, body(), clock).gift);
});

Deno.test('the gift is in the messages and in the Excel file', async () => {
  const s = { ...settings, gifts: web.cleanGifts(gifts) };
  const o = { ...web.buildOrder([shirt, bag, scarf], s, body(), clock), id: 1009, tg_user_id: 5, created_at: '2026-12-22T10:00:00Z', paid: false, admin_msgs: [] } as Any;
  const team = (srv as Any).orderText(o, 'ru', true);
  assert(team.includes('🎁 Подарок: Шарф (Белый)'), team);
  assert((srv as Any).orderText(o, 'uz').includes('🎁 Sovg‘a: Sharf (Oq)'));
  assert(!(srv as Any).orderText({ ...o, gift: null }, 'ru').includes('🎁'));
  assert((srv as Any).buyerNewText(o, s).includes('🎁 Подарок: Шарф (Белый)'));
  assert((srv as Any).canceledText({ ...o, items: [], status: 'canceled', canceled_by: 'buyer' }, 'ru').includes('📦'), 'the scarf went back to the stock');
  const { unzipSync, strFromU8 } = await import('npm:fflate@0.8');
  const sheet = strFromU8(unzipSync((srv as Any).ordersXlsx([o], 'ru'))['xl/worksheets/sheet1.xml']);
  assert(sheet.includes('Подарок: Шарф (Белый)'), sheet);
});

Deno.test('size hint and photos on a model are cleaned the same way on both sides', () => {
  const messy = { ...shirt, fit: 'small', model_photos: ['https://x/b2.jpg', 'https://other/1.jpg'] };
  for (const [name, m] of sides) {
    const c = (m as Any).cleanProduct(messy);
    assertEquals([c.fit, c.model_photos], ['small', ['https://x/b2.jpg']], name);
    assertEquals([(m as Any).cleanProduct({ ...messy, sizes: [] }).fit, (m as Any).cleanProduct({ ...messy, fit: 'x', model_photos: 'y' }).fit], ['', ''], name);
    assertEquals((m as Any).cleanProduct(shirt).model_photos, [], name);
  }
});

Deno.test('the size hint names real neighbouring sizes', () => {
  const p = (fit: string, sizes: string[], over: Any = {}) => ({ visible: true, in_stock: true, track_stock: false, colors: [], sizes, fit, ...over });
  const h = (x: Any) => x && [x.usual, x.take];
  assertEquals(web.fitHint(p('', ['S', 'M'])), null);
  assertEquals(web.fitHint(p('small', [])), null);
  assertEquals(h(web.fitHint(p('small', ['S', 'M', 'L', 'XL']))), ['M', 'L']);
  assertEquals(h(web.fitHint(p('small', ['XL', 'L', 'M', 'S']))), ['M', 'L'], 'the order of the list does not matter');
  assertEquals(h(web.fitHint(p('large', ['S', 'M', 'L']))), ['M', 'S']);
  assertEquals(h(web.fitHint(p('small', ['S', 'M', 'L']), 'L')), ['M', 'L']);
  assertEquals(h(web.fitHint(p('small', ['S', 'M', 'L']), 'S')), ['XS', 'S'], 'a neighbour the product does not have');
  assertEquals(h(web.fitHint(p('large', ['2XL', 'XL']), 'XL')), ['2XL', 'XL'], 'in the spelling of the product');
  assertEquals(h(web.fitHint(p('small', ['28', '30', '32', '36']), '32')), ['30', '32']);
  assertEquals(h(web.fitHint(p('small', ['28', '30', '32', '36']), '36')), ['', ''], 'too far to say');
  assertEquals(h(web.fitHint(p('small', ['44–46', '48–50']))), ['', '']);
  // Only one size is left: the hint is about the size that can be bought.
  assertEquals(h(web.fitHint(p('small', ['S', 'M', 'L', 'XL'], { track_stock: true, stock: { '|XL': 1 } }))), ['L', 'XL']);
});

Deno.test('the card photo: the thing or the thing on a person; the switch needs both kinds', () => {
  const p = { ...shirt, model_photos: ['https://x/b1.jpg'] };
  assertEquals([web.cardPhoto(p, '#111111'), web.cardPhoto(p, '#111111', 'model')], ['https://x/b2.jpg', 'https://x/b1.jpg']);
  assertEquals([web.cardPhoto(shirt), web.cardPhoto(shirt, '', 'model')], ['https://x/b1.jpg', 'https://x/b1.jpg'], 'nothing marked: the first photo');
  assertEquals(web.cardPhoto({ photos: [], colors: [] }), '');
  assertEquals([[shirt], [shirt, p], [{ ...shirt, model_photos: shirt.photos }]].map((ps) => web.hasBothPhotos(ps as Any)), [false, true, false]);
});

Deno.test('what to add to the order: bought together, other categories in turn, cheaper first', () => {
  const g = (id: number, category_id: number, price: number, over: Any = {}) => ({ id, category_id, price, visible: true, in_stock: true, track_stock: false, sizes: [], colors: [], ...over });
  const ps = [g(1, 1, 500), g(2, 1, 100), g(3, 2, 90), g(4, 2, 50), g(5, 3, 70), g(6, 3, 10, { in_stock: false }), g(7, 4, 900)];
  const ids = (cart: number[], bt = {}, max = 8) => web.addOns(ps as Any, cart.map((id) => ({ id })) as Any, bt, max).map((p: Any) => p.id);
  assertEquals(ids([1]), [4, 5, 7, 3, 2]);
  assertEquals(ids([1], { 1: [7, 6, 1] }), [7, 4, 5, 3, 2], 'bought together first, never sold out or already in the cart');
  assertEquals(ids([1], {}, 2), [4, 5]);
  assertEquals(ids([1, 2, 3, 4, 5, 7]), []);
});

// ---------- v13: changing an order, many products at once ----------
const placed = {
  id: 7, rev: 0, lang: 'ru', status: 'new', paid: false, paid_total: null, customer_name: 'Ali', phone: '+998901234567', tg_user_id: 5, tg_username: null,
  delivery: 'courier', address: 'Tashkent, Amir Temur 1', location: null, zone: null, delivery_date: '2026-12-23', delivery_slot: '10:00 – 14:00',
  items: [{ id: 1, name_uz: 'Ko‘ylak', name_ru: 'Рубашка', size: 'M', color: { hex: '#111111', name_uz: 'Qora', name_ru: 'Чёрный' }, qty: 2, price: 90000, photo: null, key: '#111111|M', tracked: true }],
  subtotal: 180000, discount: 0, promo_code: null, delivery_price: 30000, total: 210000, gift: null, payment: 'cash',
};
const change = (items: Any, customer: Any = {}) => ({
  items, customer: { name: 'Ali', phone: '+998901234567', delivery: 'courier', zone: null, address: 'Tashkent, Amir Temur 1', date: '2026-12-23', slot: '10:00 – 14:00', ...customer },
});
const mine = [{ id: 1, size: 'M', color: '#111111', qty: 2 }];
const edited = (o: Any, products: Any[], s: Any, b: Any, promo: Any = null) => {
  const [x, y] = sides.map(([, m]) => (m as Any).editOrder(o, products, s, b, promo, clock));
  assertEquals(x, y);
  assertEquals((srv as Any).orderChanges(o, x), web.orderChanges(o, x));
  return x;
};

Deno.test('changing an order: the price of the order stays, new things cost what they cost now', () => {
  const none = { ...shirt, stock: { ...shirt.stock, '#111111|M': 0, '#eeeeee|L': 1 } }; // the last two are in this order
  const same = edited(placed, [none, bag], settings, change(mine));
  assertEquals([same.total, web.orderChanges(placed, same)], [210000, []]);
  // Another size: the shirt is 100 000 by now, but this order bought it for 90 000.
  const size = edited(placed, [none, bag], settings, change([{ id: 1, size: 'M', color: '#111111', qty: 1 }, { id: 1, size: 'L', color: '#eeeeee', qty: 1 }]));
  assertEquals([size.subtotal, size.total, web.orderChanges(placed, size)], [180000, 210000, ['items']]);
  assertEquals(size.items.map((i: Any) => [i.key, i.price]), [['#111111|M', 90000], ['#eeeeee|L', 90000]]);
  const more = edited(placed, [none, bag], settings, change([...mine, { id: 2, qty: 7 }]));
  assertEquals([more.subtotal, more.delivery_price, more.total], [530000, 0, 530000]); // the delivery is free from 500 000
  // Deleted from the shop: it may stay or become fewer, but not more.
  assertEquals(edited(placed, [bag], settings, change([{ ...mine[0], qty: 1 }])).subtotal, 90000);
  const bad: [Any, string][] = [
    [change([]), 'empty'], [change([{ ...mine[0], qty: 3 }]), 'unavailable'], [change([{ id: 1, size: 'L', color: '#eeeeee', qty: 2 }]), 'unavailable'],
    [change([{ ...mine[0], qty: 0 }]), 'limit'], [change([{ id: 9, qty: 1 }]), 'unavailable'], [change([{ id: 1, size: 'XS', color: '#111111', qty: 1 }]), 'unavailable'],
    [change(mine, { name: ' ' }), 'name'], [change(mine, { phone: '1' }), 'phone'], [change(mine, { address: '' }), 'address'],
    [change(mine, { slot: '09:00 – 10:00' }), 'slot'],
  ];
  for (const [b, want] of bad) for (const [n, m] of sides) assertEquals(code(() => (m as Any).editOrder(placed, [none, bag], settings, b, null, clock)), want, `${n}: ${want}`);
  const hidden = { ...bag, visible: false };
  for (const [, m] of sides) assertEquals(code(() => (m as Any).editOrder(placed, [none, hidden], settings, change([...mine, { id: 2, qty: 1 }]), null, clock)), 'unavailable');
  // The time that was chosen may have passed; a new time may not.
  const late = { ...placed, delivery_date: '2026-12-20' };
  assertEquals(edited(late, [none], settings, change(mine, { date: '2026-12-20' })).delivery_date, '2026-12-20');
});

Deno.test('changing an order: promo code, delivery, zone and gift follow the sum', () => {
  const S = { ...settings, zones: [
    { id: 'z1', name_uz: 'T', name_ru: 'Ташкент', price: 30000, free_from: 500000, slots: true },
    { id: 'z3', name_uz: 'R', name_ru: 'Регионы', price: 50000, free_from: 0, slots: false, days_min: 2, days_max: 4 },
  ], gifts: [{ id: 'g1', from: 300000, product_id: null, name_uz: 'Paypoq', name_ru: 'Носки' }] };
  const zone = { id: 'z1', name_uz: 'T', name_ru: 'Ташкент', slots: true, days_min: 1, days_max: 1 };
  const o = { ...placed, zone, promo_code: 'SALE10', discount: 18000, total: 192000 };
  const promo = { code: 'SALE10', kind: 'percent', value: 10, min_total: 150000, active: false, used: 9 }; // switched off later: this order keeps it
  const b = (items: Any, c: Any = {}) => change(items, { zone: 'z1', ...c });
  const up = edited(o, [shirt, bag], S, b([...mine, { id: 2, qty: 4 }]), promo);
  assertEquals([up.discount, up.delivery_price, up.total, up.gift?.name_ru], [38000, 30000, 372000, 'Носки']);
  const down = edited(o, [shirt, bag], S, b([{ ...mine[0], qty: 1 }]), promo);
  assertEquals([down.discount, down.total, down.gift], [0, 120000, null]); // less than the code's minimum
  assertEquals(edited(o, [shirt, bag], S, b([{ ...mine[0], qty: 1 }]), null).discount, 9000); // the code is deleted: the same share
  // Another zone: its price and no day to choose; the zone of the order may be gone from the settings.
  const far = edited(o, [shirt, bag], S, b(mine, { zone: 'z3', date: '', slot: '' }), promo);
  assertEquals([far.zone.name_ru, far.delivery_price, far.delivery_date, web.orderChanges(o, far)], ['Регионы', 50000, null, ['place', 'time']]);
  const left = edited({ ...o, zone: { ...zone, id: 'old' }, delivery_price: 35000 }, [shirt, bag], S, b([{ ...mine[0], qty: 1 }], { zone: 'old' }), promo);
  assertEquals([left.zone.id, left.delivery_price], ['old', 35000]);
  const away = edited(o, [shirt, bag], S, b(mine, { delivery: 'pickup' }), promo);
  assertEquals([away.delivery, away.zone, away.address, away.delivery_price], ['pickup', null, '', 0]);
  // The gift is a thing of the shop and the last one is in this order: it stays.
  const G = { ...S, gifts: [{ id: 'g2', from: 100000, product_id: 3, name_uz: '', name_ru: '' }] };
  const cap = { ...bag, id: 3, track_stock: true, stock: { '|': 0 } };
  const gift = { id: 'g2', from: 100000, product_id: 3, name_uz: 'Sumka', name_ru: 'Сумка', color: null, key: '|', tracked: true, photo: null };
  assertEquals(edited({ ...o, gift }, [shirt, bag, cap], G, b([...mine, { id: 2, qty: 1 }]), promo).gift.product_id, 3);
});

Deno.test('messages about a changed order', () => {
  const S = srv as Any;
  const now = { ...placed, rev: 1, address: 'Chilonzor 5', paid: true, paid_total: 210000, subtotal: 140000, total: 170000,
    items: [{ ...placed.items[0], qty: 1 }, { id: 2, name_uz: 'Sumka', name_ru: 'Сумка <b>', size: null, color: null, qty: 1, price: 50000, key: '|', tracked: false }] };
  const ru = S.buyerEditText(now, ['items', 'place']);
  for (const x of ['Ваш заказ №7 изменён', '• Рубашка — M, Чёрный × 1 = 90 000', 'Сумка &lt;b&gt; × 1', 'Chilonzor 5', '23.12.2026', 'Итого: 170 000 сум', 'Оплачено: 210 000', 'Вернём: <b>40 000 сум']) assert(ru.includes(x), x);
  assert(S.buyerEditText({ ...now, lang: 'uz', total: 260000 }, ['items']).includes('Qo‘shimcha to‘lov: <b>50 000 so‘m'));
  const team = S.teamEditText(now, placed, ['items', 'place'], 'ru');
  assertEquals(team.split('\n'), ['✏️ <b>Заказ №7 изменён</b>', '➖ Рубашка — M, Чёрный × 1', '➕ Сумка &lt;b&gt; × 1', '🚚 Доставка: Chilonzor 5',
    '<b>Итого: 210 000 → 170 000 сум</b>', '⚠️ Оплачено: 210 000, вернуть: 40 000']);
  assert(S.orderText(now, 'ru').includes('вернуть: 40 000'));
  assert(!S.orderText({ ...now, paid_total: null }, 'ru').includes('⚠️'));
});

const LOOK = { id: 'l1', name_uz: 'Kuz', name_ru: 'Осень', photo: '', pct: 10, visible: true, items: [{ id: 1, color: '#111111' }, { id: 2, color: null }] };

Deno.test('ready looks are cleaned the same way on both sides', () => {
  const raw = [
    { ...LOOK, name_ru: '', pct: '95', items: [{ id: '1', color: '#ABCDEF' }, { id: 1 }, { id: 2, color: 'red' }] },
    { ...LOOK, photo: 'https://x/a.jpg', visible: false }, { ...LOOK, photo: 'javascript:alert(1)', id: '<b>' },
    { ...LOOK, items: [{ id: 1 }, { id: 1 }] }, { ...LOOK, name_uz: ' ', name_ru: '' }, null, 'x',
  ];
  for (const [n, m] of sides) {
    const r = (m as Any).cleanLooks(raw);
    assertEquals(r.map((x: Any) => [x.id, x.name_ru, x.pct, x.photo, x.visible]), [['l1', 'Kuz', 90, '', true], ['l2', 'Осень', 10, 'https://x/a.jpg', false], ['l3', 'Осень', 10, '', true]], n);
    assertEquals(r[0].items, [{ id: 1, color: '#abcdef' }, { id: 2, color: null }], n);
    assertEquals((m as Any).cleanLooks('x'), []);
    assertEquals((m as Any).looksOf({ looks: r }).length, 2);
  }
});

Deno.test('a complete look takes its discount, one thing counts for one look only', () => {
  const l = (id: number, price: number, qty = 1) => ({ id, price, qty });
  const two = { ...LOOK, id: 'l2', pct: 50, items: [{ id: 2 }, { id: 3 }] };
  for (const [n, m] of sides) {
    const deals = (looks: Any, lines: Any) => (m as Any).lookDeals(looks, lines).map((x: Any) => [x.id, x.n, x.off]);
    assertEquals(deals([LOOK], [l(1, 100000), l(2, 50000)]), [['l1', 1, 15000]], n);
    assertEquals(deals([LOOK], [l(1, 100000, 5)]), [], n); // not complete
    assertEquals(deals([LOOK], [l(1, 100000, 2), l(1, 100000), l(2, 50000, 2)]), [['l1', 2, 30000]], n); // two sizes of one thing
    assertEquals(deals([LOOK, two], [l(1, 100000), l(2, 50000), l(3, 90000)]), [['l2', 1, 70000]], n); // the better one; thing 2 is used up
    assertEquals(deals([{ ...LOOK, pct: 0 }], [l(1, 100000), l(2, 50000)]), [], n);
  }
});

Deno.test('an order with a look: promo code, free delivery and the gift count after its discount', () => {
  const S = { ...settings, looks: [LOOK], free_from: 240000, gifts: [{ id: 'g1', from: 230000, product_id: null, name_uz: 'P', name_ru: 'Носки' }] };
  const promo = { code: 'SALE10', kind: 'percent', value: 10, min_total: 0, max_uses: null, used: 0, once_per_user: false, until: null, active: true };
  const [a, b] = sides.map(([, m]) => (m as Any).buildOrder([shirt, bag], S, body(), clock));
  assertEquals(a, b);
  // 2 shirts and a bag, 250 000: one look (150 000) takes 15 000.
  assertEquals([a.subtotal, a.look_discount, a.delivery_price, a.total, a.gift?.name_ru, a.looks[0].name_ru], [250000, 15000, 30000, 265000, 'Носки', 'Осень']);
  for (const [n, m] of sides) {
    const p = (m as Any).buildOrder([shirt, bag], S, body({}, { promo: 'sale10' }), clock, promo);
    assertEquals([p.discount, p.total, p.gift], [23500, 241500, null], n);
    assertEquals(code(() => (m as Any).buildOrder([shirt, bag], S, body({ look: 15000 }), clock)), 'ok', n);
    assertEquals(code(() => (m as Any).buildOrder([shirt, bag], S, body({ look: 0 }), clock)), 'stale', n); // the buyer saw another price
    const none = (m as Any).buildOrder([shirt, bag], settings, body(), clock);
    assertEquals([none.looks, none.look_discount], [null, 0], n);
  }
});

Deno.test('changing an order with a look: it stays while complete, even if the shop has removed it', () => {
  const S = { ...settings, looks: [LOOK] };
  const bought = { id: 'l1', name_uz: 'Kuz', name_ru: 'Осень', pct: 10, items: [{ id: 1 }, { id: 2 }], n: 1, off: 14000 };
  const o = { ...placed, items: [...placed.items, { id: 2, name_uz: 'Sumka', name_ru: 'Сумка', price: 50000, qty: 1, key: '|', tracked: false, size: null, color: null }],
    subtotal: 230000, looks: [bought], look_discount: 14000, total: 246000 };
  const all = [...mine, { id: 2, qty: 1 }];
  const same = edited(o, [shirt, bag], settings, change(all));
  assertEquals([same.look_discount, same.total, web.orderChanges(o, same)], [14000, 246000, []]);
  const less = edited(o, [shirt, bag], S, change(mine));
  assertEquals([less.looks, less.look_discount, less.total], [null, 0, 210000]);
  const more = edited(o, [shirt, bag], settings, change([...mine, { id: 2, qty: 2 }]));
  assertEquals([more.looks[0].n, more.look_discount, more.total], [2, 28000, 282000]);
});

Deno.test('the plan of posts: chosen times, no taken or past time; a wrong group is never everyone', () => {
  const now = Date.parse('2026-12-22T07:00:00Z'); // 12:00 in Tashkent
  for (const [n, m] of sides) {
    const plan = (...a: Any[]) => (m as Any).planPosts(...a);
    assertEquals(plan(4, '2026-12-22', ['19:00', '11:00'], ['2026-12-23T06:00:00+00:00'], now),
      ['2026-12-22T14:00:00.000Z', '2026-12-23T14:00:00.000Z', '2026-12-24T06:00:00.000Z', '2026-12-24T14:00:00.000Z'], n);
    assertEquals([plan(2, '2026-12-22', [], [], now), plan(2, '2026-12-22', ['03:33'], [], now), plan(2, 'x', ['11:00'], [], now)], [[], [], []], n);
    const g = (m as Any).cleanAudience;
    assertEquals([g(undefined), g({ kind: 'bought', x: 1 }), g({ kind: 'idle', days: '60' }), g({ kind: 'size', size: ' M ' })],
      [{ kind: 'all' }, { kind: 'bought' }, { kind: 'idle', days: 60 }, { kind: 'size', size: 'M' }], n);
    assertEquals([g({ kind: 'idle', days: 1 }), g({ kind: 'size' }), g({ kind: 'everyone' })], [null, null, null], n);
  }
});

Deno.test('why a post did not go out', () => {
  assertEquals([
    srv.postError({ ok: false, description: 'timeout' }), srv.postError({ error_code: 400, description: 'Bad Request: chat not found' }),
    srv.postError({ error_code: 403, description: 'Forbidden: bot is not a member of the channel chat' }), srv.postError({ error_code: 400, description: 'Bad Request: wrong file' }),
  ], ['lost', 'rights', 'rights', 'Bad Request: wrong file']);
});

Deno.test('the showroom is cleaned the same way on both sides', () => {
  for (const [n, m] of sides) {
    const f = (x: unknown) => (m as Any).cleanSettings({ showroom: x }).showroom;
    const empty = { on: false, addr_uz: '', addr_ru: '', hours: '', text_uz: '', text_ru: '', map: '', photos: [] };
    assertEquals([f(undefined), f('x'), f({ on: true }), f({ on: true, addr_ru: ' ' })], [empty, empty, empty, empty], n);
    assertEquals(f({ on: true, addr_ru: ' ул. 28 ', hours: '11–20', text_uz: 'Salom', map: 'http://yandex.uz/maps/-/CD1', photos: ['https://x/1.jpg', 'javascript:1', 'http://x/2.jpg', ...Array(5).fill('https://x/3.jpg')], x: 1 }),
      { on: true, addr_uz: 'ул. 28', addr_ru: 'ул. 28', hours: '11–20', text_uz: 'Salom', text_ru: 'Salom', map: 'https://yandex.uz/maps/-/CD1', photos: ['https://x/1.jpg', ...Array(3).fill('https://x/3.jpg')] }, n);
    const link = (m as Any).webLink;
    assertEquals([link('Noname, Ташкент\nhttps://yandex.uz/maps/-/CD1?a=1 '), link('yandex.uz/maps/org/noname/25171242693/'), link('ул. Навои 5'), link('javascript:alert(1)'), link('Навои/5'), link(null), link(`https://x/${'a'.repeat(600)}`)],
      ['https://yandex.uz/maps/-/CD1?a=1', 'https://yandex.uz/maps/org/noname/25171242693/', '', '', '', '', ''], n);
  }
  const x = web.cleanShowroom({ on: true, addr_uz: 'Navoiy 5' });
  assertEquals([web.showroomOf({ showroom: x })?.addr_ru, web.showroomOf({ showroom: { ...x, on: false } }), web.showroomOf({}), web.showroomOf(undefined)], ['Navoiy 5', null, null, null]);
  assertEquals([web.mapOf(x), web.mapOf({ ...x, map: 'https://yandex.uz/maps/-/CD1' })], ['https://yandex.uz/maps/?text=Navoiy%205', 'https://yandex.uz/maps/-/CD1']);
});
