// The demo backend (js/demo.js) follows the same rules as the database: promo codes, ratings,
// back-in-stock requests and the report. Runs on Deno's localStorage.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';

localStorage.clear();
// The demo waits a little before each answer, like a real server; the tests do not need the pause.
const later = globalThis.setTimeout;
// deno-lint-ignore no-explicit-any
globalThis.setTimeout = ((f: any) => later(f, 0)) as any;
const { demoCall, demoCatalog } = await import('../js/demo.js');
const { deliveryClock, variantKeys, variantQty } = await import('../js/shared.js');

const customer = (extra: Record<string, unknown> = {}) => ({
  name: 'Demo', phone: '+998901234567', delivery: 'pickup', address: '', payment: 'cash',
  date: deliveryClock().tomorrow, slot: '10:00 – 14:00', contact: 'phone', ...extra,
});

Deno.test('demo: promo codes, ratings, back in stock, report', async () => {
  const cat = await demoCatalog();
  assert(cat.categories.find((c: { id: number }) => c.id === 1).size_chart.includes('O‘lcham / Размер'));
  const p = cat.products.find((x: { track_stock: boolean; sizes: string[] }) => x.track_stock && x.sizes.length);
  const key = variantKeys(p).find((k: string) => variantQty(p, k.split('|')[0] || null, k.split('|')[1] || null) >= 2)!;
  const [color, size] = key.split('|');
  const items = [{ id: p.id, size: size || null, color: color || null, qty: 1 }];

  // 10 % off; the discount comes out of the goods, not the delivery.
  const a = await demoCall('promo', { code: ' sale10 ', subtotal: p.price });
  assertEquals(a.promo.code, 'SALE10');
  const o = await demoCall('order', { items, lang: 'ru', nonce: crypto.randomUUID(), customer: customer({ promo: 'sale10' }) });
  assertEquals(o.total, p.price - Math.floor(p.price / 10));
  await assertRejects(() => demoCall('promo', { code: 'NOPE', subtotal: 1 }), Error, 'promo');
  await assertRejects(() => demoCall('order', { items, lang: 'ru', nonce: crypto.randomUUID(), customer: customer({ promo: 'WELCOME' }) }), Error, 'promo_min');

  // Ratings only for delivered orders, once.
  await assertRejects(() => demoCall('rate', { id: o.id, rating: 5 }), Error, 'rated');
  await demoCall('admin.set_status', { id: o.id, status: 'done' });
  await demoCall('rate', { id: o.id, rating: 4, comment: 'Ok' });
  await assertRejects(() => demoCall('rate', { id: o.id, rating: 5 }), Error, 'rated');
  const { report } = await demoCall('admin.report', { period: 'all' });
  assertEquals([report.rating_n, report.rating_avg, report.discounts], [1, 4, Math.floor(p.price / 10)]);
  assertEquals(report.reviews[0].rating_comment, 'Ok');

  // A sold-out variant can be waited for; a restock "sends" it.
  const outKey = variantKeys(p).find((k: string) => (p.stock[k] ?? 0) === 0);
  if (outKey) {
    await demoCall('wait_stock', { id: p.id, key: outKey });
    assertEquals((await demoCall('admin.marketing')).waits, 1);
    await demoCall('admin.restock', { id: p.id, key: outKey, amount: 2 });
    assertEquals((await demoCall('admin.marketing')).waits, 0);
  }
  await assertRejects(() => demoCall('wait_stock', { id: p.id, key }), Error, 'in_stock');

  // Promo editor and news.
  await demoCall('admin.save_promo', { fresh: true, promo: { code: 'new-year', kind: 'percent', value: 15 } });
  await assertRejects(() => demoCall('admin.save_promo', { fresh: true, promo: { code: 'NEW-YEAR', value: 5 } }), Error, 'promo_exists');
  // A set of one-time codes.
  const { promos: set } = await demoCall('admin.promo_batch', { count: 20, name: ' Blogger ', promo: { kind: 'percent', value: 15, max_uses: 7 } });
  assertEquals([set.length, new Set(set.map((x: { batch: string }) => x.batch)).size], [20, 1]);
  assertEquals([set[0].max_uses, set[0].batch_name, set[0].used], [1, 'Blogger', 0]);
  assertEquals((await demoCall('promo', { code: set[0].code, subtotal: p.price })).promo.value, 15);
  for (const count of [0, 101]) {
    await assertRejects(() => demoCall('admin.promo_batch', { count, promo: { value: 10 } }), Error, 'batch_count');
  }
  await assertRejects(() => demoCall('admin.promo_batch', { count: 5, promo: { value: 0 } }), Error, 'promo_value');
  await demoCall('admin.delete_batch', { batch: set[0].batch });
  await assertRejects(() => demoCall('promo', { code: set[1].code, subtotal: p.price }), Error, 'promo');
  assertEquals((await demoCall('admin.marketing')).promos.some((x: { code: string }) => x.code === 'NEW-YEAR'), true);
  await demoCall('admin.broadcast', { text: 'Hello', test: false });
  await demoCall('admin.broadcast', { text: 'Hello again', test: false });
  await assertRejects(() => demoCall('admin.broadcast', { text: 'Third', test: false }), Error, 'news_limit');
  await assertRejects(() => demoCall('admin.export', {}), Error, 'demo_export');
  assertEquals((await demoCall('bought_together'))[p.id], undefined); // one product per order so far
});

