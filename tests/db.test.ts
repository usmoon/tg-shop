// Database rules on a real PostgreSQL (PGlite, in memory). Run: deno test -A tests/
import { PGlite } from 'npm:@electric-sql/pglite@0.3';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
// deno-lint-ignore-file no-explicit-any
import { salePrice } from '../js/shared.js';

const schema = await Deno.readTextFile(new URL('../supabase/schema.sql', import.meta.url));

async function freshDb() {
  const db = new PGlite();
  // What Supabase already has: API roles and the storage schema.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  `);
  await db.exec(schema);
  await db.exec(schema); // must be safe to run again on a live database
  return db;
}

const one = async (db: PGlite, sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0] as Record<string, any>;
const rpc = async (db: PGlite, fn: string, ...args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  const row = await one(db, `select public.${fn}(${ph}) as r`, args.map((a) => (a !== null && typeof a === 'object' ? JSON.stringify(a) : a)));
  return row.r;
};

async function product(db: PGlite, fields: Record<string, unknown>) {
  const r = await rpc(db, 'shop_save_product', null, {
    category_id: null, name_uz: 'Ko‘ylak', name_ru: 'Рубашка', desc_uz: '', desc_ru: '', price: 100000, old_price: null,
    sizes: ['M', 'L'], colors: [{ hex: '#111111', name_uz: 'Qora', name_ru: 'Чёрный' }], photos: [],
    in_stock: true, visible: true, is_new: false, track_stock: true, stock: { '#111111|M': 2, '#111111|L': 1 },
    ...fields,
  }, {});
  return r.product;
}

const order = (uid: number, items: unknown[], extra: Record<string, unknown> = {}) => ({
  tg_user_id: uid, tg_username: 'buyer', nonce: crypto.randomUUID(), lang: 'ru', customer_name: 'Test', phone: '+998901234567',
  delivery: 'courier', address: 'Tashkent', comment: '', payment: 'cash', items,
  subtotal: 100000, delivery_price: 0, total: 100000, delivery_date: '2026-12-24', delivery_slot: '10:00 – 14:00',
  contact_method: 'phone', location: null, open_limit: 3, ...extra,
});
const line = (p: any, key: string, qty = 1, extra: Record<string, unknown> = {}) =>
  ({ id: p.id, name_uz: p.name_uz, name_ru: p.name_ru, price: p.price, qty, key, tracked: p.track_stock, ...extra });
const stockOf = async (db: PGlite, id: number) => (await one(db, 'select stock from public.products where id = $1', [id])).stock;

Deno.test('order takes stock atomically, a repeated tap returns the same order', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const req = order(7, [line(p, '#111111|M', 2)]);
  const first = await rpc(db, 'shop_place_order', req);
  assertEquals(first.duplicate, false);
  assertEquals(first.stock, [{ id: p.id, key: '#111111|M', before: 2, after: 0 }]);
  const again = await rpc(db, 'shop_place_order', req);
  assertEquals(again.duplicate, true);
  assertEquals(again.order.id, first.order.id);
  assertEquals((await stockOf(db, p.id))['#111111|M'], 0);
  assertEquals(first.order.delivery_slot, '10:00 – 14:00');
  assertEquals(first.order.location, null);
});

Deno.test('not enough of one line refuses the whole order; stale price or visibility too', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  await assertRejects(() => rpc(db, 'shop_place_order', order(7, [line(p, '#111111|L', 1), line(p, '#111111|M', 3)])), Error, 'unavailable');
  assertEquals(await stockOf(db, p.id), { '#111111|M': 2, '#111111|L': 1 });
  await assertRejects(() => rpc(db, 'shop_place_order', order(7, [line(p, '#111111|X', 1)])), Error, 'unavailable');
  await assertRejects(() => rpc(db, 'shop_place_order', order(7, [line(p, '#111111|M', 1, { price: 1 })])), Error, 'stale');
  await assertRejects(() => rpc(db, 'shop_place_order', order(7, [line(p, '#111111|M', 1, { tracked: false })])), Error, 'stale');
  await db.query('update public.products set visible = false where id = $1', [p.id]);
  await assertRejects(() => rpc(db, 'shop_place_order', order(7, [line(p, '#111111|M', 1)])), Error, 'stale');
  assertEquals((await one(db, 'select count(*)::int as n from public.orders')).n, 0);
});

Deno.test('the last unit is sold once; untracked products follow the in-stock switch', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|L')]));
  await assertRejects(() => rpc(db, 'shop_place_order', order(2, [line(p, '#111111|L')])), Error, 'unavailable');
  const free = await product(db, { track_stock: false, stock: {}, sizes: [], colors: [] });
  await rpc(db, 'shop_place_order', order(3, [line(free, '|', 5)]));
  await db.query('update public.products set in_stock = false where id = $1', [free.id]);
  await assertRejects(() => rpc(db, 'shop_place_order', order(3, [line(free, '|')])), Error, 'unavailable');
});

Deno.test('at most 3 new orders per buyer; staff calls pass open_limit 0', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 50, '#111111|L': 50 } });
  for (let i = 0; i < 3; i++) await rpc(db, 'shop_place_order', order(9, [line(p, '#111111|M')]));
  await assertRejects(() => rpc(db, 'shop_place_order', order(9, [line(p, '#111111|M')])), Error, 'too_many_open');
  await rpc(db, 'shop_place_order', order(4, [line(p, '#111111|M')], { open_limit: 0 })); // a manager (no limit)
  for (let i = 0; i < 3; i++) await rpc(db, 'shop_place_order', order(4, [line(p, '#111111|M')], { open_limit: 0 }));
  const first = await one(db, 'select id from public.orders order by id limit 1');
  await rpc(db, 'shop_set_status', first.id, 'new', 'accepted', null);
  await rpc(db, 'shop_place_order', order(9, [line(p, '#111111|M')])); // a processed order frees a place
});

Deno.test('cancel returns stock exactly once, a cancelled order cannot be reopened', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const { order: o } = await rpc(db, 'shop_place_order', order(5, [line(p, '#111111|M', 2), line(p, '#111111|L', 1)]));
  assertEquals(await stockOf(db, p.id), { '#111111|M': 0, '#111111|L': 0 });
  await assertRejects(() => rpc(db, 'shop_set_status', o.id, 'accepted', 'canceled', null), Error, 'stale');
  const c = await rpc(db, 'shop_set_status', o.id, 'new', 'canceled', null);
  assertEquals(c.changed, true);
  assertEquals(c.order.stock_returned, true);
  assertEquals(await stockOf(db, p.id), { '#111111|M': 2, '#111111|L': 1 });
  assertEquals((await rpc(db, 'shop_set_status', o.id, null, 'canceled', null)).changed, false);
  assertEquals(await stockOf(db, p.id), { '#111111|M': 2, '#111111|L': 1 });
  await assertRejects(() => rpc(db, 'shop_set_status', o.id, null, 'accepted', null), Error, 'closed');
  await assertRejects(() => db.query("update public.orders set status = 'new' where id = $1", [o.id]), Error, 'closed');
});

Deno.test('courier is kept only while shipping; same status again changes nothing', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const { order: o } = await rpc(db, 'shop_place_order', order(5, [line(p, '#111111|M')]));
  const courier = { name: 'Aziz', phone: '+998900000000' };
  const s = await rpc(db, 'shop_set_status', o.id, 'new', 'shipping', courier);
  assertEquals(s.order.courier, courier);
  assertEquals((await rpc(db, 'shop_set_status', o.id, 'shipping', 'shipping', courier)).changed, false);
  const swap = await rpc(db, 'shop_set_status', o.id, 'shipping', 'shipping', { name: 'Bek', phone: '+998911111111' });
  assertEquals(swap.changed, true);
  assertEquals(swap.order.courier.name, 'Bek');
  const done = await rpc(db, 'shop_set_status', o.id, 'shipping', 'done', null);
  assertEquals(done.order.courier, null);
});

