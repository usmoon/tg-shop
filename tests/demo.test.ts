// The demo backend (js/demo.js) follows the same rules as the database: promo codes, ratings,
// back-in-stock requests and the report. Runs on Deno's localStorage.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';

localStorage.clear();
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