Deno.test('demo: the buyer cancels a new order, the stock goes back; the report has views', async () => {
  const p = (await demoCatalog()).products.find((x: { track_stock: boolean; sizes: string[] }) => x.track_stock && x.sizes.length);
  const key = variantKeys(p).find((k: string) => variantQty(p, k.split('|')[0] || null, k.split('|')[1] || null) >= 1)!;
  const [color, size] = key.split('|');
  const make = () => demoCall('order', { items: [{ id: p.id, size: size || null, color: color || null, qty: 1 }], lang: 'ru', nonce: crypto.randomUUID(), customer: customer() });
  const stock = async () => (await demoCatalog()).products.find((x: { id: number }) => x.id === p.id).stock[key];
  const before = await stock();
  const o = await make();
  assertEquals(await stock(), before - 1);
  assertEquals((await demoCall('cancel', { id: o.id })).status, 'canceled');
  assertEquals(await stock(), before);
  const b = await make();
  await demoCall('admin.set_status', { id: b.id, status: 'accepted' });
  await assertRejects(() => demoCall('cancel', { id: b.id }), Error, 'confirmed');
  const { views } = await demoCall('admin.report', { period: '30d' });
  assert(views.viewers > 0 && views.items.length > 3);
});

Deno.test('demo: a sale in the shop, a receipt in the order, a sale with an end', async () => {
  const find = async (id: number) => (await demoCall('admin.data')).products.find((x: { id: number }) => x.id === id);
  const p = (await demoCatalog()).products.find((x: { track_stock: boolean; sizes: string[] }) => x.track_stock && x.sizes.length);
  const key = variantKeys(p).find((k: string) => p.stock[k] >= 2)!;
  const [color, size] = key.split('|');
  const was = (await demoCall('admin.report', { period: 'all' })).report;
  const req = { id: p.id, key, qty: 2, price: 1000, nonce: crypto.randomUUID() };
  const s = await demoCall('admin.store_sale', req);
  assertEquals((await demoCall('admin.store_sale', req)).sale.id, s.sale.id);
  assertEquals((await find(p.id)).stock[key], p.stock[key] - 2);
  await assertRejects(() => demoCall('admin.store_sale', { ...req, nonce: 'other-nonce', qty: 900 }), Error, 'unavailable');
  await assertRejects(() => demoCall('admin.store_sale', { ...req, nonce: 'other-nonce', price: 0 }), Error, 'bad_price');
  const { report } = await demoCall('admin.report', { period: 'all' });
  assertEquals([report.store_n, report.revenue - was.revenue, report.items - was.items], [1, 2000, 2]);
  await demoCall('admin.store_undo', { id: s.sale.id });
  await demoCall('admin.store_undo', { id: s.sale.id });
  assertEquals((await find(p.id)).stock[key], p.stock[key]);

  const o = await demoCall('order', {
    items: [{ id: p.id, size: size || null, color: color || null, qty: 1 }], shown: p.price, lang: 'ru', nonce: crypto.randomUUID(), customer: customer({ payment: 'card' }),
  });
  const { receipt_at } = await demoCall('receipt', { id: o.id, data: 'AAAA' });
  const mine = (await demoCall('my_orders')).orders.find((x: { id: number }) => x.id === o.id);
  assertEquals([mine.receipt_at, mine.receipt], [receipt_at, undefined], 'the buyer’s list has only the time');
  assertEquals((await demoCall('admin.order', { id: o.id })).order.receipt_url, 'data:image/jpeg;base64,AAAA');
  await demoCall('admin.set_paid', { id: o.id, paid: true });
  await assertRejects(() => demoCall('receipt', { id: o.id, data: 'AAAA' }), Error, 'receipt_paid');

  const { today } = deliveryClock();
  const full = await find(p.id);
  const save = (x: Record<string, unknown>) => demoCall('admin.save_product', { product: { ...full, price: 50000, old_price: 70000, ...x }, base: full.stock });
  assertEquals((await save({ sale_until: today })).product.sale_until, today);
  await assertRejects(() => save({ sale_until: '2020-01-01' }), Error, 'sale_date');
  assertEquals((await find(p.id)).price, 50000);
});