Deno.test('restock adds to the current amount; editor changes merge with sales made meanwhile', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const loaded = await stockOf(db, p.id); // the owner opens the editor: M 2, L 1
  await rpc(db, 'shop_place_order', order(5, [line(p, '#111111|M')])); // meanwhile one M is sold
  const r = await rpc(db, 'shop_restock', p.id, '#111111|L', 5);
  assertEquals([r.before, r.qty], [1, 6]);
  await assertRejects(() => rpc(db, 'shop_restock', p.id, '#111111|XL', 5), Error, 'stale');
  await assertRejects(() => rpc(db, 'shop_restock', p.id, '#111111|L', 0), Error, 'bad_amount');
  // The editor raises M from 2 to 5 (+3), keeps L, adds a new size XL with 4.
  const saved = await rpc(db, 'shop_save_product', p.id, { ...p, sizes: ['M', 'L', 'XL'], stock: { '#111111|M': 5, '#111111|L': 1, '#111111|XL': 4 } }, loaded);
  assertEquals(saved.product.stock, { '#111111|M': 4, '#111111|L': 6, '#111111|XL': 4 });
  assertEquals(saved.before, { '#111111|M': 1, '#111111|L': 6 });
  assertEquals(saved.product.sizes, ['M', 'L', 'XL']);
  assert(saved.product.version > p.version);
});

Deno.test('report counts orders, revenue without cancelled ones, paid sum and top products', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 10, '#111111|L': 10 } });
  const a = await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M', 2)], { subtotal: 200000, total: 200000 }));
  const b = await rpc(db, 'shop_place_order', order(2, [line(p, '#111111|L', 1)]));
  await db.query('update public.orders set paid = true where id = $1', [a.order.id]);
  await rpc(db, 'shop_set_status', b.order.id, 'new', 'canceled', null);
  const r = await rpc(db, 'shop_report', null);
  assertEquals([r.orders, r.canceled, r.revenue, r.paid, r.items], [2, 1, 200000, 200000, 2]);
  assertEquals(r.by_status, { new: 1, canceled: 1 });
  assertEquals(r.top[0].qty, 2);
  assertEquals((await rpc(db, 'shop_report', '2999-01-01')).orders, 0);
});

