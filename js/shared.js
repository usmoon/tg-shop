// Rules shared by the demo backend. The Edge Function (supabase/functions/shop/index.ts)
// repeats the same rules on the server — keep the two in step.

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const int = (v) => {
  const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, '')));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const HEX = /^#[0-9a-f]{6}$/i;

export const STATUSES = ['new', 'accepted', 'shipping', 'done', 'canceled'];
export const SETTINGS_KEYS = [
  'shop_name', 'tagline_uz', 'tagline_ru', 'delivery_price', 'free_from', 'pickup_address',
  'card_number', 'card_owner', 'channel', 'contact', 'orders_chat', 'post_lang', 'admin_lang',
];

export function cleanProduct(p) {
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
      .map((s) => str(s, 12)).filter(Boolean).filter((s, i, a) => a.indexOf(s) === i).slice(0, 24),
    colors: (Array.isArray(p.colors) ? p.colors : [])
      .filter((c) => c && HEX.test(c.hex))
      .map((c) => ({ hex: c.hex.toLowerCase(), name_uz: str(c.name_uz, 30), name_ru: str(c.name_ru, 30) }))
      .filter((c, i, a) => a.findIndex((x) => x.hex === c.hex) === i)
      .slice(0, 12),
    photos: (Array.isArray(p.photos) ? p.photos : []).map((u) => String(u)).filter(Boolean).slice(0, 10),
    in_stock: p.in_stock !== false,
    visible: p.visible !== false,
    is_new: !!p.is_new,
  };
}

export function cleanCategory(c) {
  return { name_uz: str(c.name_uz, 60), name_ru: str(c.name_ru, 60), visible: c.visible !== false };
}

export function cleanSettings(s) {
  const out = {};
  for (const k of SETTINGS_KEYS) {
    if (k === 'delivery_price' || k === 'free_from') out[k] = int(s[k]);
    else if (k === 'post_lang') out[k] = ['uz', 'ru', 'both'].includes(s[k]) ? s[k] : 'uz';
    else if (k === 'admin_lang') out[k] = s[k] === 'ru' ? 'ru' : 'uz';
    else out[k] = str(s[k], k.startsWith('tagline') ? 140 : 120);
  }
  return out;
}

export function deliveryCost(settings, method, subtotal) {
  if (method === 'pickup') return 0;
  const price = int(settings.delivery_price);
  const freeFrom = int(settings.free_from);
  return freeFrom && subtotal >= freeFrom ? 0 : price;
}

// Builds a priced order from the buyer's cart. Prices always come from the catalogue, never the client.
export function buildOrder(products, settings, body) {
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 50);
  if (!items.length) throw new Error('empty');
  const lines = [];
  for (const it of items) {
    const p = products.find((x) => x.id === Number(it.id));
    if (!p || !p.visible || !p.in_stock) throw new Error('unavailable');
    const qty = Math.max(1, Math.min(99, Math.floor(Number(it.qty) || 1)));
    let size = null;
    if (p.sizes?.length) {
      if (!p.sizes.includes(it.size)) throw new Error('unavailable');
      size = it.size;
    }
    let color = null;
    if (p.colors?.length) {
      color = p.colors.find((c) => c.hex === it.color) || p.colors[0];
    }
    // One photo per colour → use the photo of the chosen colour.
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
  if (!customer_name) throw new Error('name');
  if (phone.replace(/\D/g, '').length < 9) throw new Error('phone');
  if (delivery === 'courier' && !address) throw new Error('address');
  const subtotal = lines.reduce((a, l) => a + l.price * l.qty, 0);
  const delivery_price = deliveryCost(settings, delivery, subtotal);
  return {
    lang: body.lang === 'ru' ? 'ru' : 'uz',
    customer_name, phone, delivery, address, comment: str(c.comment, 500), payment,
    items: lines, subtotal, delivery_price, total: subtotal + delivery_price, status: 'new',
  };
}