Deno.test('demo: an unpaid order is cancelled after the reminder; a receipt or the shop stops that', async () => {
  const p = (await demoCatalog()).products.find((x: { track_stock: boolean; sizes: string[] }) => x.track_stock && x.sizes.length);
  const key = variantKeys(p).find((k: string) => p.stock[k] >= 4)!;
  const [color, size] = key.split('|');
  const make = async (payment: string) => (await demoCall('order', {
    items: [{ id: p.id, size: size || null, color: color || null, qty: 1 }], shown: p.price, lang: 'ru', nonce: crypto.randomUUID(), customer: customer({ payment }),
  }));
  const get = async (id: number) => (await demoCall('admin.order', { id })).order;
  const stock = async () => (await demoCatalog()).products.find((x: { id: number }) => x.id === p.id).stock[key];
  const free = async () => { for (const o of (await demoCall('admin.orders', { filter: 'new' })).orders) await demoCall('admin.set_status', { id: o.id, status: 'done' }); };
  await free();
  const real = Date.now;
  const before = await stock();
  try {
    const a = await make('card');
    const b = await make('card');
    const c = await make('click');
    assert(a.pay_due && b.pay_due && !c.pay_due);
    await demoCall('receipt', { id: b.id, data: 'AAAA' });
    assertEquals((await get(b.id)).pay_due, null);
    assert((await demoCall('admin.set_status', { id: c.id, status: 'accepted' })).order.pay_due);
    assertEquals((await demoCall('admin.pay_hold', { id: c.id, on: true })).order.pay_due, null);
    await assertRejects(() => demoCall('admin.pay_hold', { id: c.id, on: true }), Error, 'stale');

    Date.now = () => real() + 60 * 3600e3;
    assertEquals((await get(a.id)).status, 'new', 'the reminder first');
    Date.now = () => real() + 64 * 3600e3;
    const gone = await get(a.id);
    assertEquals([gone.status, gone.canceled_by, gone.pay_due], ['canceled', 'unpaid', null]);
    assertEquals([(await get(b.id)).status, (await get(c.id)).status], ['new', 'accepted']);
    assertEquals(await stock(), before - 2);
  } finally {
    Date.now = real;
  }
  // Switched off: nothing waits any more.
  await demoCall('admin.pay_hold', { id: (await demoCall('admin.orders', { filter: 'active' })).orders[0].id, on: false });
  const { settings } = await demoCall('admin.data');
  await demoCall('admin.save_settings', { settings: { ...settings, pay_hours: 0 } });
  assert((await demoCall('admin.orders', { filter: 'all' })).orders.every((o: { pay_due: string | null }) => !o.pay_due));
});