Deno.test('buyers cannot call the order functions with the public key', async () => {
  const db = await freshDb();
  await db.exec('set role anon');
  await assertRejects(() => rpc(db, 'shop_restock', 1, 'x', 1), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_place_order', {}), Error, 'permission denied');
  await assertRejects(() => db.query('select * from public.orders'), Error, 'permission denied');
  await assertRejects(() => db.query('select * from public.staff'), Error, 'permission denied');
});

// ---------- v3 ----------
const promo = (db: PGlite, fields: Record<string, unknown>) =>
  db.query(
    `insert into public.promos (code, kind, value, min_total, max_uses, once_per_user, until, active)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [fields.code ?? 'SALE10', fields.kind ?? 'percent', fields.value ?? 10, fields.min_total ?? 0, fields.max_uses ?? null,
      fields.once_per_user ?? true, fields.until ?? null, fields.active ?? true],
  );
const usedOf = async (db: PGlite, code: string) => (await one(db, 'select used from public.promos where code = $1', [code])).used;

Deno.test('promo code: the discount must match, counted once, once per buyer, cancel gives it back', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 50, '#111111|L': 50 } });
  await promo(db, { code: 'SALE10', value: 10 });
  const withCode = (uid: number, extra: Record<string, unknown> = {}) =>
    order(uid, [line(p, '#111111|M')], { promo_code: 'SALE10', discount: 10000, total: 90000, ...extra });
  await assertRejects(() => rpc(db, 'shop_place_order', withCode(1, { discount: 50000 })), Error, 'stale');
  await assertRejects(() => rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M')], { discount: 5000 })), Error, 'stale');
  const a = await rpc(db, 'shop_place_order', withCode(1));
  assertEquals([a.order.promo_code, a.order.discount], ['SALE10', 10000]);
  assertEquals(await usedOf(db, 'SALE10'), 1);
  await assertRejects(() => rpc(db, 'shop_place_order', withCode(1)), Error, 'promo_used');
  await rpc(db, 'shop_set_status', a.order.id, 'new', 'canceled', null);
  assertEquals(await usedOf(db, 'SALE10'), 0);
  await rpc(db, 'shop_set_status', a.order.id, null, 'canceled', null); // twice: still counted back once
  assertEquals(await usedOf(db, 'SALE10'), 0);
  await rpc(db, 'shop_place_order', withCode(1)); // after the cancel the buyer may use it again
  assertEquals(await usedOf(db, 'SALE10'), 1);
});

Deno.test('a set of one-time codes: each works for one order, a cancelled order gives it back', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 50, '#111111|L': 50 } });
  await promo(db, { code: 'ALONE' });
  await db.exec(`insert into public.promos (code, value, max_uses, batch, batch_name) values
    ('NN-7K4P2M', 10, 1, 'b1', 'blogger'), ('NN-3H8R9T', 10, 1, 'b1', 'blogger')`);
  assertEquals(await one(db, `select batch, batch_name from public.promos where code = 'ALONE'`), { batch: null, batch_name: '' });
  const req = (uid: number, code: string) => order(uid, [line(p, '#111111|M')], { promo_code: code, discount: 10000, total: 90000 });
  const a = await rpc(db, 'shop_place_order', req(1, 'NN-7K4P2M'));
  await assertRejects(() => rpc(db, 'shop_place_order', req(2, 'NN-7K4P2M')), Error, 'promo');
  await rpc(db, 'shop_place_order', req(2, 'NN-3H8R9T')); // the other codes of the set still work
  await rpc(db, 'shop_set_status', a.order.id, 'new', 'canceled', null);
  await rpc(db, 'shop_place_order', req(3, 'NN-7K4P2M'));
  // Editing a code (an upsert of its own fields) keeps it in the set.
  await db.exec(`insert into public.promos (code, value) values ('NN-3H8R9T', 20) on conflict (code) do update set value = excluded.value`);
  assertEquals((await one(db, `select batch from public.promos where code = 'NN-3H8R9T'`)).batch, 'b1');
  await db.exec(`delete from public.promos where batch = 'b1'`);
  assertEquals((await one(db, 'select count(*)::int as n from public.promos')).n, 1);
});

Deno.test('promo code: used up, expired, switched off, minimum sum; amount codes', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 50, '#111111|L': 50 } });
  await promo(db, { code: 'ONE', max_uses: 1, once_per_user: false });
  await promo(db, { code: 'OLD', until: '2020-01-01' });
  await promo(db, { code: 'OFF', active: false });
  await promo(db, { code: 'BIG', min_total: 500000 });
  await promo(db, { code: 'MINUS', kind: 'amount', value: 30000 });
  const req = (uid: number, code: string, discount: number) =>
    order(uid, [line(p, '#111111|M')], { promo_code: code, discount, total: 100000 - discount });
  await rpc(db, 'shop_place_order', req(1, 'ONE', 10000));
  await assertRejects(() => rpc(db, 'shop_place_order', req(2, 'ONE', 10000)), Error, 'promo');
  await assertRejects(() => rpc(db, 'shop_place_order', req(2, 'OLD', 10000)), Error, 'promo');
  await assertRejects(() => rpc(db, 'shop_place_order', req(2, 'OFF', 10000)), Error, 'promo');
  await assertRejects(() => rpc(db, 'shop_place_order', req(2, 'NOPE', 10000)), Error, 'promo');
  await assertRejects(() => rpc(db, 'shop_place_order', req(2, 'BIG', 10000)), Error, 'promo_min');
  const m = await rpc(db, 'shop_place_order', req(2, 'MINUS', 30000));
  assertEquals(m.order.total, 70000);
  const r = await rpc(db, 'shop_report', null);
  assertEquals(r.discounts, 40000);
});

Deno.test('back-in-stock requests are taken once the variant can be bought again', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 0, '#111111|L': 0 } });
  await db.query(`insert into public.stock_waits (product_id, vkey, tg_user_id, lang) values ($1, '#111111|M', 7, 'ru'), ($1, '#111111|L', 8, 'uz')`, [p.id]);
  assertEquals(await rpc(db, 'shop_take_waits', p.id), []);
  await rpc(db, 'shop_restock', p.id, '#111111|M', 3);
  assertEquals(await rpc(db, 'shop_take_waits', p.id), [{ vkey: '#111111|M', tg_user_id: 7, lang: 'ru' }]);
  assertEquals(await rpc(db, 'shop_take_waits', p.id), []); // sent once
  assertEquals((await one(db, 'select count(*)::int as n from public.stock_waits')).n, 1);
  // A product without stock counting follows its "in stock" switch.
  const bag = await product(db, { sizes: [], colors: [], track_stock: false, in_stock: false, stock: {} });
  await db.query(`insert into public.stock_waits (product_id, vkey, tg_user_id) values ($1, '|', 9)`, [bag.id]);
  assertEquals(await rpc(db, 'shop_take_waits', bag.id), []);
  await db.query('update public.products set in_stock = true where id = $1', [bag.id]);
  assertEquals((await rpc(db, 'shop_take_waits', bag.id)).length, 1);
});

Deno.test('ratings in the report; bought together lists products from the same orders', async () => {
  const db = await freshDb();
  const a = await product(db, { stock: { '#111111|M': 50, '#111111|L': 50 } });
  const b = await product(db, { name_ru: 'Брюки', stock: { '#111111|M': 50, '#111111|L': 50 } });
  const c = await product(db, { name_ru: 'Кепка', stock: { '#111111|M': 50, '#111111|L': 50 } });
  const o1 = await rpc(db, 'shop_place_order', order(1, [line(a, '#111111|M'), line(b, '#111111|M')]));
  await rpc(db, 'shop_place_order', order(2, [line(a, '#111111|L'), line(b, '#111111|L'), line(c, '#111111|L')]));
  const o3 = await rpc(db, 'shop_place_order', order(3, [line(a, '#111111|M'), line(c, '#111111|M')]));
  await rpc(db, 'shop_set_status', o3.order.id, 'new', 'canceled', null); // cancelled orders do not count
  const bt = await rpc(db, 'shop_bought_together');
  assertEquals(bt[String(a.id)], [b.id, c.id]);
  assertEquals(bt[String(c.id)], [a.id, b.id]);
  await db.query(`update public.orders set rating = 5, rating_comment = 'Super', rated_at = now() where id = $1`, [o1.order.id]);
  await db.query(`update public.orders set rating = 2, rated_at = now() - interval '1 hour' where id = $1`, [o3.order.id]);
  const r = await rpc(db, 'shop_report', null);
  assertEquals([r.rating_n, Number(r.rating_avg)], [2, 3.5]);
  assertEquals(r.reviews[0].rating_comment, 'Super');
  await assertRejects(() => db.query('update public.orders set rating = 6 where id = $1', [o1.order.id]), Error, 'check');
});

Deno.test('new tables are closed to the public key; bought together is open', async () => {
  const db = await freshDb();
  await db.exec('set role anon');
  for (const t of ['promos', 'customers', 'stock_waits', 'broadcasts', 'shop_kv']) {
    await assertRejects(() => db.query(`select * from public.${t}`), Error, 'permission denied');
  }
  await assertRejects(() => rpc(db, 'shop_take_waits', 1), Error, 'permission denied');
  assertEquals(await rpc(db, 'shop_bought_together'), {});
});

Deno.test('the scheduler key is made once and kept', async () => {
  const db = await freshDb();
  const k = (await one(db, `select value from public.shop_kv where key = 'cron_key'`)).value;
  assertEquals(k.length, 64);
  await db.exec(schema);
  assertEquals((await one(db, `select value from public.shop_kv where key = 'cron_key'`)).value, k);
  assertEquals((await one(db, 'select data from public.shop_settings')).data.remind_hours, 3);
});

Deno.test('favourites: a lower price is told once, only while it can be bought, only to subscribers', async () => {
  const db = await freshDb();
  const p = await product(db, { price: 200000 });
  const other = await product(db, { price: 50000 });
  await db.query(`insert into public.customers (tg_user_id, lang, news) values (1, 'ru', true), (2, 'uz', false), (3, 'uz', true)`);
  assertEquals(await rpc(db, 'shop_set_favs', 1, `{${p.id},${other.id}}`), 2);
  assertEquals(await rpc(db, 'shop_set_favs', 2, `{${p.id}}`), 1);
  assertEquals(await rpc(db, 'shop_set_favs', 3, `{${p.id}}`), 1);
  assertEquals(await rpc(db, 'shop_set_favs', 1, `{${p.id}}`), 1, 'a removed favourite goes');
  assertEquals(await rpc(db, 'shop_take_price_drops', p.id), [], 'same price: nothing');

  const save = (fields: Record<string, unknown>) => rpc(db, 'shop_save_product', p.id, { ...p, ...fields }, p.stock);
  await save({ price: 250000 });
  assertEquals(await rpc(db, 'shop_take_price_drops', p.id), [], 'dearer than seen: nothing');
  await save({ price: 180000, stock: { '#111111|M': 0, '#111111|L': 0 } });
  assertEquals(await rpc(db, 'shop_take_price_drops', p.id), [], 'sold out: the drop waits');
  await save({ price: 180000, stock: { '#111111|M': 0, '#111111|L': 0 } });
  await db.query(`update public.products set stock = '{"#111111|M": 3, "#111111|L": 0}' where id = $1`, [p.id]);
  const drops = await rpc(db, 'shop_take_price_drops', p.id);
  assertEquals(drops.map((d: any) => [d.tg_user_id, d.was, d.lang]).sort(), [[1, 200000, 'ru'], [3, 200000, 'uz']], 'buyer 2 has no news');
  assertEquals(await rpc(db, 'shop_take_price_drops', p.id), [], 'told once');
  assertEquals((await one(db, 'select price from public.fav_watch where tg_user_id = 2')).price, 180000, 'remembered for all');
  await rpc(db, 'shop_set_favs', 1, `{${p.id}}`);
  assertEquals((await one(db, 'select price from public.fav_watch where tg_user_id = 1')).price, 180000, 'kept favourite keeps its price');
});

Deno.test('morning summary: one day of orders, waiting orders, stock running out; claimed once a day', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 3, '#111111|L': 1 } });
  const q = await product(db, { name_ru: 'Брюки', stock: { '#111111|M': 0, '#111111|L': 5 } });
  const a = await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M', 2)], { total: 200000 }));
  const b = await rpc(db, 'shop_place_order', order(2, [line(q, '#111111|L', 1)], { total: 100000 }));
  await rpc(db, 'shop_set_status', b.order.id, null, 'canceled', null);
  await db.query(`insert into public.customers (tg_user_id) values (1), (2)`);
  await rpc(db, 'shop_place_order', order(3, [line(q, '#111111|L', 1)]));
  await db.query(`update public.orders set created_at = now() - interval '2 days' where tg_user_id = 3`);
  const d = await rpc(db, 'shop_digest', new Date(Date.now() - 86400e3).toISOString(), new Date(Date.now() + 1000).toISOString(), 2);
  assertEquals([d.orders, d.canceled, d.revenue, d.items, d.customers], [2, 1, 200000, 2, 2]);
  assertEquals(d.top.qty, 2);
  assertEquals(d.waiting, 2, 'new orders of any day');
  assertEquals(d.low.map((x: any) => [x.id, x.key, x.n]), [[p.id, '#111111|L', 1], [p.id, '#111111|M', 1]]);
  assertEquals(d.out.map((x: any) => [x.id, x.key]), [[q.id, '#111111|M']]);
  assertEquals([d.low_n, d.out_n], [2, 1]);
  assertEquals(await rpc(db, 'shop_claim_digest', '2026-12-22'), true);
  assertEquals(await rpc(db, 'shop_claim_digest', '2026-12-22'), false, 'the same day once');
  assertEquals(await rpc(db, 'shop_claim_digest', '2026-12-23'), true);
  assertEquals(await rpc(db, 'shop_claim_digest', '2026-12-22'), false, 'never back');
  assertEquals((await one(db, 'select data from public.shop_settings')).data.digest_hour, 9);
});

Deno.test('favourite and summary functions are closed to the public key', async () => {
  const db = await freshDb();
  await db.exec('set role anon');
  await assertRejects(() => db.query('select * from public.fav_watch'), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_set_favs', 1, '{1}'), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_take_price_drops', 1), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_claim_digest', '2026-12-22'), Error, 'permission denied');
});

Deno.test('an order keeps its delivery zone; a zone with a term has no delivery day', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const zone = { id: 'z2', name_uz: 'Viloyat', name_ru: 'Область', slots: false, days_min: 1, days_max: 2 };
  const r = await rpc(db, 'shop_place_order', order(7, [line(p, '#111111|M')], { zone, delivery_date: null, delivery_slot: '' }));
  assertEquals(r.order.zone, zone);
  assertEquals([r.order.delivery_date, r.order.delivery_slot], [null, '']);
  const plain = await rpc(db, 'shop_place_order', order(7, [line(p, '#111111|L')], { zone: null }));
  assertEquals(plain.order.zone, null);
  assertEquals(plain.order.delivery_slot, '10:00 – 14:00');
});

Deno.test('a buyer cancels only their own new, unpaid order; stock and promo code go back once', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  await db.exec(`insert into public.promos (code, kind, value) values ('TEN', 'percent', 10)`);
  const a = (await rpc(db, 'shop_place_order', order(7, [line(p, '#111111|M', 2)], { promo_code: 'TEN', discount: 10000, total: 90000 }))).order;
  assertEquals((await stockOf(db, p.id))['#111111|M'], 0);
  await assertRejects(() => rpc(db, 'shop_cancel_by_buyer', a.id, 8), Error, 'not_found');
  const r = await rpc(db, 'shop_cancel_by_buyer', a.id, 7);
  assertEquals([r.changed, r.order.status, r.order.canceled_by, r.order.stock_returned], [true, 'canceled', 'buyer', true]);
  assertEquals((await stockOf(db, p.id))['#111111|M'], 2);
  assertEquals((await one(db, `select used from public.promos where code = 'TEN'`)).used, 0);
  const again = await rpc(db, 'shop_cancel_by_buyer', a.id, 7);
  assertEquals(again.changed, false, 'a second tap changes nothing');
  assertEquals((await stockOf(db, p.id))['#111111|M'], 2);
  await assertRejects(() => rpc(db, 'shop_set_status', a.id, 'new', 'accepted'), Error, 'stale');

  const b = (await rpc(db, 'shop_place_order', order(7, [line(p, '#111111|M')]))).order;
  await rpc(db, 'shop_set_status', b.id, 'new', 'accepted');
  await assertRejects(() => rpc(db, 'shop_cancel_by_buyer', b.id, 7), Error, 'confirmed');
  const c = (await rpc(db, 'shop_place_order', order(7, [line(p, '#111111|L')]))).order;
  await db.query('update public.orders set paid = true where id = $1', [c.id]);
  await assertRejects(() => rpc(db, 'shop_cancel_by_buyer', c.id, 7), Error, 'paid_order');
  assertEquals(await stockOf(db, p.id), { '#111111|M': 1, '#111111|L': 0 });
  const d = (await rpc(db, 'shop_set_status', b.id, 'accepted', 'canceled')).order;
  assertEquals(d.canceled_by, null, 'cancelled by the shop');
});

Deno.test('product views: people are counted once, without their ids; the team and old orders are left out', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 50, '#111111|L': 50 } });
  const q = await product(db, {});
  const hidden = await product(db, { visible: false });
  const empty = await rpc(db, 'shop_view_stats', null, '{}');
  assertEquals([empty.viewers, empty.items, empty.since], [0, [], null]);
  // An order made before the first view must not look like "everyone bought".
  const old = (await rpc(db, 'shop_place_order', order(50, [line(q, '#111111|M')]))).order;
  await db.query(`update public.orders set created_at = now() - interval '5 days' where id = $1`, [old.id]);

  assertEquals(await rpc(db, 'shop_add_views', 1, `{${p.id},${q.id},${hidden.id},99999}`, '{}'), 2, 'only products on sale');
  await rpc(db, 'shop_add_views', 1, `{${p.id}}`, `{${p.id}}`);
  await rpc(db, 'shop_add_views', 1, `{${p.id}}`, '{}'); // the cart mark stays
  await rpc(db, 'shop_add_views', 2, `{${p.id}}`, null);
  await rpc(db, 'shop_add_views', 3, null, `{${p.id}}`);
  assertEquals((await one(db, 'select count(*)::int as n from public.product_views')).n, 4);
  const viewers = (await db.query('select viewer from public.product_views')).rows.map((r: any) => r.viewer);
  assert(viewers.every((v: string) => /^[0-9a-f]{16}$/.test(v)), 'no Telegram ids');

  await rpc(db, 'shop_place_order', order(3, [line(p, '#111111|M')]));
  await rpc(db, 'shop_place_order', order(4, [line(p, '#111111|L')])); // bought without a recorded view
  await rpc(db, 'shop_place_order', order(900, [line(p, '#111111|M')])); // the owner's test order
  const c = (await rpc(db, 'shop_place_order', order(2, [line(p, '#111111|M')]))).order;
  await rpc(db, 'shop_cancel_by_buyer', c.id, 2);
  const s = await rpc(db, 'shop_view_stats', null, '{900}');
  assertEquals([s.viewers, s.carted, s.buyers], [4, 3, 2]);
  assertEquals(s.items, [
    { id: p.id, viewers: 4, carted: 3, buyers: 2 },
    { id: q.id, viewers: 1, carted: 0, buyers: 0 },
  ]);

  // Another day of the same person is not another person; a period starts at its own day.
  await db.query(`insert into public.product_views select product_id, viewer, day - 3, false from public.product_views where product_id = $1`, [q.id]);
  assertEquals((await rpc(db, 'shop_view_stats', null, '{900}')).items[1], { id: q.id, viewers: 1, carted: 0, buyers: 0 });
  const today = (await one(db, `select (now() at time zone 'Asia/Tashkent')::date::text as d`)).d;
  assertEquals((await rpc(db, 'shop_view_stats', new Date().toISOString(), '{}')).since, today);
});

Deno.test('cancel and view functions are closed to the public key', async () => {
  const db = await freshDb();
  await db.exec('set role anon');
  await assertRejects(() => db.query('select * from public.product_views'), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_cancel_by_buyer', 1, 1), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_add_views', 1, '{1}', '{}'), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_view_stats', null, '{}'), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_viewer', 1), Error, 'permission denied');
});

// ---------- v7 ----------
const sale = (id: number, extra: Record<string, unknown> = {}) =>
  ({ id, key: '#111111|M', qty: 1, price: 90000, nonce: crypto.randomUUID(), sold_by: 99, ...extra });

Deno.test('a sale in the shop takes stock once, is in the report and the summary, and can be undone once', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 3, '#111111|L': 1 } });
  await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|L', 1)]));
  const req = sale(p.id, { qty: 2 });
  const a = await rpc(db, 'shop_store_sale', req);
  assertEquals([a.before, a.after, a.duplicate, a.product.stock['#111111|M'], a.sale.took_stock], [3, 1, false, 1, true]);
  assertEquals([a.sale.size, a.sale.color.name_ru, a.sale.color.photos], ['M', 'Чёрный', undefined]);
  const again = await rpc(db, 'shop_store_sale', req);
  assertEquals([again.duplicate, again.sale.id], [true, a.sale.id], 'a repeated tap is the same sale');
  assertEquals((await stockOf(db, p.id))['#111111|M'], 1);

  const r = await rpc(db, 'shop_report', null);
  assertEquals([r.orders, r.revenue, r.paid, r.items], [1, 280000, 180000, 3]);
  assertEquals([r.store_n, r.store_items, r.store_revenue], [1, 2, 180000]);
  assertEquals([r.top.length, r.top[0].qty, r.top[0].amount], [1, 3, 280000]);
  assertEquals([r.store[0].id, r.store[0].amount, r.store[0].size], [a.sale.id, 180000, 'M']);
  const day = [new Date(Date.now() - 86400e3).toISOString(), new Date(Date.now() + 1000).toISOString(), 2];
  const d = await rpc(db, 'shop_digest', ...day);
  assertEquals([d.orders, d.revenue, d.items, d.store_n, d.store_revenue, d.top.qty], [1, 280000, 3, 1, 180000, 3]);

  const u = await rpc(db, 'shop_store_undo', a.sale.id);
  assertEquals([u.changed, u.returned, u.product.stock['#111111|M']], [true, true, 3]);
  assertEquals((await rpc(db, 'shop_store_undo', a.sale.id)).changed, false);
  assertEquals((await stockOf(db, p.id))['#111111|M'], 3, 'the stock comes back once');
  const after = await rpc(db, 'shop_report', null);
  assertEquals([after.revenue, after.store_n, after.store], [100000, 0, []]);
});

Deno.test('a sale in the shop: not more than there is, any price, products without counted stock', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  await assertRejects(() => rpc(db, 'shop_store_sale', sale(p.id, { qty: 3 })), Error, 'unavailable');
  await assertRejects(() => rpc(db, 'shop_store_sale', sale(p.id, { key: '#111111|XXL' })), Error, 'stale');
  await assertRejects(() => rpc(db, 'shop_store_sale', sale(p.id, { qty: 0 })), Error, 'bad_amount');
  await assertRejects(() => rpc(db, 'shop_store_sale', sale(p.id, { price: 0 })), Error, 'bad_price');
  await assertRejects(() => rpc(db, 'shop_store_sale', sale(999)), Error, 'not_found');
  assertEquals(await stockOf(db, p.id), { '#111111|M': 2, '#111111|L': 1 });
  assertEquals((await one(db, 'select count(*)::int as n from public.store_sales')).n, 0);

  const q = await product(db, { track_stock: false, stock: {}, name_ru: 'Сумка' });
  const s = await rpc(db, 'shop_store_sale', sale(q.id, { key: '|', qty: 4 }));
  assertEquals([s.sale.took_stock, s.before, s.sale.size, s.sale.color], [false, null, null, null]);
  // A deleted product stays in the report under its name; undoing has no stock to return.
  await db.query('delete from public.products where id = $1', [q.id]);
  const r = await rpc(db, 'shop_report', null);
  assertEquals([r.store_n, r.revenue, r.top[0].name_ru], [1, 360000, 'Сумка']);
  assertEquals((await rpc(db, 'shop_store_undo', s.sale.id)).returned, false);
});

Deno.test('a payment receipt: only for the buyer’s own open unpaid order, five times at most', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const { order: o } = await rpc(db, 'shop_place_order', order(7, [line(p, '#111111|M', 1)], { payment: 'card' }));
  await assertRejects(() => rpc(db, 'shop_set_receipt', o.id, 8, 'x/1.jpg'), Error, 'not_found');
  const a = await rpc(db, 'shop_set_receipt', o.id, 7, 'x/1.jpg');
  assertEquals([a.old, a.order.receipt, a.order.receipt_n], [null, 'x/1.jpg', 1]);
  assert(a.order.receipt_at);
  assertEquals((await rpc(db, 'shop_set_receipt', o.id, 7, 'x/2.jpg')).old, 'x/1.jpg', 'the replaced photo can be deleted');
  await db.query('update public.orders set paid = true where id = $1', [o.id]);
  await assertRejects(() => rpc(db, 'shop_set_receipt', o.id, 7, 'x/3.jpg'), Error, 'receipt_paid');
  await db.query('update public.orders set paid = false, receipt_n = 5 where id = $1', [o.id]);
  await assertRejects(() => rpc(db, 'shop_set_receipt', o.id, 7, 'x/3.jpg'), Error, 'receipt_limit');
  await rpc(db, 'shop_set_status', o.id, null, 'canceled', null);
  await assertRejects(() => rpc(db, 'shop_set_receipt', o.id, 7, 'x/3.jpg'), Error, 'closed');
  assertEquals((await one(db, `select public from storage.buckets where id = 'receipts'`)).public, false);
});

Deno.test('a sale with an end: the last day still counts, the next day the regular price is back', async () => {
  const db = await freshDb();
  const day = async (n: number) => (await one(db, `select to_char((now() at time zone 'Asia/Tashkent')::date + $1::int, 'YYYY-MM-DD') as d`, [n])).d;
  const over = await product(db, { price: 80000, old_price: 100000, sale_until: await day(-1) });
  const last = await product(db, { price: 80000, old_price: 100000, sale_until: await day(0) });
  const open = await product(db, { price: 80000, old_price: 100000, sale_until: null });
  assertEquals(await rpc(db, 'shop_end_sales'), [over.id]);
  const get = (id: number) => one(db, 'select price, old_price, sale_until::text, version from public.products where id = $1', [id]);
  assertEquals(await get(over.id), { price: 100000, old_price: null, sale_until: null, version: over.version + 1 });
  assertEquals(await get(last.id), { price: 80000, old_price: 100000, sale_until: await day(0), version: last.version });
  assertEquals((await get(open.id)).price, 80000);
  assertEquals(await rpc(db, 'shop_end_sales'), []);
  // The editor changes and clears the day.
  const fields = { ...last, sale_until: await day(3) };
  assertEquals((await rpc(db, 'shop_save_product', last.id, fields, last.stock)).product.sale_until, await day(3));
  assertEquals((await rpc(db, 'shop_save_product', last.id, { ...fields, sale_until: null }, last.stock)).product.sale_until, null);
});

Deno.test('shop sales, receipts and the end of sales are closed to the public key', async () => {
  const db = await freshDb();
  await db.exec('set role anon');
  await assertRejects(() => db.query('select * from public.store_sales'), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_store_sale', {}), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_store_undo', 1), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_set_receipt', 1, 1, 'x'), Error, 'permission denied');
  await assertRejects(() => rpc(db, 'shop_end_sales'), Error, 'permission denied');
});

// ---------------------------------------------------------------- v8: the time to pay
const { payTimes } = await import('../js/shared.js');
const HOUR = 3600e3;
const ms = (x: unknown) => new Date(x as string).getTime();
const setHours = (db: PGlite, h: number) =>
  db.query(`update public.shop_settings set data = data || jsonb_build_object('pay_hours', $1::int) where id = 1`, [h]);
const orderRow = (db: PGlite, id: number) => one(db, 'select * from public.orders where id = $1', [id]);
// Puts the reminder and the end of the time where the test needs them.
const shift = (db: PGlite, id: number, remind: string, due: string) =>
  db.query('update public.orders set pay_remind_at = $2, pay_due = $3 where id = $1', [id, remind, due]);
const NOON = '2026-12-24T12:00:00+05:00';
const at = (hhmm: string, day = 24) => `2026-12-${day}T${hhmm}:00+05:00`;

Deno.test('the time to pay: the database and the storefront count the same, reminders only by day', async () => {
  const db = await freshDb();
  for (const hours of [3, 6, 12, 24, 48]) {
    for (let h = 0; h < 24; h++) {
      const from = Date.parse(`2026-12-22T${String(h).padStart(2, '0')}:37:00+05:00`);
      const r = await one(db, 'select * from public.shop_pay_times($1, $2)', [new Date(from).toISOString(), hours]);
      const js = payTimes(from, hours);
      assertEquals([ms(r.remind_at), ms(r.due)], [js.remind, js.due], `${hours} h from ${h}:37`);
      const local = new Date(js.remind + 5 * HOUR).getUTCHours();
      assert(local >= 9 && local < 21, 'by day');
      assert(js.due >= from + hours * HOUR, 'never shorter than promised');
      assert(js.due <= from + (hours + 12.01) * HOUR, 'longer by one night at most');
    }
  }
  const day = payTimes(Date.parse(at('14:00')), 24);
  assertEquals([day.remind, day.due], [Date.parse(at('11:00', 25)), Date.parse(at('14:00', 25))]);
  const night = payTimes(Date.parse(at('20:00')), 3); // would end at 23:00 → the next morning
  assertEquals([night.remind, night.due], [Date.parse(at('09:00', 25)), Date.parse(at('10:00', 25))]);
});

Deno.test('the time to pay runs only while the shop waits for the money', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 90, '#111111|L': 1 } });
  const place = async (payment: string) => (await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M')], { payment, open_limit: 0 }))).order;
  const status = (id: number, to: string) => rpc(db, 'shop_set_status', id, null, to, null);

  const card = await place('card');
  assert(card.pay_due && card.pay_remind_at && !card.pay_reminded_at, 'a transfer: from the order itself');
  assertEquals((await place('cash')).pay_due, null);
  const click = await place('click');
  assertEquals(click.pay_due, null, 'agreed with the manager first');
  assert((await status(click.id, 'accepted')).order.pay_due, 'starts when the shop accepts the order');
  const cash = await place('cash');
  assertEquals((await status(cash.id, 'accepted')).order.pay_due, null);

  // Accepting a transfer order goes on with the same time.
  await shift(db, card.id, at('11:00'), at('14:00'));
  assertEquals(ms((await status(card.id, 'accepted')).order.pay_due), Date.parse(at('14:00')));
  // With the courier it stops; back in "accepted" the whole time starts again.
  assertEquals((await status(card.id, 'shipping')).order.pay_due, null);
  const again = (await status(card.id, 'accepted')).order;
  assert(again.pay_due && ms(again.pay_due) !== Date.parse(at('14:00')));

  // Paid, then the mark is taken off: not cancelled at once, the time starts again.
  await shift(db, card.id, '2020-01-01T10:00:00Z', '2020-01-01T13:00:00Z');
  await db.query('update public.orders set paid = true where id = $1', [card.id]);
  assertEquals((await orderRow(db, card.id)).pay_due, null);
  await db.query('update public.orders set paid = false where id = $1', [card.id]);
  assert(ms((await orderRow(db, card.id)).pay_due) > Date.now());

  // The shop's "do not cancel", and back.
  await db.query('update public.orders set pay_hold = true where id = $1', [card.id]);
  assertEquals((await orderRow(db, card.id)).pay_due, null);
  await db.query('update public.orders set pay_hold = false where id = $1', [card.id]);
  assert(ms((await orderRow(db, card.id)).pay_due) > Date.now());

  // A receipt stops it for good.
  await rpc(db, 'shop_set_receipt', card.id, 1, 'x/1.jpg');
  assertEquals((await orderRow(db, card.id)).pay_due, null);

  // Switched off or broken settings: no time, and orders still go through.
  await setHours(db, 0);
  assertEquals((await place('card')).pay_due, null);
  await db.query(`update public.shop_settings set data = data || '{"pay_hours": "abc"}' where id = 1`);
  const none = await place('card');
  assertEquals(none.pay_due, null);
  // Switching it on does not touch orders that are already there.
  await setHours(db, 24);
  await status(none.id, 'accepted');
  assertEquals((await orderRow(db, none.id)).pay_due, null);
});

Deno.test('a reminder comes first, then the order is cancelled once: stock and promo code go back', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  await db.query(`insert into public.promos (code, kind, value) values ('TEN', 'percent', 10)`);
  const { order: o } = await rpc(db, 'shop_place_order', order(5, [line(p, '#111111|M', 2)],
    { payment: 'card', promo_code: 'TEN', discount: 10000, total: 90000 }));
  const remind = (now: string) => rpc(db, 'shop_take_pay_reminder', now);
  const cancel = (now: string) => rpc(db, 'shop_cancel_unpaid', now);

  await shift(db, o.id, at('11:00'), at('14:00'));
  assertEquals(await remind(at('10:59')), null, 'too early');
  assertEquals(await cancel(at('15:00')), null, 'never without a reminder');
  const r = await remind(at('11:04'));
  assertEquals([r.id, ms(r.pay_reminded_at), ms(r.pay_due)], [o.id, Date.parse(at('11:04')), Date.parse(at('14:04'))], 'the promised 3 hours');
  assertEquals(await remind(at('11:09')), null, 'one reminder');
  assertEquals(await cancel(at('14:03')), null);
  const c = await cancel(at('14:05'));
  assertEquals([c.id, c.status, c.canceled_by, c.stock_returned, c.pay_due], [o.id, 'canceled', 'unpaid', true, null]);
  assertEquals(await stockOf(db, p.id), { '#111111|M': 2, '#111111|L': 1 });
  assertEquals((await one(db, `select used from public.promos where code = 'TEN'`)).used, 0);
  assertEquals(await cancel(at('14:10')), null);
  assertEquals(await stockOf(db, p.id), { '#111111|M': 2, '#111111|L': 1 });
  await assertRejects(() => rpc(db, 'shop_set_status', o.id, null, 'accepted', null), Error, 'closed');
});

Deno.test('a late timer still gives the promised time; no reminders at night; receipts and payments win', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 90, '#111111|L': 1 } });
  const place = async () => (await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M')], { payment: 'card', open_limit: 0 }))).order;
  const remind = (now: string) => rpc(db, 'shop_take_pay_reminder', now);
  const cancel = (now: string) => rpc(db, 'shop_cancel_unpaid', now);

  const late = await place();
  await shift(db, late.id, at('11:00', 20), at('14:00', 20)); // the timer stood still for days
  assertEquals(await cancel(at('03:00')), null);
  assertEquals(await remind(at('03:00')), null, 'night');
  assertEquals(await remind(at('08:59')), null);
  assertEquals(ms((await remind(at('09:01'))).pay_due), Date.parse(at('12:01')));
  assertEquals((await cancel(at('12:02'))).id, late.id);

  const [paid, receipt, held, sent] = [await place(), await place(), await place(), await place()];
  for (const o of [paid, receipt, held, sent]) await shift(db, o.id, at('09:00'), at('11:00'));
  for (let i = 0; i < 4; i++) assert(await remind(at('09:05')));
  assertEquals(await remind(at('09:05')), null);
  await db.query('update public.orders set paid = true where id = $1', [paid.id]);
  await rpc(db, 'shop_set_receipt', receipt.id, 1, 'x/2.jpg');
  await db.query('update public.orders set pay_hold = true where id = $1', [held.id]);
  await rpc(db, 'shop_set_status', sent.id, null, 'shipping', { name: 'Ali', phone: '+998901112233' });
  assertEquals(await cancel(NOON), null);
  assertEquals((await one(db, `select count(*)::int as n from public.orders where status = 'canceled'`)).n, 1);
});

Deno.test('the pay term functions are closed to the public key', async () => {
  const db = await freshDb();
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`);
    for (const fn of ['shop_take_pay_reminder()', 'shop_cancel_unpaid()']) {
      await assertRejects(() => db.query(`select public.${fn}`), Error, 'permission denied');
    }
    await db.exec('reset role');
  }
});

