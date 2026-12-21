// Database rules on a real PostgreSQL (PGlite, in memory). Run: deno test -A tests/
import { PGlite } from 'npm:@electric-sql/pglite@0.3';
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';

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