Deno.test('demo: gifts for the sum, their stock, and the size hint', async () => {
  const d = await demoCall('admin.data');
  const hoodie = d.products.find((p: { fit: string }) => p.fit === 'large');
  assert(hoodie.model_photos.length && hoodie.photos.includes(hoodie.model_photos[0]));
  const { product: scarf } = await demoCall('admin.save_product', { product: { name_ru: 'Шарф', price: 70000, track_stock: true, stock: { '|': 1 } } });
  const { product: coat } = await demoCall('admin.save_product', { product: { name_ru: 'Пальто', price: 900000, sizes: ['S', 'M', 'L'], fit: 'small' } });
  assertEquals([coat.fit, coat.model_photos], ['small', []]);
  const { settings } = await demoCall('admin.save_settings', { settings: { ...d.settings, gifts: [{ from: 800000, product_id: scarf.id }, { from: 100000, name_ru: 'Носки' }] } });
  assertEquals(settings.gifts.map((g: { id: string; from: number }) => [g.id, g.from]), [['g2', 100000], ['g1', 800000]]);
  const buy = (gift: string | null) => demoCall('order', { items: [{ id: coat.id, size: 'M', qty: 1 }], gift, lang: 'ru', nonce: crypto.randomUUID(), customer: customer() });
  const left = async () => (await demoCall('admin.data')).products.find((p: { id: number }) => p.id === scarf.id).stock['|'];
  const o = await buy('g1');
  assertEquals([o.gift.name_ru, await left()], ['Шарф', 0]);
  await assertRejects(() => buy('g1'), Error, 'stale');
  assertEquals((await buy('g2')).gift.name_ru, 'Носки');
  await demoCall('cancel', { id: o.id });
  assertEquals(await left(), 1);
});

Deno.test('demo: the shop changes an order, many products at once, what the codes brought', async () => {
  localStorage.clear();
  const data = async () => await demoCall('admin.data');
  const { products } = await data();
  const p = products.find((x: { track_stock: boolean; stock: Record<string, number>; price: number }) => x.track_stock && Object.values(x.stock).filter((n) => n > 1).length > 1);
  const [k1, k2] = Object.keys(p.stock).filter((k) => p.stock[k] > 1);
  const it = (k: string, qty = 1) => ({ id: p.id, color: k.split('|')[0] || null, size: k.split('|')[1] || null, qty });
  const stock = async () => (await data()).products.find((x: { id: number }) => x.id === p.id).stock;
  const was = await stock();
  await demoCall('admin.save_promo', { fresh: true, promo: { code: 'BLOG', kind: 'percent', value: 10 } });
  const { id } = await demoCall('order', { items: [it(k1)], lang: 'ru', nonce: crypto.randomUUID(), customer: customer({ promo: 'BLOG' }) });
  const o = (await demoCall('admin.order', { id })).order;
  const send = (rev: number, items: unknown[], total: number) => demoCall('admin.edit_order', { id, rev, total, items,
    customer: { name: 'Demo', phone: '+998901234567', delivery: 'pickup', date: o.delivery_date, slot: o.delivery_slot } });
  const sum = p.price * 2 - Math.floor(p.price * 2 / 10);
  await assertRejects(() => send(0, [it(k2, 2)], 1), Error, 'stale');
  const r = await send(0, [it(k2, 2)], sum);
  assertEquals([r.order.total, r.order.rev, r.changed], [sum, 1, true]);
  assertEquals(await stock(), { ...was, [k2]: was[k2] - 2 });
  await assertRejects(() => send(0, [it(k1)], sum), Error, 'stale');
  assertEquals((await demoCall('admin.marketing')).promo_stats.filter((x: { key: string }) => x.key === 'BLOG').map((x: { orders: number; revenue: number }) => [x.orders, x.revenue]), [[1, sum]]);
  await demoCall('admin.set_status', { id, status: 'canceled' });
  assertEquals(await stock(), was);

  const ids = products.slice(0, 2).map((x: { id: number }) => x.id);
  const sale = await demoCall('admin.bulk_products', { ids, op: 'sale', pct: 20 });
  assertEquals(sale.products.length, 2);
  assert(sale.products.every((x: { price: number; old_price: number }) => x.price < x.old_price));
  await demoCall('admin.bulk_products', { ids, op: 'sale_off' });
  await demoCall('admin.bulk_products', { ids, op: 'hide' });
  assertEquals((await data()).products.filter((x: { id: number; visible: boolean }) => ids.includes(x.id) && !x.visible).length, 2);
  assertEquals((await demoCall('admin.bulk_products', { ids, op: 'delete' })).deleted.length, 2);
  assertEquals((await data()).products.length, products.length - 2);
});