// ---------------------------------------------------------------- v11
const giftOf = (p: any, key: string, extra: Record<string, unknown> = {}) =>
  ({ id: 'g1', from: 50000, name_uz: p.name_uz, name_ru: p.name_ru, product_id: p.id, color: null, key, tracked: p.track_stock, photo: null, ...extra });

Deno.test('a gift takes its own piece and gives it back once; the sums and reports do not count it', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const scarf = await product(db, { name_ru: 'Шарф', price: 70000, sizes: [], colors: [], stock: { '|': 1 } });
  const r = await rpc(db, 'shop_place_order', order(7, [line(p, '#111111|M')], { gift: giftOf(scarf, '|') }));
  assertEquals([r.order.gift.name_ru, r.order.items.length, r.order.total], ['Шарф', 1, 100000]);
  assertEquals(r.stock.map((m: any) => [m.id, m.before, m.after]), [[p.id, 2, 1], [scarf.id, 1, 0]], 'the owner hears that it has run out');
  assertEquals((await stockOf(db, scarf.id))['|'], 0);
  const report = await rpc(db, 'shop_report', null);
  assertEquals([report.items, report.top.length, report.revenue], [1, 1, 100000]);
  assertEquals(await rpc(db, 'shop_bought_together'), {});

  // The last scarf is gone: the next order with it is refused as a whole.
  await assertRejects(() => rpc(db, 'shop_place_order', order(8, [line(p, '#111111|M')], { gift: giftOf(scarf, '|') })), Error, 'stale');
  assertEquals((await stockOf(db, p.id))['#111111|M'], 1);

  await rpc(db, 'shop_cancel_by_buyer', r.order.id, 7);
  await rpc(db, 'shop_set_status', r.order.id, null, 'canceled');
  assertEquals([(await stockOf(db, scarf.id))['|'], (await stockOf(db, p.id))['#111111|M']], [1, 2], 'back once');
});

Deno.test('a gift: just a name, a product without counted stock, the same product bought and given', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const text = { id: 'g1', from: 50000, name_uz: 'Paypoq', name_ru: 'Носки', product_id: null, color: null, key: '|', tracked: false, photo: null };
  const a = await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M')], { gift: text }));
  assertEquals([a.order.gift, a.stock.length], [text, 1]);
  await rpc(db, 'shop_set_status', a.order.id, 'new', 'canceled');
  assertEquals(await stockOf(db, p.id), { '#111111|M': 2, '#111111|L': 1 });
  assertEquals((await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M')], { gift: null }))).order.gift, null);

  const cap = await product(db, { sizes: [], colors: [], track_stock: false, stock: {} });
  assertEquals((await rpc(db, 'shop_place_order', order(2, [line(p, '#111111|M')], { gift: giftOf(cap, '|') }))).order.gift.product_id, cap.id);
  await db.query('update public.products set in_stock = false where id = $1', [cap.id]);
  await assertRejects(() => rpc(db, 'shop_place_order', order(3, [line(p, '#111111|L')], { gift: giftOf(cap, '|') })), Error, 'stale');
  await db.query('update public.products set in_stock = true, visible = false where id = $1', [cap.id]);
  await assertRejects(() => rpc(db, 'shop_place_order', order(3, [line(p, '#111111|L')], { gift: giftOf(cap, '|') })), Error, 'stale');

  const scarf = await product(db, { sizes: [], colors: [], stock: { '|': 3 } });
  const both = await rpc(db, 'shop_place_order', order(4, [line(scarf, '|', 2)], { gift: giftOf(scarf, '|') }));
  assertEquals(both.stock.map((m: any) => [m.before, m.after]), [[3, 1], [1, 0]]);
  await rpc(db, 'shop_set_status', both.order.id, null, 'canceled');
  assertEquals((await stockOf(db, scarf.id))['|'], 3);
});

Deno.test('size hint and photos on a model are saved; an older editor leaves them as they are', async () => {
  const db = await freshDb();
  const plain = await product(db, {});
  assertEquals([plain.fit, plain.model_photos], ['', []]);
  const p = await product(db, { photos: ['https://x/1.jpg', 'https://x/2.jpg'], fit: 'small', model_photos: ['https://x/2.jpg'] });
  assertEquals([p.fit, p.model_photos], ['small', ['https://x/2.jpg']]);
  const { fit: _f, model_photos: _m, ...old } = p;
  const kept = (await rpc(db, 'shop_save_product', p.id, { ...old, price: 90000 }, p.stock)).product;
  assertEquals([kept.price, kept.fit, kept.model_photos], [90000, 'small', ['https://x/2.jpg']]);
  const off = (await rpc(db, 'shop_save_product', p.id, { ...p, fit: '', model_photos: [] }, p.stock)).product;
  assertEquals([off.fit, off.model_photos], ['', []]);
  await assertRejects(() => rpc(db, 'shop_save_product', p.id, { ...p, fit: 'huge' }, p.stock), Error, 'products_fit_check');
});

Deno.test('the shop changes an order: only the difference leaves the stock, the gift moves too', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 5, '#111111|L': 2 } });
  const bag = await product(db, { name_ru: 'Сумка', price: 250000, sizes: [], colors: [], stock: { '|': 3 } });
  const stockOf = async (id: number) => (await one(db, 'select stock from public.products where id = $1', [id])).stock;
  const gift = { id: 'g1', from: 1, name_uz: 'x', name_ru: 'x', product_id: bag.id, color: null, key: '|', tracked: true, photo: null };
  const { order: o } = await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M')], { gift }));
  assertEquals([await stockOf(p.id), await stockOf(bag.id)], [{ '#111111|M': 4, '#111111|L': 2 }, { '|': 2 }]);
  const now = (items: unknown[], extra: Record<string, unknown> = {}) => ({
    customer_name: 'Test', phone: '+998901234567', delivery: 'courier', address: 'Chilonzor 5', location: null, zone: null,
    delivery_date: '2026-12-25', delivery_slot: '14:00 – 20:00', items, subtotal: 100000, discount: 0, delivery_price: 0, total: 100000, gift, ...extra,
  });
  // M → L, the bag is bought too, the gift stays: M comes back, L and one bag go.
  const two = [line(p, '#111111|L'), line(bag, '|')];
  const a = await rpc(db, 'shop_edit_order', o.id, 0, now(two, { subtotal: 350000, total: 350000 }));
  assertEquals([await stockOf(p.id), await stockOf(bag.id)], [{ '#111111|M': 5, '#111111|L': 1 }, { '|': 1 }]);
  assertEquals([a.order.rev, a.order.total, a.order.address, a.order.delivery_date, a.order.paid_total], [1, 350000, 'Chilonzor 5', '2026-12-25', null]);
  assertEquals(a.stock.map((m: Record<string, unknown>) => [m.key, m.before, m.after]), [['#111111|L', 2, 1], ['#111111|M', 4, 5], ['|', 2, 1]]);
  // A screen opened before that change, more than there is, a price that is not today's.
  await assertRejects(() => rpc(db, 'shop_edit_order', o.id, 0, now(two)), Error, 'stale');
  await assertRejects(() => rpc(db, 'shop_edit_order', o.id, 1, now([line(p, '#111111|L', 3)])), Error, 'unavailable');
  const hat = await product(db, { name_ru: 'Шапка', price: 90000, sizes: [], colors: [], track_stock: false, stock: {} });
  await assertRejects(() => rpc(db, 'shop_edit_order', o.id, 1, now([line(hat, '|', 1, { price: 1 })])), Error, 'stale');
  assertEquals([await stockOf(p.id), await stockOf(bag.id)], [{ '#111111|M': 5, '#111111|L': 1 }, { '|': 1 }]); // nothing moved
  // Paid, then a dearer thing: what was paid is kept until it equals the total again.
  await db.query('update public.orders set paid = true where id = $1', [o.id]);
  const b = await rpc(db, 'shop_edit_order', o.id, 1, now([line(p, '#111111|L')], { gift: null }));
  assertEquals([b.order.total, b.order.paid_total, b.order.gift], [100000, 350000, null]);
  assertEquals(await stockOf(bag.id), { '|': 3 });
  assertEquals((await rpc(db, 'shop_report', null)).paid, 350000);
  const c = await rpc(db, 'shop_edit_order', o.id, 2, now(two, { subtotal: 350000, total: 350000, gift: null }));
  assertEquals(c.order.paid_total, null);
  // Cancelling returns exactly what the order has now; a closed order cannot be changed.
  await rpc(db, 'shop_set_status', o.id, 'new', 'canceled', null);
  assertEquals([await stockOf(p.id), await stockOf(bag.id)], [{ '#111111|M': 5, '#111111|L': 2 }, { '|': 3 }]);
  await assertRejects(() => rpc(db, 'shop_edit_order', o.id, 3, now(two)), Error, 'closed');
  await assertRejects(() => rpc(db, 'shop_edit_order', 9999, 0, now(two)), Error, 'not_found');
});