Deno.test('demo: a ready look in the order, posts by a schedule, news for a group', async () => {
  localStorage.clear();
  const { lookParts, sizesFor, lookDeals, lookOff } = await import('../js/shared.js');
  // deno-lint-ignore no-explicit-any
  type Any = any;
  const cat = await demoCatalog();
  const look = cat.settings.looks[0];
  const parts = lookParts(look, cat.products) as Any[];
  assert(parts, 'the demo look can be bought');
  const items = parts.map((q) => ({ id: q.p.id, color: q.hex, size: q.p.sizes.length ? sizesFor(q.p, q.hex)[0] : null, qty: 1 }));
  const off = lookOff(lookDeals([look], parts.map((q) => ({ id: q.p.id, qty: 1, price: q.p.price }))));
  assert(off > 0);
  const send = (extra: Record<string, unknown>, c = {}) => demoCall('order', { items, lang: 'ru', nonce: crypto.randomUUID(), customer: customer(c), ...extra });
  await assertRejects(() => send({ look: 0 }), Error, 'stale');
  const discounts = async () => (await demoCall('admin.report', { period: 'all' })).report.discounts;
  const before = await discounts(); // the orders of the tests above are still there
  const o = await send({ look: off }, { promo: 'SALE10' });
  const sum = parts.reduce((a, q) => a + q.p.price, 0) - off;
  assertEquals(o.total, sum - Math.floor(sum / 10));
  assertEquals(await discounts() - before, off + Math.floor(sum / 10));

  const { tomorrow } = deliveryClock();
  const ids = cat.products.slice(0, 3).map((p: Any) => p.id);
  const plan = await demoCall('admin.plan_posts', { ids, start: tomorrow, times: ['11:00', '19:00'] });
  assertEquals([plan.added, plan.posts.length, plan.posts.map((x: Any) => x.product_id)], [3, 3, ids]);
  await assertRejects(() => demoCall('admin.plan_posts', { ids, start: tomorrow, times: [] }), Error, 'post_plan');
  assertEquals((await demoCall('admin.marketing')).posts, { n: 3, next: plan.posts[0].due_at });
  assertEquals((await demoCall('admin.drop_posts', { id: plan.posts[0].id })).posts.length, 2);
  assertEquals((await demoCall('admin.drop_posts', { all: true })).posts.length, 0);

  const size = items.find((i) => i.size)!.size;
  const m = await demoCall('admin.marketing');
  if (m.groups.all) {
    assertEquals([m.groups.bought, m.groups.never, m.groups.idle[60]], [1, 0, 0]);
    assert(m.groups.sizes.some((z: Any) => z.size === size));
    await assertRejects(() => demoCall('admin.broadcast', { text: 'Hello', audience: { kind: 'never' } }), Error, 'news_empty');
    await assertRejects(() => demoCall('admin.broadcast', { text: 'Hello', audience: { kind: 'x' } }), Error, 'bad_audience');
    await demoCall('admin.broadcast', { text: 'Hello', audience: { kind: 'size', size } });
    assertEquals((await demoCall('admin.marketing')).broadcasts[0].audience, { kind: 'size', size });
  }
});