Deno.test('changing an order: a product that is gone or no longer counted does not stop it', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const q = await product(db, { stock: { '#111111|M': 4, '#111111|L': 0 } });
  const { order: o } = await rpc(db, 'shop_place_order', order(1, [line(p, '#111111|M'), line(q, '#111111|M')], { subtotal: 200000, total: 200000 }));
  await db.query('delete from public.products where id = $1', [p.id]);
  await db.query('update public.products set track_stock = false where id = $1', [q.id]);
  const patch = { ...o, items: [line(q, '#111111|M', 2)] };
  const r = await rpc(db, 'shop_edit_order', o.id, 0, patch);
  assertEquals([r.order.items.length, r.stock], [1, []]);
});

Deno.test('many products at once: discount, its end, hide, show, delete', async () => {
  const db = await freshDb();
  const a = await product(db, { price: 289000 });
  const b = await product(db, { price: 80000, old_price: 100000 });
  const c = await product(db, { price: 5550 });
  const rows = async () => (await db.query('select price, old_price, sale_until::text, visible from public.products order by id')).rows;
  const s = await rpc(db, 'shop_bulk', `{${a.id},${b.id}}`, 'sale', 15, '2099-01-05');
  assertEquals(s.length, 2);
  assertEquals(await rows(), [
    { price: 245000, old_price: 289000, sale_until: '2099-01-05', visible: true },
    { price: 85000, old_price: 100000, sale_until: '2099-01-05', visible: true }, // from the regular price, not from 80 000
    { price: 5550, old_price: null, sale_until: null, visible: true },
  ]);
  assertEquals((await rpc(db, 'shop_bulk', `{${a.id},${b.id},${c.id}}`, 'sale_off', null, null)).length, 2);
  assertEquals((await rows()).map((x: any) => [x.price, x.old_price, x.sale_until]), [[289000, null, null], [100000, null, null], [5550, null, null]]);
  assertEquals((await rpc(db, 'shop_bulk', `{${a.id},${c.id}}`, 'hide', null, null)).length, 2);
  assertEquals((await rpc(db, 'shop_bulk', `{${a.id},${b.id}}`, 'show', null, null)).map((x: any) => x.id), [a.id]);
  assertEquals((await rpc(db, 'shop_bulk', `{${a.id},${b.id}}`, 'delete', null, null)).length, 2);
  assertEquals((await rows()).length, 1);
  await assertRejects(() => rpc(db, 'shop_bulk', `{${c.id}}`, 'sale', 95, null), Error, 'bad_pct');
  await assertRejects(() => rpc(db, 'shop_bulk', `{${c.id}}`, 'drop', null, null), Error, 'bad_op');
  // The database and the mini app round a price the same way.
  for (const [regular, pct] of [[289000, 10], [289000, 33], [10500, 5], [9999, 1], [1500, 50], [990, 7], [1, 90], [100000000, 17]]) {
    assertEquals(await rpc(db, 'shop_sale_price', regular, pct), salePrice(regular, pct), `${regular} −${pct}%`);
  }
});

Deno.test('what promo codes brought: a set is one row, new buyers, cancelled orders apart', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 50, '#111111|L': 50 } });
  await promo(db, { code: 'SALE10', once_per_user: false });
  await db.exec(`insert into public.promos (code, value, max_uses, batch, batch_name) values
    ('NN-7K4P2M', 10, 1, 'b1', 'blogger'), ('NN-3H8R9T', 10, 1, 'b1', 'blogger')`);
  const buy = async (uid: number, code: string | null) => (await rpc(db, 'shop_place_order',
    order(uid, [line(p, '#111111|M')], code ? { promo_code: code, discount: 10000, total: 90000 } : {}))).order;
  await buy(1, null);
  await buy(1, 'SALE10'); // not a new buyer
  const x = await buy(2, 'SALE10');
  await buy(3, 'NN-7K4P2M');
  await buy(4, 'NN-3H8R9T');
  await rpc(db, 'shop_set_status', x.id, 'new', 'canceled', null);
  await db.exec(`delete from public.promos where batch = 'b1'`); // the report keeps the name
  const r = await rpc(db, 'shop_promo_report', null);
  assertEquals(r, [
    { key: 'b1', batch: 'b1', name: 'blogger', code: 'NN-3H8R9T', orders: 2, canceled: 0, buyers: 2, new_buyers: 2, revenue: 180000, discounts: 20000 },
    { key: 'SALE10', batch: null, name: '', code: 'SALE10', orders: 1, canceled: 1, buyers: 1, new_buyers: 0, revenue: 90000, discounts: 10000 },
  ]);
  assertEquals(await rpc(db, 'shop_promo_report', '2099-01-01T00:00:00Z'), []);
});

Deno.test('a ready look in the order: its discount is kept apart, the promo code counts after it', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 9, '#111111|L': 9 } });
  await promo(db, { code: 'SALE10', min_total: 85000, once_per_user: false });
  const looks = [{ id: 'l1', name_uz: 'A', name_ru: 'А', pct: 10, items: [{ id: p.id }], n: 1, off: 10000 }];
  const req = (extra: Record<string, unknown>) => order(1, [line(p, '#111111|M')], { looks, look_discount: 10000, ...extra });
  const { order: o } = await rpc(db, 'shop_place_order', req({ promo_code: 'SALE10', discount: 9000, total: 81000 }));
  assertEquals([o.subtotal, o.look_discount, o.discount, o.total, o.looks], [100000, 10000, 9000, 81000, looks]);
  // 10 % of the sum before the look, and a sum under the code's minimum once the look is counted.
  await assertRejects(() => rpc(db, 'shop_place_order', req({ promo_code: 'SALE10', discount: 10000, total: 80000 })), Error, 'stale');
  await assertRejects(() => rpc(db, 'shop_place_order', req({ look_discount: 20000, promo_code: 'SALE10', discount: 8000, total: 72000 })), Error, 'promo_min');
  await assertRejects(() => rpc(db, 'shop_place_order', req({ look_discount: 100001, total: 0 })), Error, 'stale');
  const plain = (await rpc(db, 'shop_place_order', order(2, [line(p, '#111111|M')]))).order;
  assertEquals([plain.looks, plain.look_discount], [null, 0]);
  assertEquals((await rpc(db, 'shop_report', null)).discounts, 19000);
  const e = await rpc(db, 'shop_edit_order', o.id, 0, {
    customer_name: 'Test', phone: '+998901234567', delivery: 'pickup', address: '', location: null, zone: null,
    delivery_date: '2026-12-25', delivery_slot: '14:00 – 20:00', items: [line(p, '#111111|L')], subtotal: 100000, discount: 0,
    looks: null, look_discount: 0, delivery_price: 0, total: 100000, gift: null,
  });
  assertEquals([e.order.looks, e.order.look_discount, e.order.total], [null, 0, 100000]);
});

Deno.test('posts by a schedule: each is handed out once, in time order; a lost one is not sent again', async () => {
  const db = await freshDb();
  const p = await product(db, {});
  const add = async (due: string) => (await one(db, 'insert into public.channel_posts (product_id, due_at) values ($1, $2) returning id', [p.id, due])).id;
  const late = await add('2026-12-22T14:00:00Z');
  const early = await add('2026-12-22T06:00:00Z');
  const take = (now: string) => rpc(db, 'shop_take_post', now);
  assertEquals(await take('2026-12-22T05:59:00Z'), null);
  const x = await take('2026-12-22T15:00:00Z');
  assertEquals([x.id, x.status, x.tries], [early, 'posting', 1]);
  assertEquals((await take('2026-12-22T15:00:00Z')).id, late);
  assertEquals(await take('2026-12-22T15:01:00Z'), null);
  // The server went down in the middle: the post may be in the channel already.
  assertEquals(await take('2026-12-22T15:30:00Z'), null);
  assertEquals((await db.query('select status, error from public.channel_posts')).rows, [{ status: 'failed', error: 'lost' }, { status: 'failed', error: 'lost' }]);
  await db.query('delete from public.products where id = $1', [p.id]);
  assertEquals((await one(db, 'select count(*)::int as n from public.channel_posts')).n, 0);
});

Deno.test('news for a group: who bought, who did not, who has been away, who wears a size', async () => {
  const db = await freshDb();
  const p = await product(db, { stock: { '#111111|M': 20, '#111111|L': 20 } });
  // 1: M today; 2: L long ago; 3: only a cancelled M; 4: nothing; 5: M, no news; 6: M, blocked the bot.
  await db.exec(`insert into public.customers (tg_user_id, lang, news, blocked) values
    (1, 'uz', true, false), (2, 'ru', true, false), (3, 'uz', true, false), (4, 'uz', true, false), (5, 'uz', false, false), (6, 'uz', true, true)
    on conflict (tg_user_id) do update set news = excluded.news, blocked = excluded.blocked`);
  const buy = async (uid: number, size: string) => (await rpc(db, 'shop_place_order', order(uid, [line(p, `#111111|${size}`, 1, { size })]))).order;
  for (const uid of [1, 5, 6]) await buy(uid, 'M');
  const old = await buy(2, 'L');
  await db.query(`update public.orders set created_at = now() - interval '45 days' where id = $1`, [old.id]);
  await rpc(db, 'shop_set_status', (await buy(3, 'M')).id, 'new', 'canceled', null);
  const who = async (a: unknown) => (await rpc(db, 'shop_news_batch', a, 0, 20)).map((x: { tg_user_id: number }) => x.tg_user_id);
  const want: [unknown, number[]][] = [
    [{ kind: 'all' }, [1, 2, 3, 4]], [{}, [1, 2, 3, 4]], [{ kind: 'bought' }, [1, 2]], [{ kind: 'never' }, [3, 4]],
    [{ kind: 'idle', days: 30 }, [2]], [{ kind: 'idle', days: 60 }, []], [{ kind: 'size', size: 'M' }, [1]], [{ kind: 'size', size: 'L' }, [2]], [{ kind: 'x' }, []],
  ];
  for (const [a, ids] of want) {
    assertEquals(await who(a), ids, JSON.stringify(a));
    assertEquals(await rpc(db, 'shop_news_count', a), ids.length);
  }
  assertEquals(await rpc(db, 'shop_news_batch', { kind: 'all' }, 1, 2), [{ tg_user_id: 2, lang: 'ru' }, { tg_user_id: 3, lang: 'uz' }]);
  const g = (await one(db, 'select public.shop_news_groups(array[30, 60, 90]) as r')).r;
  assertEquals(g, { all: 4, bought: 2, never: 2, idle: { 30: 1, 60: 0, 90: 0 }, sizes: [{ size: 'L', n: 1 }, { size: 'M', n: 1 }] });
});

Deno.test('posts, groups and their functions are closed to the public key', async () => {
  const db = await freshDb();
  for (const f of ['shop_take_post(timestamptz)', 'shop_audience(jsonb)', 'shop_news_count(jsonb)', 'shop_news_batch(jsonb, bigint, int)', 'shop_news_groups(int[])']) {
    const r = await one(db, `select has_function_privilege('anon', 'public.${f}', 'execute') as a, has_function_privilege('authenticated', 'public.${f}', 'execute') as u, has_function_privilege('service_role', 'public.${f}', 'execute') as s`);
    assertEquals([r.a, r.u, r.s], [false, false, true], f);
  }
  const t = await one(db, `select has_table_privilege('anon', 'public.channel_posts', 'select') as a, relrowsecurity as rls from pg_class where oid = 'public.channel_posts'::regclass`);
  assertEquals([t.a, t.rls], [false, true]);
});
